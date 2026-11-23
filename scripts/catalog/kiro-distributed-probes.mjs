// Distributed coordination catalog probes: 09-05, 09-13, 09-15, 09-16, 07-17, 16-19.
// Every probe is a bounded, synthetic, seeded local simulation. Nothing here opens a socket,
// contacts a Station, or uses a private key. Expected outcomes are hand-declared in the fixtures.
import { createHash } from 'node:crypto';
import { trials } from './experiments.mjs';

export function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const sorted = (values) => [...values].sort();
const sum = (values) => values.reduce((total, value) => total + value, 0);
const mean = (values) => (values.length ? sum(values) / values.length : 0);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function measure(meta, fixtures, evaluate, summarize, repeats) {
  const measured = await trials(evaluate, repeats);
  return {
    ...meta,
    caseIds: fixtures.map(({ id }) => id),
    heldOut: fixtures.filter(({ heldOut }) => heldOut).map(({ id }) => id),
    summary: summarize(measured.result),
    ...measured,
  };
}

// ---------------------------------------------------------------------------
// 09-05 Seeded gossip dissemination versus direct fan-out on the same link graph.

const clusterEdges = [
  ['n0', 'n1'], ['n0', 'n2'], ['n0', 'n3'], ['n1', 'n2'], ['n1', 'n3'], ['n2', 'n3'],
  ['n4', 'n5'], ['n4', 'n6'], ['n4', 'n7'], ['n5', 'n6'], ['n5', 'n7'], ['n6', 'n7'],
  ['n3', 'n4'], ['n2', 'n5'],
];
const lineEdges = [['n0', 'n1'], ['n1', 'n2'], ['n2', 'n3'], ['n3', 'n4']];
const clusterNodes = ['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7'];
const sixteenSeeds = Array.from({ length: 16 }, (_, index) => index + 1);
const disseminationDefaults = { origin: 'n0', messageBytes: 100, ackBytes: 20, maxRounds: 10 };

// Hand-computed: 14 links give 28 flood transmissions (2800 bytes). Direct fan-out from n0 uses
// 13 hops at 120 bytes per hop (1560). Under the partition, n1..n3 cost 360 bytes and each of
// n4..n7 spends two hops (200 bytes) per round for 10 rounds (8000).
export const disseminationCases = [
  { id: 'flood-control', edges: clusterEdges, cut: [], drop: 0, fanout: 4, ttl: 1, seeds: [1],
    expected: { reachable: clusterNodes, gossipBytes: 2800, gossipCoverage: 8, gossipRoundsToFinalCoverage: 3,
      directBytes: 1560, directCoverage: 8, directRounds: 1 } },
  { id: 'clean-random', edges: clusterEdges, cut: [], drop: 0, fanout: 2, ttl: 3, seeds: sixteenSeeds,
    expected: { reachable: clusterNodes, directBytes: 1560, directCoverage: 8, directRounds: 1 } },
  { id: 'seeded-drops', edges: clusterEdges, cut: [], drop: 0.2, fanout: 2, ttl: 3, seeds: sixteenSeeds,
    expected: { reachable: clusterNodes } },
  { id: 'partition', edges: clusterEdges, cut: [['n2', 'n5'], ['n3', 'n4']], drop: 0, fanout: 2, ttl: 3, seeds: sixteenSeeds,
    expected: { reachable: ['n0', 'n1', 'n2', 'n3'], directBytes: 8360, directCoverage: 4, directRounds: 10 } },
  { id: 'held-out-line', heldOut: true, edges: lineEdges, cut: [], drop: 0.1, fanout: 1, ttl: 4, seeds: sixteenSeeds,
    expected: { reachable: ['n0', 'n1', 'n2', 'n3', 'n4'] } },
];

function undirected(edges) {
  const graph = {};
  for (const [a, b] of edges) {
    (graph[a] ??= []).push(b);
    (graph[b] ??= []).push(a);
  }
  for (const node of Object.keys(graph)) graph[node].sort();
  return graph;
}

const linkKey = (a, b) => (a < b ? a + '|' + b : b + '|' + a);

function pick(neighbors, count, rng) {
  const pool = [...neighbors];
  for (let index = 0; index < Math.min(count, pool.length); index++) {
    const swap = index + Math.floor(rng() * (pool.length - index));
    [pool[index], pool[swap]] = [pool[swap], pool[index]];
  }
  return pool.slice(0, count);
}

function gossipRun(fixture, graph, cut, seed) {
  const rng = mulberry32(seed);
  const lost = (from, to) => cut.has(linkKey(from, to)) || rng() < fixture.drop;
  const informed = new Set([fixture.origin]);
  const ttl = new Map([[fixture.origin, fixture.ttl]]);
  let bytes = 0, messages = 0, rounds = 0, lastNew = 0;
  while (rounds < fixture.maxRounds && [...ttl.values()].some((left) => left > 0)) {
    rounds++;
    const newly = [];
    for (const node of sorted(ttl.keys())) {
      if (ttl.get(node) <= 0) continue;
      ttl.set(node, ttl.get(node) - 1);
      for (const peer of pick(graph[node], fixture.fanout, rng)) {
        bytes += fixture.messageBytes;
        messages++;
        if (lost(node, peer)) continue;
        if (!informed.has(peer) && !newly.includes(peer)) newly.push(peer);
      }
    }
    for (const peer of newly) {
      informed.add(peer);
      ttl.set(peer, fixture.ttl);
    }
    if (newly.length) lastNew = rounds;
  }
  return { seed, informed: sorted(informed), coverage: informed.size, bytes, messages, rounds, roundsToFinalCoverage: lastNew };
}

function shortestPaths(graph, origin) {
  const parents = new Map([[origin, null]]);
  const queue = [origin];
  while (queue.length) {
    const node = queue.shift();
    for (const next of graph[node]) if (!parents.has(next)) { parents.set(next, node); queue.push(next); }
  }
  const paths = new Map();
  for (const node of parents.keys()) {
    const path = [];
    for (let at = node; at !== null; at = parents.get(at)) path.unshift(at);
    paths.set(node, path);
  }
  return paths;
}

