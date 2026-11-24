// scripts/catalog/remaining-cognition.mjs
// Bounded, mechanism-specific surrogates for cognition follow-ups. Each is a small finite abstraction over
// synthetic research/package/scheduling data. No cognitive engine (Soar, ACT-R, CLARION, LIDA, OpenCog, Sigma)
// is run, and nothing is fit or trained. Expected labels are literals in each spec, written before any surrogate runs.

const r = (x) => Math.round(x * 1e4) / 1e4;
const log2 = (x) => Math.log(x) / Math.LN2;
const H = (ps) => -ps.reduce((s, p) => s + (p > 0 ? p * log2(p) : 0), 0);
const hb = (p) => H([p, 1 - p]);
const sum = (xs) => xs.reduce((s, x) => s + x, 0);
const mean = (xs) => sum(xs) / xs.length;
// Key order is fixed by construction, so stringify is a valid deep-equality here.
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function followup(meta, specs, run, note = '') {
  const cases = specs.map(({ id, heldOut, expected, input }) => {
    const { actual, baseline, measurement } = run(input);
    const c = { id, heldOut, expected, actual, baseline };
    if (measurement !== undefined) c.measurement = measurement;
    return c;
  });
  const held = cases.filter((c) => c.heldOut);
  const ok = cases.filter((c) => eq(c.actual, c.expected)).length;
  const hok = held.filter((c) => eq(c.actual, c.expected)).length;
  const bOff = cases.filter((c) => !eq(c.baseline, c.actual)).length;
  const hSep = held.filter((c) => eq(c.actual, c.expected) && !eq(c.baseline, c.expected)).length;
  const verdict =
    ok < cases.length ? 'fail: surrogate disagrees with pre-specified labels'
    : hSep ? 'supported: surrogate matches all labels and separates from baseline on held-out cases'
    : 'no-benefit: surrogate matches labels but baseline is indistinguishable on held-out cases';
  return {
    ...meta,
    decision: `${verdict}; matched ${ok}/${cases.length} (held-out ${hok}/${held.length}); baseline differs on ${bOff}/${cases.length}${note ? '; ' + note : ''}`,
    cases,
  };
}

// 01-18 active inference: two-step policies scored with an epistemic (info gain) term vs pragmatic value only.
function activeInference({ prior, acc, cost }) {
  const p = [prior, 1 - prior];
  const lik = [[acc, 1 - acc], [1 - acc, acc]]; // lik[state][obs]
  const po = [0, 1].map((o) => p[0] * lik[0][o] + p[1] * lik[1][o]);
  const ig = H(po) - (p[0] * H(lik[0]) + p[1] * H(lik[1]));
  const actNow = Math.max(...p); // identity utility: 1 if the act matches the hidden state
  const actLabel = p[0] >= p[1] ? 'goA' : 'goB';
  const probeThenAct = sum([0, 1].map((o) => Math.max(p[0] * lik[0][o], p[1] * lik[1][o])));
  const pragmatic = probeThenAct - cost;
  return {
    actual: pragmatic + ig > actNow ? 'probe' : actLabel,
    baseline: pragmatic > actNow ? 'probe' : actLabel,
    measurement: { infoGainBits: r(ig), probeThenActUtility: r(probeThenAct), actNowUtility: r(actNow) },
  };
}

// 03-01 Soar-inspired: impasse when no chunk answers a goal; subgoal per dependency; result chunked for reuse.
const DEPS = { app: ['lib', 'util'], lib: ['core'], util: ['core'], core: [], cli: ['lib'] };
function solve(pkg, chunks, stats) {
  if (chunks && chunks.has(pkg)) return chunks.get(pkg); // chunk fires, no impasse
  stats.impasses++;
  const order = [];
  for (const d of DEPS[pkg]) for (const x of solve(d, chunks, stats)) if (!order.includes(x)) order.push(x);
  order.push(pkg);
  if (chunks) chunks.set(pkg, order);
  return order;
}
function soar({ queries }) {
  const runAll = (chunks) => {
    const stats = { impasses: 0 };
    let order = [];
    for (const q of queries) order = solve(q, chunks, stats);
    return { impasses: stats.impasses, order };
  };
  const chunks = new Map();
  return { actual: runAll(chunks), baseline: runAll(null), measurement: { chunks: [...chunks.keys()].sort() } };
}

