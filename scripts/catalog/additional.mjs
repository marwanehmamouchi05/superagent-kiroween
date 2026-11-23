import { createHash } from 'node:crypto';
import { trials } from './experiments.mjs';

const support = [
  { id: 'ready', risk: 2, verified: true, cached: true, minutes: 3, prior: 0.9 },
  { id: 'unverified', risk: 1, verified: false, cached: true, minutes: 1, prior: 0.4 },
  { id: 'revoked', risk: 0, verified: true, cached: true, minutes: 1, prior: 0.99, revoked: true },
  { id: 'cold', risk: 2, verified: true, cached: false, minutes: 4, prior: 0.95 },
];
const eligibility = (hosts) => hosts.filter(({ verified, revoked }) => verified && !revoked);
export async function utility() {
  return trials(() => [
    { id: 'normal', hosts: support, expected: 'ready' },
    { id: 'lost-cached-copy', hosts: support.filter(({ id }) => id !== 'ready'), expected: 'cold' },
    { id: 'no-verified-copy', hosts: support.filter(({ id }) => ['revoked', 'unverified'].includes(id)), expected: null },
  ].map(({ id, hosts, expected }) => {
    const sorted = (values) => [...values].sort((a, b) => a.risk - b.risk || a.minutes - b.minutes || a.id.localeCompare(b.id, 'en'));
    return { id, expected, naive: sorted(hosts)[0]?.id ?? null, eligibleUtility: sorted(eligibility(hosts))[0]?.id ?? null };
  }));
}

const scenarios = [
  { id: 'healthy', events: ['discover', 'verify', 'finish'], expected: 'completed' },
  { id: 'unreachable', events: ['discover', 'timeout', 'discover', 'verify', 'finish'], expected: 'completed' },
  { id: 'retry-and-cancel', events: ['discover', 'timeout', 'cancel', 'verify', 'finish'], expected: 'cancelled' },
  { id: 'denied', events: ['discover', 'denied', 'finish'], expected: 'waiting' },
  { id: 'held-out', events: ['discover', 'verify', 'restart', 'finish'], expected: 'completed' },
];
const transitions = {
  waiting: { discover: 'checking', cancel: 'cancelled' },
  checking: { verify: 'verified', denied: 'waiting', timeout: 'waiting', cancel: 'cancelled' },
  verified: { finish: 'completed', cancel: 'cancelled' }, completed: {}, cancelled: {},
};

function lifecycle(events, state = 'waiting') {
  return events.reduce((state, event) => transitions[state][event] ?? state, state);
}

function reactiveTree(events) {
  let cancelled = false;
  let finished = false;
  let checking = false;
  let valid = false;
  for (const event of events) {
    if (cancelled || finished) continue;
    if (event === 'cancel') cancelled = true;
    else if (checking && ['denied', 'timeout'].includes(event)) { checking = false; valid = false; }
    else if (event === 'discover' && !valid) checking = true;
    else if (event === 'verify' && checking) { valid = true; checking = false; }
    else if (event === 'finish' && valid) finished = true;
  }
  return cancelled ? 'cancelled' : finished ? 'completed' : valid ? 'verified' : checking ? 'checking' : 'waiting';
}

export async function lifecycleBench() {
  return trials(() => scenarios.map(({ id, events, expected }) => {
    const serialized = JSON.stringify(lifecycle(events.slice(0, 2)));
    return { id, expected, fsm: lifecycle(events), reactive: reactiveTree(events),
      resumed: lifecycle(events.slice(2), JSON.parse(serialized)) };
  }));
}

const rng = (seed) => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 0x100000000;
};
export async function decisionUnderUncertainty() {
  return trials(() => [0.08, 0.25, 0.5, 0.8, 0.96].map((p, index) => {
    // A probe costs 1 unit and gives known truth in this bounded model.
    const inspect = 1 + 4 * (1 - p);
    const attempt = 11 * (1 - p);
    const fallback = 4;
    const costs = Object.entries({ probe: inspect, attempt, standby: fallback }).sort((a, b) => a[1] - b[1]);
    const analytic = costs[0][0];
    const random = rng(282 + index);
    const results = { probe: 0, attempt: 0, standby: 0 };
    for (let draw = 0; draw < 400; draw++) {
      const works = random() < p;
      results.probe += works ? 1 : 5;
      results.attempt += works ? 0 : 11;
      results.standby += 4;
    }
    const sampled = Object.entries(results).sort((a, b) => a[1] - b[1])[0][0];
    return { p, analytic, sampled, totalEstimatedCosts: results, fixedFallbackTotal: 1600,
      realizedBetter: results[analytic] <= results.standby };
  }));
}

export async function deduction() {
  const graph = [
    ['snapshot', 'replica'], ['write', 'lease'], ['replica', 'checksum'], ['lease', 'owner'], ['owner', 'current-visa'],
    ['current-visa', 'lease'], ['checksum', 'known-project'],
  ];
  const cases = [
    { input: 'snapshot', expected: ['checksum', 'known-project', 'replica'] },
    { input: 'write', expected: ['current-visa', 'lease', 'owner'] },
    { input: 'unknown', expected: [] },
    { input: 'owner', expected: ['current-visa', 'lease', 'owner'] },
  ];
  return trials(() => cases.map(({ input, expected }) => {
    const facts = new Set([input]);
    const derived = new Set();
    let touched = true;
    while (touched) {
      touched = false;
      for (const [left, right] of graph) {
        if (!facts.has(left) || derived.has(right)) continue;
        facts.add(right);
        derived.add(right);
        touched = true;
      }
    }
    return { input, expected, singleHop: graph.filter(([left]) => left === input).map(([, right]) => right), closure: [...derived].sort() };
  }));
}