function directRun(fixture, graph, cut, seed) {
  const rng = mulberry32(seed ^ 0x5bd1e995);
  const paths = shortestPaths(graph, fixture.origin);
  const targets = Object.keys(graph).filter((node) => node !== fixture.origin).sort();
  const informed = new Set([fixture.origin]);
  const acked = new Set();
  let bytes = 0, messages = 0, rounds = 0, lastNew = 0;
  const send = (path, size) => {
    for (let hop = 1; hop < path.length; hop++) {
      bytes += size;
      messages++;
      if (cut.has(linkKey(path[hop - 1], path[hop])) || rng() < fixture.drop) return false;
    }
    return true;
  };
  while (rounds < fixture.maxRounds && targets.some((target) => !acked.has(target) && paths.has(target))) {
    rounds++;
    for (const target of targets) {
      if (acked.has(target) || !paths.has(target)) continue;
      const path = paths.get(target);
      if (!send(path, fixture.messageBytes)) continue;
      if (!informed.has(target)) { informed.add(target); lastNew = rounds; }
      if (send([...path].reverse(), fixture.ackBytes)) acked.add(target);
    }
  }
  return { seed, informed: sorted(informed), coverage: informed.size, bytes, messages, rounds, roundsToFinalCoverage: lastNew,
    unacked: targets.filter((target) => !acked.has(target)) };
}

function runSummary(runs, reachable) {
  const coverage = runs.map((run) => run.coverage);
  return {
    runs: runs.length,
    fullCoverageRuns: runs.filter((run) => run.coverage === reachable.length).length,
    outsideReachable: runs.filter((run) => run.informed.some((node) => !reachable.includes(node))).length,
    minCoverage: Math.min(...coverage),
    maxCoverage: Math.max(...coverage),
    meanBytes: mean(runs.map((run) => run.bytes)),
    meanRoundsToFinalCoverage: mean(runs.map((run) => run.roundsToFinalCoverage)),
  };
}

function evaluateDissemination() {
  return disseminationCases.map((input) => {
    const fixture = { ...disseminationDefaults, ...input };
    const graph = undirected(fixture.edges);
    const cut = new Set(fixture.cut.map(([a, b]) => linkKey(a, b)));
    const gossip = fixture.seeds.map((seed) => gossipRun(fixture, graph, cut, seed));
    const direct = fixture.seeds.map((seed) => directRun(fixture, graph, cut, seed));
    const gossipSummary = runSummary(gossip, fixture.expected.reachable);
    const directSummary = runSummary(direct, fixture.expected.reachable);
    const propagation = gossipSummary.fullCoverageRuns !== directSummary.fullCoverageRuns
      ? (gossipSummary.fullCoverageRuns > directSummary.fullCoverageRuns ? 'gossip' : 'direct')
      : gossipSummary.meanRoundsToFinalCoverage === directSummary.meanRoundsToFinalCoverage ? 'tie'
        : gossipSummary.meanRoundsToFinalCoverage < directSummary.meanRoundsToFinalCoverage ? 'gossip' : 'direct';
    return { id: fixture.id, heldOut: !!fixture.heldOut, drop: fixture.drop, cut: fixture.cut, expected: fixture.expected,
      gossip, direct, gossipSummary, directSummary, propagation,
      bytesRatio: directSummary.meanBytes ? gossipSummary.meanBytes / directSummary.meanBytes : null };
  });
}

function summarizeDissemination(rows) {
  return {
    networkAvailabilityMeasured: false,
    propagation: Object.fromEntries(rows.map((row) => [row.id, row.propagation])),
    bytesRatio: Object.fromEntries(rows.map((row) => [row.id, row.bytesRatio])),
    partitionCrossings: sum(rows.map((row) => row.gossipSummary.outsideReachable + row.directSummary.outsideReachable)),
    inconclusive: 'Neither protocol can reach the far side of a partition; the partition case only compares wasted bytes.',
  };
}

export function disseminationProbe(repeats = 5) {
  return measure({
    id: '09-05',
    title: 'Seeded gossip dissemination versus direct fan-out',
    scope: 'Synchronous push gossip with a per-node TTL and fixed fanout over a fixed undirected link graph. ' +
      'Per-transmission drops come from a seeded mulberry32 stream; partitions are cut links. Stochastic cases use 16 seeds.',
    baseline: 'Direct fan-out from the origin along BFS shortest paths on the same graph, retrying each target every round ' +
      'until an acknowledgement returns. Message (100 B) and ack (20 B) bytes are counted per hop, including hops that are dropped.',
    boundary: 'Simulated rounds on a synthetic graph. No real network availability, latency, or Station liveness is measured or implied.',
    controls: ['flood-control: fanout equals degree and TTL 1, so gossip is deterministic flooding with hand-computed bytes',
      'zero-drop direct fan-out bytes hand-computed from hop counts'],
  }, disseminationCases, evaluateDissemination, summarizeDissemination, repeats);
}

// ---------------------------------------------------------------------------
// 09-13 Exact cross-host totals from local Station counters.
// Reports are signed-source-shaped: a SHA-256 digest over the payload and key ID checks integrity
// of the synthetic shape only. It is not authentication and no private key is involved.

const COUNTER = 'station.jobs.completed';
const counterClock = { now: 1000, maxAgeMs: 300 };
const shapeDigest = (payload, keyId) => createHash('sha256').update(JSON.stringify({ keyId, ...payload })).digest('hex');

export function counterReport(host, seq, cumulative, delta, signedAt = 990) {
  const payload = { host, counter: COUNTER, seq, cumulative, delta, signedAt };
  const keyId = 'station-' + host + '-k1';
  return { payload, source: { keyId, alg: 'sha256-shape', digest: shapeDigest(payload, keyId) } };
}

export function verifyCounterShape(report) {
  const { payload, source } = report ?? {};
  return !!payload && !!source && source.alg === 'sha256-shape' && payload.counter === COUNTER &&
    source.keyId === 'station-' + payload.host + '-k1' && source.digest === shapeDigest(payload, source.keyId);
}

const tampered = (report, changes) => ({ payload: { ...report.payload, ...changes }, source: { ...report.source } });
const R = counterReport;

