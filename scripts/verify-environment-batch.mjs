import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parseNodeTestSummary } from './lib/node-test-summary.mjs';

const { values } = parseArgs({ options: { profile: { type: 'string' } } });
assert.ok(values.profile, 'Supply the approved release verification profile.');
const config = JSON.parse(fs.readFileSync(values.profile, 'utf8'));
const files = ['installed', 'archive', 'stateDir', 'windowsLog', 'windowsUpgrade', 'ubuntuLog', 'ubuntuUpgrade', 'teamDir', 'report'];
assert.ok(files.every((key) => typeof config[key] === 'string' && path.isAbsolute(config[key])), 'Use absolute installed and evidence paths.');
assert.match(config.sha256, /^[a-f0-9]{64}$/);
assert.ok(Number.isSafeInteger(config.minimumTests) && config.minimumTests > 0);
assert.equal(process.platform, 'win32', 'Run the Windows test job on the Windows verification Station.');
assert.ok(!fs.existsSync(config.report), 'Choose a new release report path.');
const guest = config.ubuntuRetry;
if (guest) {
  assert.ok(['executable', 'key', 'knownHosts', 'log'].every((key) => path.isAbsolute(guest[key])));
  assert.ok(['node', 'installed'].every((key) => guest[key].startsWith('/') && !/[\r\n\0]/.test(guest[key])));
  assert.ok(Number.isInteger(guest.port) && guest.port >= 1 && guest.port <= 65535);
  assert.notEqual(guest.log, config.ubuntuLog, 'Keep the original Ubuntu test log.');
}
const { createApplicationHost, exportRun, openStationProfile, signAgentPackage, startStation, stationAction,
  verifyAgentPackage, verifyRun } = await import(pathToFileURL(path.join(config.installed, 'sdk/index.js')));
const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const { version } = json(path.join(config.installed, 'package.json'));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const expect = (name, ok, total, passed, skipped, digest, detail) => ({ name, ok, total, passed, skipped, digest, detail });

async function archiveCheck() {
  const hash = createHash('sha256');
  for await (const part of fs.createReadStream(config.archive)) hash.update(part);
  const digest = hash.digest('hex');
  const ok = digest === config.sha256;
  return expect('archive', ok, 1, Number(ok), 0, digest, 'Installed version ' + version);
}

async function runSuite(log, executable, args, cwd) {
  const marker = log + '.exit.json';
  if (fs.existsSync(marker)) {
    const saved = json(marker);
    assert.equal(saved.archive, config.sha256);
    assert.equal(saved.version, version);
    assert.equal(saved.log, sha(fs.readFileSync(log)));
    return saved.exit;
  }
  // An existing log with no completion record is ambiguous and must be inspected.
  const fd = fs.openSync(log, 'wx', 0o600);
  let child;
  try {
    child = spawn(executable, args, {
      cwd, shell: false, windowsHide: true, stdio: ['ignore', fd, fd],
    });
  } finally { fs.closeSync(fd); }
  const timer = setTimeout(() => child.kill(), 12 * 60 * 1000);
  try {
    const [exit] = await once(child, 'close');
    fs.writeFileSync(marker, JSON.stringify({ exit, archive: config.sha256, version,
      log: sha(fs.readFileSync(log)) }) + '\n', { flag: 'wx', mode: 0o600 });
    return exit;
  } finally { clearTimeout(timer); }
}

