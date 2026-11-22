import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { builderSamplePlan, builderSampleTrust, startOperatorSample, waitFor } from '../scripts/operator-demo.mjs';
import { CATALOG, RESTORE, SEARCH } from '../src/capability-records.js';
import { recordDigest } from '../src/custody.js';
import { readMissionPlan } from '../src/mission-plans.js';
import { operatorHistory } from '../src/operator-run.js';
import { operatorAction } from '../src/operator-service.js';
import { dueRuns, editOperator, openOperator } from '../src/operator-store.js';
import { verifyMissionRecord } from '../src/run-record.js';

async function runPlan(sample, { protectedRun = false, definition = builderSamplePlan() } = {}) {
  const plan = await operatorAction(sample.home.root, 'plan-save', { definition });
  const run = await sample.launch({ planId: plan.id, revision: plan.revision, protected: protectedRun });
  return { plan, run };
}

test('a protected plan survives archive loss, keeps its revision and passes only signed fields after takeover', { timeout: 60000 }, async (t) => {
  const sample = await startOperatorSample({ mode: 'builder', output: () => {} });
  t.after(sample.close);
  const definition = builderSamplePlan();
  const home = openOperator(sample.home.root);
  const preview = await operatorAction(sample.home.root, 'plan-preview', { definition, protected: true });
  assert.deepEqual(preview.steps[0].actions[0].stations.map(({ label }) => label), ['Catalog']);
  assert.deepEqual(preview.steps[1].outputs, { matchCount: 'integer', firstPath: 'string', partial: 'boolean' });
  assert.deepEqual(preview.steps[1].actions[0].stations.map(({ label }) => label), ['Replica']);
  const scope = openOperator(sample.replica.root).config().approvals.find(({ id }) => id === SEARCH);
  await operatorAction(sample.replica.root, 'approve', { ...scope, owners: [sample.catalog.peer.pin] });
  const { plan, run } = await runPlan(sample, { definition, protectedRun: true });
  const checkpoint = await waitFor(() => sample.visits(sample.archive).find(({ state, capability, stage }) =>
    state === 'checkpointed' && capability.input.backupId === 'older' && stage?.missionId === run.id), 'older trial checkpoint');
  const edited = builderSamplePlan();
  edited.name = 'Second revision';
  edited.steps[1].when.equals = false;
  const newer = await operatorAction(sample.home.root, 'plan-save', { id: plan.id, revision: plan.revision, definition: edited });
  assert.equal(newer.revision, 2);
  assert.notEqual(newer.digest, plan.digest);
  assert.equal(recordDigest(readMissionPlan(home, plan.id, 1)), plan.digest);
  await assert.rejects(operatorAction(sample.home.root, 'plan-save', { id: plan.id, revision: 1, definition }), { code: 'MISSION_PLAN' });
  await sample.restart(sample.home);
  await sample.archive.process.stop();
  const paused = await waitFor(() => {
    const status = sample.find(sample.home, run.id);
    return status?.state === 'paused' && status.recovered && status;
  }, 'standby to report missing library approval');
  assert.equal(paused.error.code, 'APPROVAL_REQUIRED');
  assert.equal(paused.steps[1].state, 'blocked');
  assert.equal(paused.planVersion.revision, 1);
  assert.equal(paused.decisions[0].outputs.backupId, 'older');
  await operatorAction(sample.replica.root, 'approve', scope);
  await operatorAction(sample.home.root, 'retry', { id: run.id });
  await sample.restart(sample.archive);
  const fenced = await waitFor(() => sample.visits(sample.archive).find(({ id, state }) => id === checkpoint.id && state === 'fenced'), 'archive fencing');
  assert.equal(fenced.error.code, 'FENCED');
  const result = await sample.complete(run.id);
  assert.equal(result.id, run.id);
  assert.equal(result.agentId, run.agentId);
  assert.equal(result.holder, sample.standby.peer.pin);
  assert.deepEqual(result.steps.map(({ state }) => state), ['complete', 'complete']);
  assert.equal(result.planVersion.digest, plan.digest);
  assert.equal(result.findings.filter(({ payload }) => payload.terms.id === CATALOG).length, 1);
  const checks = result.findings.filter(({ payload }) => payload.terms.id === RESTORE).map(({ payload }) => payload);
  assert.deepEqual(checks.map(({ result }) => result.status), ['checksum-mismatch', 'restored']);
  assert.equal(checks[1].terms.input.report, 'checks');
  assert.deepEqual(checks[1].result, { status: 'restored', checks: { checksum: true, integrity: true, probe: true } });
  const match = result.findings.find(({ payload }) => payload.terms.id === SEARCH).payload;
  assert.equal(match.terms.input.query, result.decisions[0].outputs.backupId);
  assert.equal(match.result.matches[0].path, 'older-recovery.txt');

  const trust = builderSampleTrust(sample);
  const verified = verifyMissionRecord(result.runRecord, trust);
  assert.equal(verified.revision, 1);
  assert.equal(verified.recoveryHops, 1);
  const modified = structuredClone(result.runRecord);
  modified.payload.run.decisions[0].outputs.backupId = 'newest';
  assert.throws(() => verifyMissionRecord(modified, trust), { code: 'BAD_SIGNATURE' });
  const reSigned = openOperator(sample.standby.root).identity.sign(modified.payload);
  assert.throws(() => verifyMissionRecord(reSigned, trust), { code: 'RUN_RECORD' });
  assert.throws(() => verifyMissionRecord(result.runRecord, { ...trust, lighthouses: [] }), { code: 'TRUST' });

  const link = new URL(fs.readFileSync(home.identity.file('operator-link.txt'), 'utf8').trim());
  const exportUrl = new URL('/api/run-record/' + run.id, link.origin);
  assert.equal((await fetch(exportUrl)).status, 403);
  const response = await fetch(exportUrl, { headers: { Authorization: 'Bearer ' + link.hash.slice(1) } });
  assert.match(response.headers.get('content-disposition'), /^attachment;/);
  assert.deepEqual(await response.json(), result.runRecord);
});

