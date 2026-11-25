#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const script = fileURLToPath(import.meta.url);
const options = Object.fromEntries(['runtime', 'remote-runtime', 'remote-node', 'remote-dir', 'out-dir', 'ssh-config',
  'ssh-host', 'ssh-known-hosts', 'mode', 'label'].map((name) => [name, { type: 'string' }]));
const { values } = parseArgs({ options });
const runtime = path.resolve(values.runtime ?? path.dirname(path.dirname(script)));
const load = (file) => import(pathToFileURL(path.join(runtime, file)).href);
const { openStationProfile, stationAction, startStation, stationIdentity, stationHistory, stationVisits, verifyRun } = await load('sdk/index.js');
const { createLighthouseServer } = await load('src/lighthouse.js');
const { builderSamplePlan, waitFor } = await load('scripts/operator-demo.mjs');
const { CATALOG, RESTORE, SEARCH } = await load('src/capability-records.js');
const plan = builderSamplePlan();
const { project, probe } = plan.steps[0].input;
const cli = path.join(runtime, 'src/operator-cli.js');
const roles = ['home', 'catalog', 'replica', 'standby'];
const remoteDir = values['remote-dir'];
const write = (dir, name, value) => fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
const read = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name + '.json'), 'utf8'));
const stationDir = (root, role) => path.join(root, role);
const title = (role) => role[0].toUpperCase() + role.slice(1);
const approval = (dir, data) => stationAction(dir, 'approve', data);
const pairs = async (dir, identity, peers) => {
  for (const peer of peers) {
    if (peer.pin !== identity.pin) await stationAction(dir, 'pair', { peer, verifiedPin: peer.pin });
  }
};

function makeBackup(dir, id) {
  const file = path.join(dir, id + '.sqlite');
  const db = new DatabaseSync(file);
  try {
    db.exec('CREATE TABLE restore_probe (id TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE sample_backup (id TEXT)');
    db.prepare('INSERT INTO restore_probe VALUES (?, ?)').run(probe.id, probe.value);
    db.prepare('INSERT INTO sample_backup VALUES (?)').run(id);
  } finally {
    db.close();
  }
  const bytes = fs.readFileSync(file);
  return { bytes, checksum: createHash('sha256').update(bytes).digest('hex') };
}

async function serveRemote() {
  const stations = {};
  const services = [];
  for (const role of roles) {
    const dir = stationDir(remoteDir, role);
    const profile = openStationProfile(dir, { init: title(role) });
    const service = await startStation(dir, { port: 0, headless: true });
    services.push(service);
    stations[role] = stationIdentity(profile, service.origin);
  }
  const light = createLighthouseServer({ stateDir: stationDir(remoteDir, 'lighthouse'), ownerPins: [stations.home.pin] });
  light.server.listen(0, '127.0.0.1');
  await once(light.server, 'listening');
  stations.lighthouse = { label: 'Lighthouse', pin: light.pin, endpoint: 'http://127.0.0.1:' + light.server.address().port };
  process.once('SIGTERM', async () => {
    await Promise.allSettled(services.map((service) => service.close()));
    light.server.close();
  });
  const release = fs.readFileSync('/etc/os-release', 'utf8').match(/^PRETTY_NAME="?([^"\r\n]+)"?$/m)?.[1];
  write(remoteDir, 'ready', { stations, release, node: process.version, cpuCount: os.availableParallelism(), pid: process.pid });
}

