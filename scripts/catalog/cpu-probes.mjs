import { trials } from './experiments.mjs';

const seeded = (seed) => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 0x100000000;
};

function uct(arms, seed) {
  const random = seeded(seed);
  const nodes = arms.map(({ name, exits }) => ({ name, visits: 0, total: 0,
    exits: exits.map(({ mean }) => ({ mean, visits: 0, total: 0 })) }));
  const pick = (list, depth) => list.reduce((best, candidate) => {
    const score = (node) => node.visits ? node.total / node.visits + 1.3 * Math.sqrt(Math.log(depth + 1) / node.visits) : Infinity;
    return score(candidate) > score(best) ? candidate : best;
  });
  for (let sample = 0; sample < 1400; sample++) {
    const branch = pick(nodes, sample);
    const leaf = pick(branch.exits, branch.visits);
    const value = Number(random() < leaf.mean);
    branch.visits++;
    branch.total += value;
    leaf.visits++;
    leaf.total += value;
  }
  return nodes.sort((a, b) => b.visits - a.visits);
}

export async function rollouts() {
  const cases = [
    { id: 'known-cached', expected: 'cached', options: [
      { name: 'cold', exits: [{ mean: 0.45 }, { mean: 0.61 }] },
      { name: 'cached', exits: [{ mean: 0.92 }, { mean: 0.62 }] },
    ] },
    { id: 'held-out-cached-busy', expected: 'cold', options: [
      { name: 'cold', exits: [{ mean: 0.72 }, { mean: 0.83 }] },
      { name: 'cached', exits: [{ mean: 0.71 }, { mean: 0.51 }] },
    ] },
  ];
  return trials(() => cases.map(({ id, expected, options }) => ({
    id, expected, baseline: 'cached', candidate: [17, 42, 108].map((seed) => {
      const branches = uct(options, seed);
      return { seed, selected: branches[0].name, branches };
    }),
  })));
}

function reachable(requireFence) {
  const queue = [{ holder: 'a', up: true, reserved: null, effects: 0, path: [] }];
  const seen = new Set();
  const apply = (state, actor) => {
    if (state.reserved !== actor || !state.up && actor === 'a' ||
        (requireFence && (state.holder !== actor || state.effects !== 0))) return null;
    return { ...state, effects: state.effects + 1 };
  };
  for (let index = 0; index < queue.length; index++) {
    const { path, ...state } = queue[index];
    const key = JSON.stringify(state);
    if (seen.has(key)) continue;
    seen.add(key);
    if (state.effects > 1) return { checked: seen.size, violated: true, path };
    const steps = [
      ['reserve', state.up && state.effects === 0 ? { ...state, reserved: state.holder } : null],
      ['outage', state.up ? { ...state, up: false } : null],
      ['takeover', !state.up && state.holder === 'a' && (!requireFence || state.reserved === null)
        ? { ...state, holder: 'b' } : null],
      ['restart', !state.up ? { ...state, up: true } : null],
      ['commit-a', apply(state, 'a')],
      ['commit-b', apply(state, 'b')],
    ];
    for (const [action, next] of steps) if (next) queue.push({ ...next, path: [...path, action] });
  }
  return { checked: seen.size, violated: false, path: [] };
}

export async function finiteModelCheck() {
  return trials(() => ({ baseline: reachable(true), missingGuardControl: reachable(false),
    invariant: 'A logical operation commits at most one effect.', knownGood: true }));
}

const workload = [
  { id: 'plan', after: [], cost: 1 }, { id: 'copy', after: ['plan'], cost: 4 }, { id: 'scan', after: ['plan'], cost: 3 },
  { id: 'open', after: ['copy'], cost: 2 }, { id: 'report', after: ['scan', 'open'], cost: 1 },
];
export async function partialOrder() {
  return trials(() => {
    const time = new Map();
    for (const { id, after, cost } of workload) {
      const start = Math.max(0, ...after.map((id) => time.get(id).end));
      time.set(id, { start, end: start + cost });
    }
    return { expected: 8, serialDuration: workload.reduce((n, { cost }) => n + cost, 0),
      partialOrderDuration: time.get('report').end, windows: [...time] };
  });
}

export async function rollingController() {
  const fixture = [
    [{ id: 'home', capacity: 1, cost: 5 }, { id: 'remote', capacity: 2, cost: 2 }],
    [{ id: 'home', capacity: 3, cost: 3 }, { id: 'remote', capacity: 0, cost: 1 }],
    [{ id: 'home', capacity: 1, cost: 4 }, { id: 'remote', capacity: 2, cost: 1 }],
    [{ id: 'home', capacity: 0, cost: 1 }, { id: 'remote', capacity: 0, cost: 1 }],
  ];
  return trials(() => fixture.map((stations, index) => ({
    step: index, baseline: stations.find(({ id, capacity }) => id === 'remote' && capacity >= 2)?.id ?? null,
    selected: stations.filter(({ capacity }) => capacity >= 2).sort((a, b) => a.cost - b.cost)[0]?.id ?? null,
    expected: ['remote', 'home', 'remote', null][index],
  })));
}