function counterCases() {
  const red = { a1: R('A', 1, 3, 3), b1: R('B', 1, 4, 4), a2: R('A', 2, 5, 2), c1: R('C', 1, 2, 2) };
  const st = { a1: R('A', 1, 3, 3), a2: R('A', 2, 5, 2), b1: R('B', 1, 1, 1), b2: R('B', 2, 3, 2), b3: R('B', 3, 6, 3), c1: R('C', 1, 4, 4) };
  const mi = { a1: R('A', 1, 2, 2), b1: R('B', 1, 3, 3), c1: R('C', 1, 1, 1) };
  const ho = { w1: R('W', 1, 1, 1), w2: R('W', 2, 3, 2), w3: R('W', 3, 6, 3), x1: R('X', 1, 5, 5), x2: R('X', 2, 10, 5),
    y1: R('Y', 1, 7, 7), z1: R('Z', 1, 2, 2), z2: R('Z', 2, 4, 2), z3: R('Z', 3, 6, 2) };
  return [
    { id: 'redelivery', members: ['A', 'B', 'C'], truth: { A: [2, 1, 2], B: [4], C: [1, 1] },
      arrivals: [red.a1, red.b1, red.a2, red.c1, red.a2, red.b1],
      expected: { oracle: 11, status: 'exact', total: 11, lowerBound: 11, missing: [], stale: [], rejected: 0, additive: 17, lastArrival: 11 } },
    { id: 'stale-reorder', members: ['A', 'B', 'C'], truth: { A: [3, 2], B: [1, 2, 3], C: [4] },
      arrivals: [st.a2, st.b1, st.b3, st.c1, st.a1, st.b2, tampered(st.a2, { seq: 9, cumulative: 50, delta: 45 })],
      expected: { oracle: 15, status: 'exact', total: 15, lowerBound: 15, missing: [], stale: [], rejected: 1, additive: 15, lastArrival: 10,
        unverifiedLowerBound: 60 } },
    { id: 'missing-participant', members: ['A', 'B', 'C', 'D'], truth: { A: [2], B: [3], C: [1], D: [6] },
      arrivals: [mi.a1, mi.b1, mi.c1, mi.a1],
      expected: { oracle: 12, status: 'incomplete', total: null, lowerBound: 6, missing: ['D'], stale: [], rejected: 0, additive: 8, lastArrival: 6 } },
    { id: 'stale-signed-counter', members: ['A', 'B', 'C'], truth: { A: [1, 1], B: [5], C: [2, 3] },
      arrivals: [R('A', 1, 2, 2, 900), R('B', 1, 5, 5, 950), R('C', 1, 2, 2, 600)],
      expected: { oracle: 12, status: 'stale', total: null, lowerBound: 9, missing: [], stale: ['C'], rejected: 0, additive: 9, lastArrival: 9 } },
    { id: 'held-out', heldOut: true, members: ['W', 'X', 'Y', 'Z'], truth: { W: [1, 2, 3], X: [5, 5], Y: [7], Z: [2, 2, 2] },
      arrivals: [ho.w1, ho.x2, ho.w3, ho.y1, ho.x1, ho.z2, ho.z3, ho.w2, ho.z1, ho.y1, ho.z3],
      expected: { oracle: 29, status: 'exact', total: 29, lowerBound: 29, missing: [], stale: [], rejected: 0, additive: 38, lastArrival: 21 } },
  ];
}

export const counterAggregationCases = counterCases();

const additiveTotal = (payloads) => sum(payloads.map(({ delta }) => delta));

function lastArrivalTotal(payloads) {
  const last = new Map();
  for (const payload of payloads) last.set(payload.host, payload.cumulative);
  return sum([...last.values()]);
}

// Candidate: grow-only per-host state. Keep the highest sequence per member, then report an exact
// total only when every member is present and fresh. Otherwise report a lower bound and abstain.
function maxSequenceAggregate(payloads, members, clock) {
  const latest = new Map();
  for (const payload of payloads) {
    if (!latest.has(payload.host) || payload.seq > latest.get(payload.host).seq) latest.set(payload.host, payload);
  }
  const present = members.filter((host) => latest.has(host));
  const missing = members.filter((host) => !latest.has(host));
  const stale = present.filter((host) => clock.now - latest.get(host).signedAt > clock.maxAgeMs);
  const lowerBound = sum(present.map((host) => latest.get(host).cumulative));
  const status = missing.length ? 'incomplete' : stale.length ? 'stale' : 'exact';
  return { status, total: status === 'exact' ? lowerBound : null, lowerBound, missing, stale,
    unknownHosts: sorted([...latest.keys()].filter((host) => !members.includes(host))),
    perHost: Object.fromEntries(present.map((host) => [host, latest.get(host).cumulative])) };
}

function evaluateCounters() {
  return counterAggregationCases.map((fixture) => {
    const delivered = structuredClone(fixture.arrivals);
    const accepted = delivered.filter(verifyCounterShape).map(({ payload }) => payload);
    const oracle = sum(Object.values(fixture.truth).flat());
    const candidate = maxSequenceAggregate(accepted, fixture.members, counterClock);
    const unverified = maxSequenceAggregate(delivered.map(({ payload }) => payload), fixture.members, counterClock);
    const additive = additiveTotal(accepted);
    const lastArrival = lastArrivalTotal(accepted);
    return { id: fixture.id, heldOut: !!fixture.heldOut, expected: fixture.expected, oracle,
      delivered: delivered.length, rejected: delivered.length - accepted.length, candidate, additive, lastArrival,
      unverifiedControl: { status: unverified.status, lowerBound: unverified.lowerBound },
      correct: {
        candidate: candidate.status === fixture.expected.status &&
          (candidate.status === 'exact' ? candidate.total === oracle : candidate.lowerBound <= oracle),
        additive: additive === oracle,
        lastArrival: lastArrival === oracle,
      } };
  });
}

function summarizeCounters(rows) {
  const claims = (pick) => ({
    correct: rows.filter((row) => pick(row) === row.oracle).length,
    falseExact: rows.filter((row) => pick(row) !== null && pick(row) !== row.oracle).length,
    abstained: rows.filter((row) => pick(row) === null).length,
  });
  return {
    oracleMatchesHandExpected: rows.every((row) => row.oracle === row.expected.oracle),
    candidate: claims((row) => row.candidate.total),
    additive: claims((row) => row.additive),
    lastArrival: claims((row) => row.lastArrival),
    rejectedReports: sum(rows.map((row) => row.rejected)),
  };
}

