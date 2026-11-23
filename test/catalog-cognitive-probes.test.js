import assert from 'node:assert/strict';
import test from 'node:test';
import {
  abductionFixtures, attributeClosure, bloomFixtures, bloomHas, bloomPositions, capabilityContext, cognitiveProbes, createBloom,
  directQuery, exhaustiveExplanations, expectedConcepts, formalConcepts, fuzzyChoice, fuzzyFixtures, fuzzyMembership,
  greedyExplanation, hardCutoffChoice, heldOutHost, lastValueRetraction, minimalExplanations, naiveConcepts, retractAssertion,
  serviceCauses, staleClosureRetraction, supportClosure, truthFixtures,
} from '../scripts/catalog/cognitive-probes.mjs';

const IDS = ['03-14', '03-12', '02-16', '04-13', '04-16'];
let shared;
const probes = () => (shared ??= cognitiveProbes());
const rows = async (id) => Object.fromEntries((await probes())[id].samples.result.map((row) => [row.id, row]));
const ids = (list, pick) => Object.values(list).filter(pick).map(({ id }) => id);

// ---------- catalog interface ----------

test('the catalog entry returns the five probes with repeatable trials samples', async () => {
  const result = await probes();
  assert.deepEqual(Object.keys(result), IDS);
  for (const id of IDS) {
    const entry = result[id];
    assert.deepEqual(Object.keys(entry), ['method', 'baseline', 'samples'], id);
    assert.ok(typeof entry.method === 'string' && entry.method.length > 0, id);
    assert.ok(typeof entry.baseline === 'string' && entry.baseline.length > 0, id);
    assert.deepEqual(Object.keys(entry.samples), ['result', 'elapsedMicros', 'cpuMicros', 'coldMicros', 'warmMedianMicros'], id);
    assert.equal(entry.samples.elapsedMicros.length, 5, id);
    assert.equal(entry.samples.cpuMicros.length, 5, id);
    const samples = entry.samples.result;
    assert.ok(Array.isArray(samples) && samples.length >= 3, id);
    assert.equal(new Set(samples.map((row) => row.id)).size, samples.length, id);
    for (const row of samples) {
      for (const field of ['id', 'expected', 'candidate', 'baseline', 'correct']) assert.ok(Object.hasOwn(row, field), `${id} ${row.id} ${field}`);
    }
    assert.ok(samples.some((row) => row.heldOut === true), `${id} has a held-out fixture`);
    assert.ok(Buffer.byteLength(JSON.stringify(samples)) < 64 * 1024, `${id} output is bounded`);
  }
  const again = await cognitiveProbes();
  for (const id of IDS) assert.deepEqual(again[id].samples.result, result[id].samples.result, `${id} repeats`);
});

// ---------- 03-14 truth maintenance ----------

test('03-14 retraction removes unsupported facts and keeps independently justified ones', async () => {
  const truth = await rows('03-14');
  assert.deepEqual(Object.keys(truth), truthFixtures.map(({ id }) => id));
  for (const row of Object.values(truth)) assert.equal(row.correct.candidate, true, row.id);
  assert.deepEqual(truth['independent-support'].candidate.support, { 'backup-verified': ['r2'] });
  assert.deepEqual(truth['duplicate-source'].candidate.support, { 'owner-approved': ['a2'] });
  assert.deepEqual(truth.circular.candidate.after, []);
  assert.equal(truth['held-out'].heldOut, true);
  assert.deepEqual(truth['held-out'].candidate.after, ['admitted', 'launch-ready', 'owner-approved', 'package-signed']);

  // Each baseline is right only where its shortcut happens to hold.
  assert.deepEqual(ids(truth, (row) => row.correct.lastValue), ['independent-support']);
  assert.deepEqual(ids(truth, (row) => row.correct.staleClosure), ['duplicate-source']);
  assert.deepEqual(truth.cascade.baseline.lastValue, ['may-write', 'visa-valid', 'write-staged']);
  assert.deepEqual(truth.circular.baseline.lastValue, ['cache-warm', 'index-fresh']);
  assert.deepEqual(truth['duplicate-source'].baseline.lastValue, ['install-allowed']);
  assert.ok(truth['held-out'].baseline.lastValue.includes('telemetry-on'));
  assert.ok(truth['held-out'].baseline.staleClosure.includes('host-trusted'));
});