// 03-02 ACT-R: base-level activation ln(sum t^-d), threshold plus latency F*e^-A deadline, vs most-recent-use.
function actr({ uses, tau = -1, F = 1, deadline = 1.2, d = 0.5 }) {
  const A = Object.fromEntries(Object.entries(uses).map(([k, ages]) => [k, Math.log(sum(ages.map((t) => t ** -d)))]));
  const best = Object.keys(A).reduce((a, b) => (A[b] > A[a] ? b : a));
  const latency = F * Math.exp(-A[best]);
  const lastUse = Object.keys(uses).reduce((a, b) => (Math.min(...uses[b]) < Math.min(...uses[a]) ? b : a));
  return {
    actual: A[best] >= tau && latency <= deadline ? best : 'fail',
    baseline: lastUse,
    measurement: { activation: Object.fromEntries(Object.entries(A).map(([k, v]) => [k, r(v)])), latencySec: r(latency) },
  };
}

// 03-05 CLARION-style: explicit top-level rule plus implicit fixed reward table, weighted, no learning.
const QTABLE = {
  'near-high': { 'run-now': 0.1, defer: 0.9 },
  'near-low': { 'run-now': 0.9, defer: 0.1 },
  'far-high': { 'run-now': 0.1, defer: 0.8 },
  'far-low': { 'run-now': 0.6, defer: 0.4 },
};
const RULES = [{ when: (s) => s.startsWith('near'), then: 'run-now' }];
function clarion({ state, we = 0.4, wi = 0.6 }) {
  const rule = RULES.find((x) => x.when(state))?.then ?? null;
  const score = (a) => we * (rule === a ? 1 : 0) + wi * QTABLE[state][a];
  const actual = ['run-now', 'defer'].reduce((a, b) => (score(b) > score(a) ? b : a));
  return { actual, baseline: rule ?? 'no-decision', measurement: { rule, runNow: r(score('run-now')), defer: r(score('defer')) } };
}

// 03-06 LIDA-like: one salience-thresholded winner broadcast per cycle; consumers see only the broadcast.
const CONSUMERS = { logger: () => true, scheduler: (t) => t === 'alert', reader: (t) => t === 'info' };
function lida({ coalitions, threshold = 0.6 }) {
  const deliver = (c) => (c ? Object.entries(CONSUMERS).filter(([, wants]) => wants(c.type)).map(([n]) => `${n}:${c.content}`) : []);
  const winner = coalitions.reduce((a, c) => (c.salience >= threshold && (!a || c.salience > a.salience) ? c : a), null);
  return { actual: deliver(winner), baseline: deliver(coalitions[0]), measurement: { broadcast: winner?.content ?? null } };
}

// 03-07 AtomSpace-like: typed Inheritance chains, strength product, confidence min*0.9^(hops-1),
// min-confidence filter, conflict detection, confidence-weighted revision. Simplified, not the full PLN formula.
function deduce({ edges, from, to, minConf = 0.5, maxLen = 3 }) {
  const derive = (typed) => {
    const out = [];
    const walk = (node, s, c, len, seen) => {
      if (node === to && len) return void out.push({ s, c: c * 0.9 ** (len - 1) });
      if (len === maxLen) return;
      for (const e of edges)
        if (e.a === node && !seen.includes(e.b) && (!typed || e.type === 'Inheritance'))
          walk(e.b, s * e.s, Math.min(c, e.c), len + 1, [...seen, e.b]);
    };
    walk(from, 1, 1, 0, [from]);
    return out;
  };
  const paths = derive(true).filter((p) => p.c >= minConf);
  let actual = 'unknown';
  if (paths.length) {
    const ss = paths.map((p) => p.s);
    if (Math.max(...ss) - Math.min(...ss) > 0.5) actual = 'conflict';
    else actual = sum(paths.map((p) => p.s * p.c)) / sum(paths.map((p) => p.c)) >= 0.5 ? 'true' : 'false';
  }
  return { actual, baseline: derive(false).length ? 'true' : 'unknown', measurement: { paths: paths.map((p) => ({ s: r(p.s), c: r(p.c) })) } };
}

