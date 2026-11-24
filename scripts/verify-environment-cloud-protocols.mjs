import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { installed: { type: 'string' }, out: { type: 'string' } } });
assert.ok(values.installed && values.out, 'Supply the installed runtime directory and a fresh evidence directory.');
const installed = path.resolve(values.installed);
const directory = path.resolve(values.out);
fs.mkdirSync(directory, { mode: 0o700 });
const load = (file) => import(pathToFileURL(path.join(installed, file)).href);
const { createModelProvider } = await load('sdk/index.js');
const { runCacheComparison } = await load('scripts/cache-benchmark.mjs');
const routes = [];
const model = 'openai-fixture';
const environment = { SUPERAGENT_MODEL_CHECK: 'fixture-token' };
let invalidUsage = false;
const fetchImpl = async (url, options) => {
  const address = new URL(url);
  assert.equal(address.origin, 'https://api.openai.com');
  assert.equal(options.headers.authorization, 'Bearer fixture-token');
  const input = options.body ? JSON.parse(options.body) : null;
  routes.push({ path: address.pathname, method: options.method });
  if (address.pathname === '/v1/models/' + model) {
    assert.equal(options.method, 'GET');
    return Response.json({ id: model });
  }
  assert.equal(options.method, 'POST');
  assert.equal(input.model, model);
  assert.equal(input.input, 'Report the bounded fixture result.');
  if (address.pathname === '/v1/responses/input_tokens') return Response.json({ input_tokens: 19 });
  assert.equal(address.pathname, '/v1/responses');
  assert.equal(input.store, false);
  assert.equal(input.max_output_tokens, 16);
  return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'ready' }] }],
    usage: { input_tokens: 19, output_tokens: invalidUsage ? 17 : 3 } });
};
const config = { id: 'openai-fixture', provider: 'openai', model, keyEnvironment: 'SUPERAGENT_MODEL_CHECK' };
const receiptDir = path.join(directory, 'openai-receipts');
assert.throws(() => createModelProvider(config, { environment: {} }), { code: 'MODEL_CONFIG' });
const provider = createModelProvider(config, { environment, receiptDir, fetchImpl });
assert.deepEqual(await provider.testConnection(), { verified: true, modelCalls: 0 });
const request = { key: 'a'.repeat(64), prompt: 'Report the bounded fixture result.', maxOutputTokens: 16 };
assert.equal(await provider.countTokens(request.prompt), 19);
const served = await provider.invoke(request);
assert.deepEqual(served, { output: 'ready', inputTokens: 19, outputTokens: 3, paidInputTokens: 19, paidOutputTokens: 3 });
const reopened = createModelProvider(config, { environment, receiptDir, fetchImpl });
assert.deepEqual(await reopened.invoke(request), served);
assert.equal(routes.filter(({ path }) => path === '/v1/responses').length, 1);
invalidUsage = true;
const bad = { ...request, key: 'b'.repeat(64) };
await assert.rejects(reopened.invoke(bad), { code: 'MODEL_USAGE' });
await assert.rejects(reopened.invoke(bad), { code: 'UNCERTAIN' });
assert.equal(routes.filter(({ path }) => path === '/v1/responses').length, 2);

const cached = await runCacheComparison({ fixture: true });
assert.equal(cached.enabled.metrics.cache.cacheWriteInputTokens, 1718);
assert.equal(cached.enabled.metrics.cache.cacheReadInputTokens, 1718);
assert.equal(cached.enabled.metrics.outputTokens, cached.disabled.metrics.outputTokens);
const evidence = { type: 'controlled-provider-transport', os: process.platform, node: process.version,
  requestsOutsideFixture: 0, openai: { routes, model, response: served, replay: true, invalidUsageRejected: true, missingReferenceRejected: true },
  anthropic: { enabled: cached.enabled.metrics, disabled: cached.disabled.metrics } };
fs.writeFileSync(path.join(directory, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ type: evidence.type, openaiCalls: routes.length, anthropicCacheReads: evidence.anthropic.enabled.cache.cacheReadInputTokens }));
