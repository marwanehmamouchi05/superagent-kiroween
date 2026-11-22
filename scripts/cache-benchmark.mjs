#!/usr/bin/env node
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createAnthropicProvider, defaultBudget, exportRun, openStationProfile, signAgentPackage, startStation,
  stationAction, stationHistory, verifyAgentPackage, verifyRun } from 'superagent-station/sdk';
import { waitFor } from './platform-demo.mjs';

const modelId = 'claude-haiku-5-5';
const word = { type: 'string', maxLength: 40 };
const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const source = `function main({state,last}) {
  if (state.step === 0) return {type:'infer',prompt:'Select the newest usable backup ID for Apollo. Answer with the ID alone.',state:{step:1}};
  if (state.step === 1) {
    if (last.output.trim() !== 'apollo-r17') throw Error('Wrong backup');
    return {type:'infer',prompt:'The chosen Apollo backup was opened and its integrity passed. Answer with the word verified alone.',state:{step:2}};
  }
  if (last.output.trim() !== 'verified') throw Error('Wrong verification result');
  return {type:'finish',output:{backupId:'apollo-r17',status:'verified'},state};
}`;

export function fixtureAnthropic({ miss = false } = {}) {
  let prior;
  const requests = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith('/count_tokens')) return Response.json({ input_tokens: 1750 });
    requests.push(body);
    const stable = body.messages.slice(0, -1);
    const cache = stable.at(-1)?.content.at(-1)?.cache_control;
    const fingerprint = JSON.stringify([body.tools, body.system, stable]);
    const hit = !miss && cache?.ttl === '5m' && fingerprint === prior;
    const write = !miss && cache?.ttl === '5m' && !hit;
    if (write) prior = fingerprint;
    const usage = { input_tokens: write || hit ? 32 : 1750, cache_creation_input_tokens: write ? 1718 : 0,
      cache_read_input_tokens: hit ? 1718 : 0, output_tokens: 1 };
    const prompt = body.messages.at(-1).content[0].text;
    const text = prompt.includes('newest usable') ? 'apollo-r17' : 'verified';
    const reply = [
      { type: 'message_start', message: { usage } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
      { type: 'message_stop' },
    ].map((event) => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join('');
    const data = new TextEncoder().encode(reply);
    const stream = new ReadableStream({ start(controller) {
      for (let offset = 0; offset < data.length; offset += 19) controller.enqueue(data.slice(offset, offset + 19));
      controller.close();
    } });
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
  };
  return { requests, fetchImpl };
}

