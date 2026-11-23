import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { exportRun, openStationProfile, signAgentPackage, startStation, stationAction,
  stationHistory, stationIdentity, verifyAgentPackage, verifyRun } from '../sdk/index.js';
import { previewWorkspaceBatch } from '../src/workspace/batch.js';
import { advanceWorkspaceBatches, listWorkspaceBatches } from '../src/workspace/batch-execution.js';
import { openSlot, readSlot, saveSlot } from '../src/operator-store.js';

const port = (service) => Number(new URL(service.origin).port);
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const word = { type: 'string', maxLength: 32 };

async function until(action, accepts, label) {
  const deadline = performance.now() + 14000;
  let value;
  while (performance.now() < deadline) {
    value = await action();
    if (accepts(value)) return value;
    await wait(90);
  }
  assert.fail(label + ': ' + JSON.stringify(value));
}

async function fixture(t) {
  const base = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(base, 'superagent-batch-')));
  const nodes = {};
  for (const id of ['home', 'archive', 'reviewer']) {
    const folder = path.join(root, id);
    const profile = openStationProfile(folder, { init: id });
    nodes[id] = { folder, profile, action: (name, data) => stationAction(folder, name, data) };
  }
  t.after(async () => {
    await Promise.all(Object.values(nodes).map(({ service }) => service?.close()));
    assert.equal(path.dirname(root), base);
    assert.match(path.basename(root), /^superagent-batch-/);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  async function start(id) {
    const node = nodes[id];
    node.service = await startStation(node.folder, { port: node.port ?? 0, headless: id !== 'home' });
    node.port = port(node.service);
    node.identity = stationIdentity(node.profile, node.service.origin);
  }
  await Promise.all(Object.keys(nodes).map(start));
  const { home, archive, reviewer } = nodes;
  for (const peer of [archive, reviewer]) {
    await home.action('pair', { peer: peer.identity, verifiedPin: peer.profile.pin });
    await peer.action('pair', { peer: home.identity, verifiedPin: home.profile.pin });
    await peer.action('resource-policy', { data: [], capacity: 1 });
  }
  const record = signAgentPackage({
    privateKey: generateKeyPairSync('ed25519').privateKey,
    manifest: {
      id: 'reference.batch-check', version: '1.0.0', title: 'Batch check', role: 'agent', runtime: 'quickjs-v1',
      checkpoint: 1, operations: { inspect: { input: object({ name: word }), output: object({ name: word }) } },
      state: object({}), hosts: { app: null, data: [], cpu: 1, memoryMiB: 16, gpu: false, model: null },
      commands: {}, delegates: {}, limits: { turns: 4, scriptMs: 150 },
    },
    source: 'function main({input,state}) { return {type:"finish",state,output:{name:input.name}}; }',
  });
  const { publisherPin, ref } = verifyAgentPackage(record);
  await home.action('package-install', { record, publisherPin });
  const allow = (node, project) => node.action('package-approve', { ref, publisherPin, project, owners: [home.profile.pin],
    operations: ['inspect'], commands: [], delegates: [], model: null, returns: ['name'], snapshots: false, holdAfter: 0 });
  await allow(archive, 'archive');
  await allow(reviewer, 'review');
  function request(project, name) {
    return { kind: 'agent', input: { ref, operation: 'inspect', project, input: { name }, initialState: {} } };
  }
  const input = { name: 'Check two Stations', jobs: [
    { id: 'first', estimatedMs: 500, request: request('archive', 'archive finding') },
    { id: 'second', after: ['first'], estimatedMs: 500, request: request('review', 'review finding') },
  ] };
  return { home, archive, reviewer, input, start, allow, preview: () => previewWorkspaceBatch(home.service.op, input) };
}

test('an approved batch resumes its exact jobs after a restart and verifies each Station finding', { timeout: 36000 }, async (t) => {
  const { home, archive, reviewer, input, start, allow, preview } = await fixture(t);
  const { payload } = await preview();
  const { approval, comparison } = payload;
  assert.deepEqual(comparison.selected.assignments.map(({ job, station }) => [job, station]),
    [['first', archive.profile.pin], ['second', reviewer.profile.pin]]);
  assert.equal(approval.payload.type, 'workspace-batch-approval');

  await archive.service.close();
  const launched = await home.action('batch-launch', { ...input, approval });
  const ids = launched.jobs.map(({ missionId }) => missionId);
  const read = () => home.action('batch-status', { id: launched.id });
  const paused = await until(read, ({ jobs }) => jobs[0].state === 'waiting-station', 'Unavailable scheduled host held the batch');
  assert.equal(paused.jobs[0].state, 'waiting-station');
  assert.equal(paused.jobs[1].state, 'waiting');
  assert.equal(stationHistory(home.profile, ids[1]).length, 0);

  await home.service.close();
  await allow(home, 'archive');
  await Promise.all([start('archive'), start('home')]);
  const reused = await home.action('batch-launch', { ...input, approval });
  assert.equal(reused.id, launched.id);
  assert.deepEqual(reused.jobs.map(({ missionId }) => missionId), ids);
  const done = await until(read, ({ state }) => state === 'completed', 'Recovered dispatch completed');
  assert.deepEqual(done.jobs.map(({ state }) => state), ['completed', 'completed']);
  assert.deepEqual(done.jobs.map(({ missionId }) => missionId), ids);
  for (const [index, node] of [archive, reviewer].entries()) {
    const report = stationHistory(home.profile, ids[index])[0];
    assert.equal(report.platform.routes.find(({ payload }) => payload.event === 'move').payload.detail.target, node.profile.pin);
    assert.equal(report.platform.routes.some(({ payload }) => payload.event === 'stay'), false);
    const result = verifyRun(exportRun(home.profile, ids[index]),
      { stations: [home.profile.pin, node.profile.pin], lighthouses: [] });
    assert.equal(result.missionId, ids[index]);
    assert.equal(result.outcome, 'completed');
    assert.match(done.jobs[index].receipt, /^[a-f0-9]{64}$/);
  }
  assert.equal(stationHistory(home.profile).length, 2);
  assert.equal((await home.action('batch-list'))[0].id, done.id);
});

test('launch rejects changed or stale approvals and a cancelled queued batch never creates a run', { timeout: 15000 }, async (t) => {
  const { home, input, preview, start } = await fixture(t);
  const { payload: { approval } } = await preview();
  const changed = structuredClone(input);
  changed.jobs[0].request.input.input.name = 'different';
  await assert.rejects(home.action('batch-launch', { ...changed, approval }), { code: 'BATCH_APPROVAL' });
  const altered = structuredClone(approval);
  altered.payload.assignments[0].station = home.profile.pin;
  await assert.rejects(home.action('batch-launch', { ...input, approval: altered }), { code: 'BATCH_APPROVAL' });
  const expired = home.profile.identity.sign({ ...approval.payload, expiresAt: '2000-01-01T00:00:00.000Z' });
  await assert.rejects(home.action('batch-launch', { ...input, approval: expired }), { code: 'BATCH_APPROVAL' });
  await assert.rejects(home.action('batch-launch', { ...input, approval: null }), { code: 'BATCH_APPROVAL' });

  await home.service.close();
  const launched = await home.action('batch-launch', { ...input, approval });
  const cancelled = await home.action('batch-cancel', { id: launched.id });
  assert.equal(cancelled.state, 'cancelled');
  await start('home');
  await wait(425);
  assert.equal(stationHistory(home.profile).length, 0);
  assert.equal((await home.action('batch-status', { id: launched.id })).state, 'cancelled');
  const replay = await home.action('batch-launch', { ...input, approval });
  assert.deepEqual(replay.jobs.map(({ missionId }) => missionId), launched.jobs.map(({ missionId }) => missionId));
});

test('a changed signed status invalidates a cached batch finding', { timeout: 20000 }, async (t) => {
  const { home, reviewer, input, preview } = await fixture(t);
  const { approval } = (await preview()).payload;
  await reviewer.service.close();
  const launched = await home.action('batch-launch', { ...input, approval });
  const op = home.service.op;
  const read = () => listWorkspaceBatches(op).find(({ id }) => id === launched.id);
  await until(read, ({ jobs }) => jobs[0].state === 'completed', 'First checked finding completed');
  await home.service.close();
  assert.equal(read().jobs[0].state, 'completed');
  const station = openSlot(op, 'runs', launched.jobs[0].missionId, op.config().folder);
  const status = readSlot(station, 'status');
  status.runRecord.payload.run.result.output.name = 'changed';
  saveSlot(station, 'status', status);
  assert.equal(read().jobs[0].state, 'failed');
  assert.equal(read().jobs[0].code, 'RUN_EVIDENCE');
});

test('revoked pairing delays dispatch and cancellation settles a waiting child without launching its dependent', { timeout: 18000 }, async (t) => {
  const { home, archive, input, preview, start } = await fixture(t);
  const { payload: { approval } } = await preview();
  await home.action('unpair', { pin: archive.profile.pin });
  const batch = await home.action('batch-launch', { ...input, approval });
  const read = () => home.action('batch-status', { id: batch.id });
  assert.equal(batch.state, 'paused');
  assert.equal(batch.jobs[0].code, 'STATION_UNPAIRED');
  assert.equal(stationHistory(home.profile).length, 0);
  await archive.service.close();
  await home.action('pair', { peer: archive.identity, verifiedPin: archive.profile.pin });
  const paused = await until(read, ({ jobs }) => jobs[0].state === 'waiting-station', 'Scheduled child is queued and waiting');
  await home.service.close();
  const requested = await home.action('batch-cancel', { id: batch.id });
  assert.equal(requested.state, 'cancelling');
  await start('home');
  const cancelled = await until(read, ({ state }) => state === 'cancelled', 'Interrupted batch cancellation settled');
  assert.deepEqual(cancelled.jobs.map(({ state }) => state), ['cancelled', 'cancelled']);
  assert.deepEqual(stationHistory(home.profile).map(({ id, agentId, state }) => [id, agentId, state]),
    [[paused.jobs[0].missionId, paused.jobs[0].agentId, 'cancelled']]);
});

test('a queued protected child rechecks the approved recovery policy before minting a Passport', { timeout: 18000 }, async (t) => {
  const { home, reviewer, input, start, preview } = await fixture(t);
  const lighthouse = { label: 'Fixture Lighthouse', pin: 'e'.repeat(64), endpoint: 'http://127.0.0.1:1/' };
  await home.action('pair', { peer: lighthouse, verifiedPin: lighthouse.pin });
  const recovery = { standby: reviewer.profile.pin, lighthouse: lighthouse.pin, leaseSeconds: 10 };
  await home.action('recovery', recovery);
  input.jobs = input.jobs.slice(0, 1);
  input.jobs[0].request.protected = true;
  const { payload: { approval } } = await preview();
  await home.service.close();
  const batch = await home.action('batch-launch', { ...input, approval });
  await advanceWorkspaceBatches(home.profile);
  assert.equal(stationHistory(home.profile, batch.jobs[0].missionId)[0].state, 'queued');
  await home.action('recovery', { ...recovery, leaseSeconds: 11 });
  await start('home');
  const blocked = await until(() => home.action('batch-status', { id: batch.id }), ({ state }) => state === 'paused',
    'Changed recovery policy was refused before enrollment');
  assert.equal(blocked.jobs[0].code, 'RECOVERY_CHANGED');
  const [queued] = stationHistory(home.profile, batch.jobs[0].missionId);
  assert.equal(queued.passport, undefined);
});

test('a damaged batch child cannot stop an unrelated batch or disable the console', { timeout: 22000 }, async (t) => {
  const { home, input, start, preview } = await fixture(t);
  const [first, second] = input.jobs;
  input.jobs = [first];
  const damagedRequest = { ...input };
  const { payload: { approval: damagedApproval } } = await preview();
  input.jobs = [{ ...second, after: [] }];
  const { payload: { approval: healthyApproval } } = await preview();
  await home.service.close();
  const damaged = await home.action('batch-launch', { ...damagedRequest, approval: damagedApproval });
  const healthy = await home.action('batch-launch', { ...input, approval: healthyApproval });
  const damagedFolder = path.join(home.profile.storage, 'runs', damaged.jobs[0].missionId);
  fs.mkdirSync(damagedFolder, { recursive: true });
  fs.writeFileSync(path.join(damagedFolder, 'run.json'), '{}');

  await start('home');
  const completed = await until(() => home.action('batch-status', { id: healthy.id }),
    ({ state }) => state === 'completed', 'Healthy batch settled independently');
  assert.equal(completed.jobs[0].state, 'completed');
  const paused = await home.action('batch-status', { id: damaged.id });
  assert.equal(paused.jobs[0].code, 'BATCH_RECORD');
  const link = new URL(fs.readFileSync(home.profile.identity.file('operator-link.txt'), 'utf8'));
  const reply = await fetch(new URL('/api/state', link), { headers: { authorization: 'Bearer ' + link.hash.slice(1) } });
  assert.equal(reply.status, 200);
  const state = await reply.json();
  assert.equal(state.runs.find(({ id }) => id === damaged.jobs[0].missionId).damaged, true);
  assert.equal(state.batches.find(({ id }) => id === healthy.id).state, 'completed');
});
