import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { recordDigest } from '../src/custody.js';
import { createMaintenanceHost, createModelProvider, evaluateMaintenance, exportRun, openStationProfile, scheduleStationBatch,
  signAgentPackage, startStation, stationAction, stationHistory, verifyAgentPackage, verifyMaintenanceFinding, verifyRun } from '../sdk/index.js';

function scratch(t) {
  const base = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(base, 'superagent-evidence-')));
  t.after(() => {
    assert.equal(path.dirname(root), base);
    assert.match(path.basename(root), /^superagent-evidence-/);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

test('bounded scheduling reserves an eligible host for a scarce resource and honors dependencies', () => {
  const stations = ['desk', 'island'].map((id) => ({ id, cpu: 2, memoryMiB: 4096, slots: 1 }));
  const job = (id, after, deadlineMs, offers) => ({ id, after, deadlineMs, cpu: 1, memoryMiB: 512, offers });
  const offer = (station, durationMs, bytes = 0) => ({ station, durationMs, bytes });
  const jobs = [
    job('index', [], 1000, [offer('desk', 100), offer('island', 160, 4096)]),
    job('restore', [], 65, [offer('desk', 60)]),
    ...Array.from({ length: 18 }, (_, i) => job('check-' + i, ['restore', 'index'], 1000,
      [offer(i % 2 === 0 ? 'desk' : 'island', 20)])),
  ];
  const run = scheduleStationBatch(jobs, stations, { maxNodes: 3000, timeLimitMs: 300 });
  assert.equal(run.baseline.assignments.length, 1);
  assert.equal(run.selected.assignments.length, 20);
  assert.equal(run.selected.bytes, 4096);
  assert.equal(run.selected.makespanMs, 340);
  const fallback = scheduleStationBatch(jobs, stations, { maxNodes: 1 });
  assert.deepEqual(fallback.selected, fallback.baseline);
  assert.equal(fallback.search.limited, true);
  const unavailable = jobs.map((entry) => ({ ...entry, offers: entry.offers.filter(({ station }) => station !== 'desk') }));
  assert.ok(scheduleStationBatch(unavailable, [stations[1]]).selected.unscheduled.includes('restore'));
});

test('independent checks reject an overfit planner edit and sign the meaningful replacement', async (t) => {
  const stateDir = scratch(t);
  const op = openStationProfile(stateDir, { init: 'Maintenance verifier' });
  const root = fileURLToPath(new URL('../', import.meta.url));
  const file = 'src/platform/planner-search.js';
  const raw = fs.readFileSync(path.join(root, file));
  const sourceDigest = createHash('sha256').update(raw).digest('hex');
  const fragment = '  const goalEntries = entriesOf(goal);';
  const make = (requires) => ({ facts: {}, goal: { done: true }, maxSteps: 1, maxCost: 9, maxStates: 2, actions: [
    { id: 'simple', cost: 8, requires: {}, effects: { done: true } },
    { id: 'cheap', cost: 1, requires, effects: { done: true } },
  ] });
  const verifier = { target: [{ id: 'dominated-before-cap', input: make({}),
    expected: { status: 'found', actions: ['cheap'], cost: 1 } }],
  independent: [{ id: 'keep-distinct-preconditions', input: make({ prepared: true }),
    expected: { status: 'found', actions: ['simple'], cost: 8 } }] };
  const candidate = (equivalence) => [
    '  const leastCost = new Map();',
    '  for (const action of model) {',
    '    const key = JSON.stringify(' + equivalence + ');',
    '    if (!leastCost.has(key) || action.cost < leastCost.get(key).cost) leastCost.set(key, action);',
    '  }',
    '  const keep = new Set(leastCost.values());',
    '  for (let index = model.length - 1; index >= 0; index--) if (!keep.has(model[index])) model.splice(index, 1);',
    fragment,
  ].join('\n');
  const approval = { format: 1, entry: 'find-plan', mission: 'planner-dominance', file, sourceDigest,
    fragment, verifierDigest: recordDigest(verifier) };
  const experiment = { root, approval, verifier, candidates: [
    { id: 'effects-only', replacement: candidate('action.effects') },
    { id: 'same-prerequisites', replacement: candidate('[action.requires, action.effects]') },
  ] };
  const record = await evaluateMaintenance(stateDir, experiment);
  const finding = verifyMaintenanceFinding(record, op.pin);
  assert.deepEqual(finding.baseline.map(({ passed }) => passed), [false, true]);
  assert.deepEqual(finding.candidates[0].trial.map(({ passed }) => passed), [true, false]);
  assert.equal(finding.accepted.id, 'same-prerequisites');
  assert.match(finding.accepted.patch, /^diff --git a\/src\/platform\/planner-search\.js/m);
  assert.deepEqual(fs.readFileSync(path.join(root, file)), raw);
  await assert.rejects(evaluateMaintenance(stateDir, { root, approval, verifier: { ...verifier, independent: [] }, candidates: [] }),
    { code: 'MAINTENANCE' });

  const project = 'self-maintenance';
  const host = createMaintenanceHost({ operatorStateDir: stateDir, hostStateDir: path.join(stateDir, 'lab'), project,
    experiments: [experiment] });
  const { commands } = host.describe();
  const packageRecord = signAgentPackage({
    privateKey: generateKeyPairSync('ed25519').privateKey,
    manifest: {
      id: 'workspace.maintainer', version: '1.0.0', title: 'Source maintainer', role: 'agent', runtime: 'quickjs-v1',
      checkpoint: 1, operations: { maintain: { input: commands.evaluate.input, output: commands.evaluate.output } },
      state: { type: 'object', properties: {}, required: [] },
      hosts: { app: { id: host.id, version: host.version }, data: [], cpu: 1, memoryMiB: 16, gpu: false, model: null },
      commands, delegates: {}, limits: { turns: 4, scriptMs: 150 },
    },
    source: 'function main({state,input,last}) { return last ? {type:"finish",state,output:last.output} : ' +
      '{type:"command",name:"evaluate",state,input}; }',
  });
  const { ref, publisherPin } = verifyAgentPackage(packageRecord);
  const action = (name, data) => stationAction(stateDir, name, data);
  let service;
  try {
    await action('package-install', { record: packageRecord, publisherPin });
    await action('package-approve', { ref, publisherPin, project, owners: [op.pin], operations: ['maintain'],
      commands: ['evaluate'], delegates: [], model: null, returns: ['passed', 'selected', 'finding'], snapshots: false, holdAfter: 0 });
    service = await startStation(stateDir, { port: 0, headless: true, applications: [host] });
    const launch = await action('launch', { kind: 'agent',
      input: { ref, project, operation: 'maintain', input: { experiment: approval.mission }, initialState: {} } });
    let finished;
    for (let attempt = 0; attempt < 50; attempt++) {
      const run = stationHistory(op, launch.id)[0];
      if (run.state === 'paused') assert.fail(JSON.stringify(run.error));
      if (run.state === 'completed') { finished = run; break; }
      await delay(100);
    }
    assert.equal(finished?.platform.output.selected, 'same-prerequisites');
    assert.equal(verifyRun(exportRun(op, launch.id), { stations: [op.pin], lighthouses: [] }).metrics.modelCalls, 0);
    const reports = path.join(stateDir, 'lab', 'verified-findings');
    const [saved] = fs.readdirSync(reports);
    const report = JSON.parse(fs.readFileSync(path.join(reports, saved), 'utf8')).payload.report;
    assert.equal(recordDigest(report), finished.platform.output.finding);
    assert.equal(verifyMaintenanceFinding(report, op.pin).accepted.id, 'same-prerequisites');
  } finally {
    await service?.close();
    host.close();
  }
});

test('a local model is selected and metered without paid tokens or duplicate completion', async (t) => {
  const receiptDir = scratch(t);
  const calls = [];
  const model = createModelProvider({
    id: 'local-small', provider: 'llama', model: 'fixture', endpoint: 'http://127.0.0.1:18080', weights: 'a'.repeat(64), chatTemplate: true,
  }, { receiptDir, fetchImpl: async (url, options) => {
    const input = options.body && JSON.parse(options.body);
    calls.push({ route: url.pathname, input, headers: options.headers });
    if (url.pathname === '/health') return Response.json({ status: 'ok' });
    if (url.pathname === '/apply-template') {
      assert.deepEqual(input.messages, [{ role: 'user', content: 'check' }]);
      return Response.json({ prompt: '<local-template>check' });
    }
    if (url.pathname === '/tokenize') {
      assert.deepEqual(input, { content: '<local-template>check', add_special: true, parse_special: true });
      return Response.json({ tokens: [1, 82, 962] });
    }
    return Response.json({ content: '{"verified":true}', tokens_evaluated: 3, tokens_predicted: 4 });
  } });
  assert.equal((await model.probe()).verified, false);
  assert.equal(await model.countTokens('check'), 3);
  const request = { key: 'b'.repeat(64), prompt: 'check', maxOutputTokens: 6 };
  const response = await model.invoke(request);
  assert.deepEqual(response, { output: { verified: true }, inputTokens: 3, outputTokens: 4, paidInputTokens: 0, paidOutputTokens: 0 });
  assert.deepEqual(await model.invoke(request), response);
  const completion = calls.filter(({ route }) => route === '/completion');
  assert.equal(completion.length, 1);
  assert.equal(calls.filter(({ route }) => route === '/tokenize').length, 1);
  assert.deepEqual(completion[0].input.prompt, [1, 82, 962]);
  assert.equal(completion[0].headers.authorization, undefined);
});
