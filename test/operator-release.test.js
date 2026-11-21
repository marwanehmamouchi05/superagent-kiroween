import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { runOperatorDemo, startOperatorSample } from '../scripts/operator-demo.mjs';
import { RESTORE, SEARCH } from '../src/capability-records.js';
import { operatorAction } from '../src/operator-service.js';
import { handleOperatorExchange } from '../src/operator-peer.js';
import { dueRuns, editOperator, openOperator } from '../src/operator-store.js';
import { operatorHistory } from '../src/operator-run.js';
import { canonical, openStation } from '../src/station.js';
import { requireVisa } from '../src/travel.js';
import { publicKeyFromWire } from '../src/station.js';

test('the release repeats restore missions across service restart, narrows a Visa, and runs the approved search adapter', { timeout: 40000 }, async () => {
  const sample = await startOperatorSample({ mode: 'fallback', output: () => {} });
  try {
    const scope = openOperator(sample.archive.root).config().approvals.find(({ id }) => id === RESTORE);
    await operatorAction(sample.archive.root, 'approve', { ...scope, report: 'checks' });
    const first = await sample.runRestore();
    const result = await sample.complete(first.id);
    assert.equal(result.state, 'verified');
    const checks = result.findings.filter((record) => record.payload.terms.id === RESTORE);
    assert.deepEqual(checks.map(({ payload }) => payload.result.status), ['checksum-mismatch', 'restored']);
    assert.deepEqual(checks.map(({ payload }) => payload.terms.input.backupId), ['newest', 'older']);
    assert.equal(checks[0].payload.station, checks[1].payload.station);
    assert.equal(checks[1].payload.result.record, undefined);
    const terms = result.visas.at(-1);
    const key = publicKeyFromWire(terms.payload.receiverPublicKey, 'ed25519');
    assert.equal(terms.payload.capability.input.report, 'checks');
    assert.throws(() => requireVisa(terms, key, { now: Date.parse(terms.payload.expiresAt) + 1 }), { code: 'VISA' });
    assert.throws(() => requireVisa({ ...terms, payload: { ...terms.payload, agentId: 'modified' } }, key), { code: 'BAD_SIGNATURE' });
    await sample.home.process.stop();
    const retry = await sample.runRestore();
    await sample.restart(sample.home);
    const repeated = await sample.complete(retry.id);
    assert.equal(repeated.state, 'verified');
    assert.equal(repeated.agentId, retry.agentId);
    assert.notEqual(retry.id, first.id);
    assert.notEqual(repeated.agentId, result.agentId);
    const search = await sample.runSearch();
    const found = await sample.complete(search.id);
    assert.equal(found.state, 'completed');
    assert.equal(found.findings[0].payload.terms.id, SEARCH);
    assert.equal(found.findings[0].payload.result.matches[0].path, 'rotation.txt');
    assert.equal(operatorHistory(openOperator(sample.home.root)).length, 3);
  } finally {
    await sample.close();
  }
});

test('the shipped outage path recovers the committed archive checkpoint and fences the restarted holder', { timeout: 45000 }, async () => {
  const report = await runOperatorDemo({ mode: 'outage', output: () => {} });
  assert.equal(report.checkpoint.stage.agentId, report.result.agentId);
  assert.equal(report.checkpoint.stage.missionId, report.result.id);
  assert.equal(report.stale.state, 'fenced');
  assert.equal(report.stale.error.code, 'FENCED');
  assert.equal(report.result.findings.at(-1).payload.result.record.value, 'SQLite restore verified');
  assert.ok(report.result.authorityEpoch > 1);
});

test('cancellation closes a checkpointed visit without starting the held restore', { timeout: 25000 }, async () => {
  const sample = await startOperatorSample({ mode: 'outage', output: () => {} });
  try {
    const run = await sample.runRestore();
    for (let i = 0; i < 90 && !sample.visits(sample.archive).some(({ stage }) => stage?.missionId === run.id); i++) await delay(100);
    assert.ok(sample.visits(sample.archive).some(({ stage }) => stage?.missionId === run.id));
    await operatorAction(sample.home.root, 'cancel', { id: run.id });
    const cancelled = await sample.complete(run.id);
    assert.equal(cancelled.state, 'cancelled');
    assert.ok(cancelled.findings.every(({ payload }) => payload.terms.id !== RESTORE));
  } finally {
    await sample.close();
  }
});

test('existing Station identity and checkpoint survive profile setup, and a schedule is idempotent', async (t) => {
  const base = fs.realpathSync(os.tmpdir());
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(base, 'superagent-upgrade-')));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(dir)), base);
    assert.match(path.basename(dir), /^superagent-upgrade-/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const folder = path.join(dir, 'notes');
  const stateDir = path.join(dir, 'legacy');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'note.txt'), 'Synthetic legacy report note.');
  const old = openStation({ stateDir, folder });
  const started = await old.start({ maxSteps: 0 });
  const op = openOperator(stateDir, { init: 'Upgraded Station' });
  assert.equal(op.identity.publicKeyB64, old.publicKeyB64);
  assert.equal((await old.resume()).missionId, started.missionId);
  await assert.rejects(operatorAction(stateDir, 'pair', {
    peer: { label: 'Peer', endpoint: 'http://127.0.0.1:1234/', pin: 'a'.repeat(64) }, verifiedPin: 'b'.repeat(64),
  }), { code: 'OPERATOR' });
  const schedule = await operatorAction(stateDir, 'schedule', { kind: 'search', input: { query: 'release', limit: 1 }, interval: 60 });
  await editOperator(stateDir, (profile, cfg) => {
    dueRuns(profile, cfg, schedule.nextAt);
    dueRuns(profile, cfg, schedule.nextAt);
  });
  const [run, extra] = operatorHistory(op);
  assert.equal(run.state, 'queued');
  assert.equal(extra, undefined);
  await operatorAction(stateDir, 'cancel', { id: run.id });
  assert.equal(operatorHistory(op, run.id)[0].cancellation, true);
});

test('standby status before the first recovered checkpoint is safe to sign and send as JSON', async () => {
  const sample = await startOperatorSample({ mode: 'outage', output: () => {} });
  try {
    const home = openOperator(sample.home.root);
    const standby = openOperator(sample.standby.root);
    const id = '7854d77f-91f2-4e39-87b4-bfeda2dc2fea';
    const agentId = '969836a4-81d1-4fda-abc6-7fa2ccb5a745';
    const request = (action, data) => ({
      action,
      request: home.identity.sign({
        type: 'operator-request', version: 1, action, recipient: standby.pin, caller: home.identity.publicKeyB64,
        issuedAt: new Date().toISOString(), data,
      }),
    });
    await handleOperatorExchange(standby, request('standby', { id, agentId, lighthouse: sample.lighthouse.pin }));
    const ready = await handleOperatorExchange(standby, request('status', { id }));
    assert.deepEqual(ready, { status: 'available' });
    assert.equal(canonical(ready), canonical(JSON.parse(JSON.stringify(ready))));
  } finally {
    await sample.close();
  }
});
