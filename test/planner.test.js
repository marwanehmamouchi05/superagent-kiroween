import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { compileAgentPlan, createDurableApplicationHost, exportRun, openStationProfile, previewAgentGoal,
  signAgentPackage, startStation, stationAction, stationHistory, stationIdentity, stationVisits, testAgentPackage,
  verifyAgentPackage, verifyRun } from '../sdk/index.js';
import { createLighthouseServer } from '../src/lighthouse.js';
import { defaultBudget } from '../src/platform/contracts.js';

const cli = fileURLToPath(new URL('../src/operator-cli.js', import.meta.url));
const exec = promisify(execFile);
const publisher = generateKeyPairSync('ed25519').privateKey;
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const string = { type: 'string', maxLength: 80 };
const boolean = { type: 'boolean' };
const lookup = object({ material: string });
const checks = object({ verified: boolean, report: string });
const stage = { mode: 'write', input: lookup, output: object({ staged: boolean, local: boolean, material: string }) };
const inspect = { mode: 'read', input: lookup, output: checks };
const commands = { stage, preferred: inspect, shortcut: inspect, fallback: inspect };
const reference = { id: 'planner-fixture', version: '1.0.0' };
const operation = 'inspect';
const project = 'artifact';

function definition() {
  const observe = (field) => ({ field, equals: true, expected: true });
  const check = (name, cost, local) => ({ id: name, type: 'command', name, cost,
    requires: { staged: true, ...(local ? { local: true } : {}) }, input: { material: { slot: 'material' } },
    observe: { verified: observe('verified'), ...(local ? { local: observe('verified') } : {}) }, save: { report: 'report' } });
  return {
    manifest: { id: 'test.planner', version: '1.0.0', title: 'Artifact planner', checkpoint: 1,
      operations: { [operation]: { input: lookup, output: object({ report: string, internal: string }) } },
      hosts: { app: reference, data: [], cpu: 1, memoryMiB: 16, gpu: false, model: null },
      commands, delegates: {}, limits: { turns: 8, scriptMs: 200 } },
    operation, facts: { staged: 'mission', local: 'host', verified: 'mission' },
    slots: { material: { scope: 'mission', schema: string }, report: { scope: 'mission', schema: string } },
    actions: [{ id: 'stage', type: 'command', name: 'stage', cost: 1, requires: {}, input: { material: { input: 'material' } },
      observe: { staged: observe('staged'), local: observe('local') }, save: { material: 'material' } },
    check('preferred', 1, true), check('shortcut', 2, true), check('fallback', 4, false)],
    goal: { verified: true }, output: { report: { slot: 'report' }, internal: { value: 'station-only' } }, costLimit: 10,
  };
}

function artifact(plan = definition()) {
  const { initialState, ...compiled } = compileAgentPlan(plan);
  const record = signAgentPackage({ ...compiled, privateKey: publisher });
  return { initialState, record, ...verifyAgentPackage(record) };
}

function mission(pkg, protection = false, budget = defaultBudget) {
  return { kind: 'agent', protected: protection, input: { ref: pkg.ref, project, operation,
    input: { material: 'original' }, initialState: pkg.initialState, budget } };
}

