import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { exportRun, openStationProfile, signAgentPackage, startStation, stationAction, stationHistory, stationIdentity,
  verifyAgentPackage, verifyRun } from '../../sdk/index.js';
import { recordDigest } from '../../src/custody.js';

function providerFixture() {
  const calls = { completion: 0 };
  let available = false;
  const server = createServer((req, res) => {
    req.resume();
    const json = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.method === 'GET' && req.url === '/health') return json(200, { status: 'ok' });
    if (req.method === 'POST' && req.url === '/tokenize') {
      return available ? json(200, { tokens: [1, 2, 3] }) : json(503, { error: 'model unavailable' });
    }
    if (req.method === 'POST' && req.url === '/completion') {
      calls.completion += 1;
      return json(200, { content: 'approved answer', tokens_evaluated: 3, tokens_predicted: 2 });
    }
    return json(404, {});
  });
  return { server, calls, restore: () => { available = true; } };
}

async function waitFor(read, label) {
  const deadline = performance.now() + 14000;
  do {
    const result = await read();
    if (result) return result;
    await delay(90);
  } while (performance.now() < deadline);
  assert.fail('Timed out waiting for ' + label);
}

test('a provider outage holds dependent work and retry restores the same mission', { timeout: 42000 }, async () => {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, 'superagent-provider-outage-'));
  const home = path.join(root, 'home');
  const worker = path.join(root, 'worker');
  const op = openStationProfile(home, { init: 'Provider outage verification' });
  const workerOp = openStationProfile(worker, { init: 'Independent work' });
  const action = (name, data) => stationAction(home, name, data);
  const workerAction = (name, data) => stationAction(worker, name, data);
  const { server, calls, restore } = providerFixture();
  const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
  let station;
  let workerStation;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await action('model-save', { id: 'local-model', provider: 'llama', model: 'approved-local',
      endpoint: `http://127.0.0.1:${server.address().port}`, weights: 'a'.repeat(64) });
    await action('resource-policy', { data: [], capacity: 1 });
    await workerAction('resource-policy', { data: [], capacity: 1 });
    station = await startStation(home, { headless: true, port: 0 });
    workerStation = await startStation(worker, { headless: true, port: 0 });
    await action('pair', { peer: stationIdentity(workerOp, workerStation.origin), verifiedPin: workerOp.pin });
    await workerAction('pair', { peer: stationIdentity(op, station.origin), verifiedPin: op.pin });
    async function approved(id, model, source) {
      const record = signAgentPackage({ privateKey: op.identity.privateKey, manifest: {
        id, version: '1.0.0', title: 'Review approved input', role: 'agent', runtime: 'quickjs-v1', checkpoint: 1,
        operations: { check: { input: object({}), output: object({ answer: { type: 'string', maxLength: 40 } }) } },
        state: object(model ? { phase: { type: 'integer', min: 0, max: 1 } } : {}),
        hosts: { app: null, data: [], cpu: 1, memoryMiB: 16, gpu: false, model }, commands: {}, delegates: {},
        limits: { turns: 4, scriptMs: 150 },
      }, source });
      const { ref, publisherPin } = verifyAgentPackage(record);
      await action('package-install', { record, publisherPin });
      const approve = model ? action : workerAction;
      await approve('package-approve', { ref, publisherPin, project: 'outage', owners: [op.pin], operations: ['check'],
        commands: [], delegates: [], snapshots: false, holdAfter: 0, model, returns: ['answer'] });
      return { kind: 'agent', input: { ref, project: 'outage', operation: 'check', input: {}, initialState: model ? { phase: 0 } : {},
        budget: { turns: 4, ...(model ? { modelCalls: 1, inputTokens: 32, outputTokens: 16 } : {}) } } };
    }
    const model = await approved('reference.model-review', 'local-model', `function main({ state, last }) {
      if (state.phase === 0) return { type: 'infer', state: { phase: 1 }, prompt: 'Approved test question' };
      return { type: 'finish', state, output: { answer: last.output } };
    }`);
    const plain = await approved('reference.plain-review', null, `function main({ state }) {
      return { type: 'finish', state, output: { answer: 'ok' } };
    }`);
    const input = { name: 'Review during provider outage', jobs: [
      { id: 'model', estimatedMs: 50, request: model },
      { id: 'independent', estimatedMs: 10, request: plain },
      { id: 'dependent', estimatedMs: 10, request: plain, after: ['model'] },
    ] };
    const { payload: { approval, comparison } } = await action('batch-preview', input);
    assert.deepEqual(comparison.selected.unscheduled, []);
    const placements = Object.fromEntries(comparison.selected.assignments.map(({ job, station }) => [job, station]));
    assert.deepEqual(placements, { model: op.pin, independent: workerOp.pin, dependent: workerOp.pin });
    assert.ok(approval);
    const batch = await action('batch-launch', { ...input, approval });
    const read = () => action('batch-status', { id: batch.id });
    const paused = await waitFor(async () => {
      const result = await read();
      return result.jobs[0].state === 'paused' && result.jobs[1].state === 'completed' && result;
    }, 'the provider pause and independent completion');
    const [job, independent, dependent] = paused.jobs;
    assert.equal(job.code, 'MODEL_HTTP');
    assert.equal(calls.completion, 0);
    assert.equal(dependent.state, 'waiting');
    assert.equal(stationHistory(op, dependent.missionId).length, 0);
    assert.ok(job.agentId);

    restore();
    await action('retry', { id: job.missionId });
    const done = await waitFor(async () => {
      const result = await read();
      return result.state === 'completed' && result;
    }, 'the recovered batch');
    assert.equal(done.jobs[0].agentId, job.agentId);
    assert.equal(done.jobs[1].receipt, independent.receipt);
    assert.deepEqual(done.jobs.map(({ missionId }) => missionId), paused.jobs.map(({ missionId }) => missionId));
    assert.equal(calls.completion, 1);
    for (const [index, child] of done.jobs.entries()) {
      const record = exportRun(op, child.missionId);
      const verified = verifyRun(record, { stations: [op.pin, workerOp.pin], lighthouses: [] });
      assert.equal(recordDigest(record), child.receipt);
      assert.equal(verified.agentId, child.agentId);
      assert.equal(verified.metrics.modelCalls, index === 0 ? 1 : 0);
      assert.equal(verified.metrics.paidInputTokens + verified.metrics.paidOutputTokens, 0);
    }
  } finally {
    await Promise.all([station?.close(), workerStation?.close()]);
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    const safe = fs.realpathSync(root);
    if (path.dirname(safe) === parent && path.basename(safe).startsWith('superagent-provider-outage-')) {
      fs.rmSync(safe, { recursive: true, force: true, maxRetries: 3 });
    }
  }
});
