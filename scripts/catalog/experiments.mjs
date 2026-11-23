import { generateKeyPairSync } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { compileCreatorRecipe, signAgentPackage, testAgentPackage, scheduleStationBatch } from '../../sdk/index.js';

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

export async function trials(run, count = 5) {
  const times = [];
  const cpu = [];
  let result;
  for (let index = 0; index < count; index++) {
    const start = performance.now();
    const beginCpu = process.cpuUsage();
    const next = await run();
    const usage = process.cpuUsage(beginCpu);
    times.push(Math.round(1000 * (performance.now() - start)));
    cpu.push(usage.user + usage.system);
    if (index > 0 && JSON.stringify(next) !== JSON.stringify(result)) throw Error('Repeated trials produced different outcomes.');
    result = next;
  }
  return { result, elapsedMicros: times, cpuMicros: cpu, coldMicros: times[0], warmMedianMicros: median(times.slice(1)) };
}

const route = (id, cost, to) => ({ id, cost, to });
const routingCases = [
  { id: 'direct', nodes: { a: [route('first', 2, 'b'), route('direct', 5, 'd')],
    b: [route('second', 2, 'd')], d: [] }, start: 'a', goal: 'd', heuristic: { a: 3, b: 2, d: 0 }, expected: 4 },
  { id: 'stale', nodes: { a: [route('newest', 6, 'b'), route('older', 1, 'c')],
    b: [route('recheck', 2, 'd')], c: [route('restore', 1, 'd')], d: [] },
    start: 'a', goal: 'd', heuristic: { a: 2, b: 2, c: 1, d: 0 }, expected: 2 },
  { id: 'disconnected', nodes: { a: [route('blocked', 1, 'b')], b: [route('return', 1, 'a')], d: [] },
    start: 'a', goal: 'd', heuristic: { a: 0, b: 0, d: 0 }, expected: null },
  { id: 'misleading', nodes: { a: [route('near', 1, 'b'), route('long', 1, 'c')],
    b: [route('expensive', 9, 'd')], c: [route('cheap', 3, 'd')], d: [] },
    start: 'a', goal: 'd', heuristic: { a: 3, b: 0, c: 3, d: 0 }, expected: 4 },
  { id: 'held-out', nodes: { a: [route('late', 3, 'd'), route('early', 1, 'b')],
    b: [route('commit', 1, 'c')], c: [route('finish', 1, 'd')], d: [] },
    start: 'a', goal: 'd', heuristic: { a: 2, b: 2, c: 1, d: 0 }, expected: 3 },
];

function searchPaths(input, weight) {
  const pending = [{ node: input.start, cost: 0, actions: [] }];
  const costs = new Map([[input.start, 0]]);
  let expanded = 0;
  while (pending.length) {
    const score = ({ node, cost }) => cost + weight * input.heuristic[node];
    pending.sort((a, b) => score(a) - score(b) || a.node.localeCompare(b.node, 'en'));
    const state = pending.shift();
    if (state.cost > costs.get(state.node)) continue;
    expanded++;
    if (state.node === input.goal) return { cost: state.cost, actions: state.actions, expanded };
    for (const edge of input.nodes[state.node]) {
      const cost = state.cost + edge.cost;
      if (cost >= (costs.get(edge.to) ?? Infinity)) continue;
      costs.set(edge.to, cost);
      pending.push({ node: edge.to, cost, actions: [...state.actions, edge.id] });
    }
  }
  return { cost: null, actions: [], expanded };
}

export async function graphSearch(weight) {
  return trials(() => routingCases.map((input) => {
    const candidate = searchPaths(input, weight);
    const baseline = searchPaths(input, 0);
    return { id: input.id, expected: input.expected, candidate, baseline,
      correct: candidate.cost === input.expected && baseline.cost === input.expected };
  }));
}

