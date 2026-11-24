import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import {
  exportRun, openStationProfile, signAgentPackage, startStation, stationAction, stationHistory, verifyAgentPackage, verifyRun,
} from '../sdk/index.js';

test('the operator approves intent and a Dot revision, resumes context, and runs the pinned version', { timeout: 12000 }, async () => {
  const base = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(base, 'superagent-workspace-')));
  const state = openStationProfile(root, { init: 'Private workspace' });
  const action = (name, data) => stationAction(root, name, data);
  let service;
  try {
    const project = await action('project-create', { id: 'books', title: 'Book inventory' });
    const demo = await action('intent-preview', { projectId: project.id, intent: { request: 'Test the inventory lookup.' } });
    assert.equal(demo.payload.brief.mode, 'test');
    const testIntent = await action('intent-approve', { preview: demo });
    await assert.rejects(action('intent-approve', { preview: demo }), { code: 'STALE' });
    const correction = await action('intent-preview', { projectId: project.id, supersedes: testIntent.id,
      intent: { request: 'Build the approved lookup.', constraints: ['Keep file contents on this Station.'] } });
    const buildIntent = await action('intent-approve', { preview: correction });
    const previous = await action('project-context', { projectId: project.id, selection: { intentId: testIntent.id, maxChars: 2048 } });
    assert.equal(previous.entries[0].brief.mode, 'test');
    const continuation = await action('project-handoff', { projectId: project.id, selection: { task: 'Lookup next inventory record' } });
    assert.equal(continuation.intent.id, buildIntent.id);
    const resumed = await action('project-continue', { projectId: project.id, record: continuation.record });
    assert.equal(resumed.intentId, buildIntent.id);
    assert.ok(resumed.sessionId.startsWith('session-'));

    const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
    const text = object({ name: { type: 'string', maxLength: 32 } });
    const record = signAgentPackage({
      privateKey: generateKeyPairSync('ed25519').privateKey,
      manifest: {
        id: 'operator.book-lookup', version: '1.0.0', title: 'Book lookup', role: 'agent', runtime: 'quickjs-v1',
        checkpoint: 1, operations: { lookup: { input: text, output: text } }, state: object({}),
        hosts: { app: null, data: [], cpu: 1, memoryMiB: 16, gpu: false, model: null },
        commands: {}, delegates: {}, limits: { turns: 4, scriptMs: 150 },
      },
      source: 'function main({input,state}) { return {type:"finish",state,output:{name:input.name}}; }',
    });
    const { publisherPin, ref } = verifyAgentPackage(record);
    await action('package-install', { record, publisherPin });
    await action('package-approve', { ref, publisherPin, project: project.id, owners: [state.pin], operations: ['lookup'],
      commands: [], delegates: [], model: null, returns: ['name'], snapshots: false, holdAfter: 0 });
    async function saveDot(revision, name) {
      const preview = await action('dot-preview', { id: 'librarian', title: 'Librarian', revision, request: {
        kind: 'agent', input: { ref, operation: 'lookup', project: project.id, input: { name }, initialState: {} },
      } });
      return action('dot-approve', { preview });
    }
    const first = await saveDot(0, 'first');
    await assert.rejects(action('dot-launch', { id: first.id, revision: 1, intentId: testIntent.id }), { code: 'WORKSPACE' });
    const run = await action('dot-launch', { id: first.id, revision: 1, intentId: buildIntent.id });
    const cancellation = await action('dot-launch', { id: first.id, revision: 1, intentId: buildIntent.id });
    await action('cancel', { id: cancellation.id });
    const second = await saveDot(1, 'second');
    assert.equal(second.dotId, first.dotId);
    assert.equal(second.revision, 2);
    service = await startStation(root, { port: 0 });
    const schedule = await action('batch-preview', { jobs: [
      { id: 'first-lookup', estimatedMs: 240, request: first.request },
      { id: 'second-lookup', after: ['first-lookup'], estimatedMs: 120, request: second.request },
    ] });
    assert.equal(schedule.payload.comparison.selected.makespanMs, 360);
    assert.equal(schedule.payload.jobs[0].offers[0].offer.payload.type, 'platform-offer');
    assert.equal(schedule.payload.jobs[0].offers[0].station, state.pin);
    let complete;
    for (let attempt = 0; attempt < 40; attempt++) {
      const current = stationHistory(state, run.id)[0];
      if (current.state === 'paused') assert.fail(JSON.stringify(current.error));
      if (current.state === 'completed') { complete = current; break; }
      await delay(100);
    }
    assert.equal(complete?.workspace.revision, 1);
    assert.equal(complete.workspace.intentId, buildIntent.id);
    assert.deepEqual(complete.platform.output, { name: 'first' });
    assert.equal(verifyRun(exportRun(state, run.id), { stations: [state.pin], lighthouses: [] }).metrics.modelCalls, 0);
    for (let attempt = 0; attempt < 40; attempt++) {
      if (stationHistory(state, cancellation.id)[0].state === 'cancelled') break;
      await delay(100);
    }
    assert.equal(stationHistory(state, cancellation.id)[0].state, 'cancelled');
    await assert.rejects(action('skill-preview', { id: 'cancelled-skill', title: 'Cancelled lookup',
      sourceRun: cancellation.id, revision: 0 }), { code: 'WORKSPACE' });
    const evidence = await action('skill-preview', { id: 'lookup-skill', title: 'Verified lookup',
      sourceRun: run.id, revision: 0 });
    assert.equal(evidence.payload.evidence.missionId, run.id);
    const skill = await action('skill-approve', { preview: evidence });
    const reused = await action('skill-launch', { id: skill.id, revision: skill.revision, input: { name: 'next-record' } });
    let reusedResult;
    for (let attempt = 0; attempt < 40; attempt++) {
      const current = stationHistory(state, reused.id)[0];
      if (current.state === 'paused') assert.fail(JSON.stringify(current.error));
      if (current.state === 'completed') { reusedResult = current; break; }
      await delay(100);
    }
    assert.deepEqual(reusedResult?.platform.output, { name: 'next-record' });
    assert.equal(reusedResult.workspace.origin.missionId, run.id);
    assert.equal(verifyRun(exportRun(state, reused.id), { stations: [state.pin], lighthouses: [] }).metrics.modelCalls, 0);
  } finally {
    await service?.close();
    assert.equal(path.dirname(root), base);
    assert.match(path.basename(root), /^superagent-workspace-/);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an operator can save a model exchange as evidence and retrieve it in a later session', async () => {
  const base = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(base, 'superagent-consult-')));
  const state = openStationProfile(root, { init: 'Model consultation' });
  let service;
  try {
    await stationAction(root, 'project-create', { id: 'records', title: 'Records' });
    const model = { id: 'approved-local', digest: 'a'.repeat(64), bytes: 0,
      probe: async () => ({ loaded: true, digest: 'a'.repeat(64), verified: false }),
      countTokens: async () => 14, invoke: async ({ prompt }) => {
        assert.match(prompt, /What belongs in the archive/);
        return { output: 'Use release records.\nCheck their signatures.', inputTokens: 14, outputTokens: 8,
          paidInputTokens: 0, paidOutputTokens: 0 };
      },
    };
    service = await startStation(root, { port: 0, models: [model] });
    const url = new URL(fs.readFileSync(state.identity.file('operator-link.txt'), 'utf8').trim());
    const response = await fetch(new URL('/api/action', url), { method: 'POST',
      headers: { origin: url.origin, 'content-type': 'application/json', authorization: 'Bearer ' + url.hash.slice(1) },
      body: JSON.stringify({ action: 'workspace-consult', data: {
        id: randomUUID(), model: model.id, question: 'What belongs in the archive?', projectId: 'records', saveContext: true,
      } }) });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.ok(result.saved.id.startsWith('answer-'));
    await service.close();
    const later = await stationAction(root, 'project-context', { projectId: 'records', selection: { query: 'archive signatures' } });
    assert.equal(later.entries.find(({ id }) => id === result.saved.id).source.kind, 'tool');
    assert.equal(later.entries.some(({ kind }) => kind === 'intent'), false);
  } finally {
    await service?.close();
    assert.equal(path.dirname(root), base);
    assert.match(path.basename(root), /^superagent-consult-/);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('threaded consultation reopens signed turns, isolates sibling chats, and replays a saved answer', async () => {
  const base = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(base, 'superagent-thread-')));
  const state = openStationProfile(root, { init: 'Thread coverage' });
  const action = (name, data) => stationAction(root, name, data);
  const prompts = [];
  const model = {
    id: 'approved-local', digest: 'a'.repeat(64), bytes: 0,
    probe: async () => ({ loaded: true, digest: 'a'.repeat(64), verified: false }),
    countTokens: async () => 17,
    invoke: async ({ prompt }) => {
      prompts.push(prompt);
      return { output: 'Recorded answer ' + prompts.length, inputTokens: 17, outputTokens: 6 };
    },
  };
  let service;
  try {
    await action('project-create', { id: 'shared', title: 'Shared project' });
    await action('project-create', { id: 'other', title: 'Other project' });
    function read(projectId) { return action('project-read', { projectId }); }
    async function startChat(projectId, text) {
      const project = await read(projectId);
      const { id } = await action('project-entry', { projectId, expectedRevision: project.revision,
        entry: { id: 'chat-' + randomUUID(), kind: 'task', text, scope: { kind: 'project' } } });
      return id;
    }
    const first = await startChat('shared', 'First chat');
    const sibling = await startChat('shared', 'Sibling chat');
    const other = await startChat('other', 'Other chat');
    service = await startStation(root, { port: 0, models: [model] });
    const url = new URL(fs.readFileSync(state.identity.file('operator-link.txt'), 'utf8').trim());
    const post = async (data) => {
      const reply = await fetch(new URL('/api/action', url), { method: 'POST',
        headers: { origin: url.origin, 'content-type': 'application/json', authorization: 'Bearer ' + url.hash.slice(1) },
        body: JSON.stringify({ action: 'workspace-consult', data }) });
      return { status: reply.status, result: await reply.json() };
    };
    async function ask(chatId, question) {
      return { id: randomUUID(), chatId, question, projectId: 'shared', projectRevision: (await read('shared')).revision, model: model.id };
    }
    assert.equal((await post(await ask(first, 'Passphrase only for the first thread.'))).status, 200);
    assert.equal((await post(await ask(sibling, 'Sibling thread has separate history.'))).status, 200);
    assert.doesNotMatch(prompts[1], /Passphrase only for the first thread/);
    const followup = await ask(first, 'What did I say earlier?');
    const { status, result } = await post(followup);
    assert.equal(status, 200);
    assert.match(prompts[2], /Passphrase only for the first thread/);
    assert.doesNotMatch(prompts[2], /Sibling thread has separate history/);
    assert.equal((await post(followup)).result.replayed, true);
    assert.equal(prompts.length, 3);
    assert.equal((await post({ ...followup, question: 'Different input for the same request ID' })).status, 400);
    assert.equal((await post(await ask(other, 'Wrong project scope'))).status, 400);
    assert.equal((await post({ ...(await ask(sibling, 'Stale draft')), projectRevision: 0 })).status, 400);
    assert.equal((await post({ ...(await ask(sibling, 'Use an unapproved Codex model')), model: 'codex:gpt-test' })).status, 400);
    assert.equal(prompts.length, 3);
    const linked = (await read('shared')).entries.find(({ id }) => id === result.saved.id);
    assert.deepEqual(linked.links, ['question-' + followup.id, first]);
    const intent = { request: 'Test the saved chat.' };
    await assert.rejects(action('intent-preview', { projectId: 'shared', chatId: other, intent }), { code: 'WORKSPACE' });
    const preview = await action('intent-preview', { projectId: 'shared', chatId: first, intent });
    assert.deepEqual((await action('intent-approve', { preview })).links, [first]);
    await service.close();
    assert.deepEqual((await read('shared')).entries.find(({ id }) => id === linked.id), linked);
  } finally {
    await service?.close();
    assert.equal(path.dirname(root), base);
    assert.match(path.basename(root), /^superagent-thread-/);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
