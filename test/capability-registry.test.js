import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { validateCapabilityInput, validateCapabilityOutput } from '../src/capability-registry.js';
import { verifySqliteRestore } from '../src/restore-verifier.js';

const RESTORE = 'backup.restore.sqlite.v1';
const probe = { id: 'release', value: 'ready' };

test('the capability contract rejects widened inputs, unsafe paths and false restore success', () => {
  const scope = { project: 'test', backupId: 'snapshot', checksum: 'a'.repeat(64), probe, report: 'checks' };
  assert.equal(validateCapabilityInput(RESTORE, scope), scope);
  assert.throws(() => validateCapabilityInput(RESTORE, { ...scope, sql: 'a' }), { code: 'CAPABILITY' });
  const checks = { checksum: true, integrity: true, probe: true };
  assert.throws(() => validateCapabilityOutput(RESTORE, scope, { status: 'restored', checks, record: probe }), { code: 'CAPABILITY' });
  assert.throws(() => validateCapabilityOutput(RESTORE, scope, {
    status: 'restored', checks: { ...checks, integrity: false },
  }), { code: 'CAPABILITY' });
  assert.throws(() => validateCapabilityOutput('library.search.v1', { query: 'hello', limit: 1 }, {
    matches: [{ path: '../outside.txt', score: 1 }], partial: false,
  }), { code: 'CAPABILITY' });
});

test('the SQLite trial opens a private verified copy and only returns the approved probe', async (t) => {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(parent, 'superagent-sqlite-')));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(root)), parent);
    assert.match(path.basename(root), /^superagent-sqlite-/);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const file = path.join(root, 'good.sqlite');
  const staging = path.join(root, 'trials');
  fs.mkdirSync(staging);
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE restore_probe (id TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.prepare('INSERT INTO restore_probe VALUES (?, ?)').run(probe.id, probe.value);
  db.close();
  const checksum = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const input = { folder: root, file: 'good.sqlite', staging, checksum, probe, report: 'record', expiresAt: new Date(Date.now() + 10000).toISOString() };
  assert.deepEqual(await verifySqliteRestore(input), {
    status: 'restored', checks: { checksum: true, integrity: true, probe: true }, record: probe,
  });
  assert.equal((await verifySqliteRestore({ ...input, file: 'missing.sqlite' })).status, 'unavailable');
  assert.equal((await verifySqliteRestore({ ...input, checksum: '0'.repeat(64) })).status, 'checksum-mismatch');
  const wrong = await verifySqliteRestore({ ...input, probe: { ...probe, value: 'wrong' } });
  assert.equal(wrong.status, 'probe-failed');
  assert.equal(wrong.record, undefined);
  await assert.rejects(verifySqliteRestore({ ...input, expiresAt: new Date(0).toISOString() }), { code: 'VISA' });
  assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'), checksum);
  assert.equal(fs.readdirSync(staging).length, 3);
});