function suiteCheck(name, file, upgradeFile, expectedOS, exit = 0) {
  assert.ok(fs.statSync(file).size <= 4 * 1024 * 1024, 'The test log exceeds 4 MiB.');
  const log = fs.readFileSync(file, 'utf8');
  const counts = parseNodeTestSummary(log);
  const upgrade = json(upgradeFile);
  const verified = verifyRun(upgrade.record, upgrade.trust);
  const maxSkips = expectedOS === 'win32' ? 1 : 0;
  const ok = exit === 0 && upgrade.os === expectedOS && upgrade.versions.at(-1) === version && verified.outcome === 'completed' &&
    upgrade.originalApprovalPresent === true && upgrade.originalProjectPresent === true &&
    counts.tests >= config.minimumTests && counts.fail === 0 && counts.cancelled === 0 && counts.todo === 0 && counts.skipped <= maxSkips;
  const detail = `${counts.fail} failed, ${counts.cancelled} cancelled, ${counts.todo} todo. Upgrade ${upgrade.versions.join(' to ')}.`;
  return expect(name, ok, counts.tests, counts.pass, counts.skipped, sha(log), detail);
}

function recoveryCheck() {
  const trust = json(path.join(config.teamDir, 'trust.json'));
  const build = verifyRun(json(path.join(config.teamDir, 'record.json')), trust);
  const review = verifyRun(json(path.join(config.teamDir, 'review-record.json')), trust);
  const evidence = json(path.join(config.teamDir, 'evidence.json'));
  const ok = build.outcome === 'completed' && review.outcome === 'completed' && build.recoveryHops === 1 &&
    build.agentId !== review.agentId && build.missionId === evidence.stage.stage.missionId &&
    build.agentId === evidence.stage.stage.agentId && evidence.fenced.state === 'fenced' && evidence.team.dependentHeldUntilVerified;
  return expect('recovery', Boolean(ok), 2, ok ? 2 : 0, 0, sha(JSON.stringify([build, review])),
    'Offline evidence for the protected build and dependent review');
}

const checks = {
  archive: archiveCheck,
  async ubuntu() {
    if (fs.existsSync(config.ubuntuLog) || !guest) {
      const previous = suiteCheck('ubuntu', config.ubuntuLog, config.ubuntuUpgrade, 'linux');
      if (previous.ok || !guest) return previous;
    }
    assert.ok((await archiveCheck()).ok, 'Check the exact approved archive before running the guest tests.');
    const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
    const command = `cd ${quote(guest.installed)} && test "$(${quote(guest.node)} src/operator-cli.js --version)" = ${quote(version)}` +
      ` && timeout 700s ${quote(guest.node)} --test --test-concurrency=1`;
    const args = ['-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes',
      '-o', `UserKnownHostsFile=${guest.knownHosts}`, '-o', 'ConnectTimeout=6', '-i', guest.key, '-p', String(guest.port),
      'ubuntu@127.0.0.1', command];
    const exit = await runSuite(guest.log, guest.executable, args, config.installed);
    return suiteCheck('ubuntu', guest.log, config.ubuntuUpgrade, 'linux', exit);
  },
  recovery: recoveryCheck,
  async windows() {
    assert.ok((await archiveCheck()).ok, 'Check the exact approved archive before running the Windows tests.');
    const exit = await runSuite(config.windowsLog, process.execPath, ['--test', '--test-concurrency=1'], config.installed);
    return suiteCheck('windows', config.windowsLog, config.windowsUpgrade, 'win32', exit);
  },
};
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const number = { type: 'integer', min: 0, max: 1000000 };
const text = { type: 'string', maxLength: 256 };
const empty = object({});
const result = object({ name: text, ok: { type: 'boolean' }, total: number, passed: number, skipped: number, digest: text, detail: text });
const app = { id: 'release-verification', version: '1.0.0' };
const project = 'release';
const readyResults = new Map();
const definitions = Object.fromEntries(Object.keys(checks).map((name) => [name, { mode: 'read', input: empty, output: result,
  apply: ({ data }) => ({ data, output: readyResults.get(name), event: 'Verified ' + name + ' release evidence' }),
}]));
const root = config.stateDir;
const op = openStationProfile(root, { init: 'Environment Release Verification' });
const action = (name, data) => stationAction(root, name, data);
const local = createApplicationHost({ ...app, stateDir: path.join(root, 'release-application'), dataSchema: empty,
  projects: { [project]: {} }, commands: definitions });
