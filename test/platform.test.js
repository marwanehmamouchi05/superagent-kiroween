import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { fixtureAnthropic, runCacheComparison } from '../scripts/cache-benchmark.mjs';
import { runPlatformDemo } from '../scripts/platform-demo.mjs';
import { createAnthropicProvider } from '../src/platform/anthropic.js';
import { evaluateController } from '../src/platform/sandbox.js';
import { verifyMissionRecord } from '../src/run-record.js';

test('a user controller has a bounded VM with no Station host APIs', async () => {
  const result = await evaluateController(`function main() {
    return { process: typeof process, require: typeof require, fetch: typeof fetch, fs: typeof FS };
  }`, {}, 100);
  assert.deepEqual(result.action, { process: 'undefined', require: 'undefined', fetch: 'undefined', fs: 'undefined' });
  await assert.rejects(evaluateController('function main(){ while(true) {} }', {}, 20), { code: 'AGENT_SANDBOX' });
});

test('controller execution tolerates a scheduling delay within its outer deadline', async (t) => {
  let readings = 0;
  const clock = t.mock.method(performance, 'now', () => readings++ === 0 ? 0 : 200);
  const result = await evaluateController(`function main() {
    let total = 0;
    for (let i = 0; i < 10000; i++) total += i;
    return { total };
  }`, {}, 100);
  assert.deepEqual(result.action, { total: 49995000 });
  assert.ok(clock.mock.callCount() > 2);
  clock.mock.restore();
  readings = 0;
  t.mock.method(performance, 'now', () => readings++ === 0 ? 0 : 1100);
  await assert.rejects(evaluateController('function main(){ while(true) {} }', {}, 250), {
    code: 'AGENT_SANDBOX', message: 'The controller reached its execution time limit.',
  });
});

test('independent packages cooperate and recover a native project under the original Passport', { timeout: 65000 }, async () => {
  const { evidence, record, trust } = await runPlatformDemo({ output: () => {} });
  const { verified } = evidence;
  assert.equal(verified.delegations, 1);
  assert.equal(verified.recoveryHops, 1);
  assert.equal(verified.turns, 4);
  assert.equal(verified.metrics.modelCalls, 0);
  assert.ok(verified.metrics.packageBytes > 0);
  assert.equal(evidence.checkpoint.stage.turn, 2);
  assert.equal(evidence.fenced.error.code, 'FENCED');
  assert.equal(evidence.reopenedProjectRevision, 2);
  assert.deepEqual(verifyMissionRecord(record, trust), verified);
  const changed = structuredClone(record);
  changed.payload.run.result.output.backupId = 'apollo-r18';
  assert.throws(() => verifyMissionRecord(changed, trust), { code: 'BAD_SIGNATURE' });
  assert.throws(() => verifyMissionRecord(record, { ...trust, lighthouses: [] }), { code: 'TRUST' });
});

test('Anthropic default caches stable history and leaves each observation after the breakpoint', { timeout: 30000 }, async () => {
  const result = await runCacheComparison({ fixture: true });
  assert.equal(result.enabled.metrics.cache.cacheWriteInputTokens, 1718);
  assert.equal(result.enabled.metrics.cache.cacheReadInputTokens, 1718);
  assert.equal(result.disabled.metrics.cache.uncachedInputTokens, 3500);
  assert.equal(result.enabled.metrics.outputTokens, result.disabled.metrics.outputTokens);
  assert.ok(result.inputCostEquivalentTokens.saved > 0);
  const [off1, off2, on1, on2] = result.fixtureRequests;
  assert.deepEqual(on1.tools, off1.tools);
  assert.deepEqual(on1.system, on2.system);
  assert.deepEqual(on1.messages.slice(0, -1), on2.messages.slice(0, -1));
  assert.deepEqual(on1.messages.at(-2).content.at(-1).cache_control, { type: 'ephemeral', ttl: '5m' });
  assert.equal(on2.messages.at(-1).content[0].cache_control, undefined);
  assert.notEqual(on1.messages.at(-1).content[0].text, on2.messages.at(-1).content[0].text);
  assert.ok([off1, off2].every((body) => !JSON.stringify(body).includes('cache_control')));
  assert.equal(result.enabled.metrics.cache.firstTokenMicros.length, 2);
});

test('a provider cache miss returns ordinary inference with zero cache counters', async () => {
  const fake = fixtureAnthropic({ miss: true });
  const provider = createAnthropicProvider({ id: 'anthropic-check', model: 'claude-haiku-5-5', apiKey: 'fixture',
    system: ['Use a verified backup.'], history: [{ role: 'assistant', content: 'I will check.' }], fetchImpl: fake.fetchImpl });
  const response = await provider.invoke({ key: 'a'.repeat(64), prompt: 'Choose newest usable backup.', maxOutputTokens: 20 });
  assert.equal(response.output, 'apollo-r17');
  assert.equal(response.telemetry.cacheReadInputTokens, 0);
  assert.equal(response.telemetry.cacheWriteInputTokens, 0);
  assert.equal(response.telemetry.uncachedInputTokens, response.inputTokens);
  assert.equal(fake.requests.length, 1);
});
