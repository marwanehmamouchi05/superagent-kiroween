import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { reconcileInventoryFindings } from './lib/environment-team-evidence.mjs';

const required = ['out', 'package', 'guest-package', 'guest-node', 'ssh-key', 'known-hosts', 'ssh-port'];
const { values } = parseArgs({ options: {
  ...Object.fromEntries([...required, 'agents'].map((key) => [key, { type: 'string' }])),
  outage: { type: 'boolean' },
} });
const count = Number(values.agents ?? 200);
const sshPort = Number(values['ssh-port']);
assert.ok(required.every((key) => values[key]) && Number.isInteger(sshPort) && sshPort > 0 && sshPort <= 65535 &&
  Number.isInteger(count) && count >= 4 && count <= 200 &&
  [values['guest-node'], values['guest-package']].every((file) => file.startsWith('/') && !/[\r\n\0]/.test(file)),
  'Supply both installed package directories, the pinned local Ubuntu SSH connection, 4 to 200 agents, and a new output directory.');

const installed = (file) => import(pathToFileURL(path.resolve(values.package, file)).href);
const { defaultBudget, exportRun, openStationProfile, signAgentPackage, startStation, stationAction,
  stationHistory, stationIdentity, verifyAgentPackage, verifyRun } = await installed('sdk/index.js');
const { recordDigest } = await installed('src/custody.js');
const { keyFingerprint } = await installed('src/bridge-crypto.js');
const { stationKey } = await installed('src/run-record.js');
const packageInfo = JSON.parse(fs.readFileSync(path.join(values.package, 'package.json'), 'utf8'));
const slots = 2;
const exec = promisify(execFile);
const sshCommand = process.platform === 'win32' ? 'ssh.exe' : 'ssh';
const scpCommand = process.platform === 'win32' ? 'scp.exe' : 'scp';
const target = 'ubuntu@127.0.0.1';
const sshOptions = ['-i', path.resolve(values['ssh-key']), '-o', 'StrictHostKeyChecking=yes', '-o',
  'UserKnownHostsFile=' + path.resolve(values['known-hosts']), '-o', 'BatchMode=yes', '-o',
  'IdentitiesOnly=yes', '-o', 'ConnectTimeout=6'];
const quote = (value) => "'" + String(value).replaceAll("'", "'\\''") + "'";
const sh = (...args) => args.map(quote).join(' ');
const ssh = async (command) => (await exec(sshCommand, [...sshOptions, '-p', sshPort, target, command],
  { timeout: 25000, windowsHide: true })).stdout.trim();
const guestNode = values['guest-node'];
const guestPackage = values['guest-package'];
const guestCli = guestPackage + '/src/operator-cli.js';
const guestDir = '/home/ubuntu/creator-release-verification/inventory-' + randomUUID();
const guestState = guestDir + '/station';
const pidFile = guestDir + '/station.pid';
const guest = async (...args) => JSON.parse(await ssh(sh(guestNode, guestCli, ...args, '--state-dir', guestState)));
const evidenceDir = path.resolve(values.out);
fs.mkdirSync(evidenceDir, { mode: 0o700 });
const save = (name, value) => {
  const file = path.join(evidenceDir, name + '.json');
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return file;
};
async function send(name, value) {
  const destination = guestDir + '/' + name + '.json';
  await exec(scpCommand, [...sshOptions, '-P', sshPort, save(name, value), target + ':' + destination],
    { timeout: 15000, windowsHide: true });
  return destination;
}

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitFor(read, label, timeoutMs, intervalMs = 220) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const result = await read();
    if (result) return result;
    await delay(intervalMs);
  }
  throw Error('Timed out waiting for ' + label);
}

async function responding(origin) {
  try {
    return (await fetch(origin, { signal: AbortSignal.timeout(900) })).status === 404;
  } catch {
    return false;
  }
}

let service;
let tunnel;
let tunnelError;
let guestRunning = false;
let latest;
const localOriginPort = await availablePort();
const ubuntuOrigin = 'http://127.0.0.1:' + localOriginPort + '/';
const guestPort = Number(await ssh(sh(guestNode, '-e',
  "const s=require('node:net').createServer(); s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")));
assert.ok(Number.isInteger(guestPort) && guestPort > 0 && guestPort <= 65535);

