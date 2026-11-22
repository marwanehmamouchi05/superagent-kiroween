import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { operatorHistory } from '../src/operator-run.js';
import { operatorAction, startOperator } from '../src/operator-service.js';
import { openOperator } from '../src/operator-store.js';
import { composeAgentPackage } from '../src/platform/compose.js';
import { migrateAgentState, testAgentPackage } from '../src/platform/package-tools.js';
import { signAgentPackage, verifyAgentPackage } from '../src/platform/packages.js';

const string = { type: 'string', maxLength: 80 };
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const spec = object({ name: string });
const key = generateKeyPairSync('ed25519').privateKey;
const base = {
  id: 'test.greeting', version: '1.0.0', title: 'Greeting', role: 'agent', runtime: 'quickjs-v1', checkpoint: 1,
  operations: { greet: { input: spec, output: spec } }, state: object({}),
  hosts: { app: null, data: [], cpu: 1, memoryMiB: 16, gpu: false, model: null },
  commands: {}, delegates: {}, limits: { turns: 4, scriptMs: 140 },
};
const source = 'function main({input,state}) { return {type:"finish",output:{name:input.name},state}; }';
const packageFor = (manifest) => signAgentPackage({ manifest, source, privateKey: key });

test('a package author can test, migrate, and roll back future procedure revisions', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'superagent-procedures-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 }));
  const op = openOperator(root, { init: 'Procedure lab' });
  const first = packageFor(base);
  const next = packageFor({ ...base, version: '2.0.0', state: spec });
  const migrated = await migrateAgentState(first, next, {}, 'function main() { return {name:"Apollo"}; }');
  const dry = await testAgentPackage(next, { operation: 'greet', project: 'apollo', input: { name: 'Apollo' }, state: migrated.state });
  assert.deepEqual(dry.action.output, { name: 'Apollo' });
  await assert.rejects(migrateAgentState(first, next, {}, 'function main() { return {}; }'), { code: 'SCHEMA' });
  async function install(record) {
    const { ref, publisherPin } = verifyAgentPackage(record);
    await operatorAction(root, 'package-install', { record, publisherPin });
    await operatorAction(root, 'package-approve', { ref, publisherPin, project: 'apollo', owners: [op.pin],
      operations: ['greet'], commands: [], delegates: [], model: null, returns: ['name'], snapshots: false, holdAfter: 0 });
    return ref;
  }
  const firstRef = await install(first);
  const secondRef = await install(next);
  const request = (ref, initialState) => ({ kind: 'agent', input: { ref, project: 'apollo', operation: 'greet',
    input: { name: 'Apollo' }, initialState } });
  const eventPolicy = { app: 'notebook', version: '1.0.0', project: 'apollo', name: 'approved-save' };
  const saved = await operatorAction(root, 'procedure-save', { id: 'greeting', title: 'Greet Apollo', request: request(firstRef, {}), event: eventPolicy });
  const started = await operatorAction(root, 'launch', { procedureId: saved.id });
  await operatorAction(root, 'procedure-save', { ...saved, request: request(secondRef, migrated.state) });
  assert.deepEqual((await operatorAction(root, 'procedure-preview', { id: saved.id })).request.input.ref, secondRef);
  await operatorAction(root, 'procedure-rollback', { id: saved.id, revision: 2, to: 1 });
  assert.deepEqual(started.input.ref, firstRef);
  const event = { ...eventPolicy, id: 'd'.repeat(64) };
  const [triggered] = await operatorAction(root, 'app-event', event);
  assert.equal((await operatorAction(root, 'app-event', event))[0].id, triggered.id);
  assert.deepEqual(await operatorAction(root, 'app-event', { ...event, name: 'unapproved' }), []);
  const scheduled = await operatorAction(root, 'schedule', { procedureId: saved.id, revision: 2, interval: 60 });
  assert.deepEqual(scheduled.input.ref, secondRef);

  const approval = await operatorAction(root, 'assistant-grant', { id: 'coding', procedures: [{ id: saved.id, revision: 2 }] });
  const service = await startOperator(root, { port: 0 });
  try {
    const call = (action, id) => fetch(new URL('/api/assistant', service.console), {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + approval.token },
      body: JSON.stringify({ action, data: { id } }),
    });
    const preview = await (await call('preview', saved.id)).json();
    assert.equal(preview.revision, 2);
    assert.equal((await call('status', started.id)).status, 403);
    assert.equal((await call('cancel', started.id)).status, 403);
    const result = await (await call('launch', saved.id)).json();
    assert.equal(result.state, 'queued');
    for (let i = 0; i < 80; i++) {
      if (operatorHistory(openOperator(root), result.id)[0]?.state === 'completed') break;
      await delay(100);
    }
    const completed = await (await call('status', result.id)).json();
    assert.equal(completed.state, 'completed');
    assert.deepEqual(completed.platform.output, { name: 'Apollo' });
    assert.equal((await call('export', result.id)).status, 200);
    await operatorAction(root, 'assistant-revoke', { id: approval.id });
    assert.equal((await call('launch', saved.id)).status, 403);
  } finally {
    await service.close();
  }
});

test('a composed agent binds typed results and skips a conditional step', async () => {
  const alias = { ref: { id: 'test.find', version: '1.0.0', digest: 'a'.repeat(64) }, operation: 'find', input: spec, output: spec };
  const definition = { manifest: { ...base, delegates: { find: alias } }, operation: 'greet',
    steps: [
      { id: 'find', type: 'delegate', name: 'find', input: { name: { input: 'name' } } },
      { id: 'only-missing', type: 'delegate', name: 'find', input: { name: { step: 'find', field: 'name' } },
        when: { binding: { step: 'find', field: 'name' }, equals: 'missing' } },
    ], output: { name: { step: 'find', field: 'name' } } };
  const { initialState, ...artifact } = composeAgentPackage(definition);
  const record = signAgentPackage({ ...artifact, privateKey: key });
  const example = { operation: 'greet', project: 'apollo', input: { name: 'Apollo' } };
  const first = await testAgentPackage(record, { ...example, state: initialState });
  assert.equal(first.action.type, 'delegate');
  const second = await testAgentPackage(record, { ...example, state: first.action.state, turn: 1, last: { output: { name: 'Apollo' } } });
  assert.equal(second.action.type, 'finish');
  assert.deepEqual(second.action.output, { name: 'Apollo' });
  assert.throws(() => composeAgentPackage({ ...definition, output: { name: { step: 'only-missing', field: 'name' } } }), { code: 'WORKFLOW' });
});