test('03-14 a rule cycle without an asserted foundation supports nothing', () => {
  const cycle = [{ id: 'r1', if: ['peer-trusted'], then: 'peer-vouched' }, { id: 'r2', if: ['peer-vouched'], then: 'peer-trusted' }];
  assert.deepEqual(supportClosure([], cycle), { facts: [], support: {} });
  const founded = supportClosure([{ id: 'a1', source: 'owner', fact: 'peer-trusted' }], cycle);
  assert.deepEqual(founded, { facts: ['peer-trusted', 'peer-vouched'], support: { 'peer-trusted': ['a1', 'r2'], 'peer-vouched': ['r1'] } });
  assert.deepEqual(retractAssertion([{ id: 'a1', source: 'owner', fact: 'peer-trusted' }], cycle, 'a1'), { facts: [], support: {} });

  // Rule order does not change the closure.
  for (const { assertions, rules, retract, expected } of truthFixtures) {
    assert.deepEqual(retractAssertion(assertions, [...rules].reverse(), retract).facts, expected.after);
    assert.deepEqual(supportClosure([...assertions].reverse(), rules).facts, expected.before);
  }
});

test('03-14 malformed bases and unknown retractions are rejected', () => {
  const base = truthFixtures[0];
  for (const id of ['a9', '', undefined]) {
    for (const method of [retractAssertion, lastValueRetraction, staleClosureRetraction]) {
      assert.throws(() => method(base.assertions, base.rules, id), TypeError);
    }
  }
  const said = { id: 'a1', source: 'audit', fact: 'ready' };
  for (const [assertions, rules] of [
    [[said, said], []],
    [[{ ...said, source: 'Audit' }], []],
    [[{ id: 'a1', fact: 'ready' }], []],
    [[said], [{ id: 'a1', if: ['ready'], then: 'go' }]],
    [[said], [{ id: 'r1', if: [], then: 'go' }]],
    [[said], [{ id: 'r1', if: ['ready', 'ready'], then: 'go' }]],
    [[said], [{ id: 'r1', if: 'ready', then: 'go' }]],
    [[said], [{ id: 'r1', if: ['ready'] }]],
    ['ready', []],
  ]) {
    assert.throws(() => supportClosure(assertions, rules), TypeError);
  }
});

// ---------- 03-12 abduction ----------

test('03-12 returns every smallest explanation, preserves ties and separates unexplained observations', async () => {
  const abduction = await rows('03-12');
  assert.deepEqual(Object.keys(abduction), abductionFixtures.map(({ id }) => id));
  for (const row of Object.values(abduction)) {
    assert.equal(row.correct.candidate, true, row.id);
    assert.equal(row.correct.oracle, true, row.id);
    assert.equal(row.oracle.subsets, 512);
  }
  assert.equal(abduction.tie.candidate.explanations.length, 5);
  assert.deepEqual(abduction.tie.baseline.causes, ['bad-config', 'cache-eviction']);
  assert.equal(abduction.tie.tiesLostByBaseline, 4);
  assert.deepEqual(abduction['greedy-trap'].baseline.causes, ['cache-eviction', 'network-partition', 'storage-fabric-fault']);
  assert.equal(abduction['greedy-trap'].correct.baselineMinimum, false);
  assert.deepEqual(ids(abduction, (row) => !row.correct.baselineMinimum), ['greedy-trap']);
  assert.deepEqual(abduction.unexplained.candidate.unexplained, ['cpu-throttle']);
  assert.deepEqual(abduction.unexplained.candidate.explanations, [['bad-config'], ['clock-skew'], ['expired-cert']]);
  assert.deepEqual(abduction['only-unexplained'].candidate, { explanations: [[]], unexplained: ['fan-noise'],
    nodes: abduction['only-unexplained'].candidate.nodes });
  assert.deepEqual(abduction.empty.candidate.explanations, [[]]);
  assert.equal(abduction['held-out'].heldOut, true);
});

test('03-12 branching search agrees with the exhaustive oracle on every observation subset', () => {
  const vocabulary = [...new Set(Object.values(serviceCauses).flat()), 'cpu-throttle'].sort();
  assert.equal(vocabulary.length, 9);
  for (let mask = 0; mask < 2 ** vocabulary.length; mask += 1) {
    const observations = vocabulary.filter((_, index) => mask & (1 << index));
    const candidate = minimalExplanations(serviceCauses, observations);
    const oracle = exhaustiveExplanations(serviceCauses, observations);
    assert.deepEqual(candidate.explanations, oracle.explanations, observations.join(','));
    assert.deepEqual(candidate.unexplained, oracle.unexplained);
    const explainable = observations.filter((item) => !candidate.unexplained.includes(item));
    for (const set of candidate.explanations) {
      assert.ok(explainable.every((item) => set.some((cause) => serviceCauses[cause].includes(item))));
      // A minimum explanation has no removable cause.
      for (const cause of set) {
        const rest = set.filter((item) => item !== cause);
        assert.ok(!explainable.every((item) => rest.some((other) => serviceCauses[other].includes(item))));
      }
    }
    const greedy = greedyExplanation(serviceCauses, observations);
    assert.ok(greedy.causes.length >= (candidate.explanations[0]?.length ?? 0));
  }
});