async function startGuest() {
  if (tunnelError) throw tunnelError;
  await ssh('nohup ' + sh(guestNode, guestCli, 'serve', '--headless', '--port', guestPort, '--state-dir', guestState) +
    ' >> ' + quote(guestDir + '/station.log') + ' 2>&1 < /dev/null & echo $! > ' + quote(pidFile));
  guestRunning = true;
  await waitFor(() => responding(ubuntuOrigin), 'the Ubuntu Station', 18000);
}

async function stopGuest() {
  if (!guestRunning) return;
  await ssh('read -r pid < ' + quote(pidFile) + '; case "$pid" in ""|*[!0-9]*) exit 4;; esac; ' +
    'case "$(ps -p "$pid" -o args=)" in *' + quote(guestState) + '*) kill -TERM "$pid";; esac');
  await waitFor(async () => !(await responding(ubuntuOrigin)), 'the Ubuntu Station to stop', 12000);
  guestRunning = false;
}

const homeRoot = path.join(evidenceDir, 'owner');
const home = openStationProfile(homeRoot, { init: 'Windows Inventory' });
const action = (name, data) => stationAction(homeRoot, name, data);
const integer = { type: 'integer', min: 0, max: 10_000_000 };
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const packageRecord = signAgentPackage({ privateKey: home.identity.privateKey, manifest: {
  id: 'operator.distributed-inventory', version: '1.0.0', title: 'Distributed inventory reconciliation',
  role: 'agent', runtime: 'quickjs-v1', checkpoint: 1,
  operations: { verify: {
    input: object({ shard: integer, sizes: { type: 'array', items: integer, maxItems: 12 } }),
    output: object({ shard: integer, files: integer, bytes: integer }),
  } },
  state: object({}), hosts: { app: null, data: [], cpu: 1, memoryMiB: 16, gpu: false, model: null },
  commands: {}, delegates: {}, limits: { turns: 4, scriptMs: 150 },
}, source: `function main({ input, state }) {
  return { type: 'finish', state, output: { shard: input.shard, files: input.sizes.length,
    bytes: input.sizes.reduce((sum, size) => sum + size, 0) } };
}` });
const { publisherPin, ref } = verifyAgentPackage(packageRecord);
const returns = ['shard', 'files', 'bytes'];
const policy = (project) => ({ ref, publisherPin, project, owners: [home.pin], operations: ['verify'],
  commands: [], delegates: [], model: null, returns, snapshots: false, holdAfter: 0 });
const capacity = { capacity: slots, data: [] };

function checkReceipt(job, expected, trust, approvedRequest) {
  const record = exportRun(home, job.missionId);
  const verified = verifyRun(record, trust);
  const run = record.payload.run;
  const [turn] = run.journal;
  const runnerKey = turn?.receipt.payload.station;
  const runnerPin = keyFingerprint(stationKey(runnerKey, trust.stations));
  assert.equal(run.journal.length, 1);
  assert.equal(turn.receipt.payload.kind, 'finish');
  assert.equal(runnerPin, job.station);
  assert.equal(job.station, expected.station);
  assert.equal(run.passport.payload.issuerPublicKey, home.identity.publicKeyB64);
  assert.equal(run.request.digest, recordDigest(approvedRequest));
  assert.equal(verified.agentId, job.agentId);
  assert.equal(verified.missionId, job.missionId);
  assert.equal(verified.outcome, 'completed');
  assert.equal(recordDigest(record), job.receipt);
  if (expected.station === home.pin) {
    assert.ok(turn.localGrant);
    assert.equal(run.custody.length, 0);
  } else {
    const permit = turn.receipt.payload.permit;
    const visa = run.visas.find((signed) => recordDigest(signed) === permit);
    assert.equal(visa?.payload.receiverPublicKey, runnerKey);
    assert.deepEqual([...visa.payload.capability.input.returns].sort(), [...returns].sort());
    assert.deepEqual(run.custody.map(({ payload }) => [payload.type, payload.to, payload.permit]), [
      ['custody', runnerKey, permit], ['custody', home.identity.publicKeyB64, permit],
    ]);
    assert.equal(run.findings.length, 1);
    assert.equal(run.findings[0].payload.station, runnerKey);
  }
  return { record, observed: { jobId: job.id, missionId: job.missionId, agentId: job.agentId,
    station: runnerPin, project: run.request.project, output: run.result.output, metrics: verified.metrics } };
}

