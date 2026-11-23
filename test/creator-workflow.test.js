import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import {
  createCreatorHost, exportRun, openStationProfile, startStation, stationAction, stationHistory, verifyRun,
} from '../sdk/index.js';
import { advanceOperatorRun } from '../src/operator-run.js';
import { createHostRuntime } from '../src/platform/store.js';

const triage = {
  id: 'shipment-triage', goal: 'Classify shipments. When "label printed" label delayed. Otherwise review.',
  cases: [
    { input: { text: 'Label Printed at noon' }, expected: { label: 'delayed' } },
    { input: { text: 'Shipping label was printed' }, expected: { label: 'review' } },
  ],
};
const search = {
  id: 'library-search', goal: 'Rank recovery instructions and return the top 1.',
  cases: [
    { input: { query: 'archive outage', documents: [{ id: 'wrong', text: 'browser outage' }, { id: 'right', text: 'archive outage procedure' }] },
      expected: { ids: ['right'] } },
    { input: { query: 'replica', documents: [{ id: 'archive', text: 'renew license' }] }, expected: { ids: [] } },
  ],
};

function fixture(t) {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, 'superagent-creator-test-'));
  t.after(() => {
    if (path.dirname(fs.realpathSync(root)) === parent && path.basename(root).startsWith('superagent-creator-test-')) {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 60 });
    }
  });
  const op = openStationProfile(root, { init: 'Creator Test' });
  return { root, op, act: (name, input) => stationAction(root, name, input) };
}

async function settled(op, id) {
  for (let tries = 0; tries < 200; tries++) {
    const run = stationHistory(op, id)[0];
    if (run.state === 'completed') return run;
    if (['paused', 'cancelled', 'unverified'].includes(run.state)) throw Error(JSON.stringify(run.error ?? run.state));
    await delay(70);
  }
  throw Error('Creator mission did not settle.');
}

async function previewAndLaunch(act, spec, profile) {
  const preview = await act('creator-preview', spec);
  assert.equal(preview.state, 'review', JSON.stringify(preview));
  assert.equal(preview.selected.id, profile);
  return act('creator-launch', { preview: preview.preview });
}

test('installed Creator authoring flow pins instructions, verifies two packages and runs both children', async (t) => {
  const { root, op, act } = fixture(t);
  await act('creator-setup');
  const service = await startStation(root, { creator: true, port: 0 });
  try {
    const pending = await act('creator-preview', { ...triage, goal: 'Do not classify or search this.' });
    assert.equal(pending.state, 'clarification');
    await assert.rejects(act('creator-preview', { ...search, profile: 'rules-v1' }), { code: 'CREATOR_PROFILE' });
    await assert.rejects(act('creator-preview', { ...search, cases: [search.cases[0], search.cases[0]] }), /distinct/);
    const review = await act('creator-preview', triage);
    const changed = structuredClone(review.preview);
    changed.payload.spec = '{}';
    await assert.rejects(act('creator-launch', { preview: changed }), { code: 'CREATOR_PREVIEW' });
    for (const [spec, profile] of [[triage, 'rules-v1'], [search, 'bm25-v1']]) {
      const run = await previewAndLaunch(act, spec, profile);
      const saved = await settled(op, run.id);
      const reviewed = await act('creator-review', { id: run.id });
      assert.equal(reviewed.profile.id, profile);
      assert.equal(reviewed.verification.agentId, run.agentId);
      assert.equal(reviewed.verification.metrics.modelCalls, 0);
      assert.equal(verifyRun(exportRun(op, saved.id), reviewed.trust).outcome, 'completed');
      await assert.rejects(act('creator-install', { id: run.id, artifact: '0'.repeat(64) }), /exact artifact/);
      const child = await act('creator-install', { id: run.id, artifact: reviewed.artifact });
      const started = await act('launch', { kind: 'agent',
        input: { ref: child.ref, operation: child.operation, project: child.project, initialState: child.initialState,
          input: spec.cases[0].input } });
      const completed = await settled(op, started.id);
      assert.deepEqual(completed.runRecord.payload.run.result.output, spec.cases[0].expected);
      assert.equal(verifyRun(completed.runRecord, { stations: [op.pin], lighthouses: [] }).metrics.modelCalls, 0);
    }
  } finally { await service.close(); }
});

