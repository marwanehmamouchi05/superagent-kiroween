import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openStationProfile, signAgentPackage, startStation, stationAction, stationHistory, verifyAgentPackage } from '../sdk/index.js';
import { setTimeout as delay } from 'node:timers/promises';
import { WORKSPACE_CONTEXT_PROFILES } from '../src/workspace/context.js';

function makeStation(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'superagent-environment-intelligence-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  openStationProfile(root, { init: 'Environment Intelligence Check' });
  return root;
}

async function prepare(root) {
  const projectId = 'archive-operations';
  await stationAction(root, 'project-create', { id: projectId, title: 'Archive Operations' });
  const preview = await stationAction(root, 'intent-preview', {
    projectId,
    intent: { request: 'Test our approved checkpoint procedure and report the evidence.' },
  });
  const intent = await stationAction(root, 'intent-approve', { preview });
  return { projectId, intent };
}

async function append(root, projectId, entry) {
  const project = await stationAction(root, 'project-read', { projectId });
  return stationAction(root, 'project-entry', { projectId, expectedRevision: project.revision, entry });
}

function evidence(id, text, extra = {}) {
  return { id, kind: 'evidence', text, scope: { kind: 'project' }, ...extra };
}

test('the Station workflow ranks relevant evidence and pins the profile in the signed continuation', async (t) => {
  const root = makeStation(t);
  const { projectId, intent } = await prepare(root);
  await append(root, projectId, evidence('retired-checkpoint', 'lighthouse checkpoint obsolete procedure'));
  await append(root, projectId, evidence('approved-checkpoint', 'lighthouse checkpoint evidence signed', { supersedes: 'retired-checkpoint' }));
  await append(root, projectId, evidence('recent-bulletin', 'lighthouse checkpoint bulletin ' + 'meeting notes and unrelated updates '.repeat(43)));
  const lexical = await stationAction(root, 'project-context', { projectId, selection: { query: 'lighthouse checkpoint' } });
  assert.equal(lexical.entries.find(({ kind }) => kind === 'evidence').id, 'recent-bulletin');
  const query = { query: 'lighthouse checkpoint', profile: WORKSPACE_CONTEXT_PROFILES.bm25 };
  const before = await stationAction(root, 'project-context', { projectId, selection: query });
  await append(root, projectId, evidence('agent-private', 'lighthouse checkpoint lighthouse checkpoint private',
    { scope: { kind: 'agent', id: 'other-agent' } }));
  const after = await stationAction(root, 'project-context', { projectId, selection: query });
  assert.deepEqual(before.entries, after.entries);
  assert.deepEqual(before.omitted, after.omitted);
  assert.equal(after.entries.find(({ kind }) => kind === 'evidence').id, 'approved-checkpoint');
  assert.ok(![...after.entries, ...after.omitted].some(({ id }) => ['retired-checkpoint', 'agent-private'].includes(id)));
  assert.ok(after.characters <= 12_000);

  const handoff = await stationAction(root, 'project-handoff', { projectId, selection: {
    task: 'Check lighthouse checkpoint', profile: WORKSPACE_CONTEXT_PROFILES.bm25, intentId: intent.id,
  } });
  assert.equal(handoff.record.payload.handoff.context.profile, WORKSPACE_CONTEXT_PROFILES.bm25);
  const approved = await stationAction(root, 'project-continue', { projectId, record: handoff.record });
  assert.equal(approved.intentId, intent.id);
  const modified = structuredClone(handoff.record);
  modified.payload.handoff.context.profile = WORKSPACE_CONTEXT_PROFILES.lexical;
  await assert.rejects(() => stationAction(root, 'project-continue', { projectId, record: modified }));
});

test('the local semantic profile receives only active, permitted documents', async (t) => {
  const root = makeStation(t);
  const { projectId } = await prepare(root);
  await append(root, projectId, evidence('expired', 'retired archive procedure'));
  await append(root, projectId, evidence('replacement', 'fresh archive procedure', { supersedes: 'expired' }));
  await append(root, projectId, evidence('private', 'private asset record', { scope: { kind: 'agent', id: 'reader' } }));
  const selection = { query: 'archive directions', profile: WORKSPACE_CONTEXT_PROFILES.semantic };
  const data = { projectId, selection };
  await assert.rejects(() => stationAction(root, 'project-context', data), /configure an approved local semantic encoder/);
  let invoked = false;
  const result = await stationAction(root, 'project-context', data, {
    semanticRanker: { async rank({ documents }) {
      invoked = true;
      assert.ok(documents.includes('fresh archive procedure'));
      assert.ok(!documents.includes('retired archive procedure'));
      assert.ok(!documents.includes('private asset record'));
      return documents.map(() => 0.8);
    } },
  });
  assert.ok(invoked);
  assert.equal(result.profile, WORKSPACE_CONTEXT_PROFILES.semantic);
  assert.equal(result.entries.find(({ kind }) => kind === 'evidence').id, 'replacement');
});

