import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { waitForOlderBackup } from '../scripts/operator-demo.mjs';
import { verifyMissionRecord } from '../src/run-record.js';

function scratch(t) {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, 'superagent-demo-check-'));
  t.after(() => {
    const target = fs.realpathSync(root);
    assert.equal(path.dirname(target), parent);
    assert.match(path.basename(target), /^superagent-demo-check-/);
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 4, retryDelay: 60 });
  });
  return root;
}

function runDemo(root, name, preload, options) {
  const fixture = path.join(root, 'fixture.mjs');
  fs.writeFileSync(fixture, preload);
  const script = fileURLToPath(new URL('../scripts/' + name, import.meta.url));
  const args = ['--import', pathToFileURL(fixture).href, script, '--automatic', ...options];
  const child = spawnSync(process.execPath, args, { timeout: 60000, encoding: 'utf8', windowsHide: true });
  assert.ifError(child.error);
  return child;
}

test('the installed notebook example finishes when directory link creation is denied', (t) => {
  const root = scratch(t);
  const out = path.join(root, 'evidence');
  const result = runDemo(root, 'platform-demo.mjs', [
    "import fs from 'node:fs';",
    "fs.symlinkSync = () => { throw Object.assign(new Error('Test host denies directory links'), { code: 'EPERM' }); };",
  ].join('\n'), ['--out-dir', out]);
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout.split(/\r?\n/).find((line) => line.startsWith('RESULT ')).slice(7));
  const read = (prefix) => JSON.parse(fs.readFileSync(path.join(out, prefix + '-' + summary.missionId + '.json'), 'utf8'));
  const evidence = read('evidence');
  const checked = verifyMissionRecord(read('run'), read('trust'));
  assert.equal(checked.verified, true);
  assert.equal(checked.missionId, summary.missionId);
  assert.equal(checked.agentId, summary.agentId);
  assert.equal(checked.recoveryHops, 1);
  assert.equal(evidence.termination.draftReceiptPreserved, true);
  assert.equal(evidence.fenced.state, 'fenced');
  assert.equal(evidence.nativeReceipts.readyNotes, 1);
});

test('both demo entry points explain a denied loopback listener before launching work', (t) => {
  const root = scratch(t);
  const refused = [
    "import { Server } from 'node:net';",
    "Server.prototype.listen = function () {",
    "  queueMicrotask(() => this.emit('error', Object.assign(new Error('Test host denies loopback sockets'), { code: 'EACCES' })));",
    '  return this;',
    '};',
  ].join('\n');
  for (const [script, extra] of [['platform-demo.mjs', []], ['operator-demo.mjs', ['--mode', 'builder']]]) {
    const result = runDemo(root, script, refused, extra);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /127\.0\.0\.1 \(EACCES\)/);
    assert.match(result.stderr, /offline verification/);
    assert.doesNotMatch(result.stdout, /Mission /);
  }
});

test('a blocked restore before the checkpoint reports the recorded mission and visit states', async () => {
  const home = { name: 'Home' };
  const archive = { name: 'Archive' };
  const missionId = 'sample-mission';
  const sample = { home, archive, nodes: [home, archive],
    find: () => ({ state: 'paused', error: { code: 'APPROVAL_REQUIRED', message: 'Check the archive policy.' } }),
    visits: (node) => node === archive ? [{ state: 'reserved', capability: { missionId, id: 'backup.restore.sqlite.v1' },
      error: { code: 'DEMO_DENIED', message: 'This input was declined.' } }] : [] };
  await assert.rejects(waitForOlderBackup(sample, missionId), {
    message: /before the older-backup checkpoint.*APPROVAL_REQUIRED.*Home was paused.*Archive backup\.restore\.sqlite\.v1 reserved \(DEMO_DENIED/,
  });
});