test('unsupported restore scope pauses before execution, then retry can verify the newest copy and skip search', { timeout: 40000 }, async (t) => {
  const sample = await startOperatorSample({ mode: 'builder-newest', output: () => {} });
  t.after(sample.close);
  const scope = openOperator(sample.archive.root).config().approvals.find(({ id }) => id === RESTORE);
  await operatorAction(sample.archive.root, 'approve', { ...scope, probe: { ...scope.probe, value: 'Different approved probe' } });
  const { run } = await runPlan(sample);
  const paused = await waitFor(() => {
    const status = sample.find(sample.home, run.id);
    return status?.state === 'paused' && status;
  }, 'denied restore approval');
  assert.equal(paused.error.code, 'APPROVAL_REQUIRED');
  assert.ok(paused.attempts.some(({ status }) => status === 'declined'));
  assert.ok(paused.visas.every(({ payload }) => payload.capability.id === CATALOG));
  assert.ok(sample.visits(sample.archive).every(({ capability }) => capability.id !== RESTORE));
  await operatorAction(sample.archive.root, 'approve', scope);
  await operatorAction(sample.home.root, 'retry', { id: run.id });
  const result = await sample.complete(run.id);
  assert.equal(result.state, 'completed');
  assert.equal(result.decisions[0].outputs.backupId, 'newest');
  assert.equal(result.decisions[0].outputs.older, false);
  assert.equal(result.decisions[1].state, 'skipped');
  assert.ok(result.visas.every(({ payload }) => payload.capability.id !== SEARCH));
  assert.equal(verifyMissionRecord(result.runRecord, builderSampleTrust(sample)).verified, true);
});

test('the signed catalog keeps a mirrored newest backup newest', { timeout: 35000 }, async (t) => {
  const sample = await startOperatorSample({ mode: 'builder-mirror', output: () => {} });
  t.after(sample.close);
  const { run } = await runPlan(sample);
  const result = await sample.complete(run.id);
  const findings = result.findings.filter(({ payload }) => payload.terms.id === RESTORE).map(({ payload }) => payload);
  assert.deepEqual(findings.map(({ terms }) => terms.input.backupId), ['newest', 'newest']);
  assert.deepEqual(findings.map(({ result }) => result.status), ['checksum-mismatch', 'restored']);
  assert.notEqual(findings[0].station, findings[1].station);
  assert.equal(result.decisions[0].outputs.older, false);
  assert.equal(result.decisions[1].state, 'skipped');
  assert.equal(verifyMissionRecord(result.runRecord, builderSampleTrust(sample)).verified, true);
});

test('scheduled revisions remain pinned across edits, repeated ticks and a service restart', { timeout: 40000 }, async (t) => {
  const sample = await startOperatorSample({ mode: 'builder-newest', output: () => {} });
  t.after(sample.close);
  await sample.home.process.stop();
  const definition = { version: 1, name: 'Scheduled inventory', steps: [{ id: 'catalog', kind: 'catalog', input: { project: 'kiroween' } }] };
  const first = await operatorAction(sample.home.root, 'plan-save', { definition });
  const scheduled = await operatorAction(sample.home.root, 'schedule', { planId: first.id, revision: 1, interval: 60 });
  const edited = await operatorAction(sample.home.root, 'plan-save', { id: first.id, revision: 1, definition: { ...definition, name: 'Later edit' } });
  await editOperator(sample.home.root, (op, config) => {
    dueRuns(op, config, scheduled.nextAt);
    dueRuns(op, config, scheduled.nextAt);
  });
  const [original, extra] = operatorHistory(openOperator(sample.home.root));
  assert.equal(extra, undefined);
  assert.equal(original.planVersion.digest, first.digest);
  await sample.restart(sample.home);
  const done = await sample.complete(original.id);
  assert.equal(done.decisions[0].outputs.newestBackupId, 'newest');
  assert.equal(done.planVersion.digest, first.digest);
  const fresh = await sample.launch({ planId: edited.id, revision: 2 });
  assert.notEqual(fresh.id, done.id);
  const next = await sample.complete(fresh.id);
  assert.equal(next.planVersion.digest, edited.digest);
  assert.equal(verifyMissionRecord(next.runRecord, builderSampleTrust(sample)).verified, true);
});