test('Creator asks for clarification when the supported goal and procedure are unclear', async (t) => {
  const root = makeStation(t);
  const result = await stationAction(root, 'creator-preview', {
    id: 'unfamiliar-operation',
    goal: 'Work out what was intended or ask for the desired output.',
    cases: [{ input: { text: 'alpha' }, expected: { label: 'first' } },
      { input: { text: 'beta' }, expected: { label: 'second' } }],
  });
  assert.equal(result.state, 'clarification');
  assert.ok(result.question.length > 0);
});

test('an owner can share selected signed findings without widening agent or mission memory', { timeout: 14000 }, async (t) => {
  const root = makeStation(t);
  const { projectId } = await prepare(root);
  const op = openStationProfile(root);
  const action = (name, data) => stationAction(root, name, data);
  const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
  const text = { type: 'string', maxLength: 64 };
  const record = signAgentPackage({ privateKey: op.identity.privateKey, manifest: {
    id: 'archive.finding', version: '1.0.0', title: 'Archive finding', role: 'agent', runtime: 'quickjs-v1', checkpoint: 1,
    operations: { verify: { input: object({}), output: object({ name: text, working: text }) } }, state: object({}),
    hosts: { app: null, cpu: 1, memoryMiB: 16, gpu: false, model: null, data: [] },
    commands: {}, delegates: {}, limits: { turns: 3, scriptMs: 150 },
  }, source: 'function main({state}) { return {type:"finish",state,output:{name:"Recovery instructions",working:"private notes"}}; }' });
  const { ref, publisherPin } = verifyAgentPackage(record);
  await action('package-install', { record, publisherPin });
  await action('package-approve', { ref, publisherPin, project: projectId, owners: [op.pin], operations: ['verify'],
    commands: [], delegates: [], model: null, returns: ['name'], snapshots: false, holdAfter: 0 });
  const node = await startStation(root, { headless: true, port: 0 });
  try {
    const run = await action('launch', { kind: 'agent', input: { ref, operation: 'verify', project: projectId, input: {}, initialState: {} } });
    let state;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      state = stationHistory(op, run.id)[0];
      if (state.state === 'completed' || state.state === 'paused') break;
      await delay(80);
    }
    assert.equal(state.state, 'completed', JSON.stringify(state.error));
    const request = { projectId, sourceRun: run.id, fields: ['name'], scope: 'agent' };
    await assert.rejects(action('project-finding-preview', { ...request, fields: ['working'] }), { code: 'WORKSPACE' });
    await action('project-create', { id: 'different-project', title: 'Different project' });
    await assert.rejects(action('project-finding-preview', { ...request, projectId: 'different-project' }), { code: 'WORKSPACE' });
    const preview = await action('project-finding-preview', request);
    const permission = { projectId, preview };
    const saved = await action('project-finding-approve', permission);
    assert.deepEqual(await action('project-finding-approve', permission), saved);
    assert.equal(saved.source.kind, 'mission');
    assert.equal(saved.scope.id, run.agentId);
    const retrieve = (selection) => action('project-context', { projectId, selection: { query: 'Recovery instructions', ...selection } });
    assert.ok(!(await retrieve({})).entries.some(({ id }) => id === saved.id));
    assert.ok((await retrieve({ agentId: run.agentId })).entries.some(({ id }) => id === saved.id));
    const shared = await action('project-finding-preview', { ...request, scope: 'project' });
    await action('project-finding-approve', { projectId, preview: shared });
    assert.ok((await retrieve({})).entries.some(({ text }) => text === '{"name":"Recovery instructions"}'));
    assert.ok(!JSON.stringify(await retrieve({ agentId: run.agentId })).includes('private notes'));
  } finally { await node.close(); }
});