test('03-12 malformed tables and observations are rejected', () => {
  for (const [table, observations] of [
    [serviceCauses, ['restarts', 'restarts']], [serviceCauses, 'restarts'], [serviceCauses, ['Restarts']],
    [[], ['restarts']], [null, []], [{ 'bad-config': [] }, []], [{ 'Bad-config': ['restarts'] }, []],
    [Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`c${index}`, ['x']])), []],
  ]) {
    assert.throws(() => minimalExplanations(table, observations), TypeError);
    assert.throws(() => exhaustiveExplanations(table, observations), TypeError);
  }
});

// ---------- 02-16 fuzzy scoring ----------

test('02-16 reports where fuzzy scoring helps or harms under the same gate with no unauthorized choice', async () => {
  const fuzzy = await rows('02-16');
  assert.deepEqual(Object.keys(fuzzy), fuzzyFixtures.map(({ id }) => id));
  for (const row of Object.values(fuzzy)) {
    assert.equal(row.correct.effect, true, row.id);
    assert.equal(row.unauthorizedChoices.candidate, 0, row.id);
    assert.equal(row.unauthorizedChoices.baseline, 0, row.id);
  }
  assert.deepEqual(ids(fuzzy, (row) => row.effect === 'helps'), ['hard-abstains', 'edge-preference']);
  assert.deepEqual(ids(fuzzy, (row) => row.effect === 'harms'), ['latency-sla']);
  assert.deepEqual(ids(fuzzy, (row) => row.effect === 'both-wrong'), []);
  assert.deepEqual(ids(fuzzy, (row) => !row.correct.candidate), ['latency-sla']);
  assert.deepEqual(ids(fuzzy, (row) => !row.correct.baseline), ['hard-abstains', 'edge-preference']);
  // Without the gate, the same score would pick an unauthorized station.
  assert.deepEqual(ids(fuzzy, (row) => row.unauthorizedChoices.ungatedContrast === 1), ['boundaries', 'only-unauthorized-good', 'held-out']);

  assert.deepEqual(fuzzy['hard-abstains'].memberships.a, { idle: 0.45, latency: 1, score: 0.45 });
  assert.deepEqual(fuzzy['edge-preference'].memberships.b, { idle: 1, latency: 0.495, score: 0.495 });
  assert.deepEqual(fuzzy['latency-sla'].memberships.b, { idle: 0.525, latency: 0.5, score: 0.2625 });
  assert.deepEqual(fuzzy['held-out'].memberships.a, { idle: 0.875, latency: 0.75, score: 0.65625 });
  assert.deepEqual(fuzzy.boundaries.memberships.a, { idle: 0, latency: 1, score: 0 });
  assert.deepEqual(fuzzy.boundaries.memberships.b, { idle: 1, latency: 0, score: 0 });
});

test('02-16 membership edges, the score threshold and hard cutoffs are exact', () => {
  const at = (idlePercent, latencyMs, authorized = true) => ({ id: 's', authorized, idlePercent, latencyMs });
  for (const [idle, value] of [[0, 0], [20, 0], [21, 0.025], [40, 0.5], [59, 0.975], [60, 1], [100, 1]]) {
    assert.equal(fuzzyMembership(at(idle, 0)).idle, value, `idle ${idle}`);
  }
  for (const [latency, value] of [[0, 1], [50, 1], [51, 0.995], [150, 0.5], [249, 0.005], [250, 0], [1000, 0]]) {
    assert.equal(fuzzyMembership(at(100, latency)).latency, value, `latency ${latency}`);
  }
  // 8 idle units * 200 latency units = 1600 = 0.2, the minimum; 8 * 199 falls short.
  assert.equal(fuzzyChoice([at(28, 50)]), 's');
  assert.equal(fuzzyChoice([at(28, 51)]), null);
  assert.equal(fuzzyChoice([at(100, 0, false)]), null);
  assert.equal(fuzzyChoice([at(100, 0, false)], { gate: false }), 's');
  assert.equal(hardCutoffChoice([at(40, 150)]), 's');
  assert.equal(hardCutoffChoice([at(39, 150)]), null);
  assert.equal(hardCutoffChoice([at(40, 151)]), null);
  assert.equal(hardCutoffChoice([at(100, 0, false)]), null);
  assert.equal(fuzzyChoice([]), null);
  assert.equal(hardCutoffChoice([]), null);
  const tie = [{ id: 'b', authorized: true, idlePercent: 60, latencyMs: 50 }, { id: 'a', authorized: true, idlePercent: 60, latencyMs: 50 }];
  assert.equal(fuzzyChoice(tie), 'a');
  assert.equal(hardCutoffChoice(tie), 'a');

  for (const bad of [at(101, 0), at(-1, 0), at(1.5, 0), at('50', 0), at(50, 1001), at(50, -1), at(50, 0, 'yes'),
    { ...at(50, 0), id: 'Bad Id' }]) {
    assert.throws(() => fuzzyMembership(bad), TypeError);
    assert.throws(() => fuzzyChoice([bad]), TypeError);
    assert.throws(() => hardCutoffChoice([bad]), TypeError);
  }
  assert.throws(() => fuzzyChoice([at(50, 0), at(60, 0)]), TypeError);
  assert.throws(() => hardCutoffChoice(Array.from({ length: 17 }, (_, index) => ({ ...at(50, 0), id: `s${index}` }))), TypeError);
});