export function counterProbe(repeats = 5) {
  return measure({
    id: '09-13',
    title: 'Exact cross-host totals from local Station counters',
    scope: 'Per-host cumulative counters with sequence numbers, signed-source-shaped digests and a fixed freshness window ' +
      '(now 1000, max age 300). The aggregator keeps the highest verified sequence per declared member.',
    baseline: 'Two matched baselines on the same verified reports: additive delta summing and last-arrival-per-host. ' +
      'Ground truth is a centralized synthetic oracle summing every declared increment.',
    boundary: 'Digests check the synthetic shape only and are not authentication. Membership and clock are fixed inputs, ' +
      'not discovered. A missing or stale member yields a lower bound and abstention, never an exact total.',
    controls: ['tampered higher-sequence report rejected by shape verification; unverified control shows the inflated total',
      'oracle totals compared with hand-declared totals'],
  }, counterAggregationCases, evaluateCounters, summarizeCounters, repeats);
}

// ---------------------------------------------------------------------------
// 09-15 Disagreement across independent, policy-eligible observations triggers a new fact.

export const gatherPolicy = { wrongLoss: 10, checkCost: 4, minIndependent: 2 };
const said = (source, group, value, eligible = true) => ({ source, group, value, eligible });

export const disagreementCases = [
  { id: 'agree-independent', truth: true, observations: [said('s1', 'g1', true), said('s2', 'g2', true)],
    expected: { decision: true, gathered: false, trigger: null, majority: true } },
  { id: 'disagree', truth: false, observations: [said('s1', 'g1', true), said('s2', 'g2', false), said('s3', 'g3', true)],
    expected: { decision: false, gathered: true, trigger: 'disagreement', majority: true } },
  { id: 'correlated-agreement-wrong', truth: false,
    observations: [said('mirror-1', 'mirror', true), said('mirror-2', 'mirror', true), said('mirror-3', 'mirror', true),
      said('s4', 'g4', false, false)],
    expected: { decision: false, gathered: true, trigger: 'insufficient-independence', majority: true } },
  { id: 'ineligible-dissent', truth: true,
    observations: [said('s1', 'g1', true), said('s2', 'g2', true), said('s3', 'g3', false, false)],
    expected: { decision: true, gathered: false, trigger: null, majority: true } },
  { id: 'independent-agreement-wrong', truth: false, observations: [said('s1', 'g1', true), said('s2', 'g2', true)],
    expected: { decision: true, gathered: false, trigger: null, majority: true } },
  { id: 'held-out', heldOut: true, truth: true,
    observations: [said('s1', 'g1', false), said('s2', 'g1', false), said('s3', 'g2', true), said('s4', 'g3', true)],
    expected: { decision: true, gathered: true, trigger: 'disagreement', majority: null } },
];

function disagreementGate(observations, independentCheck) {
  const groups = new Map();
  for (const item of observations) {
    if (!item.eligible) continue;
    if (!groups.has(item.group)) groups.set(item.group, new Set());
    groups.get(item.group).add(item.value);
  }
  const conflictedGroups = sorted([...groups].filter(([, values]) => values.size > 1).map(([group]) => group));
  const votes = [...groups.values()].filter((values) => values.size === 1).map((values) => [...values][0]);
  const trigger = new Set(votes).size > 1 || conflictedGroups.length ? 'disagreement'
    : votes.length < gatherPolicy.minIndependent ? 'insufficient-independence' : null;
  const priorDecision = trigger ? null : votes[0];
  return { independentGroups: groups.size, conflictedGroups, trigger, gathered: !!trigger, priorDecision,
    decision: trigger ? independentCheck() : priorDecision };
}

function majorityVote(observations) {
  const yes = observations.filter(({ value }) => value === true).length;
  const no = observations.length - yes;
  return yes > no ? true : no > yes ? false : null;
}

function decisionCost(rows, pick) {
  const picked = rows.map((row) => ({ truth: row.truth, ...pick(row) }));
  const errors = picked.filter(({ decision, truth }) => decision !== null && decision !== truth).length;
  const abstained = picked.filter(({ decision }) => decision === null).length;
  const checks = picked.filter(({ gathered }) => gathered).length;
  return { errors, abstained, checks, cost: (errors + abstained) * gatherPolicy.wrongLoss + checks * gatherPolicy.checkCost };
}

function evaluateDisagreement() {
  return disagreementCases.map((fixture) => {
    // The independent check is a simulated authorized re-measurement that returns the synthetic truth.
    let checksRun = 0;
    const independentCheck = () => { checksRun++; return fixture.truth; };
    const candidate = disagreementGate(fixture.observations, independentCheck);
    return { id: fixture.id, heldOut: !!fixture.heldOut, truth: fixture.truth, expected: fixture.expected,
      candidate, checksRun, majority: { decision: majorityVote(fixture.observations), gathered: false },
      alwaysCheck: { decision: fixture.truth, gathered: true },
      hypotheticalCheckValue: (candidate.priorDecision === fixture.truth ? 0 : gatherPolicy.wrongLoss) - gatherPolicy.checkCost,
      matchesExpected: candidate.decision === fixture.expected.decision && candidate.gathered === fixture.expected.gathered &&
        candidate.trigger === fixture.expected.trigger && majorityVote(fixture.observations) === fixture.expected.majority };
  });
}

function summarizeDisagreement(rows) {
  const candidate = decisionCost(rows, (row) => row.candidate);
  const majority = decisionCost(rows, (row) => row.majority);
  const alwaysCheck = decisionCost(rows, (row) => row.alwaysCheck);
  const extraChecks = alwaysCheck.checks - candidate.checks;
  return {
    policy: gatherPolicy, candidate, majority, alwaysCheck,
    breakEvenCheckCost: extraChecks
      ? ((candidate.errors + candidate.abstained) - (alwaysCheck.errors + alwaysCheck.abstained)) * gatherPolicy.wrongLoss / extraChecks
      : null,
    missedByTrigger: rows.filter((row) => !row.candidate.gathered && row.candidate.decision !== row.truth).map((row) => row.id),
    wastedChecksAvoided: rows.filter((row) => !row.candidate.gathered && row.hypotheticalCheckValue < 0).map((row) => row.id),
  };
}

