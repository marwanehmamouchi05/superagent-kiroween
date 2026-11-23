import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { openStationProfile, signAgentPackage, startStation, stationAction, stationHistory, verifyAgentPackage } from '../sdk/index.js';
import { advanceAutomations, automationAction, verifyAutomationReceipt } from '../src/environment/automation.js';

const rootPrefix = 'superagent-test-automation-';
const fields = { order: { type: 'string', maxLength: 64 }, total: { type: 'integer', min: 0, max: 100000 } };
const fixtureSecrets = { SUPERAGENT_ACCOUNT_TEST_SOURCE: 'fixture-only-source-credential',
  SUPERAGENT_ACCOUNT_TEST_DESTINATION: 'fixture-only-destination-credential' };

function createState(t) {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, rootPrefix));
  const previous = Object.fromEntries(Object.keys(fixtureSecrets).map((key) => [key, process.env[key]]));
  Object.assign(process.env, fixtureSecrets);
  const op = openStationProfile(root, { init: 'Automation tests' });
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    const safe = fs.realpathSync(root);
    if (path.dirname(safe) === parent && path.basename(safe).startsWith(rootPrefix)) {
      fs.rmSync(safe, { recursive: true, force: true, maxRetries: 3 });
    }
  });
  return { root, op, action: (action, data) => stationAction(root, action, data) };
}

async function host(t, { records, drop = false } = {}) {
  const credentialEnv = records ? 'SUPERAGENT_ACCOUNT_TEST_SOURCE' : 'SUPERAGENT_ACCOUNT_TEST_DESTINATION';
  records ??= {};
  const creations = [];
  let reads = 0;
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${fixtureSecrets[credentialEnv]}`) return res.writeHead(403).end();
    const key = /^\/records\/([A-Za-z0-9_-]+)$/.exec(req.url)?.[1];
    if (!key) return res.writeHead(404).end();
    if (req.method === 'GET') {
      reads += 1;
      if (!Object.hasOwn(records, key)) return res.writeHead(404).end();
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(records[key]));
    }
    if (req.method !== 'PUT' || req.headers['if-none-match'] !== '*' || !/^[a-f0-9]{64}$/.test(req.headers['idempotency-key'] ?? '')) {
      return res.writeHead(400).end();
    }
    if (Object.hasOwn(records, key)) return res.writeHead(412).end();
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    const value = JSON.parse(Buffer.concat(parts));
    creations.push({ key, idempotency: req.headers['idempotency-key'], value });
    records[key] = value;
    if (drop) return req.socket.destroy();
    res.writeHead(201).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  return { endpoint: `http://127.0.0.1:${server.address().port}/records`, credentialEnv, records, creations, get reads() { return reads; } };
}

function account(id, service, mode) {
  return { id, title: id, endpoint: service.endpoint, credentialEnv: service.credentialEnv, fields, mode, expectedRevision: 0 };
}

async function approveDot(op, action) {
  const schema = { type: 'object', properties: {}, required: [] };
  const record = signAgentPackage({ privateKey: generateKeyPairSync('ed25519').privateKey,
    manifest: { id: 'operator.copy-notice', version: '1.0.0', title: 'Copy notice', role: 'agent', runtime: 'quickjs-v1',
      checkpoint: 1, operations: { record: { input: schema, output: schema } }, state: schema,
      hosts: { app: null, data: [], cpu: 1, memoryMiB: 16, gpu: false, model: null },
      commands: {}, delegates: {}, limits: { turns: 4, scriptMs: 150 } },
    source: 'function main({state}) { return {type:"finish",state,output:{}}; }',
  });
  const { publisherPin, ref } = verifyAgentPackage(record);
  await action('package-install', { record, publisherPin });
  await action('package-approve', { ref, publisherPin, project: 'receipts', owners: [op.pin], operations: ['record'],
    commands: [], delegates: [], model: null, returns: [], snapshots: false, holdAfter: 0 });
  const preview = await action('dot-preview', { id: 'notice', title: 'Record notice', request: {
    kind: 'agent', input: { ref, operation: 'record', project: 'receipts', input: {}, initialState: {} },
  } });
  await action('dot-approve', { preview });
}

function plan(trigger, record, steps = []) {
  return { id: 'copy-orders', title: 'Copy orders', expectedRevision: 0, trigger, steps: [
    { id: 'read', type: 'read', account: 'sales', record, fields: ['order', 'total'] },
    { id: 'create', type: 'create', account: 'ledger', record,
      values: { order: { from: 'read', field: 'order' }, total: { from: 'read', field: 'total' } } }, ...steps,
  ] };
}

async function approve(action, definition) {
  const { approval } = await action('automation-preview', definition);
  return action('automation-approve', { approval });
}

async function waitStatus(action, id, status) {
  const deadline = performance.now() + 10_000;
  let value;
  while (performance.now() < deadline) {
    value = await action('automation-run', { id });
    if (value.status === status) return value;
    if (value.status === 'blocked') break;
    await delay(100);
  }
  assert.equal(value?.status, status, JSON.stringify(value?.error));
}

