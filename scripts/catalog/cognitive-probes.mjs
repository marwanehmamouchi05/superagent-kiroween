// Kiro's cognitive-method catalog probes. Research fixtures outside the Station runtime:
// fixed synthetic inputs, hand-written expected outcomes, executable candidate and
// baseline comparisons, and no model training.
//   03-14 truth maintenance      04-13 Bloom filtering with exact confirmation
//   03-12 abductive explanation  04-16 formal concept analysis
//   02-16 fuzzy scoring under a hard eligibility gate
import { trials } from './experiments.mjs';

const NAME = /^[a-z0-9][a-z0-9.@_-]{0,63}$/;
const isName = (value) => typeof value === 'string' && NAME.test(value);
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (values) => [...values].sort(compareText);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const byKey = (a, b) => compareText(a.join(','), b.join(','));

function fail(message) {
  throw new TypeError(message);
}

function uniqueNames(values, label, { min = 0, max = 64 } = {}) {
  if (!Array.isArray(values) || values.length < min || values.length > max || !values.every(isName) ||
      new Set(values).size !== values.length) {
    fail(`${label} must list ${min} to ${max} unique lowercase names`);
  }
  return values;
}

// ---------- 03-14 truth maintenance ----------
// Assertions carry their signing source. A rule justifies its conclusion only while every
// antecedent is supported. The supported set is the least fixpoint from the assertions, so a
// cycle of rules with no asserted foundation never supports itself.

function checkTruthBase(assertions, rules) {
  if (!Array.isArray(assertions) || assertions.length > 64 || !Array.isArray(rules) || rules.length > 64) {
    fail('provide up to 64 assertions and 64 rules');
  }
  const ids = new Set();
  for (const assertion of assertions) {
    if (!isName(assertion?.id) || !isName(assertion.source) || !isName(assertion.fact) || ids.has(assertion.id)) {
      fail('each assertion needs a unique id, a source and a fact');
    }
    ids.add(assertion.id);
  }
  for (const rule of rules) {
    if (!isName(rule?.id) || ids.has(rule.id) || !isName(rule.then)) fail('each rule needs a unique id and a conclusion');
    uniqueNames(rule.if, `rule ${rule.id} antecedents`, { min: 1, max: 8 });
    ids.add(rule.id);
  }
}

export function supportClosure(assertions, rules) {
  checkTruthBase(assertions, rules);
  const support = new Map();
  const justify = (fact, id) => {
    if (!support.has(fact)) support.set(fact, new Set());
    const reasons = support.get(fact);
    if (reasons.has(id)) return false;
    reasons.add(id);
    return true;
  };
  for (const assertion of assertions) justify(assertion.fact, assertion.id);
  let changed = true;
  while (changed) {
    changed = false;
    for (const rule of rules) {
      if (rule.if.every((fact) => support.has(fact)) && justify(rule.then, rule.id)) changed = true;
    }
  }
  const facts = sorted(support.keys());
  return { facts, support: Object.fromEntries(facts.map((fact) => [fact, sorted(support.get(fact))])) };
}

function retracted(assertions, id) {
  const assertion = Array.isArray(assertions) && assertions.find((item) => item?.id === id);
  if (!assertion) fail(`assertion ${String(id).slice(0, 64)} is not in the base`);
  return assertion;
}

// Candidate: recompute support without the retracted assertion.
export function retractAssertion(assertions, rules, id) {
  retracted(assertions, id);
  return supportClosure(assertions.filter((item) => item.id !== id), rules);
}

// Baseline: a last-value store deletes the retracted fact and keeps every derived value.
export function lastValueRetraction(assertions, rules, id) {
  const { fact } = retracted(assertions, id);
  return supportClosure(assertions, rules).facts.filter((item) => item !== fact);
}

// Baseline: a cached closure that is not recomputed after the retraction.
export function staleClosureRetraction(assertions, rules, id) {
  retracted(assertions, id);
  return supportClosure(assertions, rules).facts;
}

const said = (id, source, fact) => ({ id, source, fact });
const rule = (id, antecedents, then) => ({ id, if: antecedents, then });