const host = { ...local, async execute(request) {
  const check = Object.hasOwn(checks, request.command) && checks[request.command];
  assert.ok(check, 'Choose a declared release check.');
  try { readyResults.set(request.command, await check()); }
  catch (error) {
    readyResults.set(request.command, expect(request.command, false, 0, 0, 0, '', String(error.message).slice(0, 256)));
  }
  return local.execute(request);
} };

await action('resource-policy', { capacity: 1, data: [] });
const jobs = [];
for (const id of Object.keys(checks)) {
  const command = { mode: 'read', input: empty, output: result };
  const record = signAgentPackage({ privateKey: op.identity.privateKey, manifest: {
    id: 'verify-release.' + id, version: '1.0.0', title: `Verify ${id}`, role: 'agent', runtime: 'quickjs-v1', checkpoint: 1,
    operations: { check: { input: empty, output: result } }, state: empty,
    hosts: { app, data: [], cpu: 1, memoryMiB: 32, gpu: false, model: null }, commands: { [id]: command }, delegates: {},
    limits: { turns: 4, scriptMs: 150 },
  }, source: `function main({turn,state,last}) {
    if (!turn) return {type:'command',name:${JSON.stringify(id)},input:{},state};
    return {type:'finish',output:last.output,state};
  }` });
  const { ref, publisherPin } = verifyAgentPackage(record);
  await action('package-install', { record, publisherPin });
  await action('package-approve', { ref, publisherPin, project, owners: [op.pin], operations: ['check'], commands: [id],
    delegates: [], model: null, returns: Object.keys(result.properties), snapshots: false, holdAfter: 0 });
  const runsTests = id === 'windows' || (id === 'ubuntu' && guest);
  jobs.push({ id, estimatedMs: runsTests ? 300000 : 500, ...(runsTests ? { after: ['archive'] } : {}),
    request: { kind: 'agent', input: { ref, project, operation: 'check', input: {}, initialState: {}, budget: { seconds: 1200 } } } });
}

const station = await startStation(root, { headless: true, port: 0, applications: [host] });
try {
  const input = { name: `Verify SuperAgent Environment ${version}`, jobs };
  const { payload: { approval, comparison } } = await action('batch-preview', input);
  assert.deepEqual(comparison.selected.unscheduled, []);
  const accepted = await action('batch-launch', { ...input, approval });
  let view;
  let last;
  const deadline = performance.now() + 20 * 60 * 1000;
  while (performance.now() < deadline) {
    view = await action('batch-status', { id: accepted.id });
    const status = JSON.stringify({ batch: view.id, jobs: view.jobs.map(({ id, state }) => ({ id, state })) });
    if (status !== last) { console.log(status); last = status; }
    if (view.state === 'completed') break;
    assert.ok(!['failed', 'paused', 'cancelled'].includes(view.state), JSON.stringify(view));
    await delay(1200);
  }
  assert.equal(view?.state, 'completed');
  const trust = { stations: [op.pin], lighthouses: [] };
  const findings = view.jobs.map((job) => {
    const record = exportRun(op, job.missionId);
    const verified = verifyRun(record, trust);
    assert.equal(verified.agentId, job.agentId);
    assert.equal(verified.metrics.modelCalls, 0);
    const output = record.payload.run.result.output;
    assert.equal(output.name, job.id);
    return { job: job.id, receipt: job.receipt, verified, output, record };
  });
  assert.equal(new Set(findings.map(({ verified }) => verified.agentId)).size, jobs.length);
  const ok = findings.every(({ output }) => output.ok);
  const report = op.identity.sign({ type: 'environment-release-verification', version, archive: config.sha256, ok, batch: view.id,
    station: op.identity.publicKeyB64, trust, findings });
  fs.writeFileSync(config.report, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ ok, batch: view.id, checks: findings.map(({ output }) => output), modelCalls: 0 }));
  if (!ok) process.exitCode = 1;
} finally { await station.close(); }
