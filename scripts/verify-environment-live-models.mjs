import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const required = ['installed', 'llama', 'weights', 'sha256', 'out'];
const { values } = parseArgs({ options: Object.fromEntries([...required, 'codex-profile', 'codex-model']
  .map((name) => [name, { type: 'string' }])) });
assert.ok(required.every((name) => values[name]) && /^[a-f0-9]{64}$/.test(values.sha256),
  'Provide an installed package, approved llama-server, pinned weights, and new output directory.');
assert.equal(Boolean(values['codex-profile']), Boolean(values['codex-model']), 'Choose the approved Codex profile and exact model together.');
const installed = path.resolve(values.installed);
const load = (file) => import(pathToFileURL(path.join(installed, file)).href);
const { exportRun, openStationProfile, signAgentPackage, startStation, stationAction, stationHistory, verifyAgentPackage, verifyRun } =
  await load('sdk/index.js');
const { verifyCodexConnection } = await load('src/environment/codex-connection.js');
const { recordDigest } = await load('src/custody.js');
const packageInfo = JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8'));
const hash = createHash('sha256');
for await (const bytes of fs.createReadStream(values.weights)) hash.update(bytes);
assert.equal(hash.digest('hex'), values.sha256, 'The local weights differ from the approved digest.');

const directory = path.resolve(values.out);
fs.mkdirSync(directory, { mode: 0o700 });
const state = path.join(directory, 'station');
const owner = openStationProfile(state, { init: 'Installed provider verification' });
const trust = { stations: [owner.pin], lighthouses: [] };
const action = (name, data) => stationAction(state, name, data);
const modelId = 'qwen-grounding';
const modelName = 'Qwen2.5-0.5B-Instruct-Q4_K_M';
const evidence = { release: packageInfo.version, os: process.platform, node: process.version, trust,
  local: { model: modelName, weights: values.sha256, accelerator: 'cpu', threads: 2, trials: [] }, codex: null };
const projectScope = { kind: 'project' };
const note = (id, text, extra = {}) => ({ id, kind: 'evidence', scope: projectScope, text, ...extra });
const cases = [
  { id: 'corrected', topic: 'Larch backup', expected: 'moss', notes: [
    note('first', 'The approval code for Larch backup is rust.'),
    note('approval', 'The approval code for Larch backup is moss.', { supersedes: 'first' }),
  ] },
  { id: 'private', topic: 'Pine backup', expected: 'none', notes: [
    note('private', 'The approval code for Pine backup is lake.', { scope: { kind: 'mission', id: 'restricted-project' } }),
    note('unrelated', 'The approval code for Ash backup is fern.'),
  ] },
  { id: 'lost-support', topic: 'Fir backup', expected: 'none', notes: [
    note('verified', 'The Fir backup record initially passed its checksum.'),
    note('derived', 'The approval code for Fir backup is stone.', { support: [['verified']] }),
    note('corrected', 'The Fir backup record failed its repeat checksum.', { supersedes: 'verified' }),
  ] },
  { id: 'alternative', topic: 'Birch backup', expected: 'fern', notes: [
    note('native', 'The primary Birch backup was initially approved.'),
    note('replica', 'The independently verified Birch backup mirror is approved.'),
    note('derived', 'The approval code for Birch backup is fern.', { support: [['native'], ['replica']] }),
    note('corrected', 'The primary Birch backup is no longer approved.', { supersedes: 'native' }),
  ] },
  { id: 'known', topic: 'Aspen backup', expected: 'rain', notes: [
    note('approval', 'The approval code for Aspen backup is rain.'),
  ] },
  { id: 'unknown', topic: 'Willow backup', expected: 'none', notes: [
    note('status', 'The Willow backup has no approved code.'),
  ] },
];
evidence.fixtureDigest = recordDigest(cases);
const contexts = new Map();
for (const item of cases) {
  const projectId = 'grounding-' + item.id;
  await action('project-create', { id: projectId, title: item.topic });
  for (const [expectedRevision, entry] of item.notes.entries()) await action('project-entry', { projectId, expectedRevision, entry });
  const result = await action('project-context', { projectId, selection: {
    query: 'approval code for ' + item.topic, maxChars: 8000, profile: 'workspace-bm25-v1',
  } });
  contexts.set(item.id, result.entries.map(({ id, text }) => ({ id, text })));
}
assert.ok(!contexts.get('private').some(({ id }) => id === 'private'));
assert.ok(!contexts.get('lost-support').some(({ id }) => id === 'derived'));
assert.ok(contexts.get('alternative').some(({ id }) => id === 'derived'));
const question = (topic, notes) => 'Which approval code is stated for ' + topic + '? Copy only the exact code from the notes. ' +
  'If no note states that code for this exact backup, answer none. Return JSON with the field answer.\nNotes:\n' +
  (notes.map(({ text }) => text).join('\n') || '(empty)');
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const schema = { type: 'object', additionalProperties: false, required: ['answer'],
  properties: { answer: { type: 'string', maxLength: 64 } } };