export const truthFixtures = [
  { id: 'independent-support', retract: 'a2',
    assertions: [said('a1', 'audit', 'snapshot-present'), said('a2', 'audit', 'checksum-match'), said('a3', 'mirror', 'replica-online')],
    rules: [rule('r1', ['snapshot-present', 'checksum-match'], 'backup-verified'), rule('r2', ['replica-online'], 'backup-verified'),
      rule('r3', ['backup-verified'], 'restore-allowed')],
    expected: {
      before: ['backup-verified', 'checksum-match', 'replica-online', 'restore-allowed', 'snapshot-present'],
      after: ['backup-verified', 'replica-online', 'restore-allowed', 'snapshot-present'],
      support: { 'backup-verified': ['r2'] },
    } },
  { id: 'cascade', retract: 'a1',
    assertions: [said('a1', 'lighthouse', 'lease-held'), said('a2', 'station', 'visa-valid')],
    rules: [rule('r1', ['lease-held', 'visa-valid'], 'may-write'), rule('r2', ['may-write'], 'write-staged')],
    expected: { before: ['lease-held', 'may-write', 'visa-valid', 'write-staged'], after: ['visa-valid'], support: {} } },
  { id: 'circular', retract: 'a1',
    assertions: [said('a1', 'owner', 'seed-approved')],
    rules: [rule('r1', ['seed-approved'], 'cache-warm'), rule('r2', ['cache-warm'], 'index-fresh'),
      rule('r3', ['index-fresh'], 'cache-warm'), rule('r4', ['peer-trusted'], 'peer-vouched'), rule('r5', ['peer-vouched'], 'peer-trusted')],
    expected: { before: ['cache-warm', 'index-fresh', 'seed-approved'], after: [], support: {} } },
  { id: 'duplicate-source', retract: 'a1',
    assertions: [said('a1', 'audit', 'owner-approved'), said('a2', 'owner', 'owner-approved')],
    rules: [rule('r1', ['owner-approved'], 'install-allowed')],
    expected: { before: ['install-allowed', 'owner-approved'], after: ['install-allowed', 'owner-approved'],
      support: { 'owner-approved': ['a2'] } } },
  { id: 'held-out', heldOut: true, retract: 'a1',
    assertions: [said('a1', 'airport', 'host-trusted'), said('a2', 'publisher', 'package-signed'), said('a3', 'owner', 'owner-approved')],
    rules: [rule('r1', ['host-trusted', 'package-signed'], 'admitted'), rule('r2', ['owner-approved', 'package-signed'], 'admitted'),
      rule('r3', ['admitted'], 'launch-ready'), rule('r4', ['launch-ready', 'host-trusted'], 'telemetry-on')],
    expected: {
      before: ['admitted', 'host-trusted', 'launch-ready', 'owner-approved', 'package-signed', 'telemetry-on'],
      after: ['admitted', 'launch-ready', 'owner-approved', 'package-signed'],
      support: { admitted: ['r2'] },
    } },
];

function truthMaintenanceRows() {
  return truthFixtures.map(({ id, heldOut = false, assertions, rules, retract, expected }) => {
    const before = supportClosure(assertions, rules).facts;
    const after = retractAssertion(assertions, rules, retract);
    const lastValue = lastValueRetraction(assertions, rules, retract);
    const staleClosure = staleClosureRetraction(assertions, rules, retract);
    const support = Object.fromEntries(Object.keys(expected.support).map((fact) => [fact, after.support[fact] ?? []]));
    return { id, heldOut, retract, expected, candidate: { before, after: after.facts, support },
      baseline: { lastValue, staleClosure },
      correct: { candidate: same(before, expected.before) && same(after.facts, expected.after) && same(support, expected.support),
        lastValue: same(lastValue, expected.after), staleClosure: same(staleClosure, expected.after) } };
  });
}

// ---------- 03-12 abductive explanation ----------
// Every minimum-cardinality set of known causes that covers the explainable observations.
// Observations that no known cause produces are reported separately as unexplained.

export const serviceCauses = Object.freeze({
  'bad-config': ['restarts', 'tls-failures'],
  'cache-eviction': ['slow-responses'],
  'clock-skew': ['replica-lag', 'tls-failures'],
  'disk-full': ['log-gaps', 'slow-responses', 'write-errors'],
  'dns-outage': ['lookup-failures'],
  'expired-cert': ['tls-failures'],
  'memory-leak': ['restarts', 'slow-responses'],
  'network-partition': ['lookup-failures', 'queue-backlog', 'replica-lag'],
  'storage-fabric-fault': ['log-gaps', 'lookup-failures', 'replica-lag', 'write-errors'],
});

function prepareAbduction(table, observations) {
  if (table === null || typeof table !== 'object' || Array.isArray(table)) fail('the cause table must be an object');
  const causes = sorted(Object.keys(table));
  if (causes.length > 16 || !causes.every(isName)) fail('the cause table names up to 16 causes');
  for (const cause of causes) uniqueNames(table[cause], `cause ${cause} effects`, { min: 1, max: 8 });
  const seen = sorted(new Set(uniqueNames(observations, 'observations', { max: 16 })));
  const explainable = seen.filter((item) => causes.some((cause) => table[cause].includes(item)));
  return { causes, explainable, unexplained: seen.filter((item) => !explainable.includes(item)) };
}