export async function runCacheComparison({ fixture = false, miss = false, apiKey = process.env.ANTHROPIC_API_KEY } = {}) {
  if (!fixture && !apiKey) throw new Error('The live comparison requires an authorized ANTHROPIC_API_KEY.');
  const base = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(base, 'superagent-cache-')));
  const record = signAgentPackage({ privateKey: generateKeyPairSync('ed25519').privateKey, source, manifest: {
    id: 'reference.cache-measurement', version: '1.0.0', title: 'Backup selection and verification', role: 'agent', runtime: 'quickjs-v1', checkpoint: 1,
    operations: { verify: { input: obj({}), output: obj({ backupId: word, status: word }) } }, state: obj({ step: { type: 'integer', min: 0, max: 2 } }),
    hosts: { app: null, data: [], cpu: 1, memoryMiB: 16, gpu: false, model: 'anthropic-check' },
    commands: {}, delegates: {}, limits: { turns: 4, scriptMs: 120 },
  } });
  const { ref, publisherPin } = verifyAgentPackage(record);
  const fixtureProvider = fixture ? fixtureAnthropic({ miss }) : undefined;
  // The fixture and live comparison use the same synthetic operations and stable prefix within a run pair.
  // A new prefix per pair prevents a previously cached trial from masking cold-write cost.
  const system = ['You verify synthetic backup catalogs. Answer with the requested ID or word only.',
    `Trial ${randomUUID()}. The newest Apollo backup apollo-r18 is corrupt. Apollo backup apollo-r17 verified successfully.`,
    ...Array.from({ length: 3 }, (_, batch) => Array.from({ length: 32 }, (_, index) =>
      `Project synthetic-${batch}-${index}: a usable archive needs a matching checksum, integrity check, and owner-approved location.`).join('\n'))];
  const tools = [{ name: 'catalog_status', description: 'Read the published status of the requested project.',
    input_schema: { type: 'object', properties: { project: { type: 'string' } }, required: ['project'] } }];
  const history = [{ role: 'user', content: 'Use the published archive checks for the following request.' },
    { role: 'assistant', content: 'I will use the approved checksum and integrity evidence.' }];
  async function run(label, cache) {
    const folder = path.join(root, label);
    const station = openStationProfile(folder, { init: label });
    await stationAction(folder, 'package-install', { record, publisherPin });
    await stationAction(folder, 'package-approve', { ref, publisherPin, project: 'apollo', owners: [station.pin],
      operations: ['verify'], commands: [], delegates: [], model: 'anthropic-check', snapshots: false, returns: null, holdAfter: 0 });
    const model = createAnthropicProvider({ id: 'anthropic-check', model: modelId, system, tools, history, cache,
      apiKey: fixture ? 'fixture-credential' : apiKey, fetchImpl: fixtureProvider?.fetchImpl, receiptDir: path.join(folder, 'model-receipts') });
    const service = await startStation(folder, { port: 0, models: [model] });
    const started = performance.now();
    try {
      const launch = await stationAction(folder, 'launch', { kind: 'agent', input: { ref, operation: 'verify', project: 'apollo', input: {},
        initialState: { step: 0 }, budget: { ...defaultBudget, modelCalls: 2, inputTokens: 24000, outputTokens: 128 } } });
      const done = await waitFor(() => {
        const [row] = stationHistory(station, launch.id);
        if (row?.state === 'paused') throw new Error(row.error.code + ' ' + row.error.message);
        return row?.state === 'completed' && row;
      }, 'the model comparison', 145);
      const saved = exportRun(station, launch.id);
      const verified = verifyRun(saved, { stations: [station.pin], lighthouses: [] });
      return { result: done.platform.output, metrics: verified.metrics, elapsedMs: Math.round(performance.now() - started) };
    } finally { await service.close(); }
  }
  try {
    const disabled = await run('cache-disabled', false);
    const enabled = await run('cache-enabled', undefined);
    assert.deepEqual(enabled.result, disabled.result);
    assert.deepEqual(enabled.result, { backupId: 'apollo-r17', status: 'verified' });
    assert.equal(enabled.metrics.modelCalls, 2);
    assert.equal(disabled.metrics.modelCalls, 2);
    const units = ({ cache }) => cache.uncachedInputTokens + 1.25 * cache.cacheWriteInputTokens + 0.1 * cache.cacheReadInputTokens;
    return { mode: fixture ? 'simulated-provider' : 'live-anthropic', model: modelId, sameSuccessfulResult: true, enabled, disabled,
      inputCostEquivalentTokens: { enabled: units(enabled.metrics), disabled: units(disabled.metrics),
        saved: units(disabled.metrics) - units(enabled.metrics) }, fixtureRequests: fixtureProvider?.requests };
  } finally {
    if (path.dirname(fs.realpathSync(root)) === base && /^superagent-cache-[^\\/]+$/.test(path.basename(root))) {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
    }
  }
}

const commandPath = process.argv[1];
if (commandPath && fs.existsSync(commandPath) && fs.realpathSync(commandPath) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const { values } = parseArgs({ options: { fixture: { type: 'boolean' }, 'out-dir': { type: 'string' } } });
  const { fixtureRequests, ...report } = await runCacheComparison({ fixture: values.fixture });
  const directory = path.resolve(values['out-dir'] ?? 'superagent-platform-evidence');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'prompt-cache-comparison.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