export function disagreementProbe(repeats = 5) {
  return measure({
    id: '09-15',
    title: 'Disagreement-triggered fact gathering',
    scope: 'Binary fact with synthetic observations tagged by source, independence group and policy eligibility. ' +
      'Ineligible observations are ignored; each independence group gets one vote. Disagreement, an internally conflicted group, ' +
      'or fewer than two independent groups triggers one authorized independent check.',
    baseline: 'Majority vote over all observations regardless of eligibility or correlation (never checks), and an always-check policy. ' +
      'Costs use a fixed loss of 10 per wrong or abstained decision and 4 per check.',
    boundary: 'The independent check is simulated as returning the synthetic truth. Common-mode errors across nominally independent ' +
      'groups are not detected; that case is kept as a negative result.',
    controls: ['ineligible dissent must not trigger a check', 'always-check policy as cost control', 'break-even check cost'],
  }, disagreementCases, evaluateDisagreement, summarizeDisagreement, repeats);
}

// ---------------------------------------------------------------------------
// 09-16 Finite observation quorum with isolated witnesses and at most one faulty source.

const witness = (id, response, domain = id) => ({ id, domain, response });
const fourHonest = (value) => ['w1', 'w2', 'w3', 'w4'].map((id) => witness(id, value));

export const quorumCases = [
  { id: 'honest', truth: 'v2', capacity: 4, witnesses: fourHonest('v2'),
    expected: { decision: 'v2', reason: 'quorum', used: 3, first: 'v2', plurality: 'v2', naive: 'v2' } },
  { id: 'one-faulty-first', truth: 'v2', capacity: 4,
    witnesses: [witness('w1', 'v9'), witness('w2', 'v2'), witness('w3', 'v2'), witness('w4', 'v2')],
    expected: { decision: 'v2', reason: 'quorum', used: 4, first: 'v9', plurality: 'v2', naive: 'v2' } },
  { id: 'tie', truth: 'v2', capacity: 4,
    witnesses: [witness('w1', 'v2'), witness('w2', 'v2'), witness('w3', 'v9'), witness('w4', 'v9')],
    expected: { decision: null, reason: 'tie', used: 4, first: 'v2', plurality: null, naive: null } },
  { id: 'fault-and-crash', truth: 'v2', capacity: 4,
    witnesses: [witness('w1', 'v2'), witness('w2', 'v9'), witness('w3', null), witness('w4', 'v2')],
    expected: { decision: null, reason: 'no-quorum', used: 4, first: 'v2', plurality: 'v2', naive: null } },
  { id: 'capacity-liveness', truth: 'v2', capacity: 2, witnesses: fourHonest('v2'),
    expected: { decision: null, reason: 'liveness-capacity', used: 2, first: 'v2', plurality: 'v2', naive: null } },
  { id: 'shared-feed', truth: 'v2', capacity: 4,
    witnesses: [witness('w1', 'v9', 'feed'), witness('w2', 'v9', 'feed'), witness('w3', 'v9', 'feed'), witness('w4', 'v2')],
    expected: { decision: null, reason: 'insufficient-isolated-witnesses', used: 0, first: 'v9', plurality: 'v9', naive: 'v9' } },
  { id: 'two-crashed', truth: 'v2', capacity: 4,
    witnesses: [witness('w1', 'v2'), witness('w2', null), witness('w3', null), witness('w4', 'v2')],
    expected: { decision: null, reason: 'liveness-unresponsive', used: 4, first: 'v2', plurality: 'v2', naive: null } },
  { id: 'held-out', heldOut: true, truth: 'v3', capacity: 4,
    witnesses: [witness('w3', 'v1'), witness('w1', 'v3'), witness('w4', 'v3'), witness('w2', 'v3')],
    expected: { decision: 'v3', reason: 'quorum', used: 4, first: 'v1', plurality: 'v3', naive: 'v3' } },
];

// Accept a value once 2f+1 isolation domains report it. A domain whose witnesses disagree casts no vote.
function observationQuorum(fixture, { faults = 1, isolate = true } = {}) {
  const quorum = 2 * faults + 1;
  const domainOf = (item) => (isolate ? item.domain : item.id);
  if (new Set(fixture.witnesses.map(domainOf)).size < quorum) {
    return { decision: null, reason: 'insufficient-isolated-witnesses', used: 0, counts: {}, quorum };
  }
  const seen = new Map();
  const tally = () => {
    const counts = {};
    for (const values of seen.values()) if (values.size === 1) { const [value] = values; counts[value] = (counts[value] ?? 0) + 1; }
    return counts;
  };
  let used = 0;
  for (const item of fixture.witnesses) {
    if (used >= fixture.capacity) break;
    used++;
    if (item.response === null) continue;
    const domain = domainOf(item);
    if (!seen.has(domain)) seen.set(domain, new Set());
    seen.get(domain).add(item.response);
    const counts = tally();
    const winner = Object.keys(counts).find((value) => counts[value] >= quorum);
    if (winner) return { decision: winner, reason: 'quorum', used, counts, quorum };
  }
  const counts = tally();
  const ranked = Object.values(counts).sort((a, b) => b - a);
  const reason = sum(ranked) < quorum ? (used < fixture.witnesses.length ? 'liveness-capacity' : 'liveness-unresponsive')
    : ranked.length > 1 && ranked[0] === ranked[1] ? 'tie' : 'no-quorum';
  return { decision: null, reason, used, counts, quorum };
}

const answered = (fixture) => fixture.witnesses.slice(0, fixture.capacity).map(({ response }) => response).filter((value) => value !== null);

function pluralityVote(responses) {
  const counts = {};
  for (const value of responses) counts[value] = (counts[value] ?? 0) + 1;
  const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  return !ranked.length || (ranked.length > 1 && ranked[0][1] === ranked[1][1]) ? null : ranked[0][0];
}

