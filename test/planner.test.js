import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { compileAgentPlan, compileHierarchicalPlan, createDurableApplicationHost, exportRun, openStationProfile, previewAgentGoal,
  signAgentPackage, startStation, stationAction, stationHistory, stationIdentity, stationVisits, testAgentPackage,
  verifyAgentPackage, verifyRun } from '../sdk/index.js';
import { createLighthouseServer } from '../src/lighthouse.js';
import { readMessage } from '../src/lighthouse-wire.js';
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
  let proxy;
  t.after(async () => {
    await Promise.allSettled(nodes.map((node) => node.stop()));
    for (const node of nodes) node.host?.close();
    await Promise.all([proxy, lighthouse?.server].filter((server) => server?.listening).map((server) => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    })));
    assert.equal(path.dirname(fs.realpathSync(root)), temp);
    assert.match(path.basename(root), /^superagent-planner-/);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
  });
  function node(label, { app = true, preferred = false, afterWrite } = {}) {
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
    const openHost = () => app ? createDurableApplicationHost({ ...reference, stateDir: path.join(state, 'app'),
      dataSchema: object({ count: { type: 'integer', min: 0, max: 24 }, material: string }),
      projects: { [project]: { count: 0, material: '' } }, commands: nativeCommands }) : null;
    let running;
    let host = openHost();
    const station = { state, get host() { return host; }, calls, op, async start(port = 0) {
      host ??= openHost();
      const adapter = afterWrite ? { ...host, async execute(request) {
        const result = await host.execute(request);
        if (request.command === 'stage' && !result.cached) await afterWrite(request);
        return result;
      } } : host;
      running = await startStation(state, { port, applications: adapter ? [adapter] : [] });
      station.peer = stationIdentity(op, running.origin);
    }, async stop({ closeApplication = false } = {}) {
      const service = running;
      running = null;
      await service?.close();
      if (closeApplication) {
        host?.close();
        host = null;
      }
    }, action: (name, data) => stationAction(state, name, data) };
    nodes.push(station);
    return station;
  }
  async function light(owner, reject) {
    lighthouse = createLighthouseServer({ stateDir: path.join(root, 'lighthouse'), ownerPins: [owner] });
    lighthouse.server.listen(0, '127.0.0.1');
    await once(lighthouse.server, 'listening');
    const origin = 'http://127.0.0.1:' + lighthouse.server.address().port;
    if (!reject) return { label: 'Lighthouse', pin: lighthouse.pin, endpoint: origin };
    proxy = http.createServer(async (req, res) => {
      try {
        const request = await readMessage(req);
        if (reject(request.payload?.caller)) return req.socket.destroy();
        const upstream = await fetch(new URL(req.url, origin), { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(request), signal: AbortSignal.timeout(5000) });
        res.writeHead(upstream.status, { 'content-type': 'application/json' });
        res.end(Buffer.from(await upstream.arrayBuffer()));
      } catch {
        req.destroy();
      }
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    return { label: 'Lighthouse', pin: lighthouse.pin, endpoint: 'http://127.0.0.1:' + proxy.address().port };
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

async function protect(work, owner, active, standby, { reject, leaseSeconds = 4 } = {}) {
  await Promise.all([owner.start(), active.start(), standby.start()]);
  const lighthouse = await work.light(owner.op.pin, reject);
  for (const node of [owner, active, standby]) {
    for (const peer of [owner.peer, active.peer, standby.peer, lighthouse]) {
      if (peer.pin !== node.op.pin) await node.action('pair', { peer, verifiedPin: peer.pin });
    }
  }
  await standby.action('standby-allow', { owner: owner.op.pin });
  await owner.action('recovery', { standby: standby.op.pin, lighthouse: lighthouse.pin, leaseSeconds });
  await active.action('resource-policy', { data: [], capacity: 5 });
  return lighthouse;
}

async function waitFor(check, label, ms = 26000) {
  const deadline = performance.now() + ms;
  do {
    const value = check();
    if (value) return value;
    await delay(100);
  } while (performance.now() < deadline);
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
  const lighthouse = await protect(work, owner, active, standby);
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

test('a blocked protected visitor returns promptly and retries the same mission under a fresh Visa', { timeout: 42000 }, async (t) => {
  const work = lab(t);
  const owner = work.node('Owner', { app: false });
  const active = work.node('Active', { preferred: true });
  const standby = work.node('Standby', { app: false });
  const lighthouse = await protect(work, owner, active, standby);
  const pkg = artifact();
  await install(owner, pkg);
  await install(active, pkg);
  const owners = [owner.op.pin, active.op.pin];
  await approve(active, pkg, { owners, allow: ['preferred'] });

  const queued = await owner.action('launch', mission(pkg, true));
  const paused = await settled(owner, queued.id, 'paused');
  assert.equal(paused.error.code, 'PLAN_BLOCKED');
  assert.match(paused.error.message, /returned with its checkpoint.*current approval/);
  assert.equal(paused.agentId, queued.agentId);
  assert.equal(paused.holder, owner.op.pin);
  assert.equal(paused.platform.turn, 0);
  assert.deepEqual(active.calls, []);
  assert.equal(paused.visas.length, 1);
  assert.ok(Date.parse(paused.visas[0].payload.expiresAt) > Date.now());
  assert.equal(stationVisits(active.op)[0].state, 'returned');
  const pauses = paused.platform.routes.filter(({ payload }) => payload.event === 'planner-paused');
  assert.equal(pauses.length, 1);
  assert.equal(pauses[0].payload.detail.reason, 'scope');

  await approve(active, pkg, { owners });
  await owner.action('retry', { id: queued.id });
  const done = await settled(owner, queued.id);
  assert.equal(done.agentId, queued.agentId);
  assert.deepEqual(active.calls, ['stage', 'preferred']);
  const record = exportRun(owner.op, queued.id);
  assert.equal(record.payload.run.visas.length, 2);
  assert.deepEqual(record.payload.run.routes.filter(({ payload }) => payload.event === 'planner-paused'), pauses);
  const verified = verifyRun(record, { stations: [owner.op.pin, active.op.pin, standby.op.pin], lighthouses: [lighthouse.pin] });
  assert.equal(verified.missionId, queued.id);
  assert.equal(verified.metrics.modelCalls, 0);
});

test('a lost Lighthouse connection after a native write defers takeover and reconciles the receipt', { timeout: 45000 }, async (t) => {
  const work = lab(t);
  const owner = work.node('Owner', { app: false });
  let disconnected = false;
  let operationId;
  const active = work.node('Active', { preferred: true, afterWrite: ({ key }) => {
    operationId = key;
    disconnected = true;
  } });
  const standby = work.node('Standby', { preferred: true });
  const lighthouse = await protect(work, owner, active, standby, {
    leaseSeconds: 3, reject: (caller) => disconnected && caller === active.op.identity.publicKeyB64,
  });
  const pkg = artifact();
  for (const node of [owner, active, standby]) await install(node, pkg);
  await approve(active, pkg, { owners: [owner.op.pin, active.op.pin], holdAfter: 1 });
  await approve(standby, pkg, { owners: [owner.op.pin, standby.op.pin], allow: ['fallback'] });
  const queued = await owner.action('launch', mission(pkg, true));

  const waiting = await settled(owner, queued.id, 'waiting-authority');
  assert.equal(waiting.error.code, 'UNCERTAIN');
  assert.match(waiting.error.message, /unresolved write/);
  const blockedStandby = await settled(standby, queued.id, 'paused');
  assert.equal(blockedStandby.error.code, 'UNCERTAIN');
  assert.deepEqual(standby.calls, []);
  assert.equal(standby.host.snapshot(project).data.count, 0);
  assert.equal(active.host.snapshot(project).data.count, 1);
  const localReceipt = active.host.receipt(project, operationId);
  assert.equal(localReceipt.actor.missionId, queued.id);
  assert.equal(localReceipt.actor.agentId, queued.agentId);
  assert.equal(stationVisits(active.op)[0].stage, null);

  const port = Number(new URL(active.peer.endpoint).port);
  await active.stop({ closeApplication: true });
  disconnected = false;
  await active.start(port);
  assert.deepEqual(active.host.receipt(project, operationId), localReceipt);
  const visit = await waitFor(() => stationVisits(active.op).find(({ stage }) => stage?.missionId === queued.id), 'reconciled checkpoint');
  assert.equal(visit.stage.turn, 1);
  assert.deepEqual(active.calls, ['stage']);
  assert.equal(active.host.snapshot(project).data.count, 1);
  await active.stop();

  const done = await settled(owner, queued.id);
  assert.equal(done.agentId, queued.agentId);
  assert.deepEqual(done.platform.output, { report: 'fallback:original-staged' });
  assert.deepEqual(standby.calls, ['fallback']);
  assert.deepEqual(standby.host.receipt(project, operationId), localReceipt);
  await active.start(port);
  const fenced = await waitFor(() => stationVisits(active.op).find(({ id, state }) => id === visit.id && state === 'fenced'), 'fenced former holder');
  assert.equal(fenced.error.code, 'FENCED');
  assert.deepEqual(active.calls, ['stage']);
  const record = exportRun(owner.op, queued.id);
  assert.equal(record.payload.run.journal.filter(({ receipt }) => receipt.payload.key === operationId).length, 1);
  const verified = verifyRun(record, { stations: [owner.op.pin, active.op.pin, standby.op.pin], lighthouses: [lighthouse.pin] });
  assert.equal(verified.recoveryHops, 1);
  assert.equal(verified.metrics.modelCalls, 0);
});

test('an expired Visa reconciles the original committed native write and returns the checkpoint', { timeout: 30000 }, async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const work = lab(t);
  const owner = work.node('Owner', { app: false });
  let isolated = false;
  let operationId;
  const active = work.node('Active', { afterWrite: ({ key }) => { isolated = true; operationId = key; } });
  const standby = work.node('Standby');
  const lighthouse = await protect(work, owner, active, standby, {
    leaseSeconds: 3, reject: (caller) => isolated && caller === active.op.identity.publicKeyB64,
  });
  const pkg = artifact();
  for (const node of [owner, active, standby]) await install(node, pkg);
  await approve(active, pkg, { owners: [owner.op.pin, active.op.pin] });
  await approve(standby, pkg, { owners: [owner.op.pin, standby.op.pin], allow: ['fallback'] });
  const queued = await owner.action('launch', mission(pkg, true));
  const saved = await waitFor(() => {
    const visit = stationVisits(active.op).find(({ capability }) => capability.missionId === queued.id);
    if (!visit) return;
    const directory = path.join(active.state, 'operator', 'visits', visit.id);
    const file = path.join(directory, 'operator-native-write.json');
    return fs.existsSync(file) && { directory, proof: JSON.parse(fs.readFileSync(file, 'utf8')).payload };
  }, 'durable proof after the real application commit');
  const visa = await waitFor(() => stationHistory(owner.op, queued.id)[0]?.visas?.at(-1)?.payload, 'the original Visa');
  assert.equal(saved.proof.key, operationId);
  assert.deepEqual(active.calls, ['stage']);
  assert.equal(active.host.snapshot(project).data.count, 1);
  await owner.stop();
  t.mock.timers.setTime(Date.parse(visa.expiresAt) + 5);
  isolated = false;
  await waitFor(() => {
    const file = path.join(saved.directory, 'checkpoint.json');
    return fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).capability?.platform?.journal
      .some(({ receipt }) => receipt.payload.key === operationId);
  }, 'the committed write in the recovered checkpoint');
  await active.stop();
  t.mock.timers.setTime(Date.parse(visa.expiresAt) + 7000);
  await standby.action('retry', { slot: 'standbys', id: queued.id });
  const result = await waitFor(() => {
    const current = stationHistory(standby.op, queued.id)[0];
    return current?.state === 'completed' && current;
  }, 'completion after Visa expiry', 9000).catch((error) => {
    const summary = (node) => stationHistory(node.op, queued.id).map(({ state, error, attempts }) => ({ state, error, attempts }));
    const visits = [active, standby].map((node) => stationVisits(node.op).map(({ state, error, retirement }) => ({
      state, error, retired: Boolean(retirement),
    })));
    throw new Error(JSON.stringify({ owner: summary(owner), standby: summary(standby), visits }), { cause: error });
  });
  assert.equal(result.agentId, queued.agentId);
  assert.equal(result.id, queued.id);
  assert.deepEqual(active.calls, ['stage']);
  assert.equal(standby.host.snapshot(project).data.count, 1);
  const record = exportRun(standby.op, queued.id);
  assert.equal(record.payload.run.journal.filter(({ receipt }) => receipt.payload.key === operationId).length, 1);
  const verified = verifyRun(record, { stations: [owner.op.pin, active.op.pin, standby.op.pin], lighthouses: [lighthouse.pin] });
  assert.equal(verified.metrics.modelCalls, 0);
});

test('a shipped hierarchy carries a signed native subtask through protected takeover', { timeout: 30000 }, async (t) => {
  const work = lab(t);
  const owner = work.node('Hierarchical owner', { app: false });
  const active = work.node('Hierarchical active');
  const standby = work.node('Hierarchical standby');
  const lighthouse = await protect(work, owner, active, standby, { leaseSeconds: 3 });
  const base = definition();
  const compiled = compileHierarchicalPlan({ format: 1, operation, manifest: base.manifest, root: 'restore-check',
    tasks: {
      'restore-check': { kind: 'compound', input: lookup, output: base.manifest.operations[operation].output,
        methods: [{ steps: [
          { id: 'stage', task: 'prepare', input: { material: { input: 'material' } } },
          { id: 'verify', task: 'verify', input: { material: { step: 'stage', field: 'material' } } },
        ], output: { report: { step: 'verify', field: 'report' }, internal: { step: 'verify', field: 'internal' } } }] },
      prepare: { kind: 'leaf', input: lookup, output: lookup, plan: {
        facts: { staged: 'mission' }, slots: { material: base.slots.material },
        actions: [{ ...base.actions[0], observe: { staged: base.actions[0].observe.staged } }],
        goal: { staged: true }, output: { material: { slot: 'material' } }, costLimit: 5,
      } },
      verify: { kind: 'leaf', input: lookup, output: base.manifest.operations[operation].output,
        plan: { facts: { verified: 'mission' }, slots: { report: base.slots.report },
          actions: [{ ...base.actions[3], requires: {}, input: { material: { input: 'material' } } }],
          goal: { verified: true }, output: base.output, costLimit: 7 } },
    } });
  const record = signAgentPackage({ manifest: compiled.manifest, source: compiled.source, privateKey: publisher });
  const pkg = { record, initialState: compiled.initialState, ...verifyAgentPackage(record) };
  for (const node of [owner, active, standby]) await install(node, pkg);
  await approve(active, pkg, { owners: [owner.op.pin, active.op.pin], holdAfter: 1 });
  await approve(standby, pkg, { owners: [owner.op.pin, standby.op.pin], allow: ['fallback'] });
  const queued = await owner.action('launch', mission(pkg, true));
  await waitFor(() => stationVisits(active.op).some(({ stage }) => stage?.missionId === queued.id && stage.turn === 1),
    'the committed native subtask');
  const port = Number(new URL(active.peer.endpoint).port);
  await active.stop();
  const done = await settled(owner, queued.id);
  assert.equal(done.agentId, queued.agentId);
  assert.deepEqual(active.calls, ['stage']);
  assert.deepEqual(standby.calls, ['fallback']);
  assert.deepEqual(done.platform.output, { report: 'fallback:original-staged' });
  const finding = verifyRun(exportRun(owner.op, queued.id), { stations: [owner.op.pin, active.op.pin, standby.op.pin],
    lighthouses: [lighthouse.pin] });
  assert.equal(finding.metrics.modelCalls, 0);
  assert.equal(finding.recoveryHops, 1);
  await active.start(port);
  await waitFor(() => stationVisits(active.op).some(({ state }) => state === 'fenced'), 'former hierarchy holder fenced');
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