function lab(t) {
  const temp = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(temp, 'superagent-planner-')));
  const nodes = [];
  let lighthouse;
  t.after(async () => {
    await Promise.allSettled(nodes.map((node) => node.stop()));
    for (const node of nodes) node.host?.close();
    if (lighthouse?.server.listening) {
      lighthouse.server.closeAllConnections();
      await new Promise((resolve) => lighthouse.server.close(resolve));
    }
    assert.equal(path.dirname(fs.realpathSync(root)), temp);
    assert.match(path.basename(root), /^superagent-planner-/);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
  });
  function node(label, { app = true, preferred = false } = {}) {
    const state = path.join(root, label);
    const op = openStationProfile(state, { init: label });
    const calls = [];
    const nativeCommands = { stage: { ...stage, apply: ({ data, input }) => {
      calls.push('stage');
      const material = input.material + '-staged';
      return { data: { count: data.count + 1, material }, output: { staged: true, local: true, material }, event: 'Staged' };
    } } };
    for (const name of ['preferred', 'shortcut', 'fallback']) {
      nativeCommands[name] = { ...inspect, apply: ({ data, input }) => {
        calls.push(name);
        const verified = (name !== 'preferred' || preferred) && data.material === input.material && data.count === 1;
        return { data, output: { verified, report: name + ':' + input.material }, event: 'Checked material' };
      } };
    }
    const host = app ? createDurableApplicationHost({ ...reference, stateDir: path.join(state, 'app'),
      dataSchema: object({ count: { type: 'integer', min: 0, max: 24 }, material: string }),
      projects: { [project]: { count: 0, material: '' } }, commands: nativeCommands }) : null;
    let running;
    const station = { state, host, calls, op, async start(port = 0) {
      running = await startStation(state, { port, applications: host ? [host] : [] });
      station.peer = stationIdentity(op, running.origin);
    }, async stop() {
      const service = running;
      running = null;
      await service?.close();
    }, action: (name, data) => stationAction(state, name, data) };
    nodes.push(station);
    return station;
  }
  async function light(owner) {
    lighthouse = createLighthouseServer({ stateDir: path.join(root, 'lighthouse'), ownerPins: [owner] });
    lighthouse.server.listen(0, '127.0.0.1');
    await once(lighthouse.server, 'listening');
    return { label: 'Lighthouse', pin: lighthouse.pin, endpoint: 'http://127.0.0.1:' + lighthouse.server.address().port };
  }
  const write = (name, value) => {
    const file = path.join(root, name);
    fs.writeFileSync(file, JSON.stringify(value));
    return file;
  };
  return { node, light, write, file: (name) => path.join(root, name) };
}

async function install(node, pkg) {
  await node.action('package-install', { record: pkg.record, publisherPin: pkg.publisherPin });
}

async function approve(node, pkg, { owners = [node.op.pin], allow = Object.keys(commands), delegates = [], holdAfter = 0 } = {}) {
  await node.action('package-approve', { ref: pkg.ref, publisherPin: pkg.publisherPin, project, owners, operations: [operation],
    commands: allow, delegates, model: null, returns: ['report'], snapshots: true, holdAfter });
}

async function waitFor(check, label, ms = 26000) {
  const deadline = Date.now() + ms;
  do {
    const value = check();
    if (value) return value;
    await delay(100);
  } while (Date.now() < deadline);
  assert.fail('Timed out waiting for ' + label);
}

function settled(node, id, expected = 'completed') {
  return waitFor(() => {
    const [run] = stationHistory(node.op, id);
    if (run?.state === 'paused' && expected !== 'paused') assert.fail(JSON.stringify(run.error));
    return run?.state === expected && run;
  }, expected + ' mission');
}

test('the signed compiler rejects invalid types and replans from the measured result', async () => {
  const wrongSlot = definition();
  wrongSlot.slots.material.schema = boolean;
  assert.throws(() => compileAgentPlan(wrongSlot), { code: 'PLAN_DEFINITION' });
  const wrongEffect = definition();
  wrongEffect.actions[0].observe.local.equals = 'true';
  assert.throws(() => compileAgentPlan(wrongEffect), { code: 'SCHEMA' });
  const wrongCommand = definition();
  wrongCommand.actions[0].name = 'undeclared';
  assert.throws(() => compileAgentPlan(wrongCommand), { code: 'PLAN_DEFINITION' });
  const unreachable = definition();
  unreachable.goal.verified = false;
  assert.throws(() => compileAgentPlan(unreachable), { code: 'PLAN_DEFINITION' });
  const pkg = artifact();
  const context = { project, operation, input: { material: 'original' } };
  const first = await testAgentPackage(pkg.record, { ...context, state: {} });
  assert.equal(first.action.name, 'stage');
  assert.deepEqual(first.action.state.facts, {});
  const second = await testAgentPackage(pkg.record, { ...context, state: first.action.state, turn: 1,
    last: { type: 'command', name: 'stage', output: { staged: true, local: true, material: 'actual' } } });
  assert.equal(second.action.name, 'preferred');
  assert.deepEqual(second.action.input, { material: 'actual' });
  const third = await testAgentPackage(pkg.record, { ...context, state: second.action.state, turn: 2,
    last: { type: 'command', name: 'preferred', output: { verified: false, report: 'mismatch' } } });
  assert.equal(third.action.name, 'fallback');
  assert.equal(third.action.state.facts.verified, false);
  assert.deepEqual(third.action.state.written, ['stage']);
});