test('a restarted Creator reuses the native build checkpoint under the original Passport', async (t) => {
  const { root, op, act } = fixture(t);
  await act('creator-setup');
  const run = await previewAndLaunch(act, triage, 'rules-v1');
  const host = createCreatorHost(root);
  op.platform = createHostRuntime({ applications: [host] });
  let stopped;
  try {
    for (let attempt = 0; attempt < 7; attempt++) {
      await advanceOperatorRun(op, 'runs', run.id);
      stopped = stationHistory(op, run.id)[0];
      if (stopped.platform?.turn === 1) break;
      if (stopped.error) throw Error(JSON.stringify(stopped.error));
    }
    assert.equal(stopped.platform.turn, 1);
    assert.equal(host.snapshot('creator').revision, 1);
  } finally { host.close(); }
  const service = await startStation(root, { creator: true, headless: true, port: 0 });
  try {
    const after = await settled(op, run.id);
    assert.equal(after.agentId, stopped.agentId);
    assert.deepEqual(after.passport, stopped.passport);
    const reopened = service.op.platform.hosts.get('superagent-creator@1.0.0');
    assert.equal(reopened.snapshot('creator').revision, 1);
    assert.equal((await act('creator-review', { id: run.id })).verification.turns, 2);
  } finally { await service.close(); }
});

test('model-assisted Creator gates learned skills on new checks, pins them, and can roll back', async (t) => {
  const { root, op, act } = fixture(t);
  const recipe = { kind: 'triage', rules: [{ label: 'delayed', terms: ['label printed'] }], fallback: 'review' };
  const model = { id: 'creator-test-model', bytes: 0, digest: '1'.repeat(64),
    probe: async () => ({ loaded: true, accelerator: 'cpu', digest: '1'.repeat(64) }),
    countTokens: async () => 40,
    invoke: async ({ prompt }) => {
      assert.match(prompt, /shipment labels/i);
      assert.doesNotMatch(prompt, /at noon|Shipping label was printed/);
      return { output: recipe, inputTokens: 40, outputTokens: 30, paidInputTokens: 0, paidOutputTokens: 0 };
    } };
  await act('creator-setup');
  await act('creator-setup', { model: model.id });
  const novel = { ...triage, goal: 'Classify shipment labels by the exact phrase "label printed" as delayed. Use review as fallback.', model: model.id };
  const first = await startStation(root, { creator: true, headless: true, port: 0, models: [model] });
  let learned;
  let queued;
  try {
    const run = await previewAndLaunch(act, novel, 'rules-v1');
    await settled(op, run.id);
    const review = await act('creator-review', { id: run.id });
    assert.equal(review.verification.metrics.modelCalls, 1);
    const skill = 'shipment-rules';
    const heldout = [
      { input: { text: 'Label printed by another Station' }, expected: { label: 'delayed' } },
      { input: { text: 'Labels printed last week' }, expected: { label: 'review' } },
    ];
    await assert.rejects(act('creator-skill-promote', { id: run.id, skill, expectedRevision: 0, cases: triage.cases }), /held-out/);
    learned = await act('creator-skill-promote', { id: run.id, skill, expectedRevision: 0, cases: heldout });
    assert.equal(learned.active, 1);
    const conflictingRecipe = { kind: 'triage', rules: [{ label: 'delayed', terms: ['invoice written'] }], fallback: 'review' };
    const replacement = await previewAndLaunch(act, { ...triage, id: 'candidate-replacement', recipe: conflictingRecipe, cases: [
      { input: { text: 'Invoice written on Monday' }, expected: { label: 'delayed' } },
      { input: { text: 'Invoice pending on Monday' }, expected: { label: 'review' } },
    ] }, 'rules-v1');
    await settled(op, replacement.id);
    await assert.rejects(act('creator-skill-promote', { id: replacement.id, skill, expectedRevision: 1, cases: [
      { input: { text: 'Invoice written elsewhere' }, expected: { label: 'delayed' } },
      { input: { text: 'Invoice received elsewhere' }, expected: { label: 'review' } },
    ] }), { code: 'CREATOR_SKILL_CONFLICT' });
    const preview = await act('creator-preview', { ...novel, id: 'repeat-shipment', model: null, skill, cases: heldout, offline: true });
    queued = await act('creator-launch', { preview: preview.preview });
    await act('creator-skill-rollback', { skill, expectedRevision: 1, revision: 0 });
  } finally { await first.close(); }
  const offline = await startStation(root, { creator: true, headless: true, port: 0 });
  try {
    await settled(op, queued.id);
    assert.equal((await act('creator-review', { id: queued.id })).verification.metrics.modelCalls, 0);
    const skills = await act('creator-skills');
    assert.equal(skills[learned.id].active, 0);
    assert.equal(skills[learned.id].versions.length, 1);
  } finally { await offline.close(); }
});