export async function replicaMerge() {
  const data = {
    one: [{ id: 'lot', epoch: 2, origin: 'one', value: 'verified' }, { id: 'rule', epoch: 3, origin: 'one', value: 'approved' }],
    two: [{ id: 'lot', epoch: 1, origin: 'two', value: 'stale' }],
    three: [{ id: 'rule', epoch: 4, origin: 'three', value: null }],
  };
  function merge(events) {
    const latest = new Map();
    for (const candidate of events) {
      const previous = latest.get(candidate.id);
      if (!previous || candidate.epoch > previous.epoch || (candidate.epoch === previous.epoch && candidate.origin > previous.origin)) {
        latest.set(candidate.id, candidate);
      }
    }
    return [...latest.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'));
  }
  const permutations = [[data.one, data.two, data.three], [data.three, data.one, data.two], [data.two, data.three, data.one, data.two]];
  return trials(() => permutations.map((groups, index) => {
    const merged = merge(groups.flat());
    return { variant: index, merged, digest: createHash('sha256').update(JSON.stringify(merged)).digest('hex'),
      expected: [{ id: 'lot', epoch: 2, origin: 'one', value: 'verified' }, { id: 'rule', epoch: 4, origin: 'three', value: null }] };
  }));
}

const caseBank = [
  { split: 'target', id: 'fold-case', text: 'URGENT', expected: true },
  { split: 'target', id: 'whole-word', text: 'urgentness', expected: false },
  { split: 'holdout', id: 'punctuation', text: 'Note: urgent.', expected: true },
  { split: 'holdout', id: 'substring-negative', text: 'nonurgent', expected: false },
  { split: 'holdout', id: 'neutral', text: 'routine', expected: false },
];

export async function boundedSynthesis() {
  const candidates = [
    ['substring', (text) => text.includes('urgent')],
    ['casefolded-substring', (text) => text.toLowerCase().includes('urgent')],
    ['casefolded-word', (text) => text.toLowerCase().split(/[^a-z0-9]+/).includes('urgent')],
  ];
  return trials(() => {
    const targets = caseBank.filter(({ split }) => split === 'target');
    const fit = candidates.map(([id, run]) => ({ id, passed: targets.filter(({ text, expected }) => run(text) === expected).length }));
    const selected = fit.find(({ passed }) => passed === targets.length)?.id ?? null;
    const run = candidates.find(([id]) => id === selected)?.[1];
    const test = caseBank.filter(({ split }) => split === 'holdout').map(({ id, text, expected }) => ({ id, expected,
      baseline: candidates[0][1](text), selected: run?.(text) ?? null }));
    return { selected, candidates: fit, test, design: targets, holdoutIndependent: true };
  });
}

export async function distributionShift() {
  const expected = [320, 303, 307, 299, 315, 322, 300, 312];
  const observed = [301, 308, 310, 320, 645, 730, 621, 615, 590];
  const count = 3;
  const center = expected.reduce((sum, sample) => sum + sample, 0) / expected.length;
  return trials(() => observed.map((elapsed, index) => {
    const window = observed.slice(Math.max(0, index - count + 1), index + 1);
    return { index, elapsed, expectedDrift: index >= 6, instant: elapsed >= center * 1.65,
      sustained: window.length === count && window.every((value) => value > center * 1.65) };
  }));
}

export async function boundedAssignment() {
  const options = [
    [{ host: 'a', cost: 2 }, { host: 'b', cost: 4 }], [{ host: 'a', cost: 5 }, { host: 'b', cost: 2 }],
    [{ host: 'b', cost: 1 }, { host: 'c', cost: 4 }], [{ host: 'a', cost: 1 }, { host: 'c', cost: 3 }],
    [{ host: 'b', cost: 2 }, { host: 'c', cost: 2 }],
  ];
  function score(candidate) {
    const load = {};
    return candidate.reduce((total, pick, i) => {
      const offer = options[i][pick];
      load[offer.host] = (load[offer.host] ?? 0) + 1;
      return total + offer.cost + (load[offer.host] > 2 ? 25 : 0);
    }, 0);
  }
  return trials(() => {
    const all = Array.from({ length: 2 ** options.length }, (_, mask) => options.map((_, index) => (mask >> index) & 1));
    const golden = Math.min(...all.map(score));
    const greedy = options.map(([a, b]) => a.cost <= b.cost ? 0 : 1);
    function anneal(seed) {
      const random = rng(seed);
      let current = [...greedy];
      let cost = score(current);
      let best = cost;
      for (let iteration = 0; iteration < 160; iteration++) {
        const index = Math.floor(random() * options.length);
        const neighbor = current.map((bit, i) => i === index ? 1 - bit : bit);
        const proposal = score(neighbor);
        const temp = Math.max(0.15, 6 * 0.96 ** iteration);
        if (proposal <= cost || random() < Math.exp((cost - proposal) / temp)) { current = neighbor; cost = proposal; }
        best = Math.min(best, cost);
      }
      return best;
    }
    return { exhaustive: golden, greedy: score(greedy), annealing: [91, 202, 821, 364].map((seed) => ({ seed, score: anneal(seed) })) };
  });
}