test('an approved two-account event reconciles a lost write, resumes its pinned revision and verifies a Dot', { timeout: 25000 }, async (t) => {
  const { root, op, action } = createState(t);
  const sales = await host(t, { records: { 'sale-1': { order: 'p1', total: 42, unapproved: 'private account information' } } });
  const ledger = await host(t, { drop: true });
  await action('automation-account-approve', account('sales', sales, 'read'));
  await action('automation-account-approve', account('ledger', ledger, 'create'));
  assert.deepEqual(await action('automation-account-test', { id: 'sales', revision: 1, record: 'sale-1' }),
    { id: 'sales', revision: 1, verified: true });
  await approveDot(op, action);
  const definition = plan({ type: 'event', name: 'sale-recorded' }, { event: 'key' }, [{ id: 'notice', type: 'dot', dot: 'notice', revision: 1 }]);
  await approve(action, definition);
  await action('automation-activate', { id: 'copy-orders', revision: 1 });
  const event = { id: 'copy-orders', name: 'sale-recorded', key: 'sale-1' };
  let service = await startStation(root, { port: 0, headless: true });
  let launched;
  try {
    launched = await action('automation-event', event);
    assert.equal((await action('automation-event', event)).id, launched.id);
    const blocked = await waitStatus(action, launched.id, 'blocked');
    assert.equal(blocked.error.code, 'ACCOUNT_UNAVAILABLE');
    assert.equal(ledger.creations.length, 1);
    await approve(action, { ...definition, title: 'Next revision', expectedRevision: 1, steps: definition.steps.slice(0, 1) });
  } finally { await service.close(); }
  service = await startStation(root, { port: 0, headless: true });
  try {
    assert.equal((await action('automation-event', event)).id, launched.id);
    await action('automation-retry', { id: launched.id });
    const complete = await waitStatus(action, launched.id, 'completed');
    assert.equal(complete.revision, 1);
    assert.deepEqual(complete.results[0].value, { order: 'p1', total: 42 });
    assert.equal(complete.results[1].operationKey, ledger.creations[0].idempotency);
    assert.equal(ledger.creations.length, 1);
    assert.equal(sales.reads, 2);
    assert.equal(stationHistory(op, complete.results[2].mission)[0].workspace.revision, 1);
    const receipt = await action('automation-export', { id: launched.id });
    assert.equal(verifyAutomationReceipt(receipt, op.pin).modelCalls, 0);
    const serialized = JSON.stringify(receipt);
    assert.ok(Object.values(fixtureSecrets).every((secret) => !serialized.includes(secret)));
    assert.ok(!serialized.includes('private account information'));
    assert.throws(() => verifyAutomationReceipt(receipt, '0'.repeat(64)), { code: 'AUTOMATION_RECEIPT' });
    receipt.payload.run.results[0].value.total += 1;
    assert.throws(() => verifyAutomationReceipt(receipt, op.pin), { code: 'BAD_SIGNATURE' });
  } finally { await service.close(); }
});

test('the automation scheduler pins revisions and blocks revoked or out-of-scope accounts', async (t) => {
  const { root, op, action } = createState(t);
  const source = await host(t, { records: { 'sale-1': { order: 'p1', total: 42 } } });
  const target = await host(t);
  await action('automation-account-approve', account('sales', source, 'read'));
  await action('automation-account-approve', account('ledger', target, 'create'));
  const definition = plan({ type: 'interval', seconds: 60 }, 'sale-1');
  const outOfScope = structuredClone(definition);
  outOfScope.steps[0].fields.push('secret');
  await assert.rejects(action('automation-preview', outOfScope), { code: 'ACCOUNT_SCOPE' });
  const incompatible = structuredClone(definition);
  incompatible.steps[1].values.total = { from: 'read', field: 'order' };
  await assert.rejects(action('automation-preview', incompatible), { code: 'AUTOMATION_BINDING' });
  await approve(action, definition);
  const time = Date.now();
  const active = await automationAction(root, 'automation-activate', { id: definition.id, revision: 1 }, time);
  const repeatedActivation = await automationAction(root, 'automation-activate', { id: definition.id, revision: 1 }, time + 20_000);
  assert.equal(active.nextAt, repeatedActivation.nextAt);
  await approve(action, { ...definition, title: 'Second revision', expectedRevision: 1 });
  await advanceAutomations(op, time + 60_000);
  const [run] = (await action('automation-list')).runs;
  assert.equal(run.revision, 1);
  await action('automation-account-revoke', { id: 'ledger', revision: 1 });
  await advanceAutomations(op, time + 61_000);
  assert.equal((await action('automation-run', { id: run.id })).error.code, 'ACCOUNT_APPROVAL');
  assert.equal(target.creations.length, 0);
  assert.equal((await action('automation-list')).runs.length, 1);
  await action('automation-cancel', { id: run.id });
  assert.equal((await action('automation-run', { id: run.id })).status, 'cancelled');
});