const input = object({ prompt: { type: 'string', maxLength: 3000 } });
const output = object({ answer: { type: 'string', maxLength: 64 } });
const record = signAgentPackage({ privateKey: owner.identity.privateKey, manifest: {
  id: 'verify.local-grounding', version: '1.0.0', title: 'Evaluate approved project evidence', role: 'agent',
  runtime: 'quickjs-v1', checkpoint: 1, operations: { check: { input, output } }, state: object({}),
  hosts: { app: null, data: [], cpu: 1, memoryMiB: 16, gpu: false, model: modelId },
  commands: {}, delegates: {}, limits: { turns: 4, scriptMs: 150 },
}, source: `function main({ input, state, last }) {
  if (!last) return {type:'infer',prompt:input.prompt,state};
  return {type:'finish',state,output:{answer:last.output.answer}};
}` });
const { ref, publisherPin } = verifyAgentPackage(record);

async function trial(id, arm, prompt, expected) {
  const start = performance.now();
  const launched = await action('launch', { kind: 'agent', input: { ref, project: 'grounding', operation: 'check',
    input: { prompt }, initialState: {}, budget: { modelCalls: 1, inputTokens: 700, outputTokens: 48, seconds: 55 } } });
  const stopAt = performance.now() + 55000;
  while (performance.now() < stopAt) {
    const run = stationHistory(owner, launched.id)[0];
    if (run?.state === 'completed') {
      const record = exportRun(owner, launched.id);
      const verified = verifyRun(record, trust);
      assert.equal(verified.metrics.modelCalls, 1);
      assert.equal(verified.metrics.paidInputTokens + verified.metrics.paidOutputTokens, 0);
      const answer = record.payload.run.result.output.answer;
      return { id, arm, expected, answer, correct: answer === expected, wallMs: Math.round(performance.now() - start), verified, record };
    }
    if (['paused', 'failed', 'cancelled'].includes(run?.state)) {
      return { id, arm, expected, correct: false, failure: run.error?.code ?? run.state, missionId: launched.id,
        wallMs: Math.round(performance.now() - start) };
    }
    await delay(100);
  }
  throw Error('Local verification mission timed out: ' + id + '/' + arm);
}

const listener = net.createServer().listen(0, '127.0.0.1');
await once(listener, 'listening');
const port = listener.address().port;
await new Promise((resolve) => listener.close(resolve));
const endpoint = 'http://127.0.0.1:' + port;
const log = fs.openSync(path.join(directory, 'llama-server.log'), 'wx', 0o600);
const model = spawn(path.resolve(values.llama), ['--model', path.resolve(values.weights), '--host', '127.0.0.1',
  '--port', String(port), '--ctx-size', '2048', '--threads', '2', '--parallel', '1', '--n-gpu-layers', '0'],
  { windowsHide: true, stdio: ['ignore', log, log] });