try {
  const guestRuntime = JSON.parse(await ssh(sh(guestNode, '-e',
    "const fs=require('node:fs'); console.log(JSON.stringify({ node:process.version, os:fs.readFileSync('/etc/os-release','utf8').match(/^PRETTY_NAME=(.*)$/m)[1].replaceAll('\"',''), release:JSON.parse(fs.readFileSync(process.argv[1],'utf8')).version }))",
    guestPackage + '/package.json')));
  assert.equal(guestRuntime.release, packageInfo.version, 'Install the same release on both Stations.');
  const cpu = process.cpuUsage();
  await action('package-install', { record: packageRecord, publisherPin });
  await action('package-approve', policy('inventory-windows'));
  await action('resource-policy', capacity);
  service = await startStation(homeRoot, { headless: true, port: 0 });
  const homePeer = stationIdentity(home, service.origin);
  const homePort = Number(new URL(service.origin).port);
  tunnel = spawn(sshCommand, [...sshOptions, '-p', sshPort, '-o', 'ExitOnForwardFailure=yes',
    '-NT', '-L', '127.0.0.1:' + localOriginPort + ':127.0.0.1:' + guestPort,
    '-R', '127.0.0.1:' + homePort + ':127.0.0.1:' + homePort, target], { windowsHide: true, stdio: 'ignore' });
  tunnel.on('error', (error) => { tunnelError = error; });
  await ssh('mkdir -m 700 ' + quote(guestDir));
  await guest('init', '--name', 'Ubuntu Inventory', '--endpoint', ubuntuOrigin);
  const ubuntuPeer = await guest('identity');
  assert.notEqual(homePeer.pin, ubuntuPeer.pin);
  await action('pair', { peer: ubuntuPeer, verifiedPin: ubuntuPeer.pin });
  await guest('pair', '--file', await send('owner-peer', homePeer), '--pin', homePeer.pin);
  await guest('package-install', '--file', await send('inventory-package', packageRecord), '--pin', publisherPin);
  await guest('package-approve', '--file', await send('ubuntu-policy', policy('inventory-ubuntu')));
  await guest('resource-policy', '--file', await send('ubuntu-capacity', capacity));
  await startGuest();
  const trust = { stations: [homePeer.pin, ubuntuPeer.pin], lighthouses: [] };
  save('trust', trust);
  const expected = Array.from({ length: count }, (_, shard) => ({
    jobId: 'shard-' + String(shard).padStart(3, '0'), station: shard % 2 ? ubuntuPeer.pin : homePeer.pin,
    project: shard % 2 ? 'inventory-ubuntu' : 'inventory-windows', shard,
    sizes: [64 + shard, 512 + 2 * shard, 1024 + 3 * shard],
  }));
  const requests = new Map(expected.map(({ jobId, project, shard, sizes }) => [jobId, {
    ref, project, operation: 'verify', input: { shard, sizes }, initialState: {}, budget: { ...defaultBudget, seconds: 420 },
  }]));
  const work = { name: 'Two-Station inventory', jobs: expected.map(({ jobId }) => ({
    id: jobId, estimatedMs: 1500, request: { kind: 'agent', input: requests.get(jobId) },
  })) };
  const started = performance.now();
  const preview = await action('batch-preview', work);
  const planningMs = Math.round(performance.now() - started);
  assert.ok(home.identity.verifies(preview));
  assert.deepEqual(preview.payload.comparison.selected.unscheduled, []);
  const { approval, jobs: planned } = preview.payload;
  assert.ok(home.identity.verifies(approval));
  const byJob = new Map(expected.map((entry) => [entry.jobId, entry]));
  for (const job of planned) {
    assert.deepEqual(job.offers.map(({ station }) => station), [byJob.get(job.id).station]);
  }
  for (const assignment of approval.payload.assignments) {
    assert.equal(assignment.station, byJob.get(assignment.job).station);
  }
  save('preview', preview);
  if (values.outage) await stopGuest();
  const accepted = await action('batch-launch', { ...work, approval });
  const initial = new Map(accepted.jobs.map(({ id, missionId }) => [id, missionId]));
  assert.equal(initial.size, count);
  const observedAgents = new Map();
  const peakActive = new Map();
  let peakRss = process.memoryUsage().rss;
  let nextUpdate = performance.now();
  const snapshot = async () => {
    latest = await action('batch-status', { id: accepted.id });
    assert.equal(latest.id, accepted.id);
    const active = new Map();
    for (const { id, station, missionId, agentId, state } of latest.jobs) {
      assert.equal(missionId, initial.get(id));
      if (!agentId) continue;
      if (observedAgents.has(id)) assert.equal(agentId, observedAgents.get(id));
      observedAgents.set(id, agentId);
      if (['completed', 'failed', 'blocked', 'cancelled'].includes(state)) continue;
      active.set(station, (active.get(station) ?? 0) + 1);
    }
    for (const [station, amount] of active) {
      assert.ok(amount <= slots, 'The observed concurrency exceeded the approved Station capacity.');
      peakActive.set(station, Math.max(peakActive.get(station) ?? 0, amount));
    }
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
    assert.ok(!['failed', 'cancelled', 'paused'].includes(latest.state),
      JSON.stringify(latest.jobs.filter(({ state }) => ['failed', 'paused', 'blocked', 'cancelled'].includes(state)).slice(0, 5)));
    if (performance.now() >= nextUpdate) {
      console.log(JSON.stringify({ batchId: latest.id, completed: latest.jobs.filter(({ state }) => state === 'completed').length, count }));
      nextUpdate = performance.now() + 20000;
    }
    return latest;
  };
  let outage = null;
  if (values.outage) {
    const waiting = await waitFor(async () => {
      const view = await snapshot();
      const local = view.jobs.filter(({ station }) => station === homePeer.pin);
      const remote = view.jobs.filter(({ station }) => station === ubuntuPeer.pin);
      assert.ok(remote.every(({ state }) => state !== 'completed'), 'Ubuntu completed work while its Station was stopped.');
      return local.every(({ state }) => state === 'completed') && remote.some(({ state }) => state === 'waiting-station') && view;
    }, 'Windows jobs to finish while Ubuntu is unavailable', 60000, 520);
    save('outage-status', waiting);
    outage = { batchId: waiting.id, completedOnWindows: waiting.jobs.filter(({ state }) => state === 'completed').length,
      waitingForUbuntu: waiting.jobs.filter(({ state }) => state === 'waiting-station').length,
      station: ubuntuPeer.pin };
    await startGuest();
    assert.deepEqual(await guest('identity'), ubuntuPeer);
  }
  const finished = await waitFor(async () => {
    const view = await snapshot();
    return view.state === 'completed' && view;
  }, 'all approved inventory work to finish', 16 * 60 * 1000, 900);
  const elapsedMs = Math.round(performance.now() - started);
  const verifying = performance.now();
  const receipts = [];
  const observations = [];
  const queueMilliseconds = [];
  for (const job of finished.jobs) {
    const { record, observed } = checkReceipt(job, byJob.get(job.id), trust, requests.get(job.id));
    const run = stationHistory(home, job.missionId).find(({ slot }) => slot === 'runs');
    const queued = Date.parse(run.createdAt) - Date.parse(accepted.createdAt);
    assert.ok(Number.isFinite(queued) && queued >= 0);
    queueMilliseconds.push({ job: job.id, ms: queued });
    receipts.push({ job: job.id, missionId: job.missionId, agentId: job.agentId, record });
    observations.push(observed);
  }
  const result = reconcileInventoryFindings(expected, observations);
  assert.equal(result.total.jobs, count);
  assert.equal(result.total.modelCalls, 0);
  assert.equal(result.total.paidInputTokens + result.total.paidOutputTokens, 0);
  const evidence = { type: 'distributed-inventory-evidence', version: 1, id: finished.id, agents: count,
    topology: { slots, owner: { ...homePeer, os: process.platform, node: process.version, release: packageInfo.version },
      peer: { ...ubuntuPeer, ...guestRuntime }, connection: 'loopback SSH forwards' },
    approval, result, expected, outage, peakActive: Object.fromEntries(peakActive),
    ownerProcessCpuMicros: process.cpuUsage(cpu), ownerProcessPeakRssBytes: peakRss,
    planningMs, elapsedMs, verifyingMs: Math.round(performance.now() - verifying), queueMilliseconds, receipts };
  save('evidence', home.identity.sign(evidence));
  console.log(JSON.stringify({ batchId: evidence.id, result, elapsedMs, planningMs, outage }));
} catch (error) {
  save('failure', { message: error.message, code: error.code, lastStatus: latest });
  throw error;
} finally {
  try { await stopGuest(); }
  finally {
    tunnel?.kill();
    await service?.close();
  }
}
