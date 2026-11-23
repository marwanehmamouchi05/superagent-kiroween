import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { recordDigest } from '../src/custody.js';
import { createModelProvider, evaluateMaintenance, openStationProfile, scheduleStationBatch, verifyMaintenanceFinding } from '../sdk/index.js';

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
  const record = await evaluateMaintenance(stateDir, { root, approval, verifier, candidates: [
    { id: 'effects-only', replacement: candidate('action.effects') },
    { id: 'same-prerequisites', replacement: candidate('[action.requires, action.effects]') },
  ] });
  const finding = verifyMaintenanceFinding(record, op.pin);
  assert.deepEqual(finding.baseline.map(({ passed }) => passed), [false, true]);
  assert.deepEqual(finding.candidates[0].trial.map(({ passed }) => passed), [true, false]);
  assert.equal(finding.accepted.id, 'same-prerequisites');
  assert.match(finding.accepted.patch, /^diff --git a\/src\/platform\/planner-search\.js/m);
  assert.deepEqual(fs.readFileSync(path.join(root, file)), raw);
  await assert.rejects(evaluateMaintenance(stateDir, { root, approval, verifier: { ...verifier, independent: [] }, candidates: [] }),
    { code: 'MAINTENANCE' });
});

test('a local model is selected and metered without paid tokens or duplicate completion', async (t) => {
  const receiptDir = scratch(t);
  const calls = [];
  const model = createModelProvider({
    id: 'local-small', provider: 'llama', model: 'fixture', endpoint: 'http://127.0.0.1:18080', weights: 'a'.repeat(64),
  }, { receiptDir, fetchImpl: async (url, options) => {
    const input = options.body && JSON.parse(options.body);
    calls.push({ route: url.pathname, input, headers: options.headers });
    if (url.pathname === '/health') return Response.json({ status: 'ok' });
    if (url.pathname === '/tokenize') return Response.json({ tokens: [1, 82, 962] });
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
  assert.deepEqual(completion[0].input.prompt, [1, 82, 962]);
  assert.equal(completion[0].headers.authorization, undefined);
});
