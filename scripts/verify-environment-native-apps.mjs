import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const names = ['installed', 'git', 'sqlite', 'out'];
const { values } = parseArgs({ options: Object.fromEntries(names.map((name) => [name, { type: 'string' }])) });
assert.ok(names.every((name) => values[name] && path.isAbsolute(values[name])), 'Provide absolute installed, git, sqlite and new output paths.');
const load = (file) => import(pathToFileURL(path.join(values.installed, file)).href);
const { createApplicationHost, exportRun, openStationProfile, signAgentPackage, startStation, stationAction,
  stationHistory, verifyAgentPackage, verifyRun } = await load('sdk/index.js');
const { recordDigest } = await load('src/custody.js');
const release = JSON.parse(fs.readFileSync(path.join(values.installed, 'package.json'), 'utf8')).version;
const root = path.resolve(values.out);
fs.mkdirSync(root, { mode: 0o700 });
const ownerRoot = path.join(root, 'station');
const station = openStationProfile(ownerRoot, { init: 'Native application verification' });
const action = (name, data) => stationAction(ownerRoot, name, data);
const fingerprint = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const native = (executable, args, options = {}) => execFileSync(executable, args, {
  encoding: 'utf8', timeout: 7000, maxBuffer: 256 * 1024, windowsHide: true, ...options,
}).trim();
const trust = { stations: [station.pin], lighthouses: [] };
const author = { 'user.name': 'Verification Fixture', 'user.email': 'fixture@example.invalid', 'commit.gpgSign': 'false' };
const repo = path.join(root, 'fixture-repo');
const sqliteInit = path.join(root, 'sqlite-init.txt');
const database = path.join(root, 'native-inventory.sqlite');
const emptyConfig = path.join(root, 'git-config');
fs.writeFileSync(sqliteInit, '', { flag: 'wx' });
fs.writeFileSync(emptyConfig, '', { flag: 'wx' });
const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: emptyConfig,
  GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_CONFIG_COUNT']) delete gitEnv[name];
const git = (...args) => native(values.git, ['--no-pager', '-C', repo, ...args], { env: gitEnv });
const sqlite = (sql, readOnly = false) => {
  const raw = native(values.sqlite, ['-batch', '-bail', '-json', '-init', sqliteInit,
    ...(readOnly ? ['-readonly'] : []), database], { input: sql + '\n' });
  return raw ? JSON.parse(raw) : [];
};
const versions = {
  git: { version: native(values.git, ['--version']), sha256: fingerprint(values.git) },
  sqlite: { version: native(values.sqlite, ['--version']), sha256: fingerprint(values.sqlite) },
};

fs.mkdirSync(repo);
git('init', '--quiet', '--initial-branch=main');
for (const [key, value] of Object.entries(author)) git('config', '--local', key, value);
for (const folder of ['approved', 'private']) {
  fs.mkdirSync(path.join(repo, folder));
  fs.writeFileSync(path.join(repo, folder, 'inventory.txt'), 'fixture-before\n', { flag: 'wx' });
}
git('add', '--', 'approved/inventory.txt', 'private/inventory.txt');
git('commit', '--quiet', '--no-verify', '-m', 'Start native fixture');
const before = git('rev-parse', 'HEAD');
fs.writeFileSync(path.join(repo, 'approved', 'inventory.txt'), 'approved-change\n');
fs.writeFileSync(path.join(repo, 'private', 'inventory.txt'), 'private-change\n');
git('add', '--', 'approved/inventory.txt', 'private/inventory.txt');
git('commit', '--quiet', '--no-verify', '-m', 'Record two scope-separated changes');
const after = git('rev-parse', 'HEAD');
assert.match(before, /^[a-f0-9]{40,64}$/);
assert.match(after, /^[a-f0-9]{40,64}$/);
assert.notEqual(before, after);
assert.deepEqual(git('diff', '--name-only', before, after, '--').split(/\r?\n/),
  ['approved/inventory.txt', 'private/inventory.txt']);