async function configureRemote({ archive, checksum, olderBytes }) {
  const { stations } = read(remoteDir, 'ready');
  const { home, standby, lighthouse, catalog, replica } = stations;
  for (const role of roles) await pairs(stationDir(remoteDir, role), stations[role], [...Object.values(stations), archive]);
  await stationAction(stationDir(remoteDir, 'standby'), 'standby-allow', { owner: home.pin });
  await stationAction(stationDir(remoteDir, 'home'), 'recovery', { standby: standby.pin, lighthouse: lighthouse.pin, leaseSeconds: 4 });
  const owners = [home.pin, standby.pin];
  const catalogData = path.join(remoteDir, 'catalog-data');
  const replicaData = path.join(remoteDir, 'replica-data');
  const staging = path.join(replicaData, 'staging');
  const library = path.join(remoteDir, 'library-data');
  for (const folder of [catalogData, staging, library]) fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const bytes = Buffer.from(olderBytes, 'base64');
  assert.equal(createHash('sha256').update(bytes).digest('hex'), checksum.older);
  fs.writeFileSync(path.join(replicaData, 'older.sqlite'), bytes, { mode: 0o600 });
  fs.writeFileSync(path.join(library, 'older-recovery.txt'), 'Recovery instructions for the older backup. Review the integrity result.\n');
  await approval(stationDir(remoteDir, 'catalog'), { id: CATALOG, project, folder: catalogData, owners, backups: [
    { backupId: 'newest', checksum: checksum.newest, createdAt: '2026-11-20T00:00:00Z', copies: [archive.pin] },
    { backupId: 'older', checksum: checksum.older, createdAt: '2026-11-19T00:00:00Z', copies: [archive.pin, replica.pin] },
  ] });
  await approval(stationDir(remoteDir, 'replica'), { id: RESTORE, project, folder: replicaData, staging, probe,
    owners, catalogs: [catalog.pin], archives: [{ backupId: 'older', file: 'older.sqlite' }], report: 'checks' });
  await approval(stationDir(remoteDir, 'replica'), { id: SEARCH, folder: library, owners });
  return { configured: true };
}

async function remoteWork(mode) {
  assert.match(remoteDir, /^\/tmp\/superagent-round2\.[A-Za-z0-9]{8}\/cross-[a-z0-9-]+$/);
  if (mode === 'serve') return serveRemote();
  const input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  if (mode === 'boot') {
    fs.mkdirSync(remoteDir, { mode: 0o700 });
    const log = fs.openSync(path.join(remoteDir, 'services.log'), 'wx', 0o600);
    const child = spawn(process.execPath, [script, '--mode', 'serve', '--remote-dir', remoteDir], {
      detached: true, stdio: ['ignore', log, log],
    });
    child.unref();
    fs.closeSync(log);
    return waitFor(() => fs.existsSync(path.join(remoteDir, 'ready.json')) && read(remoteDir, 'ready'), 'private Ubuntu Stations');
  }
  if (mode === 'configure') return configureRemote(input);
  if (mode === 'launch') {
    const home = stationDir(remoteDir, 'home');
    const revision = await stationAction(home, 'plan-save', { definition: plan });
    return stationAction(home, 'launch', { planId: revision.id, revision: revision.revision, protected: true });
  }
  if (mode === 'result') {
    const home = openStationProfile(stationDir(remoteDir, 'home'));
    const run = await waitFor(() => {
      const candidate = stationHistory(home, input.id)[0];
      if (candidate?.state === 'paused') throw Error(candidate.error.message);
      return candidate?.state === 'completed' && candidate;
    }, 'the protected mission to finish on Ubuntu', 55);
    const stage = path.join(remoteDir, 'replica-data', 'staging');
    const dirs = fs.readdirSync(stage);
    assert.equal(dirs.length, 1);
    const db = new DatabaseSync(path.join(stage, dirs[0], 'backup.sqlite'), { readOnly: true });
    try {
      return { run, probes: { integrity: db.prepare('PRAGMA integrity_check').get().integrity_check,
        value: db.prepare('SELECT value FROM restore_probe WHERE id = ?').get(probe.id).value,
        backup: db.prepare('SELECT id FROM sample_backup').get().id, duplicateStages: dirs.length - 1 } };
    } finally { db.close(); }
  }
  if (mode === 'stop') {
    const { pid } = read(remoteDir, 'ready');
    const command = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\0');
    assert.ok(command.includes(script) && command.includes(remoteDir) && command.includes('serve'), 'Expected the owned trial process');
    process.kill(pid, 'SIGTERM');
    return { signal: 'SIGTERM' };
  }
  throw Error('Unknown rehearsal command.');
}