// 03-08 Sigma-inspired: sum-product messages on a binary chain vs each variable's unary factor alone.
function sigma({ unary, pair }) {
  const n = unary.length;
  const fwd = [[1, 1]];
  const bwd = [];
  bwd[n - 1] = [1, 1];
  for (let i = 1; i < n; i++) fwd[i] = [0, 1].map((y) => sum([0, 1].map((x) => fwd[i - 1][x] * unary[i - 1][x] * pair[x][y])));
  for (let i = n - 2; i >= 0; i--) bwd[i] = [0, 1].map((x) => sum([0, 1].map((y) => pair[x][y] * unary[i + 1][y] * bwd[i + 1][y])));
  const marg = unary.map((u, i) => {
    const m = [0, 1].map((v) => u[v] * fwd[i][v] * bwd[i][v]);
    return m[1] / (m[0] + m[1]);
  });
  // Self-check: messages must equal exhaustive enumeration of the joint.
  const em = Array(n).fill(0);
  let Z = 0;
  for (let k = 0; k < 2 ** n; k++) {
    const x = [...Array(n)].map((_, i) => (k >> i) & 1);
    let w = 1;
    for (let i = 0; i < n; i++) w *= unary[i][x[i]] * (i ? pair[x[i - 1]][x[i]] : 1);
    Z += w;
    x.forEach((v, i) => { if (v) em[i] += w; });
  }
  return {
    actual: marg.map((m) => (m > 0.5 ? 1 : 0)).join(''),
    baseline: unary.map((u) => (u[1] > u[0] ? 1 : 0)).join(''),
    measurement: { marginalsP1: marg.map(r), matchesEnumeration: marg.every((m, i) => Math.abs(m - em[i] / Z) < 1e-9) },
  };
}

// 07-01 hypothesis graph: causes whose known effect sets cover every observation vs a fixed default list.
const CAUSES = {
  'lockfile-drift': ['version-mismatch', 'ci-fail'],
  'flaky-test': ['ci-fail', 'intermittent'],
  'disk-full': ['write-error', 'ci-fail'],
  network: ['fetch-timeout', 'ci-fail', 'intermittent'],
  'compiler-upgrade': ['new-warnings', 'ci-fail', 'version-mismatch'],
};
const DEFAULT_HYPOTHESES = ['network', 'flaky-test', 'disk-full'];
function hypotheses({ observed, truth }) {
  const derived = Object.keys(CAUSES).filter((c) => observed.every((o) => CAUSES[c].includes(o))).sort();
  return {
    actual: derived,
    baseline: DEFAULT_HYPOTHESES,
    measurement: { truth, truthInDerived: derived.includes(truth), truthInDefaults: DEFAULT_HYPOTHESES.includes(truth) },
  };
}

// 07-02 Bayesian experimental design: exact finite prior, binary outcomes, expected info gain, stop rule.
const EXPS = { E1: [0.9, 0.9, 0.1], E2: [0.9, 0.1, 0.1], E3: [0.5, 0.5, 0.5] }; // P(pos | H1..H3)
const eig = (prior, lik) => hb(sum(prior.map((p, i) => p * lik[i]))) - sum(prior.map((p, i) => p * hb(lik[i])));
function design({ prior, observe, minGain = 0.1 }) {
  if (observe) {
    const l = EXPS[observe.exp];
    const un = prior.map((p, i) => p * (observe.pos ? l[i] : 1 - l[i]));
    const z = sum(un);
    return { actual: un.map((u) => r(u / z)), baseline: prior, measurement: { evidenceProb: r(z) } };
  }
  const gains = Object.fromEntries(Object.entries(EXPS).map(([k, l]) => [k, eig(prior, l)]));
  const best = Object.keys(gains).reduce((a, b) => (gains[b] > gains[a] ? b : a));
  return {
    actual: gains[best] < minGain ? 'stop' : best,
    baseline: 'E1', // fixed protocol order, always runs the first experiment
    measurement: { eigBits: Object.fromEntries(Object.entries(gains).map(([k, v]) => [k, r(v)])) },
  };
}

