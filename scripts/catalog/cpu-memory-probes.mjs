import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const { values } = parseArgs({ options: { installed: { type: 'string' }, out: { type: 'string' } } });
assert.ok(values.installed && values.out);
const { openStationProfile, stationAction } = await import(pathToFileURL(path.resolve(values.installed, 'sdk/index.js')).href);
const root = path.resolve(values.out);
fs.mkdirSync(root, { mode: 0o700 });
const state = path.join(root, 'station');
openStationProfile(state, { init: 'Project evidence consolidation' });
const action = (name, data) => stationAction(state, name, data);
const row = (stem, text, extra = {}) => ({ id: stem, text, kind: 'evidence', scope: { kind: 'project' }, ...extra });
const repeated = 'Verified backup can be opened. The required table appeared, the checksum matched the approved catalog, ' +
  'and no new permission was needed. The archive owner retained the raw database. The selected finding is the approved restore outcome.';
const fixtures = [
  { id: 'single-note', heldOut: false, visible: ['one'], entries: [row('one', 'Database opened.')] },
  { id: 'repeated-findings', heldOut: true, visible: ['one', 'two', 'three', 'four'],
    entries: ['one', 'two', 'three', 'four'].map((id) => row(id, repeated)) },
  { id: 'restricted-and-corrected', heldOut: true, visible: ['copy', 'current'],
    entries: [
      row('old', 'Initial approval came from the old test.'),
      row('private', 'Mission-private observation.', { scope: { kind: 'mission', id: 'isolated-mission' } }),
      row('current', repeated, { supersedes: 'old' }),
      row('copy', repeated),
    ] },
];
function consolidate(entries) {
  const contents = [];
  const dictionary = new Map();
  const order = entries.map(({ id, revision, ...body }) => {
    const key = JSON.stringify(body);
    if (!dictionary.has(key)) {
      dictionary.set(key, contents.length);
      contents.push(body);
    }
    return [id, revision, dictionary.get(key)];
  });
  const packed = { contents, order };
  return Buffer.byteLength(JSON.stringify(packed)) < Buffer.byteLength(JSON.stringify(entries)) ? packed : entries;
}
const memoryCases = [];
for (const item of fixtures) {
  await action('project-create', { id: item.id, title: item.id });
  for (const [expectedRevision, entry] of item.entries.entries()) {
    await action('project-entry', { projectId: item.id, expectedRevision, entry });
  }
  const { entries } = await action('project-context', { projectId: item.id, selection: { query: 'verified backup', maxChars: 16000 } });
  assert.deepEqual(entries.map(({ id }) => id).sort(), [...item.visible].sort());
  const packed = consolidate(entries);
  const unpacked = Array.isArray(packed) ? packed : packed.order.map(([id, revision, index]) => ({
    id, revision, ...packed.contents[index],
  }));
  memoryCases.push({ id: item.id, heldOut: item.heldOut, expected: true, actual: isDeepStrictEqual(entries, unpacked),
    baseline: isDeepStrictEqual(entries, JSON.parse(JSON.stringify(entries))), measurement: {
      notes: entries.length, originalBytes: Buffer.byteLength(JSON.stringify(entries)),
      packedBytes: Buffer.byteLength(JSON.stringify(packed)),
    } });
}
assert.ok(memoryCases.some(({ measurement }) => measurement.packedBytes < measurement.originalBytes));

function uniform(seed) {
  let value = seed;
  return () => {
    value ^= value << 13;
    value ^= value >>> 17;
    value ^= value << 5;
    return (value >>> 0) / 4294967296;
  };
}
const tolerance = 0.03;
const bitCases = [
  ['short', false, 0.5, 0.5, 256, false],
  ['independent', true, 0.5, 0.5, 16384, false],
  ['unequal', true, 0.625, 0.25, 16384, false],
  ['correlated', true, 0.5, 0.5, 16384, true],
].map(([id, heldOut, p, q, bits, shared]) => {
  const a = uniform(17121), b = uniform(61333);
  const ideal = p * q;
  const start = performance.now();
  let high = 0;
  for (let i = 0; i < bits; i++) {
    const left = a();
    const right = shared ? left : b();
    if (left < p && right < q) high++;
  }
  const approximate = high / bits;
  const elapsedMicros = Math.round((performance.now() - start) * 1000);
  const fixedPoint = ((p * 1024) * (q * 1024)) / 1048576;
  return { id, heldOut, expected: true, actual: Math.abs(approximate - ideal) <= tolerance,
    baseline: Math.abs(fixedPoint - ideal) <= tolerance,
    measurement: { bits, shared, ideal, approximate, fixedPoint, tolerance, elapsedMicros } };
});
const evidence = [
  { id: '04-11', title: 'Lossless consolidation of admitted project records',
    method: 'Pack bit-identical current evidence bodies together and retain each original identity, revision and order. Choose the smaller representation.',
    scope: 'Three synthetic signed project histories in the installed release. This is an offline memory representation test.',
    baseline: 'Serialize the ordinary retrieved project context entries as JSON.',
    metric: 'Exact admitted entries after expansion and serialized byte count.',
    decision: 'Use lossless packing for repeats that materially shrink. Retain authoritative scopes, revisions and references.',
    implementation: { source: 'installed Station project-context and deterministic packing', platform: process.platform }, cases: memoryCases },
  { id: '12-02', title: 'Digital stochastic bitstream multiplication',
    method: 'Estimate a product with an AND gate over two reproducible Bernoulli streams. Include a shared-stream negative control.',
    scope: 'JavaScript on the CPU with a preset 0.03 absolute tolerance. Physical energy and circuit area are unmeasured.',
    baseline: 'Exact fixed-point multiplication at the same input resolution.',
    metric: 'Absolute error against an independently calculated product.',
    decision: 'Use exact CPU arithmetic here. Independent streams met the tolerance and the correlated stream exposed a failure mode.',
    implementation: { source: 'CPU bitstream emulator', platform: process.platform }, cases: bitCases },
];
fs.writeFileSync(path.join(root, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ memory: memoryCases.map(({ id, measurement }) => [id, measurement.originalBytes, measurement.packedBytes]),
  bitstream: bitCases.map(({ id, actual, measurement }) => [id, actual, measurement.approximate]) }));