function words(text) {
  return text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

const corpus = [
  { id: 'outage', term: 'archive outage', exact: 'archive outage restart the service', distractor: 'archive outage bulletin ',
    extra: 'priorities metrics notes incident service reviews ', right: 'z-restore' },
  { id: 'lease', term: 'lighthouse lease', exact: 'lighthouse lease renew after checkpoint', distractor: 'lighthouse lease dashboard ',
    extra: 'requests cpu host directory runtime date ', right: 'z-renew' },
  { id: 'upgrade', term: 'ubuntu upgrade', exact: 'ubuntu upgrade migrate approvals safely', distractor: 'ubuntu upgrade weekly status ',
    extra: 'priority tests planning fix local tasks ', right: 'z-migration' },
  { id: 'held-out', term: 'replica checksum', exact: 'replica checksum compare approved source', distractor: 'replica checksum timeline ',
    extra: 'book summary notes metrics change log ', right: 'z-replica' },
  { id: 'length-counterexample', term: 'passport pin', exact: 'passport pin authorizes scope ', distractor: 'passport pin',
    extra: '', right: 'z-passport', long: true },
];

export async function retrieval() {
  const input = corpus.map((row) => ({ id: row.id, query: row.term, expected: [row.right], documents: [
    { id: 'a-index', text: row.distractor + row.extra.repeat(6) },
    { id: row.right, text: row.exact + (row.long ? 'approval station owner permissions receipt verified '.repeat(6) : '') },
    { id: 'm-unrelated', text: 'library references for database recovery' },
  ] }));
  input.push({ id: 'fallback', query: 'database', documents: [{ id: 'note', text: 'design meeting' }], expected: [] });
  const privateKey = generateKeyPairSync('ed25519').privateKey;
  const packages = Object.fromEntries(['bm25', 'overlap'].map((ranking) => [
    ranking, signAgentPackage({
      ...compileCreatorRecipe({ id: 'catalog-' + ranking, version: '1.0.0', title: 'Catalog retrieval',
        recipe: { kind: 'search', ranking, limit: 1 } }), privateKey,
    }),
  ]));
  const outputs = {};
  for (const [mode, signed] of Object.entries(packages)) {
    outputs[mode] = await trials(async () => {
      const rows = [];
      for (const { id, query, documents, expected } of input) {
        const measured = await testAgentPackage(signed, { operation: 'run', project: 'catalog', input: { query, documents }, state: {} });
        rows.push({ id, expected, actual: measured.action.output.ids });
      }
      return rows;
    }, 4);
  }
  return { fixtures: input, ...outputs, firstMatches: Object.fromEntries(Object.entries(outputs).map(([mode, { result }]) =>
    [mode, result.filter(({ expected, actual }) => JSON.stringify(expected) === JSON.stringify(actual)).length])) };
}

const evidenceCases = [
  { id: 'opposition', events: [
    { source: 'audit', fact: 'archive-ready', value: true },
    { source: 'owner', fact: 'archive-ready', value: false },
  ], expected: 'conflict' },
  { id: 'retracted', events: [
    { source: 'audit', fact: 'archive-ready', value: true },
    { source: 'policy', fact: 'archive-ready', value: false },
    { source: 'policy', fact: 'archive-ready', retract: true },
  ], expected: 'ready' },
  { id: 'negative', events: [{ source: 'audit', fact: 'archive-ready', value: false }], expected: 'blocked' },
  { id: 'unknown', events: [{ source: 'audit', fact: 'archive-ready', retract: true }], expected: 'unknown' },
  { id: 'held-out', events: [
    { source: 'intake', fact: 'archive-ready', value: true },
    { source: 'retention', fact: 'archive-ready', value: false },
    { source: 'intake', fact: 'archive-ready', retract: true },
  ], expected: 'blocked' },
];

function vote(events) {
  const facts = new Map();
  for (const event of events) {
    if (event.fact !== 'archive-ready') continue;
    if (event.retract) facts.delete(event.source);
    else facts.set(event.source, event.value);
  }
  const votes = new Set(facts.values());
  return { answer: votes.size > 1 ? 'conflict' : votes.has(false) ? 'blocked' : votes.has(true) ? 'ready' : 'unknown',
    supportingSources: [...facts.keys()] };
}

export async function evidenceRevision() {
  return trials(() => evidenceCases.map(({ id, events, expected }) => {
    const last = events.at(-1);
    return { id, expected, baseline: last.retract ? 'unknown' : last.value ? 'ready' : 'blocked',
      snapshot: vote(events), rehydrated: vote(JSON.parse(JSON.stringify(events))) };
  }));
}

const stations = [{ id: 'windows', slots: 1, cpu: 4, memoryMiB: 512 },
  { id: 'ubuntu', slots: 2, cpu: 4, memoryMiB: 512 }, { id: 'cloud', slots: 2, cpu: 8, memoryMiB: 1024 }];
const offer = (station, durationMs, bytes) => ({ station, durationMs, bytes });
function job(id, offers, { after = [], cpu = 2, memoryMiB = 256, deadlineMs = 20 } = {}) {
  return { id, cpu, memoryMiB, deadlineMs, offers, after };
}

export const schedules = [
  { id: 'scarce', stations, jobs: [
    job('flexible', [offer('windows', 4, 80), offer('ubuntu', 5, 20)]),
    job('native', [offer('windows', 4, 0)], { deadlineMs: 4 }),
    job('verify', [offer('ubuntu', 1, 0)], { after: ['flexible', 'native'] }),
  ] },
  { id: 'nested', stations, jobs: [
    job('native', [offer('windows', 3, 0)], { deadlineMs: 3 }),
    job('fetch', [offer('windows', 3, 10), offer('ubuntu', 1, 0), offer('cloud', 1, 90)]),
    job('repair', [offer('ubuntu', 3, 0), offer('cloud', 2, 120)], { after: ['fetch'] }),
    job('verify', [offer('cloud', 1, 100), offer('ubuntu', 2, 0)], { after: ['repair', 'native'] }),
  ] },
  { id: 'offline-replica', stations: stations.slice(0, 2), jobs: [
    job('replica', [offer('ubuntu', 4, 0)], { cpu: 4 }),
    job('native', [offer('windows', 1, 0)], { deadlineMs: 1 }),
    job('assemble', [offer('windows', 1, 0), offer('ubuntu', 1, 0)], { after: ['replica', 'native'] }),
    job('unavailable', []),
  ] },
  { id: 'held-out-large', stations, jobs: Array.from({ length: 9 }, (_, index) =>
    job('job-' + index, index % 3 === 0 ? [offer('windows', 2, 0)] :
      [offer('windows', 2, 30), offer('ubuntu', 3, 0), offer('cloud', 2, 140)],
    { after: index >= 4 ? ['job-' + (index - 3)] : [], deadlineMs: 11 })) },
];

export function checkSchedule(example, result) {
  if (!Array.isArray(result.assignments)) return false;
  const jobs = new Map(example.jobs.map((item) => [item.id, item]));
  const placements = new Map(result.assignments.map((item) => [item.job, item]));
  if (placements.size !== result.assignments.length) return false;
  for (const row of result.assignments) {
    const job = jobs.get(row.job);
    const offer = job?.offers.find(({ station }) => station === row.station);
    if (!offer || row.startMs < 0 || row.endMs - row.startMs !== offer.durationMs || row.endMs > job.deadlineMs ||
        row.bytes !== offer.bytes || job.after.some((prior) => !placements.has(prior) || placements.get(prior).endMs > row.startMs)) return false;
  }
  for (const station of example.stations) {
    const rows = result.assignments.filter(({ station: id }) => id === station.id);
    for (const { startMs } of rows) {
      const live = rows.filter((row) => row.startMs <= startMs && row.endMs > startMs);
      if (live.length > station.slots || live.reduce((n, row) => n + jobs.get(row.job).cpu, 0) > station.cpu ||
          live.reduce((n, row) => n + jobs.get(row.job).memoryMiB, 0) > station.memoryMiB) return false;
    }
  }
  return result.unscheduled.length === example.jobs.length - placements.size &&
    example.jobs.every(({ id }) => result.unscheduled.includes(id) !== placements.has(id)) &&
    result.bytes === result.assignments.reduce((n, { bytes }) => n + bytes, 0) &&
    result.makespanMs === Math.max(0, ...result.assignments.map(({ endMs }) => endMs));
}

export async function scheduling() {
  return trials(() => schedules.map((fixture) => {
    const result = scheduleStationBatch(fixture.jobs, fixture.stations, { maxNodes: 12000, timeLimitMs: 500 });
    return { id: fixture.id, baseline: result.baseline, selected: result.selected, nodes: result.search.nodes, limited: result.search.limited,
      feasible: checkSchedule(fixture, result.selected) };
  }), 4);
}

const permissionCases = [
  { id: 'allowed', principal: ['read', 'write'], child: ['read'], operation: 'read', visa: true, epoch: 2, current: 2, expected: true },
  { id: 'overbroad-child', principal: ['read'], child: ['read', 'write'], operation: 'write', visa: true, epoch: 2, current: 2, expected: false },
  { id: 'expired', principal: ['read'], child: ['read'], operation: 'read', visa: false, epoch: 2, current: 2, expected: false },
  { id: 'fenced-holder', principal: ['read'], child: ['read'], operation: 'read', visa: true, epoch: 1, current: 2, expected: false },
  { id: 'held-out', principal: ['read', 'write'], child: ['read'], operation: 'write', visa: true, epoch: 2, current: 2, expected: false },
];

export const policies = permissionCases;

export async function ruleGate() {
  const bit = { read: 1, write: 2 };
  const mask = (actions) => actions.reduce((value, action) => value | bit[action], 0);
  return trials(() => permissionCases.map(({ id, principal, child, operation, visa, epoch, current, expected }) => ({
    id, expected, membership: principal.includes(operation) && child.includes(operation) && visa && epoch === current,
    bitset: !!(mask(principal) & mask(child) & bit[operation]) && visa && epoch === current,
    weakBaseline: child.includes(operation) && visa,
  })));
}

function hashBit(term, bit) {
  let value = (0x9e3779b9 ^ Math.imul(bit + 1, 0x85ebca6b)) | 0;
  for (let offset = 0; offset < term.length; offset++) value = Math.imul(value ^ term.charCodeAt(offset), 0x7feb352d);
  value ^= value >>> 15;
  value = Math.imul(value, 0x846ca68b);
  return ((value ^ (value >>> 16)) & 1) ? 1 : -1;
}

function bundle(text, width) {
  const tokens = words(text);
  return Int8Array.from({ length: width }, (_, bit) =>
    tokens.reduce((sum, term) => sum + hashBit(term, bit), 0) > 0 ? 1 : -1);
}

export async function associativeMemory() {
  const corpus = [
    ['replica', 'archive replica checksum verify'], ['schedules', 'project deadline queue batch'],
    ['lease', 'lighthouse passport authority lease'], ['permissions', 'visa approval owner scope'],
  ];
  const cases = [['verify archive checksum', 'replica'], ['batch deadline', 'schedules'],
    ['lighthouse passport lease', 'lease'], ['owner visa scope', 'permissions'], ['unrelated bicycle basket', null]];
  const width = 512;
  return trials(() => cases.map(([query, expected]) => {
    const observation = bundle(query, width);
    const baseline = corpus.map(([id, text]) => [id, words(query).filter((term) => words(text).includes(term)).length])
      .sort((a, b) => b[1] - a[1]);
    const ranked = corpus.map(([id, value]) => {
      const encoded = bundle(value, width);
      return [id, encoded.reduce((count, value, offset) => count + Number(value === observation[offset]), 0)];
    }).sort((a, b) => b[1] - a[1]);
    return { query, expected, overlap: baseline[0][1] ? baseline[0][0] : null,
      hdc: ranked[0][1] >= width * 0.64 ? ranked[0][0] : null, similarityBits: ranked[0][1], width };
  }));
}