test('the Windows or Ubuntu CLI ships a model-free adaptive package and executes a saved procedure', { timeout: 35000 }, async (t) => {
  const work = lab(t);
  const station = work.node('Local');
  const invoke = async (...args) => JSON.parse((await exec(process.execPath, [cli, '--state-dir', station.state, ...args], { windowsHide: true })).stdout);
  const key = work.file('publisher.pem');
  const out = work.file('agent.json');
  await invoke('package-key', '--out', key);
  const result = await invoke('package-plan', '--file', work.write('planner.json', definition()), '--key', key, '--out', out);
  const pkg = { ...result, record: JSON.parse(fs.readFileSync(out, 'utf8')) };
  await invoke('package-install', '--file', out, '--pin', pkg.publisherPin);
  await approve(station, pkg);
  const saved = await station.action('procedure-save', { id: 'inspect-record', title: 'Inspect artifact', request: mission(pkg) });
  assert.equal((await invoke('goal-preview', '--file', work.write('goal.json', { text: 'Inspect artifact' }))).candidate.revision, 1);
  assert.equal(stationHistory(station.op).length, 0);
  await assert.rejects(station.action('launch', { ...mission(pkg), input: { ...mission(pkg).input, initialState: { facts: { verified: true } } } }),
    { code: 'PLAN_DEFINITION' });
  await station.start();
  const done = await invoke('launch', '--procedure', saved.id, '--revision', '1', '--wait', '--seconds', '20');
  assert.equal(done.state, 'completed');
  assert.deepEqual(done.platform.output, { report: 'fallback:original-staged' });
  assert.deepEqual(station.calls, ['stage', 'preferred', 'fallback']);
  const exportFile = work.file('run.json');
  await invoke('export-run', '--id', done.id, '--out', exportFile);
  const verified = await invoke('verify-record', '--file', exportFile, '--trust', work.write('trust.json', { stations: [station.op.pin], lighthouses: [] }));
  assert.equal(verified.missionId, done.id);
  assert.equal(verified.metrics.modelCalls, 0);
  assert.equal(verified.metrics.inputTokens + verified.metrics.outputTokens, 0);
});

test('an unavailable worker changes the plan before a work order is sent', { timeout: 12000 }, async (t) => {
  const work = lab(t);
  const station = work.node('Local', { preferred: true });
  const plan = definition();
  plan.manifest.delegates.worker = { ref: { id: 'test.worker', version: '1.0.0', digest: 'a'.repeat(64) },
    operation, input: lookup, output: checks };
  plan.actions.unshift({ ...plan.actions[1], type: 'delegate', name: 'worker', id: 'worker' });
  const pkg = artifact(plan);
  await install(station, pkg);
  await approve(station, pkg, { delegates: ['worker'] });
  await station.start();
  const queued = await station.action('launch', mission(pkg));
  const done = await settled(station, queued.id);
  assert.deepEqual(done.platform.output, { report: 'preferred:original-staged' });
  assert.deepEqual(station.calls, ['stage', 'preferred']);
  const record = exportRun(station.op, queued.id);
  const route = record.payload.run.routes.find(({ payload }) => payload.event === 'delegate-unavailable');
  assert.equal(route.payload.detail.alias, 'worker');
  assert.equal(verifyRun(record, { stations: [station.op.pin], lighthouses: [] }).delegations, 0);
});

