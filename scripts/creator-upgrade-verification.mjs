import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  before: { type: 'string' }, after: { type: 'string' }, out: { type: 'string' },
} });
if (!values.before || !values.after || !values.out) throw Error('Use --before and --after installed package roots and a new --out file.');

const load = (root, file) => import(pathToFileURL(path.resolve(root, file)).href);
const prev = await load(values.before, 'sdk/index.js');
const next = await load(values.after, 'sdk/index.js');
const { advanceOperatorRun } = await load(values.before, 'src/operator-run.js');
const { createHostRuntime } = await load(values.before, 'src/platform/store.js');
const tmp = fs.realpathSync(os.tmpdir());
const root = fs.mkdtempSync(path.join(tmp, 'superagent-creator-upgrade-'));
const release = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
const state = path.join(root, 'station');
let station;
try {
  const old = prev.openStationProfile(state, { init: 'Existing Workspace' });
  const action = (cmd, data) => prev.stationAction(state, cmd, data);
  await action('project-create', { id: 'release-work', title: 'Release work' });
  const saved = await action('project-read', { projectId: 'release-work' });
  const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
  const input = object({ count: { type: 'integer', min: 0, max: 100 } });
  const manifest = {
    id: 'existing-agent', version: '1.0.0', title: 'Existing agent', role: 'agent', runtime: 'quickjs-v1', checkpoint: 1,
    operations: { verify: { input, output: input } }, state: object({}),
    hosts: { app: null, data: [], cpu: 1, memoryMiB: 16, gpu: false, model: null },
    commands: {}, delegates: {}, limits: { turns: 2, scriptMs: 150 },
  };
  const source = 'function main({input,state}) { return {type:"finish",output:input,state}; }';
  const record = prev.signAgentPackage({ manifest, source, privateKey: old.identity.privateKey });
  const { ref, publisherPin } = prev.verifyAgentPackage(record);
  const policy = { ref, publisherPin, project: 'release-work', owners: [old.pin], operations: ['verify'],
    commands: [], delegates: [], model: null, returns: null, snapshots: false, holdAfter: 0 };
  await action('package-install', { record, publisherPin });
  await action('package-approve', policy);
  const launched = await action('launch', { kind: 'agent',
    input: { ref, project: 'release-work', operation: 'verify', input: { count: 42 }, initialState: {} } });
  old.platform = createHostRuntime();
  await advanceOperatorRun(old, 'runs', launched.id);
  const previous = prev.stationHistory(old, launched.id)[0];
  assert.ok(previous.passport);
  assert.notEqual(previous.state, 'completed');
  assert.equal(previous.agentId, launched.agentId);

  const current = next.openStationProfile(state);
  assert.equal(current.pin, old.pin);
  assert.deepEqual(current.config().platform.policies, [policy]);
  assert.deepEqual(await next.stationAction(state, 'project-read', { projectId: 'release-work' }), saved);
  station = await next.startStation(state, { creator: true, headless: true, port: 0 });
  let completed;
  for (let attempt = 0; attempt < 90; attempt++) {
    completed = next.stationHistory(current, launched.id)[0];
    if (completed.state === 'completed') break;
    if (completed.state === 'paused') throw Error(JSON.stringify(completed.error));
    await delay(90);
  }
  assert.equal(completed.state, 'completed');
  assert.deepEqual(completed.passport, previous.passport);
  const trust = { stations: [current.pin], lighthouses: [] };
  assert.deepEqual(completed.runRecord.payload.run.result.output, { count: 42 });
  const verification = next.verifyRun(completed.runRecord, trust);
  assert.equal(verification.agentId, launched.agentId);
  const installed = await next.stationAction(state, 'creator-setup');
  const evidence = { versions: [release(values.before), release(values.after)], os: os.platform(), arch: os.arch(),
    node: process.version, stationPin: current.pin, priorMissionState: previous.state, verification,
    originalApprovalPresent: true, originalProjectPresent: true, creator: installed.ref, trust, record: completed.runRecord };
  fs.writeFileSync(values.out, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ os: evidence.os, versions: evidence.versions, verified: verification.verified, mission: verification.missionId }));
} finally {
  await station?.close();
  if (path.dirname(fs.realpathSync(root)) === tmp && path.basename(root).startsWith('superagent-creator-upgrade-')) {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  }
}
