import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { createModelProvider, exportRun, openStationProfile, startStation, stationAction, stationHistory, verifyRun } from '../sdk/index.js';

const { values } = parseArgs({ options: Object.fromEntries(
  ['llama', 'weights', 'sha256', 'out'].map((key) => [key, { type: 'string' }])) });
if (['llama', 'weights', 'sha256', 'out'].some((key) => !values[key])) {
  throw Error('Provide --llama, --weights, --sha256 and --out for the approved local model.');
}

const digest = createHash('sha256');
for await (const bytes of fs.createReadStream(values.weights)) digest.update(bytes);
assert.equal(digest.digest('hex'), values.sha256, 'The approved weights did not match.');
const endpoint = net.createServer().listen(0, '127.0.0.1');
await once(endpoint, 'listening');
const port = endpoint.address().port;
await new Promise((resolve) => endpoint.close(resolve));

const outputPath = path.resolve(values.out);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'superagent-creator-local-model-'));
const stateDir = path.join(root, 'station');
const modelId = 'creator-qwen';
const readyAt = performance.now();
const serverLog = outputPath + '.llama.log';
const log = fs.openSync(serverLog, 'wx', 0o600);
const server = spawn(path.resolve(values.llama), [
  '--model', path.resolve(values.weights), '--host', '127.0.0.1', '--port', String(port), '--ctx-size', '2048',
  '--threads', '2', '--parallel', '1', '--n-gpu-layers', '0',
], { windowsHide: true, stdio: ['ignore', log, log] });
fs.closeSync(log);
let spawnError;
server.on('error', (error) => { spawnError = error; });
const exited = new Promise((resolve) => server.once('close', resolve));
const op = openStationProfile(stateDir, { init: 'Creator Model Verification' });
const action = (name, data) => stationAction(stateDir, name, data);
const label = { type: 'string', minLength: 1, maxLength: 64 };
const jsonSchema = { type: 'object', additionalProperties: false, required: ['kind', 'rules', 'fallback'],
  properties: { kind: { const: 'triage' }, rules: { type: 'array', minItems: 1, maxItems: 8,
    items: { type: 'object', additionalProperties: false, required: ['label', 'terms'],
      properties: { label, terms: { type: 'array', minItems: 1, maxItems: 6, items: label } } } }, fallback: label } };
const model = createModelProvider({ id: modelId, provider: 'llama', model: 'Qwen2.5-0.5B-Instruct-Q4_K_M',
  endpoint: 'http://127.0.0.1:' + port, weights: values.sha256, chatTemplate: true, jsonSchema });
let station;
let served;
const report = { os: os.platform(), arch: os.arch(), model: modelId, weights: values.sha256, accelerator: 'cpu',
  threads: 2, local: true, trials: [], proposals: [] };
const measuredModel = { ...model, async invoke(request) {
  const output = await model.invoke(request);
  report.proposals.push(output);
  return output;
} };

async function build(spec) {
  const start = performance.now();
  const cpu = process.cpuUsage();
  const prepared = await action('creator-preview', spec);
  assert.equal(prepared.state, 'review', JSON.stringify(prepared));
  const { id } = await action('creator-launch', { preview: prepared.preview });
  let run;
  while (performance.now() - start < 45000) {
    run = stationHistory(op, id)[0];
    if (run.state === 'completed') break;
    if (run.state === 'paused') throw Error(JSON.stringify(run.error));
    await delay(80);
  }
  assert.equal(run.state, 'completed');
  const record = exportRun(op, id);
  const trust = { stations: [op.pin], lighthouses: [] };
  const verified = verifyRun(record, trust);
  const observed = { mission: id, mode: prepared.mode, profile: prepared.profile,
    wallMs: Math.round(performance.now() - start), stationCpuMicros: process.cpuUsage(cpu), verified, trust, record };
  report.trials.push(observed);
  return { id, output: record.payload.run.result.output, observed };
}

try {
  while (!(await model.probe()).loaded) {
    if (spawnError || server.exitCode !== null || performance.now() - readyAt > 35000) {
      throw spawnError ?? Error('The approved model did not load. See the local inference log.');
    }
    await delay(200);
  }
  report.modelStartupMs = Math.round(performance.now() - readyAt);
  await action('creator-setup');
  await action('creator-setup', { model: modelId });
  station = await startStation(stateDir, { creator: true, headless: true, port: 0, models: [measuredModel] });
  const spec = {
    id: 'label-triage', goal: 'Classify shipment messages. Matching phrase: "label printed". Matching label: delayed. Fallback label: review.',
    cases: [{ input: { text: 'The label printed today' }, expected: { label: 'delayed' } },
      { input: { text: 'The label was printed today' }, expected: { label: 'review' } }],
  };
  const first = await action('creator-preview', { ...spec, offline: true });
  report.beforeLearning = { ...first, modelCalls: 0 };
  assert.equal(first.state, 'clarification');
  served = await build({ ...spec, model: modelId });
  assert.equal(served.output.passed, served.output.cases, JSON.stringify(served.output));
  assert.equal(served.observed.verified.metrics.modelCalls, 1);
  const cases = [{ input: { text: 'LABEL PRINTED by the next Station' }, expected: { label: 'delayed' } },
    { input: { text: 'Labels printed yesterday' }, expected: { label: 'review' } }];
  report.promoted = await action('creator-skill-promote', { id: served.id, skill: 'shipment-labels', expectedRevision: 0, cases });
  await station.close();
  station = undefined;
  if (server.exitCode === null) server.kill();
  await exited;
  station = await startStation(stateDir, { creator: true, headless: true, port: 0 });
  const repeat = await build({ ...spec, id: 'label-triage-repeat', goal: 'Triage the labels on the next shipment batch.',
    cases, offline: true, skill: 'shipment-labels' });
  assert.equal(repeat.observed.verified.metrics.modelCalls, 0);
  assert.equal(repeat.output.passed, cases.length);
  report.rollback = await action('creator-skill-rollback', { skill: 'shipment-labels', expectedRevision: 1, revision: 0 });
  assert.equal(report.rollback.active, 0);
  report.accepted = true;
} catch (error) {
  report.failure = error.message;
  process.exitCode = 1;
} finally {
  await station?.close();
  if (server.exitCode === null && !server.killed) server.kill();
  await exited;
  fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  const safeRoot = fs.realpathSync(root);
  if (path.dirname(safeRoot) === fs.realpathSync(os.tmpdir()) && path.basename(safeRoot).startsWith('superagent-creator-local-model-')) {
    fs.rmSync(safeRoot, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  }
  console.log(JSON.stringify({ accepted: report.accepted ?? false, failure: report.failure, output: outputPath,
    modes: report.trials.map(({ mode, wallMs, verified }) => ({ mode, wallMs, metrics: verified.metrics })) }, null, 2));
}