test('takeover replans under a narrower approval and restores a committed native write exactly once', { timeout: 45000 }, async (t) => {
  const work = lab(t);
  const owner = work.node('Owner', { app: false });
  const active = work.node('Active', { preferred: true });
  const standby = work.node('Standby', { preferred: true });
  await Promise.all([owner.start(), active.start(), standby.start()]);
  const lighthouse = await work.light(owner.op.pin);
  for (const node of [owner, active, standby]) {
    for (const peer of [owner.peer, active.peer, standby.peer, lighthouse]) {
      if (peer.pin !== node.op.pin) await node.action('pair', { peer, verifiedPin: peer.pin });
    }
  }
  await standby.action('standby-allow', { owner: owner.op.pin });
  await owner.action('recovery', { standby: standby.op.pin, lighthouse: lighthouse.pin, leaseSeconds: 4 });
  await active.action('resource-policy', { data: [], capacity: 5 });
  const pkg = artifact();
  for (const node of [owner, standby]) await install(node, pkg);
  await approve(active, pkg, { owners: [owner.op.pin, active.op.pin], holdAfter: 1 });
  await approve(standby, pkg, { owners: [owner.op.pin, standby.op.pin], allow: ['shortcut', 'fallback'] });
  const run = await owner.action('launch', mission(pkg, true));
  const checkpoint = await waitFor(() => {
    const [runState] = stationHistory(owner.op, run.id);
    if (runState?.state === 'paused') assert.fail(JSON.stringify(runState.error));
    const visit = stationVisits(active.op).find(({ stage }) => stage?.missionId === run.id);
    if (visit?.error) assert.fail(JSON.stringify(visit.error));
    return visit;
  }, 'committed write on the active visitor');
  assert.equal(checkpoint.stage.turn, 1);
  assert.equal(checkpoint.stage.agentId, run.agentId);
  assert.deepEqual(active.calls, ['stage']);
  const port = Number(new URL(active.peer.endpoint).port);
  await active.stop();
  await settled(owner, run.id);
  await active.start(port);
  const fenced = await waitFor(() => stationVisits(active.op).find(({ id, state }) => id === checkpoint.id && state === 'fenced'), 'former holder fencing');
  assert.equal(fenced.error.code, 'FENCED');
  assert.deepEqual(active.calls, ['stage']);
  assert.deepEqual(standby.calls, ['fallback']);
  assert.equal(standby.host.snapshot(project).data.count, 1);
  const record = exportRun(owner.op, run.id);
  const verified = verifyRun(record, { stations: [owner.op.pin, active.op.pin, standby.op.pin], lighthouses: [lighthouse.pin] });
  assert.equal(verified.agentId, run.agentId);
  assert.equal(verified.missionId, run.id);
  assert.equal(verified.recoveryHops, 1);
  assert.equal(verified.metrics.modelCalls, 0);
  assert.deepEqual(record.payload.run.journal.map(({ receipt }) => receipt.payload.name), ['stage', 'fallback', operation]);
  assert.deepEqual(record.payload.run.result.output, { report: 'fallback:original-staged' });
});

test('goal interpretation can only propose a specific saved revision', async (t) => {
  const work = lab(t);
  const station = work.node('Preview', { app: false });
  const pkg = artifact();
  await install(station, pkg);
  const saved = await station.action('procedure-save', { id: 'inspect-record', title: 'Inspect artifact', request: mission(pkg) });
  const candidates = [{ id: saved.id, revision: saved.revision }];
  const propose = (text, model) => previewAgentGoal(station.state, { text, candidates }, { model, budget: { inputTokens: 400, outputTokens: 20 } });
  let calls = 0;
  const model = { countTokens: async (prompt) => {
    assert.match(prompt, /inspect-record/);
    assert.doesNotMatch(prompt, /original|inputDigest|private/);
    return 100;
  }, invoke: async () => {
    calls++;
    return { output: '{"choice":1}', inputTokens: 100, outputTokens: 5, paidInputTokens: 100, paidOutputTokens: 5 };
  } };
  assert.equal((await propose(saved.id, model)).method, 'exact');
  assert.equal(calls, 0);
  const proposal = await propose('Check this material', model);
  assert.equal(proposal.method, 'model');
  assert.equal(proposal.confirmationRequired, true);
  assert.deepEqual(proposal.preview.request.input.ref, pkg.ref);
  assert.equal((await propose('A different goal', { ...model, invoke: async () => {
    const reply = await model.invoke();
    return { ...reply, output: '{"choice":2}' };
  } })).reason, 'invalid-choice');
  assert.equal((await propose('Check this material', { ...model, countTokens: async () => 401 })).reason, 'input-budget');
  assert.equal((await propose('Check this material', { ...model, countTokens: async () => { throw new Error('offline'); } })).reason, 'model-unavailable');
  assert.equal(calls, 2);
  assert.equal(stationHistory(station.op).length, 0);
});

test('a planner pauses with an actionable error before taking an out-of-scope action', { timeout: 12000 }, async (t) => {
  const work = lab(t);
  const station = work.node('Limited');
  const pkg = artifact();
  await install(station, pkg);
  await approve(station, pkg, { allow: ['preferred'] });
  await station.start();
  const queued = await station.action('launch', mission(pkg));
  const paused = await settled(station, queued.id, 'paused');
  assert.equal(paused.error.code, 'PLAN_BLOCKED');
  assert.match(paused.error.message, /current approval/);
  assert.deepEqual(station.calls, []);
});
