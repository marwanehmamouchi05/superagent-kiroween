import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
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
    const second = await saveDot(1, 'second');
    assert.equal(second.dotId, first.dotId);
    assert.equal(second.revision, 2);
    service = await startStation(root, { port: 0 });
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
  } finally {
    await service?.close();
    assert.equal(path.dirname(root), base);
    assert.match(path.basename(root), /^superagent-workspace-/);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
