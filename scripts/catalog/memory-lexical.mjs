import { createHash, generateKeyPairSync } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { sdk: { type: 'string' }, fixture: { type: 'string' }, out: { type: 'string' } } });
if (!values.sdk || !values.fixture || !values.out) throw new Error('Set --sdk, --fixture, and a new --out file.');
const { compileCreatorRecipe, signAgentPackage, testAgentPackage } = await import(pathToFileURL(values.sdk));
const fixtureBytes = readFileSync(values.fixture);
const { now, documents, queries } = JSON.parse(fixtureBytes);
const compiled = compileCreatorRecipe({ id: 'catalog-lexical', title: 'Catalog lexical comparison', version: '1.0.0',
  recipe: { kind: 'search', ranking: 'bm25', limit: 3 } });
const signed = signAgentPackage({ ...compiled, privateKey: generateKeyPairSync('ed25519').privateKey });
const rows = [];

for (const { id, project, query, expected } of queries) {
  const visible = documents.filter((doc) => doc.project === project && doc.expires > now).map(({ id, text }) => ({ id, text }));
  const trials = [];
  for (let repeat = 0; repeat < 5; repeat++) {
    const tick = performance.now();
    const cpu = process.cpuUsage();
    const { action } = await testAgentPackage(signed, { operation: 'run', project, input: { query, documents: visible }, state: {} });
    const usage = process.cpuUsage(cpu);
    trials.push({ result: action.output.ids, elapsedMicros: Math.round((performance.now() - tick) * 1000),
      cpuMicros: usage.user + usage.system });
  }
  if (trials.some(({ result }) => JSON.stringify(result) !== JSON.stringify(trials[0].result) ||
      result.some((candidate) => !visible.some((document) => document.id === candidate)))) {
    throw new Error('Lexical benchmark returned a non-repeatable or unapproved result for ' + id);
  }
  rows.push({ id, expected, allowed: visible.map((doc) => doc.id), trials, result: trials[0].result });
}
writeFileSync(values.out, JSON.stringify({ fixtureSha256: createHash('sha256').update(fixtureBytes).digest('hex'),
  node: process.version, runtime: process.platform, sdk: 'installed SuperAgent Creator BM25', rows }, null, 2) + '\n', { flag: 'wx' });