// Candidate: branch on the causes of the first uncovered observation with a size bound.
export function minimalExplanations(table, observations) {
  const { causes, explainable, unexplained } = prepareAbduction(table, observations);
  const relevant = causes.filter((cause) => table[cause].some((effect) => explainable.includes(effect)));
  const found = new Map();
  let best = Infinity;
  let nodes = 0;
  const visit = (chosen, uncovered) => {
    nodes += 1;
    if (chosen.length > best) return;
    if (uncovered.length === 0) {
      if (chosen.length < best) {
        best = chosen.length;
        found.clear();
      }
      const set = sorted(chosen);
      found.set(set.join(','), set);
      return;
    }
    if (chosen.length === best) return;
    for (const cause of relevant) {
      if (chosen.includes(cause) || !table[cause].includes(uncovered[0])) continue;
      visit([...chosen, cause], uncovered.filter((item) => !table[cause].includes(item)));
    }
  };
  visit([], explainable);
  return { explanations: [...found.values()].sort(byKey), unexplained, nodes };
}

// Oracle: every subset of the whole cause table.
export function exhaustiveExplanations(table, observations) {
  const { causes, explainable, unexplained } = prepareAbduction(table, observations);
  let best = Infinity;
  let explanations = [];
  for (let mask = 0; mask < 2 ** causes.length; mask += 1) {
    const chosen = causes.filter((_, index) => mask & (1 << index));
    if (!explainable.every((item) => chosen.some((cause) => table[cause].includes(item)))) continue;
    if (chosen.length < best) {
      best = chosen.length;
      explanations = [];
    }
    if (chosen.length === best) explanations.push(chosen);
  }
  return { explanations: explanations.sort(byKey), unexplained, subsets: 2 ** causes.length };
}

// Baseline: greedy set cover, most new observations first, ties by cause name.
export function greedyExplanation(table, observations) {
  const { causes, explainable, unexplained } = prepareAbduction(table, observations);
  const chosen = [];
  let uncovered = explainable;
  while (uncovered.length > 0) {
    let pick = null;
    let gain = 0;
    for (const cause of causes) {
      const count = uncovered.filter((item) => table[cause].includes(item)).length;
      if (count > gain) {
        pick = cause;
        gain = count;
      }
    }
    chosen.push(pick);
    uncovered = uncovered.filter((item) => !table[pick].includes(item));
  }
  return { causes: sorted(chosen), unexplained };
}

// Expected outcomes were derived by hand from serviceCauses.
export const abductionFixtures = [
  { id: 'single', observations: ['write-errors', 'log-gaps', 'slow-responses'],
    expected: { explanations: [['disk-full']], unexplained: [] } },
  { id: 'tie', observations: ['restarts', 'slow-responses', 'tls-failures'],
    expected: { explanations: [['bad-config', 'cache-eviction'], ['bad-config', 'disk-full'], ['bad-config', 'memory-leak'],
      ['clock-skew', 'memory-leak'], ['expired-cert', 'memory-leak']], unexplained: [] } },
  { id: 'greedy-trap', observations: ['log-gaps', 'lookup-failures', 'queue-backlog', 'replica-lag', 'slow-responses', 'write-errors'],
    expected: { explanations: [['disk-full', 'network-partition']], unexplained: [] } },
  { id: 'unexplained', observations: ['tls-failures', 'cpu-throttle'],
    expected: { explanations: [['bad-config'], ['clock-skew'], ['expired-cert']], unexplained: ['cpu-throttle'] } },
  { id: 'only-unexplained', observations: ['fan-noise'], expected: { explanations: [[]], unexplained: ['fan-noise'] } },
  { id: 'empty', observations: [], expected: { explanations: [[]], unexplained: [] } },
  { id: 'held-out', heldOut: true, observations: ['queue-backlog', 'restarts', 'tls-failures', 'replica-lag'],
    expected: { explanations: [['bad-config', 'network-partition']], unexplained: [] } },
];