function evaluateQuorum() {
  return quorumCases.map((fixture) => {
    const candidate = observationQuorum(fixture);
    const naive = observationQuorum(fixture, { isolate: false });
    const responses = answered(fixture);
    const first = responses[0] ?? null;
    const plurality = pluralityVote(responses);
    return { id: fixture.id, heldOut: !!fixture.heldOut, truth: fixture.truth, capacity: fixture.capacity, expected: fixture.expected,
      candidate, naive: { decision: naive.decision, reason: naive.reason, used: naive.used }, first, plurality,
      matchesExpected: same({ decision: candidate.decision, reason: candidate.reason, used: candidate.used, first, plurality,
        naive: naive.decision }, fixture.expected) };
  });
}

function summarizeQuorum(rows) {
  const tally = (pick) => ({
    correct: rows.filter((row) => pick(row) === row.truth).length,
    wrong: rows.filter((row) => pick(row) !== null && pick(row) !== row.truth).length,
    abstained: rows.filter((row) => pick(row) === null).length,
  });
  return {
    quorum: tally((row) => row.candidate.decision),
    naiveWitnessCount: tally((row) => row.naive.decision),
    firstResponse: tally((row) => row.first),
    plurality: tally((row) => row.plurality),
    abstentionReasons: Object.fromEntries(rows.filter((row) => row.candidate.decision === null).map((row) => [row.id, row.candidate.reason])),
    matchedExpected: rows.filter((row) => row.matchesExpected).length,
  };
}

export function quorumProbe(repeats = 5) {
  return measure({
    id: '09-16',
    title: 'Finite observation quorum with isolated witnesses',
    scope: 'Four synthetic witnesses queried in a fixed order up to a capacity budget, tolerating at most one faulty source (quorum 2f+1 = 3 ' +
      'isolation domains). Early stop on quorum. Abstention reasons: tie, no-quorum, liveness-capacity, liveness-unresponsive, ' +
      'insufficient-isolated-witnesses.',
    baseline: 'First response, plurality over the same responses within capacity, and a naive quorum that counts witnesses instead of isolation domains.',
    boundary: 'Honest witnesses report the synthetic truth exactly. Cases with two faults or a shared feed exceed the f = 1 assumption ' +
      'and are kept to show abstention, not safety guarantees.',
    controls: ['naive witness-count quorum on the shared-feed case', 'restricted capacity with all-honest witnesses'],
  }, quorumCases, evaluateQuorum, summarizeQuorum, repeats);
}

// ---------------------------------------------------------------------------
// 07-17 Select an authorized observation that can falsify one of two causal explanations.

export function simulateWorkload({ requests, writeEvery, missEvery, queueDepth }) {
  const latencies = [];
  const writeQueues = [];
  let misses = 0;
  for (let index = 0; index < requests; index++) {
    const write = index % writeEvery === 0;
    const miss = index % missEvery === 0;
    if (miss) misses++;
    if (write) writeQueues.push(queueDepth);
    latencies.push(2 + (miss ? 10 : 0) + (write ? 3 * queueDepth : 0));
  }
  latencies.sort((a, b) => a - b);
  return { requests, hitRate: (requests - misses) / requests, missRate: misses / requests,
    meanWriteQueue: mean(writeQueues), p95: latencies[Math.ceil((95 * requests) / 100) - 1] };
}

const explanations = ['cache', 'disk'];
const observationCatalog = {
  'p95-latency': { measure: (m) => (m.p95 >= 10 ? 'high' : 'normal'), predicts: { cache: 'high', disk: 'high' } },
  'cache-hit-rate': { measure: (m) => (m.hitRate < 0.7 ? 'low' : m.hitRate > 0.85 ? 'normal' : 'ambiguous'),
    predicts: { cache: 'low', disk: 'normal' } },
  'disk-queue-depth': { measure: (m) => (m.meanWriteQueue >= 4 ? 'high' : m.meanWriteQueue <= 2 ? 'normal' : 'ambiguous'),
    predicts: { cache: 'normal', disk: 'high' } },
  'kernel-trace': { measure: (m) => (m.missRate >= 0.25 ? 'cache-stall' : m.meanWriteQueue >= 4 ? 'io-wait' : 'idle'),
    predicts: { cache: 'cache-stall', disk: 'io-wait' } },
};
const workloads = {
  cache: { requests: 100, writeEvery: 4, missEvery: 2, queueDepth: 1 },
  disk: { requests: 100, writeEvery: 4, missEvery: 20, queueDepth: 6 },
  mixed: { requests: 100, writeEvery: 4, missEvery: 5, queueDepth: 3 },
  none: { requests: 100, writeEvery: 4, missEvery: 20, queueDepth: 1 },
};
const listCosts = { 'p95-latency': 1, 'cache-hit-rate': 2, 'disk-queue-depth': 3, 'kernel-trace': 1 };
const operatorAuthorized = ['p95-latency', 'cache-hit-rate', 'disk-queue-depth'];
const settled = (selected, observed, status, falsified, survivor, cheapestStatus) =>
  ({ selected, observed, status, falsified, survivor, cheapest: 'p95-latency', cheapestStatus });

export const falsificationCases = [
  { id: 'cache-cause', cause: 'cache', workload: workloads.cache, costs: listCosts, authorized: operatorAuthorized,
    expected: settled('cache-hit-rate', 'low', 'falsified-one', ['disk'], 'cache', 'inconclusive') },
  { id: 'disk-cause', cause: 'disk', workload: workloads.disk, costs: listCosts, authorized: operatorAuthorized,
    expected: settled('cache-hit-rate', 'normal', 'falsified-one', ['cache'], 'disk', 'inconclusive') },
  { id: 'mixed-ambiguous', cause: 'mixed', workload: workloads.mixed, costs: listCosts, authorized: operatorAuthorized,
    expected: settled('cache-hit-rate', 'ambiguous', 'inconclusive', [], null, 'inconclusive') },
  { id: 'restricted-policy', cause: 'cache', workload: workloads.cache, costs: listCosts, authorized: ['p95-latency'],
    expected: settled(null, null, 'no-authorized-falsifier', [], null, 'inconclusive') },
  { id: 'no-cause', cause: 'none', workload: workloads.none, costs: listCosts, authorized: operatorAuthorized,
    expected: settled('cache-hit-rate', 'normal', 'falsified-one', ['cache'], 'disk', 'both-falsified') },
  { id: 'held-out', heldOut: true, cause: 'disk', workload: { requests: 80, writeEvery: 5, missEvery: 40, queueDepth: 6 },
    costs: { ...listCosts, 'cache-hit-rate': 5 }, authorized: operatorAuthorized,
    expected: settled('disk-queue-depth', 'high', 'falsified-one', ['cache'], 'disk', 'inconclusive') },
];

