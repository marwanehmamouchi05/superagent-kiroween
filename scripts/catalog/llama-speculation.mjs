import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import { once } from 'node:events';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: Object.fromEntries(['llama', 'weights', 'sha256', 'out']
  .map((name) => [name, { type: 'string' }])) });
assert.ok(values.llama && values.weights && values.out && /^[a-f0-9]{64}$/.test(values.sha256 ?? ''));
const hash = createHash('sha256');
for await (const bytes of fs.createReadStream(values.weights)) hash.update(bytes);
assert.equal(hash.digest('hex'), values.sha256);
const root = path.resolve(values.out);
fs.mkdirSync(root, { mode: 0o700 });
const prompts = [
  { id: 'alternating-table', heldOut: false, prompt: 'Complete the sequence by continuing the table rows.\n' +
    Array.from({ length: 24 }, (_, index) => index % 2 ? 'north, ready, approved' : 'south, waiting, review').join('\n') + '\n' },
  { id: 'checkpoint-log', heldOut: true, prompt: 'Keep writing rows in the same repeating direction and format.\n' +
    'checkpoint: sealed\nreceipt: accepted\n' .repeat(20) },
  { id: 'catalog-note', heldOut: true, prompt: 'Write a short plain-language note about how to verify that a saved project opens and can be read again.\n' },
];
async function run(arm, argumentsForArm) {
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  const endpoint = 'http://127.0.0.1:' + port;
  const log = fs.openSync(path.join(root, arm + '.log'), 'wx', 0o600);
  const child = spawn(path.resolve(values.llama), ['--model', path.resolve(values.weights), '--host', '127.0.0.1',
    '--port', String(port), '--ctx-size', '2048', '--threads', '2', '--parallel', '1', '--n-gpu-layers', '0',
    ...argumentsForArm], { windowsHide: true, stdio: ['ignore', log, log] });
  fs.closeSync(log);
  let failed;
  child.on('error', (error) => { failed = error; });
  const exit = new Promise((resolve) => child.once('close', resolve));
  try {
    const started = performance.now();
    for (;;) {
      if (failed || child.exitCode !== null || performance.now() - started > 35000) throw failed ?? Error('The CPU server failed to start.');
      try { if ((await fetch(endpoint + '/health', { signal: AbortSignal.timeout(850) })).ok) break; } catch { /* Starting. */ }
      await delay(150);
    }
    const results = [];
    for (const { id, prompt } of prompts) {
      const t0 = performance.now();
      const response = await fetch(endpoint + '/completion', { method: 'POST', headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(45000), body: JSON.stringify({ prompt, temperature: 0, seed: 137, n_predict: 96,
          stream: false, cache_prompt: false }) });
      assert.ok(response.ok, id + ' failed in ' + arm);
      const body = await response.json();
      assert.ok(typeof body.content === 'string' && body.tokens_predicted > 0);
      results.push({ id, text: body.content, outputTokens: body.tokens_predicted, inputTokens: body.tokens_evaluated,
        elapsedMs: Math.round(performance.now() - t0), timings: body.timings });
    }
    return results;
  } finally {
    if (child.exitCode === null && !child.killed) child.kill();
    await exit;
  }
}
const plain = await run('direct', ['--spec-type', 'none']);
const speculative = await run('ngram', ['--spec-type', 'ngram-simple', '--spec-ngram-simple-size-n', '3',
  '--spec-ngram-simple-size-m', '8']);
const cases = prompts.map(({ id, heldOut }, index) => {
  const a = plain[index];
  const b = speculative[index];
  return { id, heldOut, expected: a.text, baseline: a.text, actual: b.text, measurement: {
    direct: a, speculative: b, identicalOutput: a.text === b.text,
    acceptedDraftTokens: b.timings?.draft_n_accepted ?? null, proposedDraftTokens: b.timings?.draft_n ?? null,
  } };
});
const report = { id: '10-13', title: 'CPU n-gram speculative decoding',
  method: 'The pinned llama-server used self-drafted n-grams and target-model verification with the same fixed Qwen model.',
  scope: 'Three synthetic continuation prompts, CPU with two threads. Fixed greedy generation, same weights and token budget.',
  baseline: 'Same llama-server full target-model decoding with speculation disabled.',
  metric: 'Exact output equivalence, elapsed time, actual proposed and accepted draft tokens.',
  decision: 'Assess speed only when the raw result confirms equivalent output and actual accepted draft tokens.',
  implementation: { name: 'llama-server', weightsSha256: values.sha256, device: 'cpu', threads: 2 },
  cases };
fs.writeFileSync(path.join(root, 'evidence.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify(cases.map(({ id, measurement: m }) => ({ id, identical: m.identicalOutput,
  directMs: m.direct.elapsedMs, speculativeMs: m.speculative.elapsedMs, accepted: m.acceptedDraftTokens, proposed: m.proposedDraftTokens }))));
