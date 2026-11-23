import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openStationProfile, stationAction } from '../sdk/index.js';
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