// 07-03 query triage: query the most uncertain items, abstain below an uncertainty floor, vs passive order.
// Truth labels are used only to score residual errors after selection.
function triage({ items, budget, minUnc = 0.15 }) {
  const unc = (it) => Math.min(it.p, 1 - it.p);
  const residual = (q) => items.filter((it) => !q.includes(it.id) && (it.p >= 0.5 ? 1 : 0) !== it.truth).length;
  const active = items
    .filter((it) => unc(it) >= minUnc)
    .sort((a, b) => r(unc(b)) - r(unc(a)))
    .slice(0, budget)
    .map((it) => it.id)
    .sort();
  const passive = items.slice(0, budget).map((it) => it.id);
  return {
    actual: { queried: active, residualErrors: residual(active) },
    baseline: { queried: passive, residualErrors: residual(passive) },
  };
}

// 07-19 calibration residual against known truth and known instrument sigma.
function calibration({ truth, measured, sigma }) {
  const res = measured.map((m, i) => m - truth[i]);
  const n = res.length;
  const mu = mean(res);
  const ratio = sum(res.map((x) => (x - mu) ** 2)) / (n - 1) / sigma ** 2;
  // shortcut: fixed [0.5, 2] variance-ratio band instead of chi-square quantiles for n; upgrade when n varies widely.
  const actual = Math.abs(mu) > (2 * sigma) / Math.sqrt(n) ? 'biased' : ratio > 2 ? 'overdispersed' : ratio < 0.5 ? 'underdispersed' : 'calibrated';
  return { actual, baseline: Math.abs(mu) > 0.5 ? 'biased' : 'calibrated', measurement: { meanResidual: r(mu), varianceRatio: r(ratio) } };
}

// 07-14 shift gate: fixed runtime rule evaluated on each shifted context's own data vs source-only acceptance.
const predictRuntime = (size) => 2 * size + 1;
const mae = (sizes, ys) => mean(sizes.map((x, i) => Math.abs(predictRuntime(x) - ys[i])));
const SOURCE = { sizes: [1, 2, 3, 4], runtimes: [3.2, 4.9, 7.1, 9.0] };
function shiftGate({ sizes, runtimes, tol = 1, minN = 2 }) {
  const srcErr = mae(SOURCE.sizes, SOURCE.runtimes);
  const ctxErr = mae(sizes, runtimes);
  return {
    actual: sizes.length < minN ? 'insufficient-evidence' : ctxErr <= tol ? 'accept' : 'reject',
    baseline: srcErr <= tol ? 'accept' : 'reject',
    measurement: { sourceMAE: r(srcErr), contextMAE: r(ctxErr), covariateShift: r(mean(sizes) - mean(SOURCE.sizes)) },
  };
}

// 15-14 ontology change: type change accepted only if every affected instance passes the target type's typed checks.
const isStr = (v) => typeof v === 'string' && v.length > 0;
const SCHEMA = {
  Package: { name: isStr, version: (v) => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v) },
  Dataset: { name: isStr, license: isStr },
  Tool: { name: isStr, entrypoint: isStr },
};
const INSTANCES = [
  { id: 'i1', type: 'Library', props: { name: 'alpha', version: '1.2.0' } },
  { id: 'i2', type: 'Library', props: { name: 'beta', version: '2.0' } },
  { id: 'i3', type: 'Corpus', props: { name: 'c1', license: 'CC-BY-4.0' } },
  { id: 'i4', type: 'Corpus', props: { name: 'c2' } },
  { id: 'i5', type: 'Script', props: { name: 'sync', entrypoint: 'run.js' } },
];
function ontologyChange({ from, to }) {
  const affected = INSTANCES.filter((i) => i.type === from);
  const invalid = affected.filter((i) => !Object.entries(SCHEMA[to]).every(([k, ok]) => ok(i.props[k]))).map((i) => i.id);
  const verdict = !affected.length ? 'no-evidence' : invalid.length ? 'reject' : 'accept';
  return {
    actual: { verdict, brokenAfter: verdict === 'accept' ? invalid.length : 0 },
    baseline: { verdict: 'accept', brokenAfter: invalid.length }, // implicit rename: relabel and hope
    measurement: { affected: affected.map((i) => i.id), invalid },
  };
}

