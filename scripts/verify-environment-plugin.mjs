import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { exportRun, openStationProfile, startStation, stationAction, stationHistory, verifyRun } from '../sdk/index.js';

const { values } = parseArgs({ options: Object.fromEntries(['provider', 'executable', 'sha256', 'version', 'out'].map((name) => [name, { type: 'string' }])) });
if (['executable', 'sha256', 'version', 'out'].some((name) => !values[name]) || !['ruff', 'ast-grep'].includes(values.provider)) {
  throw Error('Use the approved plugin, executable, SHA-256, version and new evidence file.');
}
const python = values.provider === 'ruff';
const temp = fs.realpathSync(os.tmpdir());
const root = fs.mkdtempSync(path.join(temp, 'superagent-plugin-verification-'));
const folder = path.join(root, 'source');
fs.mkdirSync(folder);
const extension = python ? 'py' : 'tsx';
fs.writeFileSync(path.join(folder, 'review.' + extension), python ? 'import os\n\nprint(no_such_name)\n# private fixture line\n'
  : 'export function App() {\n  console.log("private fixture line");\n  return <p>Check</p>;\n}\n');
fs.writeFileSync(path.join(folder, 'clean.' + extension), python ? 'answer = 42\nprint(answer)\n'
  : 'export const label = "console.log(only text)";\n// console.log(only a comment);\n');
fs.writeFileSync(path.join(folder, 'unapproved.' + extension), 'unapproved contents\n');
const state = path.join(root, 'station');
const op = openStationProfile(state, { init: 'Local plugin verification' });
const action = (name, data) => stationAction(state, name, data);
const key = { id: python ? 'python-lint' : 'tsx-search', version: values.version };
const started = performance.now();
let service;
try {
  const profile = { ...key, provider: values.provider,
    source: 'https://github.com/' + (python ? 'astral-sh/ruff' : 'ast-grep/ast-grep') + '/releases/tag/' + values.version,
    license: 'MIT', executable: path.resolve(values.executable), sha256: values.sha256, project: 'source-audit', directory: folder,
    files: { review: 'review.' + extension, clean: 'clean.' + extension }, ...(python ? {} : { language: 'tsx', pattern: 'console.log($$$ARGS)' }) };
  await assert.rejects(action('plugin-install', { ...profile, sha256: 'a'.repeat(64) }), { code: 'PLUGIN_BINARY' });
  await assert.rejects(action('plugin-install', { ...profile, files: { invalid: '../unapproved.' + extension } }), { code: 'PLUGIN' });
  await action('plugin-install', profile);
  await action('plugin-enable', key);
  const recipe = await action('plugin-specialist', key);
  await action('package-approve', { ref: recipe.ref, publisherPin: op.pin, project: recipe.project, owners: [op.pin],
    operations: [recipe.operation], commands: [recipe.operation], delegates: [], model: null, returns: ['file', 'sourceDigest', 'total', 'diagnostics'],
    snapshots: false, holdAfter: 0 });
  service = await startStation(state, { headless: true, port: 0 });
  const launch = (file) => action('launch', { kind: 'agent', input: { ref: recipe.ref, project: recipe.project,
    operation: recipe.operation, input: { file }, initialState: recipe.initialState } });
  async function wait(run, holds) {
    const deadline = performance.now() + 10000;
    let view;
    while (performance.now() < deadline) {
      view = stationHistory(op, run.id)[0];
      if (holds(view)) return view;
      await delay(100);
    }
    assert.fail(JSON.stringify({ id: run.id, state: view?.state, error: view?.error }));
  }
  const evidence = [];
  for (const [file, codes] of [['review', python ? ['F401', 'F821'] : ['AST_MATCH']], ['clean', []]]) {
    const start = performance.now();
    const run = await launch(file);
    const view = await wait(run, ({ state }) => ['completed', 'paused'].includes(state));
    assert.equal(view.state, 'completed', JSON.stringify(view.error));
    const receipt = exportRun(op, run.id);
    const verified = verifyRun(receipt, { stations: [op.pin], lighthouses: [] });
    assert.equal(verified.metrics.modelCalls, 0);
    assert.deepEqual(view.platform.output.diagnostics.map(({ code }) => code), codes);
    assert.ok(!JSON.stringify(receipt).includes('private fixture line'));
    evidence.push({ file, codes, elapsedMs: Math.round(performance.now() - start), verified, receipt });
  }
  const denied = await wait(await launch('unapproved'), ({ state }) => state === 'paused');
  assert.equal(denied.error.code, 'PLUGIN_SCOPE');
  await action('plugin-disable', key);
  assert.equal((await action('plugin-list')).find(({ id }) => id === key.id).enabled, false);
  const disabled = await wait(await launch('clean'), ({ state }) => state === 'waiting-station' || state === 'paused');
  assert.ok(disabled.error);
  const report = { os: process.platform, provider: values.provider, version: values.version, binaryDigest: values.sha256,
    owner: op.pin, zeroPaidModelCalls: true, blockedFile: denied.error.code, disabledState: disabled.state,
    elapsedMs: Math.round(performance.now() - started), evidence };
  fs.writeFileSync(path.resolve(values.out), JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ inspected: evidence.length, blockedFile: report.blockedFile, disabledState: report.disabledState,
    zeroPaidModelCalls: report.zeroPaidModelCalls, elapsedMs: report.elapsedMs }));
} finally {
  await service?.close();
  const safe = fs.realpathSync(root);
  if (path.dirname(safe) === temp && path.basename(safe).startsWith('superagent-plugin-verification-')) {
    fs.rmSync(safe, { recursive: true, force: true, maxRetries: 3 });
  }
}
