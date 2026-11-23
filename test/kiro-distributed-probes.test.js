import test from 'node:test';
import assert from 'node:assert/strict';
import { distributedProbes, counterReport, verifyCounterShape, simulateWorkload } from '../scripts/catalog/kiro-distributed-probes.mjs';

// Expected values below are hand-computed from the fixtures, not copied from probe output.
const ids = ['09-05', '09-13', '09-15', '09-16', '07-17', '16-19'];
const probes = await distributedProbes({ repeats: 3 });
const row = (id, caseId) => probes[id].result.find((item) => item.id === caseId);
const ALL = ['cred', 'disk', 'net'];

test('distributedProbes returns the six IDs with scope, baselines, held-out cases and replicated measurements', () => {
  assert.deepEqual(Object.keys(probes).sort(), [...ids].sort());
  for (const id of ids) {
    const probe = probes[id];
    assert.equal(probe.id, id);
    for (const field of ['title', 'scope', 'baseline', 'boundary']) assert.equal(typeof probe[field], 'string', id + ' ' + field);
    assert.ok(probe.caseIds.length >= 5, id);
    assert.ok(probe.heldOut.length >= 1 && probe.heldOut.every((caseId) => probe.caseIds.includes(caseId)), id);
    assert.ok(probe.controls.length >= 1, id);
    assert.deepEqual(probe.result.map((item) => item.id), probe.caseIds);
    assert.equal(probe.elapsedMicros.length, 3);
    assert.equal(probe.cpuMicros.length, 3);
    assert.ok(Number.isFinite(probe.coldMicros) && Number.isFinite(probe.warmMedianMicros));
  }
});

test('09-05 flooding and direct fan-out match hand-computed bytes and rounds', () => {
  const flood = row('09-05', 'flood-control');
  assert.deepEqual([flood.gossip[0].bytes, flood.gossip[0].coverage, flood.gossip[0].roundsToFinalCoverage], [2800, 8, 3]);
  assert.deepEqual([flood.direct[0].bytes, flood.direct[0].coverage, flood.direct[0].rounds], [1560, 8, 1]);
  for (const run of row('09-05', 'clean-random').direct) assert.deepEqual([run.bytes, run.coverage, run.rounds], [1560, 8, 1]);
});

test('09-05 nothing crosses the partition and direct retries waste hand-computed bytes', () => {
  const partition = row('09-05', 'partition');
  const side = ['n0', 'n1', 'n2', 'n3'];
  for (const run of partition.direct) {
    assert.deepEqual([run.bytes, run.coverage, run.rounds], [8360, 4, 10]);
    assert.deepEqual(run.unacked, ['n4', 'n5', 'n6', 'n7']);
  }
  for (const run of partition.gossip) assert.ok(run.informed.every((node) => side.includes(node)));
  assert.equal(probes['09-05'].summary.partitionCrossings, 0);
  assert.equal(probes['09-05'].summary.networkAvailabilityMeasured, false);
  assert.match(probes['09-05'].boundary, /availability/);
});

test('09-05 seeded runs respect coverage and byte invariants', () => {
  for (const item of probes['09-05'].result) {
    for (const run of [...item.gossip, ...item.direct]) {
      assert.ok(run.coverage >= 1 && run.coverage <= item.expected.reachable.length, item.id);
      assert.ok(run.informed.includes('n0'));
    }
    for (const run of item.gossip) assert.equal(run.bytes, run.messages * 100);
    assert.equal(item.gossip.length, item.id === 'flood-control' ? 1 : 16);
  }
});

test('09-13 signed-source-shaped reports verify and reject tampering', () => {
  const report = counterReport('A', 2, 5, 2);
  assert.equal(verifyCounterShape(report), true);
  assert.equal(verifyCounterShape({ ...report, payload: { ...report.payload, cumulative: 50 } }), false);
  assert.equal(verifyCounterShape({ ...report, source: { ...report.source, keyId: 'station-B-k1' } }), false);
  assert.equal(verifyCounterShape(undefined), false);
});