const S = (id, heldOut, expected, input) => ({ id, heldOut, expected, input });
const E = (id, type, s, c, a, b) => ({ id, type, s, c, a, b });

export function cognitionFollowups() {
  return [
    followup({
      id: '01-18', title: 'Active inference: evidence versus act information utility',
      method: 'Finite two-state surrogate; policy score = pragmatic utility + expected info gain (bits, added 1:1 to utility by assumption).',
      scope: 'Synthetic scheduling probe decisions; binary hidden state, one noisy probe. Not a full free-energy agent.',
      baseline: 'Same policies scored on pragmatic value of information only (no epistemic term).',
      metric: 'Chosen policy label (probe/goA/goB).',
    }, [
      S('ai1', false, 'probe', { prior: 0.5, acc: 0.9, cost: 0.6 }),
      S('ai2', false, 'goA', { prior: 0.9, acc: 0.9, cost: 0.3 }),
      S('ai3', false, 'probe', { prior: 0.5, acc: 0.9, cost: 0.2 }),
      S('ai4', true, 'goA', { prior: 0.5, acc: 0.6, cost: 0.15 }),
      S('ai5', true, 'probe', { prior: 0.7, acc: 0.95, cost: 0.3 }),
    ], activeInference, 'separation depends on the assumed 1:1 bits-to-utility exchange rate'),

    followup({
      id: '03-01', title: 'Impasse-driven subgoaling and procedural chunk reuse',
      method: 'Soar-inspired symbolic surrogate: impasse when no chunk answers a goal, subgoal per dependency, result stored as a chunk.',
      scope: 'Synthetic package dependency ordering; five packages. Soar itself was not run.',
      baseline: 'Same subgoaling without chunk storage.',
      metric: '{impasses, order} across a query sequence.',
    }, [
      S('so1', false, { impasses: 4, order: ['core', 'lib', 'util', 'app'] }, { queries: ['app'] }),
      S('so2', false, { impasses: 4, order: ['core', 'lib', 'util', 'app'] }, { queries: ['app', 'app'] }),
      S('so3', true, { impasses: 5, order: ['core', 'lib', 'util', 'app'] }, { queries: ['cli', 'app'] }),
      S('so4', true, { impasses: 1, order: ['core'] }, { queries: ['core'] }),
    ], soar, 'chunking is symbolic caching, not parameter learning'),

    followup({
      id: '03-02', title: 'ACT-R activation decay and latency-limited retrieval',
      method: 'Base-level learning equation (d=0.5, no noise), retrieval threshold -1, latency e^-A with 1.2 s deadline.',
      scope: 'Synthetic recall of two reference chunks with fixed use histories. ACT-R itself was not run.',
      baseline: 'Retrieve the most recently used chunk, no failure mode.',
      metric: 'Retrieved chunk label or "fail".',
    }, [
      S('ac1', false, 'Y', { uses: { X: [2], Y: [5, 10, 15, 20, 25] } }),
      S('ac2', false, 'X', { uses: { X: [1], Y: [30] } }),
      S('ac3', true, 'fail', { uses: { X: [8], Y: [12, 40] } }),
      S('ac4', true, 'Y', { uses: { X: [3, 6], Y: [1, 50] } }),
      S('ac5', true, 'X', { uses: { X: [4, 6, 9], Y: [2] } }),
    ], actr),

    followup({
      id: '03-05', title: 'Explicit and implicit components (CLARION-style)',
      method: 'Top-level rule (deadline near -> run-now) combined with a fixed bottom-level reward table; weighted sum, no learning.',
      scope: 'Synthetic job scheduling, 4 states x 2 actions. CLARION itself was not run.',
      baseline: 'Explicit rules only ("no-decision" when no rule fires).',
      metric: 'Selected action.',
    }, [
      S('cl1', false, 'defer', { state: 'near-high' }),
      S('cl2', false, 'run-now', { state: 'near-low' }),
      S('cl3', true, 'defer', { state: 'far-high' }),
      S('cl4', true, 'run-now', { state: 'far-low' }),
      S('cl5', true, 'run-now', { state: 'near-high', we: 0.6, wi: 0.4 }),
    ], clarion, 'outcome is set by the fixed weights; cl5 shows explicit dominance when we > wi'),

    followup({
      id: '03-06', title: 'Salience-limited broadcast to independent consumers',
      method: 'LIDA-like single-winner global workspace with salience threshold 0.6; consumers react only to broadcast type.',
      scope: 'Synthetic scheduler/research event coalitions, one cycle. LIDA itself was not run.',
      baseline: 'First-arrival coalition broadcast regardless of salience.',
      metric: 'Sorted-by-consumer list of consumer:content reactions.',
    }, [
      S('li1', false, ['logger:deadline-miss', 'scheduler:deadline-miss'], { coalitions: [{ content: 'new-paper', type: 'info', salience: 0.5 }, { content: 'deadline-miss', type: 'alert', salience: 0.8 }] }),
      S('li2', false, ['logger:build-broken', 'scheduler:build-broken'], { coalitions: [{ content: 'build-broken', type: 'alert', salience: 0.9 }, { content: 'digest', type: 'info', salience: 0.3 }] }),
      S('li3', true, [], { coalitions: [{ content: 'digest', type: 'info', salience: 0.4 }, { content: 'disk-warning', type: 'alert', salience: 0.5 }] }),
      S('li4', true, ['logger:grant-call', 'reader:grant-call'], { coalitions: [{ content: 'queue-slow', type: 'alert', salience: 0.7 }, { content: 'grant-call', type: 'info', salience: 0.75 }] }),
    ], lida),

    followup({
      id: '03-07', title: 'Typed probabilistic weighted-graph deduction',
      method: 'AtomSpace-like typed links with (strength, confidence); simplified deduction, min-confidence 0.5, conflict if strengths differ > 0.5.',
      scope: 'Synthetic paper/venue citability graph, paths up to 3 hops. OpenCog/PLN was not run.',
      baseline: 'Untyped boolean reachability.',
      metric: 'true / false / unknown / conflict.',
    }, [
      S('at1', false, 'true', { from: 'paper', to: 'citable', edges: [E('e1', 'Inheritance', 0.9, 0.9, 'paper', 'reviewed'), E('e2', 'Inheritance', 0.8, 0.8, 'reviewed', 'citable')] }),
      S('at2', false, 'unknown', { from: 'paper', to: 'citable', edges: [E('e1', 'Inheritance', 0.9, 0.3, 'paper', 'reviewed'), E('e2', 'Inheritance', 0.9, 0.9, 'reviewed', 'citable')] }),
      S('at3', true, 'conflict', { from: 'paper', to: 'citable', edges: [E('e1', 'Inheritance', 0.9, 0.9, 'paper', 'reviewed'), E('e2', 'Inheritance', 0.9, 0.9, 'reviewed', 'citable'), E('e3', 'Inheritance', 0.9, 0.9, 'paper', 'preprint'), E('e4', 'Inheritance', 0.1, 0.9, 'preprint', 'citable')] }),
      S('at4', true, 'false', { from: 'paper', to: 'citable', edges: [E('e1', 'Inheritance', 0.2, 0.9, 'paper', 'reviewed'), E('e2', 'Inheritance', 0.9, 0.9, 'reviewed', 'citable')] }),
      S('at5', true, 'unknown', { from: 'paper', to: 'citable', edges: [E('e1', 'Member', 0.9, 0.9, 'paper', 'reviewed'), E('e2', 'Inheritance', 0.9, 0.9, 'reviewed', 'citable')] }),
    ], deduce),

    followup({
      id: '03-08', title: 'Factor message inference versus isolated factor guesses',
      method: 'Sigma-inspired sum-product on a binary chain factor graph, checked against exhaustive enumeration.',
      scope: 'Synthetic relevance/venue-match variables, chains of 2-3. Sigma itself was not run.',
      baseline: 'Per-variable argmax of its unary factor alone.',
      metric: 'Bitstring of marginal MAP per variable.',
    }, [
      S('sg1', false, '00', { unary: [[0.4, 0.6], [0.7, 0.3]], pair: [[0.9, 0.1], [0.1, 0.9]] }),
      S('sg2', false, '11', { unary: [[0.2, 0.8], [0.3, 0.7]], pair: [[0.9, 0.1], [0.1, 0.9]] }),
      S('sg3', true, '111', { unary: [[0.45, 0.55], [0.6, 0.4], [0.1, 0.9]], pair: [[0.9, 0.1], [0.1, 0.9]] }),
      S('sg4', true, '10', { unary: [[0.3, 0.7], [0.6, 0.4]], pair: [[0.55, 0.45], [0.45, 0.55]] }),
    ], sigma),

    followup({
      id: '07-01', title: 'Independently derived hypothesis graph versus enumerated defaults',
      method: 'Abductive cover: causes from a fixed cause->effect graph whose effects include every observation.',
      scope: 'Synthetic CI/package failure diagnosis, 5 causes. Truth labels set separately from the graph.',
      baseline: 'Fixed default hypothesis list [network, flaky-test, disk-full].',
      metric: 'Sorted hypothesis set (truth membership in measurement).',
    }, [
      S('hy1', false, ['compiler-upgrade', 'lockfile-drift'], { observed: ['ci-fail', 'version-mismatch'], truth: 'lockfile-drift' }),
      S('hy2', false, ['flaky-test', 'network'], { observed: ['ci-fail', 'intermittent'], truth: 'flaky-test' }),
      S('hy3', true, ['disk-full'], { observed: ['write-error'], truth: 'disk-full' }),
      S('hy4', true, ['compiler-upgrade'], { observed: ['new-warnings', 'version-mismatch'], truth: 'compiler-upgrade' }),
      S('hy5', true, [], { observed: ['ci-fail', 'write-error', 'intermittent'], truth: 'disk-full+flaky-test' }),
    ], hypotheses, 'single-cause cover only; hy5 (two simultaneous causes) yields no hypothesis'),

    followup({
      id: '07-02', title: 'Bayesian experimental design with exact finite priors',
      method: 'Exact expected information gain over 3 hypotheses x 3 binary experiments; stop if max EIG < 0.1 bit; exact posterior update.',
      scope: 'Synthetic lab-assay choice. Finite, closed-form.',
      baseline: 'Fixed protocol order (always E1) and no posterior update.',
      metric: 'Chosen experiment / "stop", or posterior vector.',
    }, [
      S('bd1', false, 'E2', { prior: [0.5, 0.3, 0.2] }),
      S('bd2', false, 'E1', { prior: [0.1, 0.1, 0.8] }),
      S('bd3', true, 'E2', { prior: [0.25, 0.55, 0.2] }),
      S('bd4', true, [0.9, 0.06, 0.04], { prior: [0.5, 0.3, 0.2], observe: { exp: 'E2', pos: true } }),
      S('bd5', true, 'stop', { prior: [0.98, 0.01, 0.01] }),
    ], design),

    followup({
      id: '07-03', title: 'Bounded active scientific query triage',
      method: 'Query the most uncertain items (min(p,1-p) >= 0.15) within budget, abstain otherwise; truth used only to score.',
      scope: 'Synthetic paper-relevance screening pools, budget 1-2.',
      baseline: 'Passive: query the first items in given order.',
      metric: '{queried ids, residual errors among unqueried items}.',
    }, [
      S('tq1', false, { queried: ['b', 'd'], residualErrors: 0 }, { budget: 2, items: [{ id: 'a', p: 0.95, truth: 1 }, { id: 'b', p: 0.55, truth: 0 }, { id: 'c', p: 0.1, truth: 0 }, { id: 'd', p: 0.48, truth: 1 }] }),
      S('tq2', false, { queried: [], residualErrors: 0 }, { budget: 2, items: [{ id: 'x', p: 0.97, truth: 1 }, { id: 'y', p: 0.02, truth: 0 }, { id: 'z', p: 0.9, truth: 1 }] }),
      S('tq3', true, { queried: ['g'], residualErrors: 1 }, { budget: 1, items: [{ id: 'e', p: 0.6, truth: 1 }, { id: 'f', p: 0.3, truth: 1 }, { id: 'g', p: 0.52, truth: 0 }, { id: 'h', p: 0.9, truth: 1 }] }),
      S('tq4', true, { queried: ['i'], residualErrors: 0 }, { budget: 1, items: [{ id: 'i', p: 0.45, truth: 0 }, { id: 'j', p: 0.8, truth: 1 }, { id: 'k', p: 0.05, truth: 0 }] }),
      S('tq5', true, { queried: ['n', 'o'], residualErrors: 1 }, { budget: 2, items: [{ id: 'm', p: 0.99, truth: 0 }, { id: 'n', p: 0.6, truth: 1 }, { id: 'o', p: 0.4, truth: 0 }] }),
    ], triage, 'tq5 kept as no-benefit: a confidently wrong item is never queried, passive does better'),

    followup({
      id: '07-19', title: 'Calibration residual with known ground truth and variance',
      method: 'Residuals vs independently known truth; bias test |mean| <= 2 sigma/sqrt(n); variance ratio band [0.5, 2] vs known sigma=1.',
      scope: 'Synthetic instrument readings, n=4 per case.',
      baseline: 'Mean residual only, fixed |mean| <= 0.5, no variance check.',
      metric: 'calibrated / biased / overdispersed / underdispersed.',
    }, [
      S('ca1', false, 'calibrated', { sigma: 1, truth: [10, 20, 30, 40], measured: [10.5, 19.2, 31.1, 39.4] }),
      S('ca2', false, 'biased', { sigma: 1, truth: [10, 20, 30, 40], measured: [11.5, 21.2, 31.8, 41.1] }),
      S('ca3', true, 'overdispersed', { sigma: 1, truth: [10, 20, 30, 40], measured: [13, 17, 32.5, 37.5] }),
      S('ca4', true, 'calibrated', { sigma: 1, truth: [10, 20, 30, 40], measured: [11.7, 19.7, 31.2, 40.2] }),
      S('ca5', true, 'underdispersed', { sigma: 1, truth: [10, 20, 30, 40], measured: [10.01, 19.99, 30.02, 39.98] }),
    ], calibration),

    followup({
      id: '07-14', title: 'Distribution-shift acceptance gate with shifted contexts',
      method: 'Fixed rule runtime = 2*size+1 evaluated on each shifted context sample; accept iff MAE <= 1 with n >= 2.',
      scope: 'Synthetic job-runtime contexts: covariate shift, concept shift, tiny sample.',
      baseline: 'Accept every context if source MAE <= 1.',
      metric: 'accept / reject / insufficient-evidence.',
    }, [
      S('sh1', false, 'accept', { sizes: [1, 2, 3, 4], runtimes: [3.2, 4.9, 7.1, 9.0] }),
      S('sh2', false, 'accept', { sizes: [10, 12, 14], runtimes: [21.3, 24.8, 29.1] }),
      S('sh3', false, 'reject', { sizes: [2, 3, 4], runtimes: [8, 11, 14] }),
      S('sh4', true, 'reject', { sizes: [20, 25], runtimes: [55, 70] }),
      S('sh5', true, 'insufficient-evidence', { sizes: [5], runtimes: [11] }),
      S('sh6', true, 'accept', { sizes: [6, 8], runtimes: [13.4, 16.8] }),
    ], shiftGate, 'covariate shift alone (sh2, sh6) causes no harm here'),

    followup({
      id: '15-14', title: 'Ontology change with verified typed evidence',
      method: 'Type change accepted only if affected instances exist and all pass target-type typed property checks.',
      scope: 'Synthetic package/dataset/tool metadata, 5 instances.',
      baseline: 'Implicit rename: always accept, relabel all instances.',
      metric: '{verdict, instances broken after applying}.',
    }, [
      S('on1', false, { verdict: 'accept', brokenAfter: 0 }, { from: 'Script', to: 'Tool' }),
      S('on2', false, { verdict: 'reject', brokenAfter: 0 }, { from: 'Library', to: 'Package' }),
      S('on3', true, { verdict: 'reject', brokenAfter: 0 }, { from: 'Corpus', to: 'Dataset' }),
      S('on4', true, { verdict: 'reject', brokenAfter: 0 }, { from: 'Library', to: 'Dataset' }),
      S('on5', true, { verdict: 'no-evidence', brokenAfter: 0 }, { from: 'Plugin', to: 'Tool' }),
    ], ontologyChange),
  ];
}
