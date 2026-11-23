import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  engine: { type: 'string' }, commit: { type: 'string' }, out: { type: 'string' },
} });
if (!values.engine || !values.out || !/^[a-f0-9]{40}$/.test(values.commit ?? '')) {
  throw Error('Set --engine, --commit for the source revision, and a new --out file.');
}
const binaryHash = createHash('sha256').update(fs.readFileSync(values.engine)).digest('hex');
const cases = [
  { id: 'strong-support', first: [1, 0.9], second: [0, 0.5], expected: 0.9, decision: 'supports' },
  { id: 'equal-conflict', first: [1, 0.5], second: [0, 0.5], expected: 0.5, decision: 'uncertain' },
  { id: 'strong-rejection', first: [0, 0.9], second: [1, 0.5], expected: 0.1, decision: 'opposes' },
  { id: 'held-out-two-supports', first: [1, 0.75], second: [1, 0.5], expected: 1, decision: 'supports' },
];
const decide = (frequency) => frequency >= 0.75 ? 'supports' : frequency <= 0.25 ? 'opposes' : 'uncertain';
const report = { commit: values.commit, binaryHash, os: process.platform, release: os.release(), compilerMode: 'hardened',
  source: 'https://github.com/opennars/OpenNARS-for-Applications', pattern: 'independent evidence on one term; no permission decisions',
  fixtures: [] };
for (const { id, first, second, expected, decision } of cases) {
  const statement = '<archive --> verified>';
  const input = [...[first, second].map(([frequency, certainty]) => statement + '. %' + frequency + ';' + certainty + '%'),
    '15', statement + '?', '15', ''].join('\n');
  const samples = [];
  for (let i = 0; i < 4; i++) {
    const start = performance.now();
    const result = spawnSync(values.engine, ['shell'], { input, encoding: 'utf8', timeout: 3500, maxBuffer: 128 * 1024, windowsHide: true });
    const elapsedMicros = Math.round((performance.now() - start) * 1e3);
    const answer = result.stdout?.match(/^Answer: <archive --> verified>.*frequency=([\d.]+), confidence=([\d.]+)/m);
    const observed = answer ? { frequency: Number(answer[1]), confidence: Number(answer[2]), decision: decide(Number(answer[1])) } : null;
    samples.push({ observed, elapsedMicros, status: result.status, stdout: result.stdout, stderr: result.stderr });
  }
  report.fixtures.push({ id, first, second, expected, decision, lastObservation: decide(second[0]), samples,
    passed: samples.every(({ observed, status }) => status === 0 && observed?.decision === decision && Math.abs(observed.frequency - expected) < 0.00001) });
}
fs.writeFileSync(values.out, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ tested: report.fixtures.length, passed: report.fixtures.filter(({ passed }) => passed).length,
  latestCorrect: report.fixtures.filter(({ lastObservation, decision }) => lastObservation === decision).length, binaryHash }));
if (report.fixtures.some(({ passed }) => !passed)) process.exitCode = 1;