test('09-13 aggregation matches the centralized oracle or abstains', () => {
  const expected = {
    redelivery: { oracle: 11, status: 'exact', total: 11, lowerBound: 11, additive: 17, lastArrival: 11, rejected: 0 },
    'stale-reorder': { oracle: 15, status: 'exact', total: 15, lowerBound: 15, additive: 15, lastArrival: 10, rejected: 1 },
    'missing-participant': { oracle: 12, status: 'incomplete', total: null, lowerBound: 6, additive: 8, lastArrival: 6, rejected: 0 },
    'stale-signed-counter': { oracle: 12, status: 'stale', total: null, lowerBound: 9, additive: 9, lastArrival: 9, rejected: 0 },
    'held-out': { oracle: 29, status: 'exact', total: 29, lowerBound: 29, additive: 38, lastArrival: 21, rejected: 0 },
  };
  for (const [caseId, want] of Object.entries(expected)) {
    const item = row('09-13', caseId);
    assert.deepEqual({ oracle: item.oracle, status: item.candidate.status, total: item.candidate.total,
      lowerBound: item.candidate.lowerBound, additive: item.additive, lastArrival: item.lastArrival, rejected: item.rejected }, want, caseId);
    assert.equal(item.correct.candidate, true, caseId);
  }
  assert.deepEqual(row('09-13', 'missing-participant').candidate.missing, ['D']);
  assert.deepEqual(row('09-13', 'stale-signed-counter').candidate.stale, ['C']);
  assert.equal(row('09-13', 'stale-reorder').unverifiedControl.lowerBound, 60);
  const { summary } = probes['09-13'];
  assert.equal(summary.oracleMatchesHandExpected, true);
  assert.deepEqual(summary.candidate, { correct: 3, falseExact: 0, abstained: 2 });
  assert.deepEqual(summary.additive, { correct: 1, falseExact: 4, abstained: 0 });
  assert.deepEqual(summary.lastArrival, { correct: 1, falseExact: 4, abstained: 0 });
});

test('09-15 disagreement and weak independence trigger checks; common-mode agreement is a kept negative', () => {
  const expected = {
    'agree-independent': [true, false, null, true],
    disagree: [false, true, 'disagreement', true],
    'correlated-agreement-wrong': [false, true, 'insufficient-independence', true],
    'ineligible-dissent': [true, false, null, true],
    'independent-agreement-wrong': [true, false, null, true],
    'held-out': [true, true, 'disagreement', null],
  };
  for (const [caseId, [decision, gathered, trigger, majority]] of Object.entries(expected)) {
    const item = row('09-15', caseId);
    assert.deepEqual([item.candidate.decision, item.candidate.gathered, item.candidate.trigger, item.majority.decision],
      [decision, gathered, trigger, majority], caseId);
    assert.equal(item.checksRun, gathered ? 1 : 0, caseId);
    assert.equal(item.matchesExpected, true, caseId);
  }
  assert.equal(row('09-15', 'independent-agreement-wrong').hypotheticalCheckValue, 6);
  assert.equal(row('09-15', 'agree-independent').hypotheticalCheckValue, -4);
  const { summary } = probes['09-15'];
  assert.deepEqual(summary.candidate, { errors: 1, abstained: 0, checks: 3, cost: 22 });
  assert.deepEqual(summary.majority, { errors: 3, abstained: 1, checks: 0, cost: 40 });
  assert.deepEqual(summary.alwaysCheck, { errors: 0, abstained: 0, checks: 6, cost: 24 });
  assert.ok(Math.abs(summary.breakEvenCheckCost - 10 / 3) < 1e-12);
  assert.deepEqual(summary.missedByTrigger, ['independent-agreement-wrong']);
  assert.deepEqual(summary.wastedChecksAvoided, ['agree-independent', 'ineligible-dissent']);
});

test('09-16 quorum never decides wrongly and names each abstention', () => {
  const expected = {
    honest: ['v2', 'quorum', 3, 'v2', 'v2', 'v2'],
    'one-faulty-first': ['v2', 'quorum', 4, 'v9', 'v2', 'v2'],
    tie: [null, 'tie', 4, 'v2', null, null],
    'fault-and-crash': [null, 'no-quorum', 4, 'v2', 'v2', null],
    'capacity-liveness': [null, 'liveness-capacity', 2, 'v2', 'v2', null],
    'shared-feed': [null, 'insufficient-isolated-witnesses', 0, 'v9', 'v9', 'v9'],
    'two-crashed': [null, 'liveness-unresponsive', 4, 'v2', 'v2', null],
    'held-out': ['v3', 'quorum', 4, 'v1', 'v3', 'v3'],
  };
  for (const [caseId, want] of Object.entries(expected)) {
    const item = row('09-16', caseId);
    assert.deepEqual([item.candidate.decision, item.candidate.reason, item.candidate.used, item.first, item.plurality, item.naive.decision],
      want, caseId);
    assert.equal(item.matchesExpected, true, caseId);
  }
  const { summary } = probes['09-16'];
  assert.deepEqual(summary.quorum, { correct: 3, wrong: 0, abstained: 5 });
  assert.deepEqual(summary.firstResponse, { correct: 5, wrong: 3, abstained: 0 });
  assert.deepEqual(summary.plurality, { correct: 6, wrong: 1, abstained: 1 });
  assert.deepEqual(summary.naiveWitnessCount, { correct: 3, wrong: 1, abstained: 4 });
});

