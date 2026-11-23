import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordDigest } from '../src/custody.js';
import { openOperator } from '../src/operator-store.js';
import { operatorAction as stationAction } from '../src/operator-service.js';

// Each stationAction call reopens the operator and project from disk, so a
// sequence of calls already crosses the same boundary a process restart does.

function station(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'superagent-continue-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  openOperator(root, { init: 'Continuation test' });
  return root;
}

async function projectWithIntent(root, id = 'alpha') {
  await stationAction(root, 'project-create', { id, title: 'Project ' + id });
  const preview = await stationAction(root, 'intent-preview', {
    projectId: id, intent: { request: 'Build the uploader retry path', mode: 'build' },
  });
  return stationAction(root, 'intent-approve', { preview });
}

function handoff(root, projectId = 'alpha', task = 'Continue the uploader retry path') {
  return stationAction(root, 'project-handoff', { projectId, selection: { task } });
}

const read = (root, projectId = 'alpha') => stationAction(root, 'project-read', { projectId });
const tasks = (project) => project.entries.filter(({ kind }) => kind === 'task');

// Independent statement of the ID rule: the first 128 bits of the signed
// payload digest, formatted as a version 8 UUID.
function expectedSessionId(record) {
  const d = recordDigest(record.payload);
  const variant = ((parseInt(d[16], 16) & 0x3) | 0x8).toString(16);
  return `session-${d.slice(0, 8)}-${d.slice(8, 12)}-8${d.slice(13, 16)}-${variant}${d.slice(17, 20)}-${d.slice(20, 32)}`;
}

test('first application stores one task with an ID derived from the signed payload', async (t) => {
  const root = station(t);
  const intent = await projectWithIntent(root);
  const { record, revision } = await handoff(root);

  const result = await stationAction(root, 'project-continue', { projectId: 'alpha', record });
  assert.deepEqual(result, {
    sessionId: expectedSessionId(record), intentId: intent.id, projectId: 'alpha',
    fromRevision: revision, task: 'Continue the uploader retry path',
  });

  const project = await read(root);
  assert.equal(project.revision, revision + 1);
  assert.deepEqual(tasks(project), [{
    id: result.sessionId, revision: revision + 1, kind: 'task', text: 'Continue the uploader retry path',
    source: { kind: 'owner', ref: openOperator(root).pin }, scope: { kind: 'project' }, links: [intent.id],
  }]);
});

test('retrying the same preview returns the same result without a duplicate task', async (t) => {
  const root = station(t);
  await projectWithIntent(root);
  const { record } = await handoff(root);

  const first = await stationAction(root, 'project-continue', { projectId: 'alpha', record });
  const before = await read(root);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    assert.deepEqual(await stationAction(root, 'project-continue', { projectId: 'alpha', record }), first);
  }
  // A structurally cloned record, as a client would resend it, is the same preview.
  const resent = JSON.parse(JSON.stringify(record));
  assert.deepEqual(await stationAction(root, 'project-continue', { projectId: 'alpha', record: resent }), first);
  assert.deepEqual(await read(root), before);
  assert.equal(tasks(before).length, 1);
});

test('a retry after restart and after later project writes returns the same result', async (t) => {
  const root = station(t);
  await projectWithIntent(root);
  const { record } = await handoff(root);
  const first = await stationAction(root, 'project-continue', { projectId: 'alpha', record });

  await stationAction(root, 'project-entry', {
    projectId: 'alpha', expectedRevision: first.fromRevision + 1,
    entry: { id: 'note-1', kind: 'evidence', text: 'Retry path drafted.', scope: { kind: 'project' } },
  });

  // A fresh module instance stands in for a new process loading the handler.
  const restarted = await import('../src/workspace/operator.js?restart=' + randomUUID());
  assert.deepEqual(await restarted.workspaceAction(root, 'project-continue', { projectId: 'alpha', record }), first);
  assert.deepEqual(await stationAction(root, 'project-continue', { projectId: 'alpha', record }), first);

  const project = await read(root);
  assert.equal(project.revision, first.fromRevision + 2);
  assert.equal(tasks(project).length, 1);
});

test('concurrent applications of one preview store a single task', async (t) => {
  const root = station(t);
  await projectWithIntent(root);
  const { record } = await handoff(root);
  const expected = expectedSessionId(record);

  const settled = await Promise.allSettled([1, 2, 3].map(() =>
    stationAction(root, 'project-continue', { projectId: 'alpha', record })));
  for (const outcome of settled) {
    if (outcome.status === 'fulfilled') assert.equal(outcome.value.sessionId, expected);
    else assert.equal(outcome.reason.code, 'BUSY', outcome.reason.message);
  }
  assert.ok(settled.some(({ status }) => status === 'fulfilled'));
  const retry = await stationAction(root, 'project-continue', { projectId: 'alpha', record });
  assert.equal(retry.sessionId, expected);
  assert.deepEqual(tasks(await read(root)).map(({ id }) => id), [expected]);
});