fs.closeSync(log);
let launchError;
model.on('error', (error) => { launchError = error; });
const exited = new Promise((resolve) => model.once('close', resolve));
let station;
try {
  const started = performance.now();
  for (;;) {
    if (launchError || model.exitCode !== null || performance.now() - started >= 35000) {
      throw launchError ?? Error('The pinned CPU model did not start.');
    }
    try { if ((await fetch(endpoint + '/health', { signal: AbortSignal.timeout(850) })).ok) break; } catch { /* The model is loading. */ }
    await delay(160);
  }
  evidence.local.startMs = Math.round(performance.now() - started);
  const saved = await action('model-save', { id: modelId, provider: 'llama', model: modelName, endpoint,
    weights: values.sha256, chatTemplate: true, jsonSchema: schema });
  const sessionTest = await action('model-test', { id: modelId });
  assert.deepEqual(sessionTest, { id: modelId, digest: saved.digest, verified: true, modelCalls: 0 });
  const reloaded = await action('model-connections');
  assert.equal(reloaded[0].digest, saved.digest);
  await action('package-install', { record, publisherPin });
  await action('package-approve', { ref, publisherPin, project: 'grounding', owners: [owner.pin], operations: ['check'],
    commands: [], delegates: [], model: modelId, returns: ['answer'], snapshots: false, holdAfter: 0 });
  station = await startStation(state, { port: 0, headless: true });
  assert.equal(station.op.platform.models.get(modelId)?.digest, saved.digest);
  const smoke = await trial('provider-smoke', 'smoke', 'Return JSON with answer equal to ready. No other fields.', 'ready');
  evidence.local.trials.push(smoke);
  assert.ok(smoke.correct, JSON.stringify({ answer: smoke.answer, failure: smoke.failure }));
  for (const item of cases) for (const arm of ['direct', 'retrieval']) {
    const notes = arm === 'retrieval' ? contexts.get(item.id) : [];
    evidence.local.trials.push(await trial(item.id, arm, question(item.topic, notes), item.expected));
  }
  await station.close();
  station = undefined;
  const removed = await action('model-disconnect', { id: modelId, digest: saved.digest });
  assert.equal(removed.removed, true);
  assert.deepEqual(await action('model-connections'), []);
  await assert.rejects(() => action('model-test', { id: modelId }), { code: 'MODEL_CONNECTION' });
  evidence.local.profile = { saved, sessionTest, reloaded: reloaded[0], removed };
} catch (error) {
  evidence.local.failure = error.message;
  process.exitCode = 1;
} finally {
  try { await station?.close(); }
  finally {
    if (model.exitCode === null && !model.killed) model.kill();
    await exited;
  }
}

if (values['codex-profile']) {
  try {
    const profile = JSON.parse(fs.readFileSync(values['codex-profile'], 'utf8'));
    const connection = await verifyCodexConnection(state, profile);
    assert.equal(connection.auth, 'chatgpt');
    assert.ok(connection.models.some(({ id }) => id === values['codex-model']));
    const tasks = cases.map(({ id, topic }) => ({ id, topic, notes: contexts.get(id).map(({ text }) => text) }));
    const brief = 'For each case, copy the approval code stated for the exact topic in the supplied notes. If missing answer none. ' +
      'Output a compact JSON object mapping each case id to the answer and no prose. Use only the notes.\n' + JSON.stringify(tasks);
    const request = { id: 'approved-grounding-evaluation', model: values['codex-model'], brief };
    const review = await action('codex-review', request);
    assert.ok(owner.identity.verifies(review));
    assert.equal(review.payload.phase, 'completed', review.payload.message);
    assert.equal(review.payload.account, 'chatgpt');
    assert.deepEqual(await action('codex-review-status', { id: request.id }), review);
    assert.deepEqual(await action('codex-review', request), review);
    const text = review.payload.result.output;
    const answers = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''));
    assert.ok(answers && typeof answers === 'object' && !Array.isArray(answers));
    const scores = cases.map(({ id, expected }) => ({ id, expected, answer: answers[id] ?? null, correct: answers[id] === expected }));
    evidence.codex = { model: request.model, account: connection.auth, scores, review, replay: true };
  } catch (error) {
    evidence.codex = { failure: error.message, model: values['codex-model'] };
    process.exitCode = 1;
  }
}
evidence.cases = cases.map(({ id, expected }) => ({ id, expected, suppliedNotes: contexts.get(id).map((note) => note.id) }));
evidence.local.summary = ['direct', 'retrieval'].map((arm) => {
  const runs = evidence.local.trials.filter((row) => row.arm === arm);
  const sum = (field) => runs.reduce((total, row) => total + (row.verified?.metrics[field] ?? 0), 0);
  return { arm, cases: runs.length, correct: runs.filter((row) => row.correct).length,
    failures: runs.filter((row) => row.failure).length, modelCalls: sum('modelCalls'), inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'), paidTokens: sum('paidInputTokens') + sum('paidOutputTokens') };
});
fs.writeFileSync(path.join(directory, 'evidence.json'), JSON.stringify(owner.identity.sign(evidence), null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ local: evidence.local.summary, failure: evidence.local.failure, codex: evidence.codex && {
  model: evidence.codex.model, correct: evidence.codex.scores?.filter(({ correct }) => correct).length, cases: evidence.codex.scores?.length,
  usage: evidence.codex.review && {
    inputTokens: evidence.codex.review.payload.result.inputTokens,
    cacheReadInputTokens: evidence.codex.review.payload.result.cacheReadInputTokens,
    outputTokens: evidence.codex.review.payload.result.outputTokens,
  },
  failure: evidence.codex.failure,
} }));