// ---------- 04-13 Bloom filtering ----------

test('04-13 the bitset has no false negatives and exact confirmation blocks every false positive', async () => {
  const bloom = await rows('04-13');
  assert.deepEqual(Object.keys(bloom), bloomFixtures.map(({ id }) => id));
  for (const row of Object.values(bloom)) {
    assert.equal(row.correct.zeroFalseNegatives, true, row.id);
    assert.deepEqual(row.baseline.falseNegatives, [], row.id);
    assert.equal(row.correct.candidate, true, row.id);
    assert.deepEqual(row.candidate.accepted, row.expected.accepted, row.id);
    assert.deepEqual(row.exact.accepted, row.expected.accepted, row.id);
    assert.deepEqual(row.candidate.unsafeAccepts, [], row.id);
    assert.deepEqual(row.candidate.preventedUnsafeAccepts, row.baseline.falsePositives, row.id);
    assert.equal(row.baseline.unsafeAccepts, row.baseline.falsePositives.length, row.id);
    assert.equal(row.baseline.accepted, row.positives + row.baseline.falsePositives.length, row.id);
    assert.equal(row.storageMatchesOracle, true, row.id);
    assert.ok(row.setBits <= Math.min(row.width, row.positives * row.hashes), row.id);
  }
  // 30 bit writes into 32 bits leave few clear bits, so unapproved revisions pass the bitset.
  const saturated = bloom['saturated-packages'];
  assert.ok(saturated.baseline.falsePositives.length > 0);
  const fixture = bloomFixtures.find(({ id }) => id === 'saturated-packages');
  const filter = createBloom(fixture.positives, fixture.width, fixture.hashes);
  for (const item of saturated.baseline.falsePositives) {
    assert.equal(bloomHas(filter, item), true, item);
    assert.equal(fixture.positives.includes(item), false, item);
    assert.equal(saturated.candidate.accepted.includes(item), false, item);
  }
  assert.equal(bloom['held-out-pins'].heldOut, true);
});

test('04-13 positions are distinct and bounded and every member is always found', () => {
  for (const width of [8, 32, 64, 1024, 4096]) {
    for (const hashes of [1, 3, 8]) {
      for (const item of ['a', 'archive-tool@1.0.0', 'é', 'x'.repeat(128)]) {
        const positions = bloomPositions(item, width, hashes);
        assert.equal(positions.length, hashes);
        assert.equal(new Set(positions).size, hashes);
        assert.ok(positions.every((position) => Number.isSafeInteger(position) && position >= 0 && position < width));
        assert.deepEqual(bloomPositions(item, width, hashes), positions);
      }
    }
  }
  const members = Array.from({ length: 256 }, (_, index) => `member-${index}`);
  for (const width of [8, 64, 4096]) {
    const filter = createBloom(members, width, 4);
    assert.ok(members.every((item) => bloomHas(filter, item)), `width ${width}`);
  }
  assert.equal(bloomHas(createBloom([], 64, 3), 'anything'), false);
  for (const [width, hashes] of [[48, 3], [4, 3], [8192, 3], [64, 0], [64, 9], [64.5, 3], ['64', 3]]) {
    assert.throws(() => createBloom(['a'], width, hashes), TypeError);
  }
  for (const item of ['', 'x'.repeat(129), 7, null]) assert.throws(() => bloomPositions(item, 64, 3), TypeError);
  assert.throws(() => createBloom(Array.from({ length: 257 }, (_, index) => `m${index}`), 64, 3), TypeError);
});