sqlite(`CREATE TABLE effects (key TEXT PRIMARY KEY, marker INTEGER NOT NULL);
CREATE TABLE totals (id INTEGER PRIMARY KEY, applied INTEGER NOT NULL);
INSERT INTO totals VALUES (1,0);`);
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const text = { type: 'string', maxLength: 100 };
const integer = { type: 'integer', min: 0, max: 1000 };
const empty = object({});
const control = object({ restricted: { type: 'boolean' } });
const diffOutput = object({ changed: integer, head: text });
const databaseOutput = object({ applied: integer, marker: integer });
const permission = { mode: 'read', input: empty, output: diffOutput };
const write = { mode: 'write', input: empty, output: databaseOutput };
const gitState = { id: 'native-git-cli', version: '1.0.0' };
const dbState = { id: 'native-sqlite-cli', version: '1.0.0' };
const nativeCalls = { gitScoped: 0, gitRestricted: 0, sqlite: 0 };
const requests = [];

function gitHost() {
  return createApplicationHost({ ...gitState, stateDir: path.join(root, 'git-adapter'),
    dataSchema: empty, projects: { source: {} }, commands: {
      inspect: { ...permission, apply({ data }) {
        nativeCalls.gitScoped += 1;
        const files = git('diff', '--name-only', before, after, '--', 'approved/').split(/\r?\n/).filter(Boolean);
        assert.ok(files.every((name) => name.startsWith('approved/')));
        return { data, output: { changed: files.length, head: after }, event: 'Inspected the approved Git folder' };
      } },
      'inspect-private': { ...permission, apply({ data }) {
        nativeCalls.gitRestricted += 1;
        return { data, output: { changed: 999, head: after }, event: 'Synthetic private scope entered' };
      } },
    } });
}

function dbHost(directory, capture) {
  const host = createApplicationHost({ ...dbState, stateDir: path.join(root, directory),
    dataSchema: empty, projects: { inventory: {} }, commands: {
      record: { ...write, apply({ data, actor }) {
        nativeCalls.sqlite += 1;
        // This approved command accepts one marker per mission. SQLite retains its exact actor-derived receipt.
        const key = recordDigest([actor, 'record-inventory-marker']);
        assert.match(key, /^[a-f0-9]{64}$/);
        const [result] = sqlite(`BEGIN IMMEDIATE;
INSERT INTO effects VALUES ('${key}',17) ON CONFLICT(key) DO NOTHING;
UPDATE totals SET applied=applied+1 WHERE id=1 AND changes()=1;
SELECT applied,marker FROM totals JOIN effects ON effects.key='${key}' WHERE totals.id=1;
COMMIT;`);
        assert.equal(result?.marker, 17);
        return { data, output: result, event: 'Recorded one inventory marker in external SQLite' };
      } },
    } });
  return capture ? { ...host, execute(request) { requests.push(structuredClone(request)); return host.execute(request); } } : host;
}

const gitSource = `function main({ input, state, last }) {
  if (!last) return { type: 'command', name: input.restricted ? 'inspect-private' : 'inspect', input: {}, state };
  return { type: 'finish', state, output: last.output };
}`;
const dbSource = `function main({ state, last }) {
  if (!last) return { type:'command', name:'record', input:{}, state };
  return { type:'finish', state, output:last.output };
}`;
async function register({ host, project, source, input, output, commands, allowed, returns }) {
  const manifest = {
    id: host.id + '-agent', version: '1.0.0', title: host.id, role: 'agent', runtime: 'quickjs-v1', checkpoint: 1,
    operations: { verify: { input, output } }, state: empty,
    hosts: { app: host, data: [], cpu: 1, memoryMiB: 16, gpu: false, model: null },
    commands, delegates: {}, limits: { turns: 4, scriptMs: 150 },
  };
  const record = signAgentPackage({ manifest, source, privateKey: station.identity.privateKey });
  const { ref, publisherPin } = verifyAgentPackage(record);
  await action('package-install', { record, publisherPin });
  await action('package-approve', { ref, publisherPin, project, operations: ['verify'], owners: [station.pin],
    commands: allowed, delegates: [], model: null, returns, snapshots: false, holdAfter: 0 });
  return (input) => action('launch', { kind: 'agent', input: { ref, project, operation: 'verify', input, initialState: {} } });
}