test('07-17 workload simulation matches hand-computed metrics', () => {
  assert.deepEqual(simulateWorkload({ requests: 100, writeEvery: 4, missEvery: 2, queueDepth: 1 }),
    { requests: 100, hitRate: 0.5, missRate: 0.5, meanWriteQueue: 1, p95: 15 });
  assert.deepEqual(simulateWorkload({ requests: 100, writeEvery: 4, missEvery: 20, queueDepth: 6 }),
    { requests: 100, hitRate: 0.95, missRate: 0.05, meanWriteQueue: 6, p95: 20 });
  assert.equal(simulateWorkload({ requests: 100, writeEvery: 4, missEvery: 5, queueDepth: 3 }).p95, 12);
  assert.equal(simulateWorkload({ requests: 100, writeEvery: 4, missEvery: 20, queueDepth: 1 }).p95, 5);
  assert.equal(simulateWorkload({ requests: 80, writeEvery: 5, missEvery: 40, queueDepth: 6 }).p95, 20);
});

test('07-17 discriminating selection beats the cheapest observation and keeps inconclusive and misleading cases', () => {
  const expected = {
    'cache-cause': ['cache-hit-rate', 'falsified-one', ['disk'], 'cache', 'inconclusive'],
    'disk-cause': ['cache-hit-rate', 'falsified-one', ['cache'], 'disk', 'inconclusive'],
    'mixed-ambiguous': ['cache-hit-rate', 'inconclusive', [], null, 'inconclusive'],
    'restricted-policy': [null, 'no-authorized-falsifier', [], null, 'inconclusive'],
    'no-cause': ['cache-hit-rate', 'falsified-one', ['cache'], 'disk', 'both-falsified'],
    'held-out': ['disk-queue-depth', 'falsified-one', ['cache'], 'disk', 'inconclusive'],
  };
  for (const [caseId, want] of Object.entries(expected)) {
    const item = row('07-17', caseId);
    assert.deepEqual([item.candidate.observation, item.candidate.status, item.candidate.falsified, item.candidate.survivor, item.cheapest.status],
      want, caseId);
    assert.equal(item.cheapest.observation, 'p95-latency', caseId);
    assert.notEqual(item.candidate.observation, 'kernel-trace', caseId);
    assert.equal(item.matchesExpected, true, caseId);
  }
  assert.ok(row('07-17', 'restricted-policy').unauthorizedDiscriminators.includes('kernel-trace'));
  const { summary } = probes['07-17'];
  assert.deepEqual(summary.candidate, { cost: 11, falsifiedOne: 4, inconclusive: 2, bothFalsified: 0 });
  assert.deepEqual(summary.cheapest, { cost: 6, falsifiedOne: 0, inconclusive: 5, bothFalsified: 1 });
  assert.equal(summary.survivorMatchesCause, 3);
  assert.deepEqual(summary.misleadingSurvivors, ['no-cause']);
});

test('16-19 surviving explanations follow staleness and justified retraction only', () => {
  const trace = (caseId) => row('16-19', caseId).candidate.steps.map(({ survivors }) => survivors);
  assert.deepEqual(trace('justified-retraction'), [['net'], ALL, ['cred', 'net'], ['cred']]);
  assert.deepEqual(row('16-19', 'justified-retraction').monotone, [['net'], ['net'], ['net'], []]);
  assert.deepEqual(trace('stale-evidence'), [['disk'], ALL, ['net']]);
  assert.deepEqual(row('16-19', 'stale-evidence').candidate.steps[1].stale, ['diskFree']);
  assert.deepEqual(row('16-19', 'stale-evidence').noExpiry, [['disk'], ['disk'], []]);
  assert.deepEqual(trace('unjustified-retraction'), [['cred'], ['cred'], ['cred']]);
  assert.deepEqual(row('16-19', 'unjustified-retraction').candidate.ignored, ['r1', 'r2']);
  assert.deepEqual(row('16-19', 'unjustified-retraction').acceptAnyRetraction, [['cred'], ALL, ALL]);
  assert.deepEqual(trace('contradiction'), [['cred'], []]);
  assert.equal(row('16-19', 'contradiction').candidate.steps[1].status, 'outside-hypothesis-space');
  assert.deepEqual(trace('held-out'), [['cred', 'disk'], ['disk'], ['cred'], ['cred', 'net'], ['net']]);
  assert.deepEqual(row('16-19', 'held-out').noExpiry, [['cred', 'disk'], ['disk'], ['cred'], ['cred'], []]);
  const { summary } = probes['16-19'];
  assert.equal(summary.matchedExpected, 5);
  assert.equal(summary.justifiedRetractions, 1);
  assert.equal(summary.ignoredRetractions, 2);
  assert.equal(summary.monotoneFalseContradictions, 5);
  assert.equal(summary.noExpiryFalseContradictions, 2);
  assert.deepEqual(summary.outsideHypothesisSpace, ['contradiction']);
  assert.match(probes['16-19'].boundary, /Fixed simulation/);
});
