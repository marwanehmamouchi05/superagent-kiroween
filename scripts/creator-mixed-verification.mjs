import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';
import { exportRun, openStationProfile, signAgentPackage, startStation, stationAction, stationHistory, stationIdentity,
  verifyAgentPackage, verifyRun } from '../sdk/index.js';
import { recordDigest } from '../src/custody.js';
import { createLighthouseServer } from '../src/lighthouse.js';

const required = ['out', 'ssh-key', 'known-hosts', 'ssh-port', 'guest-node', 'guest-package'];
const { values } = parseArgs({ options: { ...Object.fromEntries(required.map((key) => [key, { type: 'string' }])),
  team: { type: 'boolean' } } });
if (required.some((key) => !values[key]) || !/^\d{1,5}$/.test(values['ssh-port']) ||
    [values['guest-node'], values['guest-package']].some((value) => !value.startsWith('/') || /[\r\n\0]/.test(value))) {
  throw Error('Supply the authorized loopback Ubuntu SSH connection, installed guest runtime, absolute Node path and a new output directory.');
}

const exec = promisify(execFile);
const sshTarget = 'ubuntu@127.0.0.1';
const command = process.platform === 'win32' ? 'ssh.exe' : 'ssh';
const copy = process.platform === 'win32' ? 'scp.exe' : 'scp';
const sshPort = values['ssh-port'];
const base = ['-i', path.resolve(values['ssh-key']), '-o', 'StrictHostKeyChecking=yes', '-o',
  'UserKnownHostsFile=' + path.resolve(values['known-hosts']), '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'ConnectTimeout=6'];
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const sh = (...args) => args.map((arg) => quote(String(arg))).join(' ');
const remote = '/home/ubuntu/creator-release-verification/mixed-' + randomUUID();
const guestState = remote + '/active';
const guestNode = values['guest-node'];
const guestCli = values['guest-package'] + '/src/operator-cli.js';
const localState = path.resolve(values.out);
fs.mkdirSync(localState, { mode: 0o700 });
const remotePort = 23129;
const exposedPort = 32296;
const advertised = 'http://127.0.0.1:' + exposedPort + '/';
const ssh = async (cmd) => (await exec(command, [...base, '-p', sshPort, sshTarget, cmd],
  { timeout: 22000, windowsHide: true })).stdout;
const guest = async (...args) => JSON.parse(await ssh(sh(guestNode, guestCli, ...args, '--state-dir', guestState)));
async function send(name, value) {
  const local = path.join(localState, name + '.json');
  fs.writeFileSync(local, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  const target = remote + '/' + name + '.json';
  await exec(copy, [...base, '-P', sshPort, local, sshTarget + ':' + target], { timeout: 15000, windowsHide: true });
  return target;
}

async function waitFor(read, label, ms = 44000) {
  const start = performance.now();
  while (performance.now() - start < ms) {
    const value = await read();
    if (value) return value;
    await delay(220);
  }
  throw Error('Timed out at ' + label);
}

let tunnel;
let guestStarted = false;
let light;
const services = [];
async function local(label, creator) {
  const root = path.join(localState, label.toLowerCase());
  const op = openStationProfile(root, { init: label });
  const service = await startStation(root, { port: 0, headless: true, creator });
  services.push(service);
  return { op, peer: stationIdentity(op, service.origin), service, action: (name, data) => stationAction(root, name, data) };
}

async function stopGuest() {
  if (!guestStarted) return;
  await ssh('if test -f ' + quote(remote + '/creator.pid') + '; then read -r pid < ' + quote(remote + '/creator.pid') +
    '; case "$pid" in *[!0-9]*|"") exit 4;; esac; kill -TERM "$pid" 2>/dev/null || true; fi');
  guestStarted = false;
  await waitFor(async () => {
    try { await fetch(advertised, { signal: AbortSignal.timeout(900) }); return false; }
    catch { return true; }
  }, 'the Ubuntu workbench listener to stop', 10000);
}
async function startGuest() {
  await ssh('nohup ' + sh(guestNode, guestCli, 'serve', '--headless', '--creator', '--port', remotePort, '--state-dir', guestState) +
    ' >> ' + quote(remote + '/creator.log') + ' 2>&1 < /dev/null & echo $! > ' + quote(remote + '/creator.pid'));
  guestStarted = true;
  await waitFor(async () => {
    try { return (await fetch(advertised, { signal: AbortSignal.timeout(900) })).status === 404; }
    catch { return false; }
  }, 'the Ubuntu workbench listener');
}

async function launchReviewTeam(home, active, preview, cases) {
  const integer = { type: 'integer', min: 0, max: 16 };
  const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
  const record = signAgentPackage({ privateKey: home.op.identity.privateKey, manifest: {
    id: 'reference.build-checklist', version: '1.0.0', title: 'Build verification checklist', role: 'agent', runtime: 'quickjs-v1',
    checkpoint: 1, operations: { review: { input: object({ expected: { type: 'array', items: integer, maxItems: 16 } }),
      output: object({ positive: integer, negative: integer }) } },
    state: object({}), hosts: { app: null, data: [], cpu: 1, memoryMiB: 16, gpu: false, model: null },
    commands: {}, delegates: {}, limits: { turns: 2, scriptMs: 120 },
  }, source: `function main({ input, state }) {
    const positive = input.expected.filter(count => count > 0).length;
    return { type: 'finish', state, output: { positive, negative: input.expected.length - positive } };
  }` });
  const { ref, publisherPin } = verifyAgentPackage(record);
  await home.action('package-install', { record, publisherPin });
  await home.action('package-approve', { ref, publisherPin, project: 'creator', owners: [home.peer.pin],
    operations: ['review'], commands: [], delegates: [], model: null, returns: ['positive', 'negative'], snapshots: false, holdAfter: 0 });
  const input = { name: 'Build and review the recovery library specialist', jobs: [
    { id: 'build', estimatedMs: 2000, creatorPreview: preview, request: { kind: 'agent', protected: true,
      input: { ref: preview.payload.ref, project: 'creator', operation: 'build', input: { spec: preview.payload.spec },
        initialState: { phase: 0 }, budget: { turns: 4 } } } },
    { id: 'review', estimatedMs: 500, after: ['build'], request: { kind: 'agent', input: { ref, project: 'creator',
      operation: 'review', input: { expected: cases.map(({ expected }) => expected.ids.length) }, initialState: {} } } },
  ] };
  const mismatched = structuredClone(input);
  mismatched.jobs[0].request.input.budget.turns = 5;
  await assert.rejects(home.action('batch-preview', mismatched), { code: 'BATCH_APPROVAL' });
  const modified = structuredClone(input);
  modified.jobs[0].creatorPreview.payload.spec += ' ';
  await assert.rejects(home.action('batch-preview', modified), { code: 'CREATOR_PREVIEW' });
  const decision = await home.action('batch-preview', input);
  assert.deepEqual(decision.payload.comparison.selected.assignments.map(({ job, station }) => [job, station]),
    [['build', active.pin], ['review', home.peer.pin]]);
  return home.action('batch-launch', { ...input, approval: decision.payload.approval });
}

const start = performance.now();
try {
  const topology = {
    owner: process.platform + ' ' + process.version,
    standby: process.platform + ' ' + process.version,
    active: (await ssh('uname -srm && grep ^PRETTY_NAME= /etc/os-release && ' + sh(guestNode, '--version'))).trim(),
    transport: 'Pinned local SSH forwards to an authorized Ubuntu VirtualBox guest',
  };
  const home = await local('Owner', false);
  const standby = await local('Standby', true);
  light = createLighthouseServer({ stateDir: path.join(localState, 'lighthouse'), ownerPins: [home.peer.pin] });
  light.server.listen(0, '127.0.0.1');
  await once(light.server, 'listening');
  const lightPort = light.server.address().port;
  const lighthouse = { label: 'Lighthouse', pin: light.pin, endpoint: 'http://127.0.0.1:' + lightPort + '/' };
  const reverse = [home.service.origin, standby.service.origin, lighthouse.endpoint]
    .flatMap((origin) => { const port = new URL(origin).port; return ['-R', '127.0.0.1:' + port + ':127.0.0.1:' + port]; });
  tunnel = spawn(command, [...base, '-p', sshPort, '-o', 'ExitOnForwardFailure=yes', '-NT',
    '-L', '127.0.0.1:' + exposedPort + ':127.0.0.1:' + remotePort, ...reverse, sshTarget], { windowsHide: true, stdio: 'ignore' });
  tunnel.on('error', (error) => console.error(error.message));
  await ssh('mkdir ' + quote(remote));
  await guest('init', '--name', 'Ubuntu Creator', '--endpoint', advertised);
  await startGuest();
  const active = await guest('identity');
  const peers = [home.peer, standby.peer, active, lighthouse];
  for (const node of [home, standby]) for (const peer of peers) {
    if (node.peer.pin !== peer.pin) await node.action('pair', { peer, verifiedPin: peer.pin });
  }
  for (const [index, peer] of peers.entries()) if (peer.pin !== active.pin) {
    await guest('pair', '--file', await send('peer-' + index, peer), '--pin', peer.pin);
  }
  await standby.action('standby-allow', { owner: home.peer.pin });
  await home.action('recovery', { standby: standby.peer.pin, lighthouse: lighthouse.pin, leaseSeconds: 9 });
  const creator = await home.action('creator-setup');
  const policy = (pin, holdAfter) => ({ ref: creator.ref, publisherPin: creator.publisherPin, project: 'creator',
    owners: [home.peer.pin, pin], operations: ['build'], commands: ['build'], delegates: [], model: null,
    snapshots: true, returns: null, holdAfter });
  await standby.action('package-install', { record: creator.record, publisherPin: creator.publisherPin });
  await standby.action('package-approve', policy(standby.peer.pin, 0));
  await guest('package-install', '--file', await send('creator-package', creator.record), '--pin', creator.publisherPin);
  await guest('package-approve', '--file', await send('active-policy', policy(active.pin, 1)));
  await guest('resource-policy', '--file', await send('active-capacity', { capacity: 5, data: [] }));

  const request = {
    goal: 'Find the best one match for verified recovery instructions.',
    id: 'portable-search', protected: true,
    cases: [
      { input: { query: 'recovery archive', documents: [{ id: 'wrong', text: 'team calendar' }, { id: 'source', text: 'recovery archive checklist' }] }, expected: { ids: ['source'] } },
      { input: { query: 'license', documents: [{ id: 'source', text: 'recovery archive checklist' }] }, expected: { ids: [] } },
    ],
  };
  const preview = await home.action('creator-preview', request);
  assert.equal(preview.state, 'review', JSON.stringify(preview));
  const batch = values.team ? await launchReviewTeam(home, active, preview.preview, request.cases) : null;
  const launched = batch ? { id: batch.jobs[0].missionId } : await home.action('creator-launch', { preview: preview.preview });
  const stage = await waitFor(async () => {
    const view = stationHistory(home.op, launched.id)[0];
    if (view?.error && view.state === 'paused') throw Error(JSON.stringify(view.error));
    return (await guest('visits')).find(({ stage }) => stage?.missionId === launched.id && stage.turn === 1);
  }, 'the committed Ubuntu Creator build');
  const agentId = stage.stage.agentId;
  if (launched.agentId) assert.equal(agentId, launched.agentId);
  if (batch) {
    const before = await home.action('batch-status', { id: batch.id });
    assert.equal(before.jobs[1].state, 'waiting');
    assert.equal(stationHistory(home.op, before.jobs[1].missionId).length, 0);
  }
  await stopGuest();
  const takeover = await waitFor(() => {
    const view = stationHistory(standby.op, launched.id)[0];
    if (view?.error && view.state === 'paused') throw Error(JSON.stringify(view.error));
    return view?.recovered && view;
  }, 'the Windows standby acquisition');
  assert.equal(takeover.agentId, agentId);
  await startGuest();
  const fenced = await waitFor(async () => (await guest('visits')).find(({ id, state }) => id === stage.id && state === 'fenced'),
    'the returning Ubuntu holder to be fenced');
  await waitFor(() => {
    const view = stationHistory(home.op, launched.id)[0];
    if (view?.state === 'paused') throw Error(JSON.stringify(view.error));
    return view?.state === 'completed' && view;
  }, 'the owner to receive the completed build');
  const trust = { stations: peers.slice(0, 3).map(({ pin }) => pin), lighthouses: [lighthouse.pin] };
  const record = exportRun(home.op, launched.id);
  const verified = verifyRun(record, trust);
  assert.equal(verified.recoveryHops, 1);
  assert.equal(verified.agentId, agentId);
  assert.equal(verified.turns, 2);
  assert.equal(verified.metrics.modelCalls, 0);
  const checkpoint = standby.service.op.platform.hosts.get('superagent-creator@1.0.0').snapshot('creator');
  assert.equal(checkpoint.revision, 1);
  const review = await home.action('creator-review', { id: launched.id });
  await home.action('creator-install', { id: launched.id, artifact: review.artifact });
  let team;
  if (batch) {
    const done = await waitFor(async () => {
      const value = await home.action('batch-status', { id: batch.id });
      if (['failed', 'paused', 'cancelled'].includes(value.state)) throw Error(JSON.stringify(value));
      return value.state === 'completed' && value;
    }, 'the dependent review to settle');
    assert.deepEqual(done.jobs.map(({ missionId }) => missionId), batch.jobs.map(({ missionId }) => missionId));
    const [builder, reviewer] = done.jobs;
    assert.equal(builder.agentId, agentId);
    assert.equal(builder.receipt, recordDigest(record));
    const reviewRecord = exportRun(home.op, reviewer.missionId);
    const reviewResult = verifyRun(reviewRecord, trust);
    assert.equal(reviewer.receipt, recordDigest(reviewRecord));
    assert.notEqual(reviewResult.agentId, agentId);
    assert.equal(reviewResult.metrics.modelCalls, 0);
    assert.deepEqual(reviewRecord.payload.run.result.output, { positive: 1, negative: 1 });
    team = { batch: done, review: reviewResult, reviewRecord, dependentHeldUntilVerified: true };
  }
  const evidence = { topology, verified, stage, fenced, review: { profile: review.profile, ref: review.ref }, checkpointRevision: checkpoint.revision,
    elapsedMs: Math.round(performance.now() - start), ...(team ? { team } : {}) };
  for (const [name, value] of Object.entries({ evidence, record, trust })) {
    fs.writeFileSync(path.join(localState, name + '.json'), JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  }
  console.log(JSON.stringify({ verified, checkpointRevision: checkpoint.revision, evidence: path.join(localState, 'evidence.json'),
    ...(team ? { batch: team.batch.id, reviews: team.batch.jobs.length } : {}) }, null, 2));
} finally {
  await stopGuest().catch((error) => console.error('Guest stop: ' + error.message));
  tunnel?.kill();
  await Promise.allSettled(services.map((service) => service.close()).concat(light
    ? [new Promise((resolve) => light.server.close(resolve))] : []));
}
