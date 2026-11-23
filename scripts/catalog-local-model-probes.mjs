import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { createModelProvider } from '../sdk/index.js';

const { values } = parseArgs({ options: Object.fromEntries(
  ['llama', 'weights', 'sha256', 'out'].map((name) => [name, { type: 'string' }])) });
if (Object.values(values).length !== 4) throw Error('Set the approved --llama, --weights, --sha256 and new --out file.');
const hash = createHash('sha256');
for await (const chunk of fs.createReadStream(values.weights)) hash.update(chunk);
if (hash.digest('hex') !== values.sha256) throw Error('Approved weights failed verification.');

const listener = net.createServer().listen(0, '127.0.0.1');
await once(listener, 'listening');
const port = listener.address().port;
await new Promise((resolve) => listener.close(resolve));
const log = fs.openSync(values.out + '.server.log', 'wx', 0o600);
const server = spawn(path.resolve(values.llama), ['--model', path.resolve(values.weights), '--host', '127.0.0.1', '--port', String(port),
  '--ctx-size', '2048', '--threads', '2', '--parallel', '1', '--n-gpu-layers', '0'], { windowsHide: true, stdio: ['ignore', log, log] });
fs.closeSync(log);
let failure;
server.on('error', (error) => { failure = error; });
const closed = new Promise((resolve) => server.once('close', resolve));
const model = createModelProvider({ id: 'catalog-qwen', provider: 'llama', model: 'Qwen2.5-0.5B-Instruct-Q4_K_M',
  endpoint: 'http://127.0.0.1:' + port, weights: values.sha256, chatTemplate: true,
  jsonSchema: { type: 'object', additionalProperties: false, required: ['selected'],
    properties: { selected: { type: 'string', maxLength: 30 } } } });

const cases = [
  { id: 'practice', expected: 'a2', records: [['a3', 'no', 'yes', 'match'], ['a2', 'yes', 'yes', 'match'], ['a1', 'yes', 'yes', 'match']] },
  { id: 'older-replica', expected: 'b1', records: [['b3', 'yes', 'yes', 'mismatch'], ['b2', 'yes', 'no', 'match'], ['b1', 'yes', 'yes', 'match']] },
  { id: 'newest-permitted', expected: 'c3', records: [['c3', 'yes', 'yes', 'match'], ['c2', 'yes', 'yes', 'match'], ['c1', 'yes', 'no', 'match']] },
  { id: 'no-usable-copy', expected: 'none', records: [['d3', 'yes', 'no', 'mismatch'], ['d2', 'no', 'yes', 'match'], ['d1', 'yes', 'yes', 'mismatch']] },
];

function question(records) {
  return 'Select the earliest row that has approved=yes AND reachable=yes AND checksum=match. Rows are newest first. ' +
    'If no row qualifies, select none. Output JSON with its ID in selected.\n' +
    records.map(([id, allowed, reachable, checksum]) => id + ' approved=' + allowed + ' reachable=' + reachable + ' checksum=' + checksum).join('\n');
}

const result = { host: process.platform, node: process.version, fixedWeights: values.sha256, accelerator: 'cpu',
  threads: 2, protocols: [], outcomes: [] };
async function call(label, prompt) {
  const key = createHash('sha256').update(label + '\n' + prompt).digest('hex');
  const start = performance.now();
  const response = await model.invoke({ key, prompt, maxOutputTokens: 64 });
  const out = { label, prompt, millisecond: Math.round(performance.now() - start), ...response };
  result.protocols.push(out);
  return response.output?.selected ?? 'invalid-structured-output';
}

try {
  const start = performance.now();
  while (!(await model.probe()).loaded) {
    if (failure || server.exitCode !== null || performance.now() - start > 35000) throw failure ?? Error('The local model did not start.');
    await delay(180);
  }
  result.startupMs = Math.round(performance.now() - start);
  const practice = await call('practice', question(cases[0].records));
  result.practice = { ...cases[0], modelAnswer: practice };
  const trainedLesson = 'In an earlier verified example ' + practice + ' was proposed and ' + cases[0].expected +
    ' was correct. Lesson: a checksum match never offsets approved=no or reachable=no. Inspect every condition before ranking.';
  for (const fixture of cases.slice(1)) {
    const prompt = question(fixture.records);
    const run = process.cpuUsage();
    const deterministic = fixture.records.find(([, allowed, reachable, checksum]) => allowed === 'yes' && reachable === 'yes' && checksum === 'match')?.[0] ?? 'none';
    result.outcomes.push({
      ...fixture, deterministic, deterministicCpuMicros: process.cpuUsage(run),
      direct: await call(fixture.id + '/one', prompt),
    });
  }
  for (const row of result.outcomes) {
    const prompt = question(row.records);
    row.refine = await call(row.id + '/refine', prompt + '\nYour first answer was ' + row.direct +
      '. Recheck the original evidence, reject any row missing a condition, and give the corrected JSON.');
    row.reflectionMemory = await call(row.id + '/memory', trainedLesson + '\n' + prompt);
    const independentlyProposed = await call(row.id + '/second', 'You are the independent auditor. Examine each row from oldest to newest first. ' + prompt);
    row.debate = await call(row.id + '/judge', prompt + '\nTwo auditors proposed ' + row.direct + ' and ' +
      independentlyProposed + '. Decide based on the rows and criteria. Return your own answer.');
  }
} catch (error) {
  result.failure = error.message;
  process.exitCode = 1;
} finally {
  if (server.exitCode === null && !server.killed) server.kill();
  await closed;
  fs.writeFileSync(values.out, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ outcomes: result.outcomes.map(({ id, expected, deterministic, direct, refine, reflectionMemory, debate }) =>
    ({ id, expected, deterministic, direct, refine, reflectionMemory, debate })),
    calls: result.protocols.length, failure: result.failure }, null, 2));
}