test('distinct previews produce distinct continuations', async (t) => {
  const root = station(t);
  await projectWithIntent(root);
  const first = await handoff(root, 'alpha', 'Continue the uploader retry path');
  const a = await stationAction(root, 'project-continue', { projectId: 'alpha', record: first.record });
  const second = await handoff(root, 'alpha', 'Review the uploader retry path');
  const b = await stationAction(root, 'project-continue', { projectId: 'alpha', record: second.record });
  assert.notEqual(a.sessionId, b.sessionId);
  assert.equal(b.fromRevision, a.fromRevision + 1);
  assert.deepEqual(tasks(await read(root)).map(({ id }) => id), [a.sessionId, b.sessionId]);
});

test('a previously unused stale preview is still rejected', async (t) => {
  const root = station(t);
  await projectWithIntent(root);
  const { record, revision } = await handoff(root);
  await stationAction(root, 'project-entry', {
    projectId: 'alpha', expectedRevision: revision,
    entry: { id: 'note-1', kind: 'evidence', text: 'Project moved on.', scope: { kind: 'project' } },
  });

  await assert.rejects(stationAction(root, 'project-continue', { projectId: 'alpha', record }), { code: 'STALE' });
  const project = await read(root);
  assert.equal(project.revision, revision + 1);
  assert.equal(tasks(project).length, 0);
});

test('signature, preview kind and project binding are still enforced', async (t) => {
  const root = station(t);
  await projectWithIntent(root, 'alpha');
  await projectWithIntent(root, 'beta');
  const { record } = await handoff(root, 'alpha');
  const before = await read(root);

  const tampered = structuredClone(record);
  tampered.payload.handoff.task = 'Delete the uploader';
  await assert.rejects(stationAction(root, 'project-continue', { projectId: 'alpha', record: tampered }),
    { code: 'WORKSPACE' });

  const foreign = openOperator(station(t)).identity.sign(record.payload);
  await assert.rejects(stationAction(root, 'project-continue', { projectId: 'alpha', record: foreign }),
    { code: 'WORKSPACE' });

  const intentPreview = await stationAction(root, 'intent-preview', {
    projectId: 'alpha', intent: { request: 'Build the uploader retry path', mode: 'build' },
  });
  await assert.rejects(stationAction(root, 'project-continue', { projectId: 'alpha', record: intentPreview }),
    { code: 'WORKSPACE', message: 'Approve the current preview of this operation.' });

  await assert.rejects(stationAction(root, 'project-continue', { projectId: 'beta', record }),
    { code: 'WORKSPACE', message: 'Open the project that owns this continuation.' });

  assert.deepEqual(await read(root), before);
  assert.equal(tasks(await read(root, 'beta')).length, 0);
});

test('caller-supplied IDs never replace the signed preview', async (t) => {
  const root = station(t);
  await projectWithIntent(root);
  const { record } = await handoff(root);
  const chosen = 'session-' + randomUUID();

  await assert.rejects(stationAction(root, 'project-continue', { projectId: 'alpha', sessionId: chosen }),
    { code: 'WORKSPACE' });
  const result = await stationAction(root, 'project-continue', { projectId: 'alpha', record, sessionId: chosen });
  assert.equal(result.sessionId, expectedSessionId(record));
  assert.notEqual(result.sessionId, chosen);
});

test('an incompatible saved entry at the derived ID is reported as a collision', async (t) => {
  const root = station(t);
  const intent = await projectWithIntent(root);
  const { record, revision } = await handoff(root);
  const sessionId = expectedSessionId(record);

  // Occupies the derived ID after the handoff, so the unused preview would be
  // stale as well; the collision must be detected first.
  await stationAction(root, 'project-entry', {
    projectId: 'alpha', expectedRevision: revision,
    entry: { id: sessionId, kind: 'task', text: 'Some other task', scope: { kind: 'project' }, links: [intent.id] },
  });
  const before = await read(root);
  await assert.rejects(stationAction(root, 'project-continue', { projectId: 'alpha', record }),
    { code: 'WORKSPACE', message: 'This continuation ID belongs to another saved entry.' });
  assert.deepEqual(await read(root), before);
});

test('old random-ID sessions and other entries are preserved', async (t) => {
  const root = station(t);
  const intent = await projectWithIntent(root);
  const legacyId = 'session-' + randomUUID();
  const legacy = await stationAction(root, 'project-entry', {
    projectId: 'alpha', expectedRevision: 1,
    entry: { id: legacyId, kind: 'task', text: 'Earlier continuation', scope: { kind: 'project' }, links: [intent.id] },
  });
  const { record } = await handoff(root);
  const result = await stationAction(root, 'project-continue', { projectId: 'alpha', record });
  await stationAction(root, 'project-continue', { projectId: 'alpha', record });

  const project = await read(root);
  assert.deepEqual(project.entries.find(({ id }) => id === legacyId), legacy);
  assert.deepEqual(tasks(project).map(({ id }) => id), [legacyId, result.sessionId]);
  assert.deepEqual((await stationAction(root, 'workspace-list', {})).projects,
    [{ id: 'alpha', title: 'Project alpha', revision: 3 }]);
});