// ---------- 04-16 formal concept analysis ----------

test('04-16 concept enumeration matches the hand-derived lattice and direct set queries', async () => {
  const concepts = await rows('04-16');
  for (const row of Object.values(concepts)) {
    assert.equal(row.correct.candidate, true, row.id);
    assert.equal(row.correct.baseline, true, row.id);
  }
  assert.deepEqual(formalConcepts(capabilityContext), expectedConcepts);
  assert.deepEqual(naiveConcepts(capabilityContext), expectedConcepts);
  assert.equal(expectedConcepts.length, 10);

  // The useful grouping: GPU stations that can run QuickJS packages, and in this context every GPU host has QuickJS.
  assert.deepEqual(concepts['gpu-sandbox-group'].candidate.extent, directQuery(capabilityContext, ['gpu', 'quickjs']));
  assert.deepEqual(concepts['gpu-implies-quickjs'].candidate.intent, ['gpu', 'quickjs']);
  for (const row of ['gpu-sandbox-group', 'gpu-implies-quickjs', 'inapplicable-capability', 'empty-capabilities']) {
    assert.equal(concepts[row].correct.conceptListed, true, row);
  }

  // The empty record only joins the top concept; the inapplicable capability only appears in the empty-extent bottom.
  assert.deepEqual(expectedConcepts.filter(({ extent }) => extent.includes('kiosk')).map(({ intent }) => intent), [[]]);
  assert.deepEqual(expectedConcepts.filter(({ intent }) => intent.includes('fpga')).map(({ extent }) => extent), [[]]);
  assert.deepEqual(directQuery(capabilityContext, ['fpga']), []);
  assert.deepEqual(attributeClosure(capabilityContext, ['fpga']).intent, capabilityContext.attributes);
});

test('04-16 a held-out host breaks a training implication that a direct query still enforces', async () => {
  const row = (await rows('04-16'))['held-out-host'];
  assert.equal(row.heldOut, true);
  assert.deepEqual(row.host, heldOutHost);
  assert.deepEqual(row.candidate.predictedIntent, ['gpu', 'quickjs', 'remote-model']);
  assert.deepEqual(row.candidate.missing, ['quickjs']);
  assert.equal(row.candidate.trainingImplicationAdmits, true);
  assert.equal(row.candidate.directQueryAdmits, false);
  assert.equal(row.candidate.recomputedConcepts, 12);
  assert.deepEqual(row.candidate.newIntents, [['gpu'], ['gpu', 'remote-model']]);
  assert.deepEqual(row.baseline, { directQuery: ['cloud-a', 'cloud-b', 'win-desk'], oracleConcepts: 12 });
  const extended = { attributes: capabilityContext.attributes, objects: [...capabilityContext.objects, heldOutHost] };
  assert.deepEqual(attributeClosure(extended, ['gpu']).intent, ['gpu']);
});

test('04-16 NextClosure agrees with the naive oracle on generated contexts and rejects malformed ones', () => {
  const attributes = ['a0', 'a1', 'a2', 'a3', 'a4'];
  for (let seed = 0; seed < 24; seed += 1) {
    const objects = Array.from({ length: 6 }, (_, object) => ({ id: `o${object}`,
      capabilities: attributes.filter((_, attribute) => (seed * 31 + object * 7 + attribute * 13 + seed * object) % 5 < 2) }));
    const context = { attributes, objects };
    const candidate = formalConcepts(context);
    assert.deepEqual(candidate, naiveConcepts(context), `seed ${seed}`);
    for (const { extent, intent } of candidate) {
      assert.deepEqual(attributeClosure(context, intent), { extent, intent });
      assert.deepEqual(directQuery(context, intent), extent);
    }
  }
  assert.deepEqual(formalConcepts({ attributes: [], objects: [] }), [{ extent: [], intent: [] }]);
  assert.deepEqual(formalConcepts({ attributes: ['a'], objects: [] }), [{ extent: [], intent: ['a'] }]);
  for (const context of [
    null, { attributes: ['a'], objects: [{ id: 'o', capabilities: ['b'] }] },
    { attributes: ['a'], objects: [{ id: 'o', capabilities: [] }, { id: 'o', capabilities: [] }] },
    { attributes: ['a', 'a'], objects: [] }, { attributes: ['a'], objects: [{ id: 'o', capabilities: ['a', 'a'] }] },
    { attributes: ['A'], objects: [] },
  ]) {
    assert.throws(() => formalConcepts(context), TypeError);
  }
});