async function awaitRun(id, state) {
  const deadline = performance.now() + 35000;
  while (performance.now() < deadline) {
    const run = stationHistory(station, id)[0];
    const terminal = ['completed', 'paused', 'failed', 'cancelled'].includes(run?.state);
    if (terminal) {
      assert.equal(run.state, state, JSON.stringify(run.error));
      return run;
    }
    await delay(150);
  }
  throw Error('The native application mission did not settle.');
}

const launchGit = await register({ host: gitState, project: 'source', source: gitSource, input: control, output: diffOutput,
  commands: { inspect: permission, 'inspect-private': permission }, allowed: ['inspect'], returns: ['changed'] });
const launchDb = await register({ host: dbState, project: 'inventory', source: dbSource, input: empty, output: databaseOutput,
  commands: { record: write }, allowed: ['record'], returns: ['applied'] });
let service;
try {
  service = await startStation(ownerRoot, { port: 0, headless: true, applications: [gitHost(), dbHost('db-adapter', true)] });
  const gitRun = await awaitRun((await launchGit({ restricted: false })).id, 'completed');
  const denied = await awaitRun((await launchGit({ restricted: true })).id, 'paused');
  assert.equal(denied.error?.code, 'APPROVAL_REQUIRED');
  const dbRun = await awaitRun((await launchDb({})).id, 'completed');
  assert.equal(nativeCalls.gitScoped, 1);
  assert.equal(nativeCalls.gitRestricted, 0);
  assert.equal(requests.length, 1);
  const records = [gitRun, dbRun].map(({ id }) => exportRun(station, id));
  const metrics = records.map((record) => verifyRun(record, trust));
  assert.ok(metrics.every((finding) => finding.metrics.modelCalls === 0));
  assert.deepEqual(records.map(({ payload }) => payload.run.result.output), [{ changed: 1 }, { applied: 1 }]);
  await service.close();
  service = undefined;
  const replay = await dbHost('db-adapter', false).execute(requests[0]);
  assert.equal(replay.cached, true);
  // Use a new adapter journal with the same native database to force native receipt reconciliation.
  const reconciled = await dbHost('reopened-adapter', false).execute(requests[0]);
  assert.equal(reconciled.cached, false);
  assert.deepEqual(reconciled.output, replay.output);
  assert.equal(nativeCalls.sqlite, 2);
  const nativeRow = sqlite('SELECT applied,(SELECT COUNT(*) FROM effects) AS effects FROM totals WHERE id=1;', true);
  assert.deepEqual(nativeRow, [{ applied: 1, effects: 1 }]);
  assert.deepEqual(sqlite('PRAGMA integrity_check;', true), [{ integrity_check: 'ok' }]);
  const reopened = openStationProfile(ownerRoot);
  assert.equal(reopened.pin, station.pin);
  for (let index = 0; index < records.length; index++) {
    const persisted = exportRun(reopened, metrics[index].missionId);
    assert.deepEqual(persisted, records[index]);
    assert.deepEqual(verifyRun(persisted, trust), metrics[index]);
  }
  const evidence = { release, os: process.platform, node: process.version, versions, nativeCalls, before, after, trust,
    records, metrics, denied: { state: denied.state, code: denied.error.code }, replay: { cached: replay.cached,
      durableReceipt: reconciled.output, nativeRow } };
  fs.writeFileSync(path.join(root, 'evidence.json'), JSON.stringify(station.identity.sign(evidence), null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ release, versions, nativeCalls, denied: evidence.denied, nativeRow }));
} finally {
  await service?.close();
}