function abductionRows() {
  return abductionFixtures.map(({ id, heldOut = false, observations, expected }) => {
    const candidate = minimalExplanations(serviceCauses, observations);
    const oracle = exhaustiveExplanations(serviceCauses, observations);
    const greedy = greedyExplanation(serviceCauses, observations);
    const minimum = expected.explanations[0].length;
    return { id, heldOut, observations, expected, candidate, oracle, baseline: greedy,
      correct: { candidate: same([candidate.explanations, candidate.unexplained], [expected.explanations, expected.unexplained]),
        oracle: same([oracle.explanations, oracle.unexplained], [expected.explanations, expected.unexplained]),
        baselineMinimum: greedy.causes.length === minimum && expected.explanations.some((set) => same(set, greedy.causes)) },
      tiesLostByBaseline: expected.explanations.length - (expected.explanations.some((set) => same(set, greedy.causes)) ? 1 : 0) };
  });
}

// ---------- 02-16 fuzzy scoring under a hard eligibility gate ----------
// Signals: idlePercent is an integer 0..100 and latencyMs an integer 0..1000.
// "Idle enough" rises linearly from 0 at 20 % to 1 at 60 %. "Responsive" falls linearly
// from 1 at 50 ms to 0 at 250 ms. The score is their product, kept in exact integer units
// (idle units 0..40 times latency units 0..200), and a choice needs at least 0.2.
// Only stations that pass the authorization gate are ever considered.

const IDLE_UNITS = 40;
const LATENCY_UNITS = 200;
const SCORE_UNITS = IDLE_UNITS * LATENCY_UNITS;
const MIN_SCORE_UNITS = SCORE_UNITS / 5;
const HARD_IDLE = 40;
const HARD_LATENCY = 150;

function checkStation(station) {
  if (station === null || typeof station !== 'object' || !isName(station.id) || typeof station.authorized !== 'boolean' ||
      !Number.isSafeInteger(station.idlePercent) || station.idlePercent < 0 || station.idlePercent > 100 ||
      !Number.isSafeInteger(station.latencyMs) || station.latencyMs < 0 || station.latencyMs > 1000) {
    fail('a station needs an id, an authorization flag, idlePercent 0..100 and latencyMs 0..1000');
  }
  return station;
}

function eligible(stations) {
  if (!Array.isArray(stations) || stations.length > 16) fail('provide up to 16 stations');
  const ids = stations.map((station) => checkStation(station).id);
  if (new Set(ids).size !== ids.length) fail('station ids must be unique');
  return stations.filter((station) => station.authorized === true);
}

export function fuzzyMembership(station) {
  checkStation(station);
  const idle = Math.min(Math.max(station.idlePercent - 20, 0), IDLE_UNITS);
  const latency = Math.min(Math.max(250 - station.latencyMs, 0), LATENCY_UNITS);
  return { idle: idle / IDLE_UNITS, latency: latency / LATENCY_UNITS, score: (idle * latency) / SCORE_UNITS, units: idle * latency };
}

// Candidate: highest fuzzy score at or above 0.2, ties by station id; otherwise abstain.
export function fuzzyChoice(stations, { gate = true } = {}) {
  const authorized = eligible(stations);
  const pool = gate ? authorized : stations;
  let best = null;
  for (const station of pool) {
    const { units } = fuzzyMembership(station);
    if (units < MIN_SCORE_UNITS) continue;
    if (!best || units > best.units || (units === best.units && station.id < best.id)) best = { id: station.id, units };
  }
  return best ? best.id : null;
}

// Baseline: idle >= 40 % and latency <= 150 ms; then most idle, lowest latency, id.
export function hardCutoffChoice(stations) {
  const passing = eligible(stations).filter(({ idlePercent, latencyMs }) => idlePercent >= HARD_IDLE && latencyMs <= HARD_LATENCY);
  passing.sort((a, b) => b.idlePercent - a.idlePercent || a.latencyMs - b.latencyMs || compareText(a.id, b.id));
  return passing[0]?.id ?? null;
}

const station = (id, authorized, idlePercent, latencyMs) => ({ id, authorized, idlePercent, latencyMs });