const discriminates = (name) => observationCatalog[name].predicts.cache !== observationCatalog[name].predicts.disk;
const cheapestOf = (names, costs) => [...names].sort((a, b) => costs[a] - costs[b] || a.localeCompare(b, 'en'))[0] ?? null;

function falsify(name, metrics, costs) {
  if (!name) return { observation: null, cost: 0, observed: null, status: 'no-authorized-falsifier', falsified: [], survivor: null };
  const { measure: read, predicts } = observationCatalog[name];
  const observed = read(metrics);
  const falsified = observed === 'ambiguous' ? [] : explanations.filter((cause) => predicts[cause] !== observed);
  const status = falsified.length === 0 ? 'inconclusive' : falsified.length === 1 ? 'falsified-one' : 'both-falsified';
  return { observation: name, cost: costs[name], observed, status, falsified,
    survivor: status === 'falsified-one' ? explanations.find((cause) => !falsified.includes(cause)) : null };
}

function evaluateFalsification() {
  return falsificationCases.map((fixture) => {
    const metrics = simulateWorkload(fixture.workload);
    const candidate = falsify(cheapestOf(fixture.authorized.filter(discriminates), fixture.costs), metrics, fixture.costs);
    const cheapest = falsify(cheapestOf(fixture.authorized, fixture.costs), metrics, fixture.costs);
    return { id: fixture.id, heldOut: !!fixture.heldOut, cause: fixture.cause, expected: fixture.expected, metrics,
      unauthorizedDiscriminators: sorted(Object.keys(observationCatalog).filter((name) => discriminates(name) && !fixture.authorized.includes(name))),
      candidate, cheapest, survivorIsCause: candidate.survivor === fixture.cause,
      matchesExpected: same({ selected: candidate.observation, observed: candidate.observed, status: candidate.status,
        falsified: candidate.falsified, survivor: candidate.survivor, cheapest: cheapest.observation, cheapestStatus: cheapest.status },
      fixture.expected) };
  });
}

function summarizeFalsification(rows) {
  const tally = (pick) => ({
    cost: sum(rows.map((row) => pick(row).cost)),
    falsifiedOne: rows.filter((row) => pick(row).status === 'falsified-one').length,
    inconclusive: rows.filter((row) => ['inconclusive', 'no-authorized-falsifier'].includes(pick(row).status)).length,
    bothFalsified: rows.filter((row) => pick(row).status === 'both-falsified').length,
  });
  return {
    candidate: tally((row) => row.candidate),
    cheapest: tally((row) => row.cheapest),
    survivorMatchesCause: rows.filter((row) => row.survivorIsCause).length,
    misleadingSurvivors: rows.filter((row) => row.candidate.survivor && !row.survivorIsCause).map((row) => row.id),
    matchedExpected: rows.filter((row) => row.matchesExpected).length,
  };
}

export function falsificationProbe(repeats = 5) {
  return measure({
    id: '07-17',
    title: 'Authorized falsifying observation for two causal explanations',
    scope: 'Deterministic bounded workload (80 to 100 requests) with cache-miss and disk-queue parameters. Two explanations ' +
      '(cache, disk) with hand-declared predictions for four observations. The selector picks the cheapest authorized observation ' +
      'whose predictions differ; ambiguous readings falsify nothing.',
    baseline: 'Cheapest authorized observation regardless of whether it discriminates between the explanations.',
    boundary: 'The hypothesis space is fixed at two explanations. Falsifying one does not confirm the other: the no-cause case leaves ' +
      'a surviving explanation that is not the simulated cause. Unauthorized observations are never selected, even when cheaper.',
    controls: ['restricted policy where only a non-discriminating observation is authorized', 'mixed workload with ambiguous readings'],
  }, falsificationCases, evaluateFalsification, summarizeFalsification, repeats);
}

// ---------------------------------------------------------------------------
// 16-19 Competing explanations across stale data and justified retraction.

const explanationPredictions = {
  cred: { authError: true, pingOk: true, diskFree: true },
  net: { authError: false, pingOk: false, diskFree: true },
  disk: { authError: false, pingOk: true, diskFree: false },
};
const JUSTIFICATIONS = new Set(['recheck', 'superseded', 'source-revoked']);
const noted = (id, t, fact, value) => ({ id, t, kind: 'observe', fact, value });
const retract = (id, t, ref, justification) => ({ id, t, kind: 'retract', ref, ...(justification ? { justification } : {}) });
const query = (id, t) => ({ id, t, kind: 'query' });
const ALL = ['cred', 'disk', 'net'];

export const explanationCases = [
  { id: 'justified-retraction', ttl: 100,
    events: [noted('o1', 0, 'pingOk', false), retract('r1', 10, 'o1', { kind: 'recheck', by: 'monitor-owner' }),
      noted('o2', 20, 'diskFree', true), noted('o3', 30, 'authError', true)],
    expected: { candidate: [['net'], ALL, ['cred', 'net'], ['cred']], monotone: [['net'], ['net'], ['net'], []], ignored: [] } },
  { id: 'stale-evidence', ttl: 50,
    events: [noted('o1', 0, 'diskFree', false), query('q1', 60), noted('o2', 70, 'pingOk', false)],
    expected: { candidate: [['disk'], ALL, ['net']], monotone: [['disk'], ['disk'], []], noExpiry: [['disk'], ['disk'], []], ignored: [] } },
  { id: 'unjustified-retraction', ttl: 100,
    events: [noted('o1', 0, 'authError', true), retract('r1', 5, 'o1'),
      retract('r2', 6, 'o9', { kind: 'recheck', by: 'owner' })],
    expected: { candidate: [['cred'], ['cred'], ['cred']], acceptAnyRetraction: [['cred'], ALL, ALL], monotone: [['cred'], ['cred'], ['cred']],
      ignored: ['r1', 'r2'] } },
  { id: 'contradiction', ttl: 100,
    events: [noted('o1', 0, 'authError', true), noted('o2', 5, 'pingOk', false)],
    expected: { candidate: [['cred'], []], monotone: [['cred'], []], ignored: [] } },
  { id: 'held-out', heldOut: true, ttl: 40,
    events: [noted('o1', 0, 'pingOk', true), noted('o2', 10, 'diskFree', false), noted('o3', 25, 'diskFree', true),
      query('q1', 45), noted('o4', 50, 'authError', false)],
    expected: { candidate: [['cred', 'disk'], ['disk'], ['cred'], ['cred', 'net'], ['net']],
      monotone: [['cred', 'disk'], ['disk'], [], [], []], noExpiry: [['cred', 'disk'], ['disk'], ['cred'], ['cred'], []], ignored: [] } },
];