const sensorCases = [
  { id: 'stable', actual: true, known: 0.8, observations: [true, false, true, true] },
  { id: 'isolated', actual: false, known: 0.45, observations: [false, false, true, false] },
  { id: 'held-out-positive', actual: true, known: 0.55, observations: [true, true, true, false] },
  { id: 'held-out-negative', actual: false, known: 0.55, observations: [false, false, false, true] },
];
export async function bayesianSignals() {
  return trials(() => sensorCases.map(({ id, actual, known, observations }) => {
    const readings = [0.84, 0.83, 0.83, 0.75];
    let updated = known;
    for (const [index, signal] of observations.entries()) {
      const likelihood = readings[index];
      const truth = signal ? likelihood : 1 - likelihood;
      updated = updated * truth / (updated * truth + (1 - updated) * (1 - truth));
    }
    return { id, actual, baseline: observations.at(-1), posterior: Number(updated.toFixed(6)), decision: updated >= 0.5 };
  }));
}

export async function causalControls() {
  // Synthetic intervention runner. Error 1 means a local fixture timed out.
  const fixtures = [
    { id: 'capacity', backlog: 3, cpu: 1, network: false, expected: 'cpu' },
    { id: 'transport', backlog: 2, cpu: 4, network: true, expected: 'network' },
    { id: 'competing', backlog: 8, cpu: 1, network: true, expected: 'both' },
    { id: 'held-out-healthy', backlog: 2, cpu: 4, network: false, expected: 'healthy' },
  ];
  function report({ backlog, cpu, network }) {
    return Number(backlog / cpu > 1) + Number(network);
  }
  return trials(() => fixtures.map(({ id, expected, ...input }) => {
    const observed = report(input);
    const cpu = report({ ...input, cpu: 16 }) < observed;
    const network = report({ ...input, network: false }) < observed;
    const intervention = cpu ? (network ? 'both' : 'cpu') : (network ? 'network' : 'healthy');
    return { id, input, observed, expected, intervention,
      correlatedBaseline: input.backlog >= 3 ? 'cpu' : observed ? 'network' : 'healthy',
      negativeControl: report({ ...input, archiveLabel: 'other' }) === observed };
  }));
}

export async function mutationChecks() {
  const fixtures = [
    { read: true, owner: true, epoch: 4, current: 4, expected: true },
    { read: true, owner: false, epoch: 4, current: 4, expected: false },
    { read: true, owner: true, epoch: 3, current: 4, expected: false },
    { read: false, owner: true, epoch: 4, current: 4, expected: false },
  ];
  const baseline = ({ read, owner, epoch, current }) => read && owner && epoch === current;
  const mutants = {
    'missing-approval': ({ read, epoch, current }) => read && epoch === current,
    'missing-authority': ({ read, owner }) => read && owner,
    'missing-scope': ({ owner, epoch, current }) => owner && epoch === current,
  };
  return trials(() => ({
    baseline: fixtures.map((row) => baseline(row) === row.expected),
    metamorphic: [true, false].every((owner) => !baseline({ read: true, owner, epoch: 3, current: 4 })),
    killed: Object.entries(mutants).map(([id, mutate]) => ({ id, case: fixtures.findIndex((row) => mutate(row) !== row.expected) })),
    negativeControls: fixtures.length - 1,
  }));
}

export async function allocateByContract() {
  const jobs = [
    { id: 'gpu-verify', terms: { memory: 128, model: 'vision' }, expected: 'linux' },
    { id: 'read', terms: { memory: 128, model: null }, expected: 'windows' },
    { id: 'held-out', terms: { memory: 8192, model: 'voice' }, expected: null },
  ];
  const providers = [{ id: 'ubuntu-busy', latency: 5, model: 'vision', memory: 128, allowed: false },
    { id: 'windows', latency: 7, model: null, memory: 2048, allowed: true },
    { id: 'linux', latency: 13, model: 'vision', memory: 256, allowed: true }];
  return trials(() => jobs.map(({ id, terms, expected }) => {
    const proposals = providers.filter((entry) => entry.allowed && entry.memory >= terms.memory && (!terms.model || entry.model === terms.model));
    const selected = proposals.sort((a, b) => a.latency - b.latency)[0]?.id ?? null;
    return { id, expected, selected, proposalCount: proposals.length, singleNearestBaseline: 'ubuntu-busy' };
  }));
}