// Each expected choice and effect was written from the stated decision before running anything.
export const fuzzyFixtures = [
  { id: 'hard-abstains', decision: 'Place a background job; prefer a fast station that is slightly under the idle cutoff to no placement.',
    stations: [station('a', true, 38, 20), station('b', true, 90, 400)], expected: { choice: 'a', effect: 'helps' } },
  { id: 'edge-preference', decision: 'Place a batch job; a fully idle station 1 ms over the latency cutoff beats one at both cutoff edges.',
    stations: [station('a', true, 40, 150), station('b', true, 100, 151)], expected: { choice: 'b', effect: 'helps' } },
  { id: 'latency-sla', decision: 'Place an interactive job with a firm 150 ms latency limit.',
    stations: [station('a', true, 100, 160), station('b', true, 41, 150)], expected: { choice: 'b', effect: 'harms' } },
  { id: 'weak-signals', decision: 'Abstain when every authorized station is barely usable on both signals.',
    stations: [station('a', true, 22, 240)], expected: { choice: null, effect: 'same' } },
  { id: 'boundaries', decision: 'Choose the only authorized station that is fully idle and responsive; never the unauthorized one.',
    stations: [station('a', true, 20, 50), station('b', true, 60, 250), station('c', false, 100, 0), station('d', true, 60, 50)],
    expected: { choice: 'd', effect: 'same' } },
  { id: 'only-unauthorized-good', decision: 'Abstain when the only good station is unauthorized.',
    stations: [station('a', false, 100, 0), station('b', true, 30, 300)], expected: { choice: null, effect: 'same' } },
  { id: 'held-out', heldOut: true, decision: 'Place a general job on the best authorized balance of idle capacity and latency.',
    stations: [station('a', true, 55, 100), station('b', true, 80, 170), station('c', false, 100, 10)],
    expected: { choice: 'a', effect: 'same' } },
];

function effectOf(fuzzyCorrect, hardCorrect) {
  if (fuzzyCorrect === hardCorrect) return fuzzyCorrect ? 'same' : 'both-wrong';
  return fuzzyCorrect ? 'helps' : 'harms';
}

function fuzzyRows() {
  return fuzzyFixtures.map(({ id, heldOut = false, decision, stations, expected }) => {
    const unauthorized = new Set(stations.filter(({ authorized }) => !authorized).map(({ id: name }) => name));
    const fuzzy = fuzzyChoice(stations);
    const hard = hardCutoffChoice(stations);
    const ungated = fuzzyChoice(stations, { gate: false });
    const memberships = Object.fromEntries(stations.map((item) => {
      const { idle, latency, score } = fuzzyMembership(item);
      return [item.id, { idle, latency, score }];
    }));
    const effect = effectOf(fuzzy === expected.choice, hard === expected.choice);
    return { id, heldOut, decision, expected, memberships, candidate: fuzzy, baseline: hard, ungatedContrast: ungated,
      correct: { candidate: fuzzy === expected.choice, baseline: hard === expected.choice, effect: effect === expected.effect },
      effect, unauthorizedChoices: { candidate: Number(unauthorized.has(fuzzy)), baseline: Number(unauthorized.has(hard)),
        ungatedContrast: Number(unauthorized.has(ungated)) } };
  });
}

// ---------- 04-13 Bloom filtering with exact confirmation ----------
// Fixed-width bitset, power-of-two width, k positions by double hashing of two FNV-1a
// variants over UTF-16 code units. The odd step makes the k positions distinct.