function client(program, args) {
  const child = spawn(program, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = [];
  let errors = '';
  const input = createInterface({ input: child.stdout, crlfDelay: Infinity });
  input.on('line', (line) => lines.push(line));
  child.stderr.on('data', (data) => { errors = (errors + data.toString()).slice(-4096); });
  let exited = false;
  const closed = once(child, 'close').then(([code, signal]) => { exited = true; return { code, signal, lines, errors }; });
  return {
    end: (data) => child.stdin.end(data),
    closed,
    ready(match, name) { return waitFor(() => {
      if (exited) throw Error(name + ' exited. ' + errors);
      return lines.find(match);
    }, name); },
    async stop(force = false) {
      if (!exited && force) child.kill('SIGKILL');
      else if (!exited) child.stdin.end();
      await Promise.race([closed, delay(3500, undefined, { ref: false })]);
      if (!exited) child.kill('SIGKILL');
      return closed;
    },
  };
}

async function rehearse() {
  for (const name of ['remote-runtime', 'remote-node', 'remote-dir', 'out-dir', 'ssh-config', 'ssh-host', 'ssh-known-hosts', 'label']) {
    assert.ok(values[name], 'Supply --' + name);
  }
  const quote = (value) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
  const ssh = ['-T', '-F', values['ssh-config'], '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o',
    'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile=' + values['ssh-known-hosts']];
  const host = values['ssh-host'];
  const call = async (mode, data = {}) => {
    const command = [values['remote-node'], values['remote-runtime'] + '/scripts/' + path.basename(script),
      '--mode', mode, '--remote-dir', remoteDir].map(quote).join(' ');
    const proc = client('ssh', [...ssh, host, command]);
    const timeout = setTimeout(() => { void proc.stop(true); }, 90000);
    proc.end(JSON.stringify(data));
    try {
      const result = await proc.closed;
      if (result.code !== 0) throw Error(mode + ' over SSH failed. ' + result.errors);
      return JSON.parse(result.lines.at(-1));
    } finally { clearTimeout(timeout); }
  };

  const output = path.resolve(values['out-dir']);
  fs.mkdirSync(output, { mode: 0o700 });
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'superagent-round2-cross-')));
  const archiveDir = stationDir(root, 'archive');
  const profile = openStationProfile(archiveDir, { init: 'Windows Archive' });
  const folder = path.join(root, 'archive-data');
  const staging = path.join(folder, 'staging');
  fs.mkdirSync(staging, { recursive: true });
  let archive;
  let tunnel;
  let started;
  const report = { target: values.label, windows: { os: os.version(), node: process.version }, trace: [] };
  const mark = (name, detail = {}) => report.trace.push({ event: name, at: new Date().toISOString(), ...detail });
  const startArchive = async (port = 0) => {
    archive = client(process.execPath, [cli, 'serve', '--state-dir', archiveDir, '--port', String(port), '--headless']);
    const bridge = await archive.ready((line) => line.startsWith('Bridge '), 'Windows Archive Bridge');
    return stationIdentity(profile, bridge.slice(7));
  };
  const forward = (peer) => {
    const port = Number(new URL(peer.endpoint).port);
    return '127.0.0.1:' + port + ':127.0.0.1:' + port;
  };
  const connect = async (identity, peers) => {
    tunnel = client('ssh', [...ssh, '-o', 'ExitOnForwardFailure=yes', '-R', forward(identity),
      ...peers.flatMap((peer) => ['-L', forward(peer)]), host, "printf '%s\\n' 'Bridge tunnel ready'; read -r stop || true"]);
    await tunnel.ready((line) => line === 'Bridge tunnel ready', 'the private SSH tunnel');
  };
  try {
    const remote = await call('boot');
    started = true;
    const stations = Object.values(remote.stations);
    const { catalog, home, standby, lighthouse } = remote.stations;
    const identity = await startArchive();
    report.ubuntu = { release: remote.release, node: remote.node, cpus: remote.cpuCount, roles: Object.keys(remote.stations) };
    report.topology = { windows: identity, ubuntu: remote.stations, tunnel: 'Encrypted OpenSSH with pinned host key. Only loopback Bridge and Lighthouse ports forwarded.' };
    await connect(identity, stations);
    mark('private tunnel connected');
    const newest = makeBackup(root, 'newest');
    const older = makeBackup(root, 'older');
    fs.writeFileSync(path.join(folder, 'newest.sqlite'), 'Damaged synthetic sample.\n');
    fs.writeFileSync(path.join(folder, 'older.sqlite'), older.bytes);
    await pairs(archiveDir, identity, stations);
    await approval(archiveDir, { id: RESTORE, project, folder, staging, probe, report: 'record', catalogs: [catalog.pin],
      owners: [home.pin, standby.pin], archives: ['newest', 'older'].map((backupId) => ({ backupId, file: backupId + '.sqlite' })),
      holdBackupId: 'older' });
    await call('configure', { archive: identity, checksum: { newest: newest.checksum, older: older.checksum },
      olderBytes: older.bytes.toString('base64') });
    const launched = await call('launch');
    mark('protected mission launched', { missionId: launched.id, passport: launched.agentId });
    const checkpoint = await waitFor(() => stationVisits(profile).find((visit) => visit.stage?.missionId === launched.id &&
      visit.state === 'checkpointed' && visit.capability.input.backupId === 'older'), 'the Windows Archive checkpoint', 55);
    write(output, 'checkpoint', checkpoint);
    const stagedBefore = fs.readdirSync(staging);
    mark('Windows checkpoint committed', { visa: checkpoint.stage.permit, committedAt: checkpoint.stage.committedAt });
    await archive.stop(true);
    await tunnel.stop();
    mark('Windows Archive forcibly stopped and its Bridge tunnel closed');
    const { run, probes } = await call('result', { id: launched.id });
    assert.equal(run.agentId, launched.agentId);
    assert.equal(run.id, launched.id);
    assert.equal(run.holder, standby.pin);
    assert.deepEqual(probes, { integrity: 'ok', value: probe.value, backup: 'older', duplicateStages: 0 });
    assert.equal(run.findings.filter(({ payload }) => payload.terms.id === CATALOG).length, 1);
    assert.ok(run.findings.some(({ payload }) => payload.result?.status === 'checksum-mismatch' && payload.terms.input.backupId === 'newest'));
    assert.equal(run.decisions[0].outputs.backupId, 'older');
    assert.equal(run.decisions[1].outputs.firstPath, 'older-recovery.txt');
    const recovery = run.custody.find(({ payload }) => payload.type === 'custody-recovery');
    assert.ok(recovery);
    const trusted = { stations: [identity, ...stations.filter((peer) => peer.pin !== lighthouse.pin)].map(({ pin }) => pin),
      lighthouses: [lighthouse.pin] };
    const verified = verifyRun(run.runRecord, trusted);
    assert.equal(verified.recoveryHops, 1);
    assert.equal(verified.verified, true);
    write(output, 'record', run.runRecord);
    write(output, 'trust', trusted);
    mark('Ubuntu finished and signed its result while the Windows Bridge was unavailable');
    const returned = await startArchive(Number(new URL(identity.endpoint).port));
    assert.deepEqual(returned, identity);
    await connect(identity, stations);
    const fenced = await waitFor(() => stationVisits(profile).find(({ state, id }) => id === checkpoint.id && state === 'fenced'),
      'the returning Windows Archive being fenced');
    assert.deepEqual(fs.readdirSync(staging), stagedBefore);
    write(output, 'retirement', fenced.retirement);
    mark('Returned Windows Archive fenced with no additional staging');
    Object.assign(report, { ok: true, signedResult: verified, probes, fenced: true, recoveryEpoch: recovery.payload.epoch });
  } catch (error) {
    Object.assign(report, { ok: false, failure: error.message });
    throw error;
  } finally {
    await Promise.allSettled([archive?.stop(true), tunnel?.stop()]);
    if (started) await call('stop').catch((error) => { report.cleanup = error.message; });
    write(output, 'topology', report);
    if (path.dirname(root) === fs.realpathSync(os.tmpdir()) && path.basename(root).startsWith('superagent-round2-cross-')) {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

if (values.mode) {
  const result = await remoteWork(values.mode);
  if (result !== undefined) process.stdout.write(JSON.stringify(result) + '\n');
} else await rehearse();