const survivorsFor = (facts) => Object.keys(explanationPredictions)
  .filter((name) => Object.entries(facts).every(([fact, value]) => explanationPredictions[name][fact] === value)).sort();

function maintainExplanations(events, { ttl, requireJustification = true }) {
  const observations = [];
  const retracted = new Set();
  const ignored = [];
  const steps = events.map((event) => {
    if (event.kind === 'observe') observations.push(event);
    if (event.kind === 'retract') {
      const target = observations.find(({ id }) => id === event.ref);
      const justified = !requireJustification ||
        (JUSTIFICATIONS.has(event.justification?.kind) && typeof event.justification?.by === 'string');
      if (target && !retracted.has(target.id) && justified) retracted.add(target.id);
      else ignored.push(event.id);
    }
    const latest = new Map();
    for (const item of observations) if (!retracted.has(item.id)) latest.set(item.fact, item);
    const active = {};
    const stale = [];
    for (const [fact, item] of latest) {
      if (event.t - item.t > ttl) stale.push(fact);
      else active[fact] = item.value;
    }
    const survivors = survivorsFor(active);
    return { event: event.id, t: event.t, active, stale: stale.sort(), survivors,
      status: survivors.length ? 'open' : 'outside-hypothesis-space' };
  });
  return { steps, ignored, retracted: sorted(retracted) };
}

function monotoneElimination(events) {
  const eliminated = new Set();
  return events.map((event) => {
    if (event.kind === 'observe') {
      for (const [name, predicts] of Object.entries(explanationPredictions)) if (predicts[event.fact] !== event.value) eliminated.add(name);
    }
    return Object.keys(explanationPredictions).filter((name) => !eliminated.has(name)).sort();
  });
}

function evaluateExplanations() {
  return explanationCases.map((fixture) => {
    const candidate = maintainExplanations(fixture.events, { ttl: fixture.ttl });
    const noExpiry = maintainExplanations(fixture.events, { ttl: Infinity });
    const acceptAnyRetraction = maintainExplanations(fixture.events, { ttl: fixture.ttl, requireJustification: false });
    const monotone = monotoneElimination(fixture.events);
    const trace = (run) => run.steps.map(({ survivors }) => survivors);
    return { id: fixture.id, heldOut: !!fixture.heldOut, ttl: fixture.ttl, expected: fixture.expected,
      candidate, monotone, noExpiry: trace(noExpiry), acceptAnyRetraction: trace(acceptAnyRetraction),
      matchesExpected: same(trace(candidate), fixture.expected.candidate) && same(monotone, fixture.expected.monotone) &&
        same(candidate.ignored, fixture.expected.ignored) &&
        (!fixture.expected.noExpiry || same(trace(noExpiry), fixture.expected.noExpiry)) &&
        (!fixture.expected.acceptAnyRetraction || same(trace(acceptAnyRetraction), fixture.expected.acceptAnyRetraction)) };
  });
}

function summarizeExplanations(rows) {
  const steps = (row) => row.candidate.steps;
  return {
    matchedExpected: rows.filter((row) => row.matchesExpected).length,
    finalSurvivors: Object.fromEntries(rows.map((row) => [row.id, steps(row).at(-1).survivors])),
    justifiedRetractions: sum(rows.map((row) => row.candidate.retracted.length)),
    ignoredRetractions: sum(rows.map((row) => row.candidate.ignored.length)),
    monotoneFalseContradictions: sum(rows.map((row) =>
      steps(row).filter((step, index) => step.survivors.length && !row.monotone[index].length).length)),
    noExpiryFalseContradictions: sum(rows.map((row) =>
      steps(row).filter((step, index) => step.survivors.length && !row.noExpiry[index].length).length)),
    outsideHypothesisSpace: rows.filter((row) => steps(row).at(-1).status === 'outside-hypothesis-space').map((row) => row.id),
  };
}

export function explanationProbe(repeats = 5) {
  return measure({
    id: '16-19',
    title: 'Competing explanations across stale data and justified retraction',
    scope: 'Three fixed explanations (cred, net, disk) with deterministic predictions over three binary facts. The latest non-retracted ' +
      'observation per fact is active while its age is at most the case TTL. A retraction applies only when it names an existing ' +
      'observation and carries a justification kind from a fixed list with a named author.',
    baseline: 'Monotone elimination that never restores an explanation, plus ablations without expiry and with unjustified retractions accepted.',
    boundary: 'Fixed simulation: three explanations, three facts, integer timestamps, no probabilities or source weighting. ' +
      'Expired facts stop eliminating explanations but do not support them. An empty survivor set is reported as ' +
      'outside the hypothesis space rather than resolved.',
    controls: ['no-expiry ablation', 'accept-any-retraction ablation', 'contradiction case with no surviving explanation'],
  }, explanationCases, evaluateExplanations, summarizeExplanations, repeats);
}

// ---------------------------------------------------------------------------

export async function distributedProbes({ repeats = 5 } = {}) {
  return {
    '09-05': await disseminationProbe(repeats),
    '09-13': await counterProbe(repeats),
    '09-15': await disagreementProbe(repeats),
    '09-16': await quorumProbe(repeats),
    '07-17': await falsificationProbe(repeats),
    '16-19': await explanationProbe(repeats),
  };
}