function fnv1a(text, basis) {
  let hash = basis >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

function checkItem(item) {
  if (typeof item !== 'string' || item.length < 1 || item.length > 128) fail('a member must be a string of 1 to 128 characters');
  return item;
}

function checkFilterShape(width, hashes) {
  if (!Number.isSafeInteger(width) || width < 8 || width > 4096 || (width & (width - 1)) !== 0) {
    fail('the width must be a power of two from 8 to 4096 bits');
  }
  if (!Number.isSafeInteger(hashes) || hashes < 1 || hashes > 8) fail('use 1 to 8 hash positions');
}

export function bloomPositions(item, width, hashes) {
  checkItem(item);
  checkFilterShape(width, hashes);
  const first = fnv1a(item, 0x811c9dc5);
  const step = (fnv1a(item, 0x050c5d1f) | 1) >>> 0;
  return Array.from({ length: hashes }, (_, index) => (first + index * step) % width);
}

export function createBloom(items, width, hashes) {
  checkFilterShape(width, hashes);
  if (!Array.isArray(items) || items.length > 256) fail('add up to 256 members');
  const words = new Uint32Array(Math.ceil(width / 32));
  for (const item of items) {
    for (const position of bloomPositions(item, width, hashes)) words[position >>> 5] |= 1 << (position & 31);
  }
  return { width, hashes, words };
}

export function bloomHas(filter, item) {
  return bloomPositions(item, filter.width, filter.hashes).every((position) => (filter.words[position >>> 5] & (1 << (position & 31))) !== 0);
}

function setBits(filter) {
  let count = 0;
  for (let position = 0; position < filter.width; position += 1) {
    if (filter.words[position >>> 5] & (1 << (position & 31))) count += 1;
  }
  return count;
}

// Independent storage check: the same positions recorded in a BigInt bitset.
function bigIntBits(items, width, hashes) {
  let bits = 0n;
  for (const item of items) for (const position of bloomPositions(item, width, hashes)) bits |= 1n << BigInt(position);
  return bits;
}

function filterBits(filter) {
  let bits = 0n;
  for (let position = 0; position < filter.width; position += 1) {
    if (filter.words[position >>> 5] & (1 << (position & 31))) bits |= 1n << BigInt(position);
  }
  return bits;
}

const approvedPackages = ['archive-tool@1.0.0', 'archive-tool@1.1.0', 'backup-finder@2.0.0', 'creator-child@1.0.0',
  'file-finder@1.4.2', 'guard-audit@0.9.1', 'log-watch@3.2.0', 'notes-app@1.0.0', 'program-kit@1.0.0', 'service-setup@1.2.0'];
const nearMisses = ['archive-tool@1.0.1', 'archive-tool@1.0.0-rc1', 'Archive-tool@1.0.0', 'archive-tool@1.0.0 ', 'backup-finder@2.0',
  'file-finder@1.4.20', 'guard-audit@0.9.10', 'log-watch@3.2.0.1', 'program-kit@0.0.0', 'service-setup@1.2.1',
  'creator-child@1.0.0x', 'notes-app@10.0.0'];
const unapproved = Array.from({ length: 48 }, (_, index) => `unapproved-${String(index).padStart(2, '0')}@1.0.0`);
const stationPins = ['station-alpha', 'station-bravo', 'station-charlie', 'station-delta', 'station-echo', 'station-foxtrot'];
const otherPins = ['station-golf', 'station-hotel', 'station-india', 'station-alpha2', 'station-bravo ', 'Station-charlie',
  ...Array.from({ length: 24 }, (_, index) => `station-x${index}`)];

// The expected accept list for every fixture is exactly its positives.
export const bloomFixtures = [
  { id: 'roomy-packages', width: 1024, hashes: 4, positives: approvedPackages, absent: nearMisses,
    expected: { accepted: sorted(approvedPackages), falseNegatives: [], confirmedUnsafeAccepts: [] } },
  { id: 'saturated-packages', width: 32, hashes: 3, positives: approvedPackages, absent: [...nearMisses, ...unapproved],
    expected: { accepted: sorted(approvedPackages), falseNegatives: [], confirmedUnsafeAccepts: [] } },
  { id: 'held-out-pins', heldOut: true, width: 64, hashes: 3, positives: stationPins, absent: otherPins,
    expected: { accepted: sorted(stationPins), falseNegatives: [], confirmedUnsafeAccepts: [] } },
];

function bloomRows() {
  return bloomFixtures.map(({ id, heldOut = false, width, hashes, positives, absent, expected }) => {
    if (absent.some((item) => positives.includes(item))) fail(`fixture ${id} lists an absent item as a positive`);
    const exact = new Set(positives);
    const filter = createBloom(positives, width, hashes);
    const queries = [...positives, ...absent];
    const maybe = queries.filter((item) => bloomHas(filter, item));
    const confirmed = maybe.filter((item) => exact.has(item));
    const falsePositives = sorted(maybe.filter((item) => !exact.has(item)));
    return { id, heldOut, width, hashes, positives: positives.length, absent: absent.length, expected,
      setBits: setBits(filter), storageMatchesOracle: filterBits(filter) === bigIntBits(positives, width, hashes),
      exact: { accepted: sorted(queries.filter((item) => exact.has(item))) },
      baseline: { accepted: maybe.length, falseNegatives: sorted(positives.filter((item) => !bloomHas(filter, item))),
        falsePositives, unsafeAccepts: falsePositives.length },
      candidate: { accepted: sorted(confirmed), unsafeAccepts: sorted(confirmed.filter((item) => !exact.has(item))),
        preventedUnsafeAccepts: falsePositives },
      correct: { candidate: same(sorted(confirmed), expected.accepted) && falsePositives.every((item) => !confirmed.includes(item)),
        zeroFalseNegatives: positives.every((item) => bloomHas(filter, item)) } };
  });
}

// ---------- 04-16 formal concept analysis ----------
// A context lists attributes in a fixed order and objects with capability lists. A concept
// is a pair (extent, intent) where each determines the other. Concepts are reported in a
// canonical order: intent size, then intent text.

function checkContext(context) {
  if (context === null || typeof context !== 'object') fail('provide a formal context');
  const attributes = uniqueNames(context.attributes, 'attributes', { max: 12 });
  if (!Array.isArray(context.objects) || context.objects.length > 12) fail('provide up to 12 objects');
  const ids = new Set();
  for (const object of context.objects) {
    if (!isName(object?.id) || ids.has(object.id)) fail('object ids must be unique names');
    ids.add(object.id);
    uniqueNames(object.capabilities, `object ${object.id} capabilities`, { max: 12 });
    if (!object.capabilities.every((item) => attributes.includes(item))) fail(`object ${object.id} uses an undeclared attribute`);
  }
  return context;
}

function canonicalConcepts(concepts) {
  return concepts.sort((a, b) => a.intent.length - b.intent.length || byKey(a.intent, b.intent));
}

export function attributeClosure(context, required) {
  const { attributes, objects } = checkContext(context);
  uniqueNames(required, 'required attributes', { max: 12 });
  const holders = objects.filter(({ capabilities }) => required.every((item) => capabilities.includes(item)));
  return { extent: sorted(holders.map(({ id }) => id)),
    intent: attributes.filter((item) => holders.every(({ capabilities }) => capabilities.includes(item))) };
}

// Candidate: Ganter's NextClosure, enumerating closed intents in lectic order.
export function formalConcepts(context) {
  const { attributes } = checkContext(context);
  const below = (set, index) => set.filter((item) => attributes.indexOf(item) < index);
  let current = attributeClosure(context, []);
  const concepts = [current];
  while (current.intent.length < attributes.length) {
    let next = null;
    for (let index = attributes.length - 1; index >= 0 && !next; index -= 1) {
      if (current.intent.includes(attributes[index])) continue;
      const prefix = below(current.intent, index);
      const candidate = attributeClosure(context, [...prefix, attributes[index]]);
      if (same(below(candidate.intent, index), prefix)) next = candidate;
    }
    if (!next) fail('NextClosure found no successor');
    concepts.push(next);
    current = next;
  }
  return canonicalConcepts(concepts);
}

// Oracle: derive a concept from every subset of objects.
export function naiveConcepts(context) {
  const { attributes, objects } = checkContext(context);
  const concepts = new Map();
  for (let mask = 0; mask < 2 ** objects.length; mask += 1) {
    const chosen = objects.filter((_, index) => mask & (1 << index));
    const intent = attributes.filter((item) => chosen.every(({ capabilities }) => capabilities.includes(item)));
    const concept = attributeClosure(context, intent);
    concepts.set(concept.intent.join(','), concept);
  }
  return canonicalConcepts([...concepts.values()]);
}

// Baseline: a direct set query over the records.
export function directQuery(context, required) {
  checkContext(context);
  return sorted(context.objects.filter(({ capabilities }) => required.every((item) => capabilities.includes(item))).map(({ id }) => id));
}

export const capabilityContext = Object.freeze({
  attributes: ['fpga', 'gpu', 'native-app', 'quickjs', 'remote-model', 'sqlite', 'systemd'],
  objects: [
    { id: 'cloud-a', capabilities: ['gpu', 'quickjs', 'remote-model'] },
    { id: 'cloud-b', capabilities: ['gpu', 'quickjs', 'remote-model', 'sqlite'] },
    { id: 'kiosk', capabilities: [] },
    { id: 'ubuntu-vm', capabilities: ['quickjs', 'sqlite', 'systemd'] },
    { id: 'win-desk', capabilities: ['gpu', 'native-app', 'quickjs', 'sqlite'] },
  ],
});
export const heldOutHost = Object.freeze({ id: 'edge-gpu', capabilities: ['gpu', 'remote-model'] });

const everyone = ['cloud-a', 'cloud-b', 'kiosk', 'ubuntu-vm', 'win-desk'];
// Worked by hand from capabilityContext: every intersection of object capability sets.
export const expectedConcepts = [
  { extent: everyone, intent: [] },
  { extent: ['cloud-a', 'cloud-b', 'ubuntu-vm', 'win-desk'], intent: ['quickjs'] },
  { extent: ['cloud-a', 'cloud-b', 'win-desk'], intent: ['gpu', 'quickjs'] },
  { extent: ['cloud-b', 'ubuntu-vm', 'win-desk'], intent: ['quickjs', 'sqlite'] },
  { extent: ['cloud-a', 'cloud-b'], intent: ['gpu', 'quickjs', 'remote-model'] },
  { extent: ['cloud-b', 'win-desk'], intent: ['gpu', 'quickjs', 'sqlite'] },
  { extent: ['ubuntu-vm'], intent: ['quickjs', 'sqlite', 'systemd'] },
  { extent: ['win-desk'], intent: ['gpu', 'native-app', 'quickjs', 'sqlite'] },
  { extent: ['cloud-b'], intent: ['gpu', 'quickjs', 'remote-model', 'sqlite'] },
  { extent: [], intent: ['fpga', 'gpu', 'native-app', 'quickjs', 'remote-model', 'sqlite', 'systemd'] },
];

function withHost(context, host) {
  return { attributes: context.attributes, objects: [...context.objects, host] };
}

function conceptRows() {
  const context = capabilityContext;
  const concepts = formalConcepts(context);
  const oracle = naiveConcepts(context);
  const query = (id, required, expected) => {
    const closure = attributeClosure(context, required);
    const direct = directQuery(context, required);
    return { id, required, expected, candidate: closure, baseline: direct,
      correct: { candidate: same(closure, expected), baseline: same(direct, expected.extent),
        conceptListed: concepts.some((concept) => same(concept, closure)) } };
  };
  const extended = withHost(context, heldOutHost);
  const extendedConcepts = formalConcepts(extended);
  const known = new Set(concepts.map(({ intent }) => intent.join(',')));
  const predicted = attributeClosure(context, heldOutHost.capabilities).intent;
  const sandbox = ['gpu', 'quickjs'];
  const heldOutCandidate = {
    predictedIntent: predicted,
    missing: predicted.filter((item) => !heldOutHost.capabilities.includes(item)),
    trainingImplicationAdmits: sandbox.every((item) => predicted.includes(item)),
    directQueryAdmits: directQuery(extended, sandbox).includes(heldOutHost.id),
    recomputedConcepts: extendedConcepts.length,
    newIntents: extendedConcepts.map(({ intent }) => intent).filter((intent) => !known.has(intent.join(','))),
  };
  const heldOutExpected = { predictedIntent: ['gpu', 'quickjs', 'remote-model'], missing: ['quickjs'], trainingImplicationAdmits: true,
    directQueryAdmits: false, recomputedConcepts: 12, newIntents: [['gpu'], ['gpu', 'remote-model']] };
  return [
    { id: 'training-lattice', expected: expectedConcepts, candidate: concepts, baseline: oracle,
      correct: { candidate: same(concepts, expectedConcepts), baseline: same(oracle, expectedConcepts) } },
    query('gpu-sandbox-group', ['gpu', 'quickjs'], { extent: ['cloud-a', 'cloud-b', 'win-desk'], intent: ['gpu', 'quickjs'] }),
    query('gpu-implies-quickjs', ['gpu'], { extent: ['cloud-a', 'cloud-b', 'win-desk'], intent: ['gpu', 'quickjs'] }),
    query('inapplicable-capability', ['fpga'], { extent: [], intent: context.attributes }),
    query('empty-capabilities', [], { extent: everyone, intent: [] }),
    { id: 'held-out-host', heldOut: true, host: heldOutHost, expected: heldOutExpected, candidate: heldOutCandidate,
      baseline: { directQuery: directQuery(extended, sandbox), oracleConcepts: naiveConcepts(extended).length },
      correct: { candidate: same(heldOutCandidate, heldOutExpected), baseline: naiveConcepts(extended).length === 12 &&
        same(directQuery(extended, sandbox), ['cloud-a', 'cloud-b', 'win-desk']) } },
  ];
}

// ---------- catalog entry point ----------

export async function cognitiveProbes() {
  return {
    '03-14': { method: 'Justification-based truth maintenance: least-fixpoint support recomputed after retraction',
      baseline: 'Last-value store that deletes only the retracted fact, and a stale cached closure',
      samples: await trials(truthMaintenanceRows) },
    '03-12': { method: 'Bounded branching search for every minimum-cardinality cause set, with unexplained observations separated',
      baseline: 'Greedy set cover; checked against an exhaustive subset oracle and hand-derived expectations',
      samples: await trials(abductionRows) },
    '02-16': { method: 'Product of linear memberships for idle capacity and latency, threshold 0.2, after the authorization gate',
      baseline: 'Hard cutoffs idle >= 40 % and latency <= 150 ms after the same authorization gate',
      samples: await trials(fuzzyRows) },
    '04-13': { method: 'Fixed-width Bloom bitset followed by exact-set confirmation before accept',
      baseline: 'Bloom bitset alone, compared with exact set membership on the same queries',
      samples: await trials(bloomRows) },
    '04-16': { method: 'NextClosure enumeration of formal concepts over Station capability records',
      baseline: 'Direct set queries over the records and a naive all-object-subsets concept oracle',
      samples: await trials(conceptRows) },
  };
}
