import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { exportRun, openStationProfile, signAgentPackage, startStation, stationAction, stationHistory, verifyAgentPackage,
  verifyRun } from '../sdk/index.js';
import { recordDigest } from '../src/custody.js';

const { values } = parseArgs({ options: { agents: { type: 'string' }, out: { type: 'string' } } });
const count = Number(values.agents ?? 200);
if (!values.out || !Number.isSafeInteger(count) || count < 1 || count > 200) throw Error('Choose 1 to 200 agents and a new evidence file.');
const temp = fs.realpathSync(os.tmpdir());
const root = fs.mkdtempSync(path.join(temp, 'superagent-team-verification-'));
const station = openStationProfile(root, { init: 'Inventory reconciliation' });
const action = (name, data) => stationAction(root, name, data);
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const integer = { type: 'integer', min: 0, max: 10_000_000 };
const input = object({ shard: integer, sizes: { type: 'array', items: integer, maxItems: 12 } });
const output = object({ shard: integer, files: integer, bytes: integer });
const record = signAgentPackage({ privateKey: station.identity.privateKey, manifest: {
  id: 'operator.inventory-shard', version: '1.0.0', title: 'Inventory reconciliation', role: 'agent', runtime: 'quickjs-v1', checkpoint: 1,
  operations: { verify: { input, output } }, state: object({}), hosts: { app: null, data: [], cpu: 1, memoryMiB: 16, gpu: false, model: null },
  commands: {}, delegates: {}, limits: { turns: 4, scriptMs: 150 },
}, source: `function main({ input, state }) {
  return { type: 'finish', state, output: { shard: input.shard, files: input.sizes.length,
    bytes: input.sizes.reduce((sum, size) => sum + size, 0) } };
}` });
const { publisherPin, ref } = verifyAgentPackage(record);
let server;
try {
  const started = performance.now();
  const cpu = process.cpuUsage();
  await action('package-install', { record, publisherPin });
  await action('package-approve', { ref, publisherPin, project: 'inventory', owners: [station.pin], operations: ['verify'],
    commands: [], delegates: [], model: null, returns: ['shard', 'files', 'bytes'], snapshots: false, holdAfter: 0 });
  await action('resource-policy', { capacity: 4, data: [] });
  server = await startStation(root, { headless: true, port: 0 });
  const work = { name: 'Inventory reconciliation', jobs: Array.from({ length: count }, (_, shard) => ({
    id: 'shard-' + String(shard).padStart(3, '0'), estimatedMs: 1500, request: { kind: 'agent', input: { ref, project: 'inventory', operation: 'verify',
      input: { shard, sizes: [64 + shard, 512 + 2 * shard, 1024 + 3 * shard] }, initialState: {} } },
  })) };
  const planning = performance.now();
  const preview = await action('batch-preview', work);
  assert.deepEqual(preview.payload.comparison.selected.unscheduled, []);
  const planningMs = Math.round(performance.now() - planning);
  const accepted = await action('batch-launch', { ...work, approval: preview.payload.approval });
  const dispatchStart = new Date(accepted.createdAt).getTime();
  let batch;
  let peakActive = 0;
  let peakRss = 0;
  const deadline = performance.now() + 12 * 60 * 1000;
  while (performance.now() < deadline) {
    batch = await action('batch-status', { id: accepted.id });
    peakActive = Math.max(peakActive, batch.jobs.filter(({ agentId, state }) => agentId && !['completed', 'cancelled', 'blocked', 'failed'].includes(state)).length);
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
    if (batch.state === 'completed') break;
    assert.ok(!['failed', 'cancelled', 'paused'].includes(batch.state), JSON.stringify(batch.jobs.filter(({ code }) => code).slice(0, 3)));
    await delay(900);
  }
  assert.equal(batch?.state, 'completed');
  assert.equal(batch.jobs.length, count);
  assert.ok(peakActive <= 4, 'The observed concurrency exceeded the approved capacity.');
  const verifying = performance.now();
  const receipts = [];
  const queueMilliseconds = [];
  const result = { files: 0, bytes: 0, modelCalls: 0, transferBytes: 0, paidTokens: 0 };
  for (const job of batch.jobs) {
    const record = exportRun(station, job.missionId);
    const verified = verifyRun(record, { stations: [station.pin], lighthouses: [] });
    const run = stationHistory(station, job.missionId)[0];
    const finding = record.payload.run.result.output;
    assert.equal(verified.agentId, job.agentId);
    assert.equal(verified.missionId, job.missionId);
    assert.equal(recordDigest(record), job.receipt);
    assert.equal(finding.shard, Number(job.id.slice(6)));
    result.files += finding.files;
    result.bytes += finding.bytes;
    result.modelCalls += verified.metrics.modelCalls;
    result.transferBytes += verified.metrics.transferBytes;
    result.paidTokens += verified.metrics.paidInputTokens + verified.metrics.paidOutputTokens;
    const queued = Date.parse(run.createdAt) - dispatchStart;
    assert.ok(Number.isFinite(queued) && queued >= 0);
    queueMilliseconds.push(queued);
    receipts.push({ job: job.id, missionId: job.missionId, agentId: job.agentId, record });
  }
  assert.equal(new Set(receipts.map(({ agentId }) => agentId)).size, count);
  assert.equal(result.files, 3 * count);
  assert.equal(result.bytes, 1600 * count + 3 * count * (count - 1));
  assert.equal(result.modelCalls, 0);
  const evidence = station.identity.sign({ type: 'inventory-team-evidence', id: batch.id, owner: station.pin,
    ownerPublicKey: station.identity.publicKeyB64, agents: count, modelCalls: result.modelCalls, result, peakActive,
    cpuMicros: process.cpuUsage(cpu), peakRss, topology: { os: process.platform, node: process.version, stations: 1, slots: 4 },
    planningMs, queueMilliseconds, verifyingMs: Math.round(performance.now() - verifying),
    elapsedMs: Math.round(performance.now() - started), receipts });
  fs.writeFileSync(path.resolve(values.out), JSON.stringify(evidence) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ agents: count, batchId: batch.id, result, peakActive, planningMs, elapsedMs: evidence.payload.elapsedMs }));
} finally {
  await server?.close();
  const safe = fs.realpathSync(root);
  if (path.dirname(safe) === temp && path.basename(safe).startsWith('superagent-team-verification-')) {
    fs.rmSync(safe, { recursive: true, force: true, maxRetries: 3 });
  }
}
