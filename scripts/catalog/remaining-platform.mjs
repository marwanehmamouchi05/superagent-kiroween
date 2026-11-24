// Bounded synthetic simulations and surrogates only. Fixture values are plain data: nothing from a fixture is
// evaluated, imported, executed, fetched or written. `expected` is predeclared by hand and is never read by a
// method, baseline or score; it only gates the decision as a correctness check.

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const r3 = x => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
const sum = (xs, f = x => x) => xs.reduce((s, x) => s + f(x), 0);

function cases(method, baseline, score, specs) {
  return specs.map(([id, heldOut, fx, expected]) => {
    const actual = method(fx), base = baseline(fx);
    return { id, heldOut, expected, actual, baseline: base, measurement: { method: score(actual, fx), baseline: score(base, fx) } };
  });
}

function followup(id, title, method, scope, baseline, metric, cs) {
  const held = cs.filter(c => c.heldOut);
  const m = sum(held, c => c.measurement.method), b = sum(held, c => c.measurement.baseline);
  const w = held.filter(c => c.measurement.method > c.measurement.baseline).length;
  const l = held.filter(c => c.measurement.method < c.measurement.baseline).length;
  const tally = ` (held-out wins ${w}, ties ${held.length - w - l}, losses ${l})`;
  const decision = !held.every(c => eq(c.actual, c.expected))
    ? 'inconclusive: a held-out actual differs from its predeclared expected value'
    : m > b ? `adopt: held-out ${metric} ${r3(m)} vs baseline ${r3(b)}${tally}`
    : m === b ? `no benefit: held-out ${metric} ${r3(m)} equals baseline; keep baseline${tally}`
    : `reject: held-out ${metric} ${r3(m)} below baseline ${r3(b)}${tally}`;
  return { id, title, method, scope, baseline, metric, decision, cases: cs };
}

// 06-07 typed policy config repair
const DOM = { retries: [0, 1, 2, 3], timeoutMs: [500, 1000, 2000], mode: ['fast', 'safe'] };
const DEF = { retries: 0, timeoutMs: 1000, mode: 'fast' };
const fill = (input, src) => Object.fromEntries(Object.keys(DOM).map(k => [k, DOM[k].includes(Object(input)[k]) ? Object(input)[k] : src[k]]));
const passed = (c, ts) => ts.filter(t => c.timeoutMs >= t.lat && c.retries >= (t.flk || 0) && (!t.safe || c.mode === 'safe')).length;
function archiveRepair({ input, archive, train }) {
  const cands = archive.filter(a => Object.keys(DOM).every(k => DOM[k].includes(a[k]))).map(a => fill(input, a));
  return cands.reduce((b, c) => (passed(c, train) > passed(b, train) ? c : b), cands[0] || fill(input, DEF));
}

// 06-08 curriculum
function curriculum({ skills: S, target }) {
  const out = [], seen = new Set();
  const visit = k => {
    if (seen.has(k)) return out.includes(k); // revisit or cycle: only an already-validated skill counts
    seen.add(k);
    const ok = !!S[k] && S[k].ok === true && S[k].pre.every(visit);
    if (ok) out.push(k);
    return ok;
  };
  return visit(target) ? out : [];
}
const learned = (seq, { skills: S, target }) => {
  const L = new Set();
  for (const k of seq) if (S[k]?.ok === true && S[k].pre.every(p => L.has(p))) L.add(k);
  return L.has(target) ? 1 : 0;
};

// 06-27 tiny typed procedure language
function typeOk(e, env = []) {
  if (!Array.isArray(e)) return false;
  switch (e[0]) {
    case 'num': return Number.isSafeInteger(e[1]);
    case 'var': return env.includes(e[1]);
    case 'add': case 'mul': return typeOk(e[1], env) && typeOk(e[2], env);
    // shortcut: shadowing is rejected because the VM env is flat; add scoped frames if shadowing is needed
    case 'let': return typeof e[1] === 'string' && !env.includes(e[1]) && typeOk(e[2], env) && typeOk(e[3], [...env, e[1]]);
    default: return false;
  }
}
function interp(e, env = {}) {
  switch (e[0]) {
    case 'num': return e[1];
    case 'var': return env[e[1]];
    case 'add': return interp(e[1], env) + interp(e[2], env);
    case 'mul': return interp(e[1], env) * interp(e[2], env);
    case 'let': return interp(e[3], { ...env, [e[1]]: interp(e[2], env) });
  }
}
function compile(e, fold) {
  if (!typeOk(e)) return null;
  const go = e => {
    if (e[0] === 'num') return [['push', e[1]]];
    if (e[0] === 'var') return [['load', e[1]]];
    if (e[0] === 'let') return [...go(e[2]), ['store', e[1]], ...go(e[3])];
    const a = go(e[1]), b = go(e[2]);
    if (fold && a.length === 1 && b.length === 1 && a[0][0] === 'push' && b[0][0] === 'push')
      return [['push', e[0] === 'add' ? a[0][1] + b[0][1] : a[0][1] * b[0][1]]];
    return [...a, ...b, [e[0]]];
  };
  return go(e);
}
function vm(code) {
  const st = [], env = {};
  for (const [op, x] of code) {
    if (op === 'push') st.push(x);
    else if (op === 'load') st.push(env[x]);
    else if (op === 'store') env[x] = st.pop();
    else { const b = st.pop(), a = st.pop(); st.push(op === 'add' ? a + b : a * b); }
  }
  return st.pop();
}
const codeScore = (code, { prog }) => (code === null ? (typeOk(prog) ? -1000 : 0) : vm(code) === interp(prog) ? -code.length : -1000);

// 07-05 competing hypotheses
const typedH = P => P.filter(h => Number.isSafeInteger(h?.a) && Number.isSafeInteger(h?.b));
const acc = (h, xs, ys) => xs.filter((x, i) => h.a * x + h.b === ys[i]).length / xs.length;
function verifiedPick({ props, rx, ry, vx, vy }) {
  const ok = typedH(props).filter(h => acc(h, vx, vy) === 1);
  return ok.reduce((b, h) => (acc(h, rx, ry) > acc(b, rx, ry) ? h : b), ok[0] ?? null);
}
function trainPick({ props, rx, ry }) {
  const P = typedH(props);
  return P.reduce((b, h) => (acc(h, rx, ry) > acc(b, rx, ry) ? h : b), P[0] ?? null);
}
const claimScore = (h, { sx, sy }) => (h ? 2 * acc(h, sx, sy) - 1 : 0);

// 07-07 PC from a supplied conditional-independence oracle
const pk = (x, y) => [x, y].sort().join('|');
const pairs = V => V.flatMap((x, i) => V.slice(i + 1).map(y => [x, y]));
const fmt = g => Object.keys(g).sort().map(p => p + ':' + g[p]);
function pc({ V, ind }) {
  const I = new Set(ind.map(([x, y, S]) => pk(x, y) + ':' + [...S].sort().join()));
  const g = {}, sep = {};
  for (const [x, y] of pairs(V)) {
    const rest = V.filter(v => v !== x && v !== y);
    for (let m = 0; m < 1 << rest.length && !sep[pk(x, y)]; m++) {
      const S = rest.filter((_, j) => (m >> j) & 1).sort();
      if (I.has(pk(x, y) + ':' + S.join())) sep[pk(x, y)] = S;
    }
    if (!sep[pk(x, y)]) g[pk(x, y)] = '-';
  }
  // shortcut: v-structures only, no Meek propagation; add Meek rules before using graphs with orientable chains
  for (const z of V) for (const [x, y] of pairs(V))
    if (z !== x && z !== y && sep[pk(x, y)] && g[pk(x, z)] && g[pk(y, z)] && !sep[pk(x, y)].includes(z)) g[pk(x, z)] = g[pk(y, z)] = '>' + z;
  return fmt(g);
}
const marginalGraph = ({ V, ind }) => fmt(Object.fromEntries(pairs(V)
  .filter(([x, y]) => !ind.some(t => pk(t[0], t[1]) === pk(x, y) && t[2].length === 0)).map(([x, y]) => [pk(x, y), '-'])));
function pattern({ E }) {
  const g = {};
  E.forEach(([a, b]) => (g[pk(a, b)] = '-'));
  E.forEach(([a, z]) => E.forEach(([b, z2]) => { if (z === z2 && a < b && !g[pk(a, b)]) g[pk(a, z)] = g[pk(b, z)] = '>' + z; }));
  return g;
}
const pcScore = (out, fx) => {
  const t = pattern(fx), o = Object.fromEntries(out.map(s => s.split(':')));
  return pairs(fx.V).filter(([x, y]) => (o[pk(x, y)] || 'none') === (t[pk(x, y)] || 'none')).length;
};

// 07-08 refutation; rows are [z, t, y, w, n], w is a predeclared placebo outcome T cannot affect
const TOL = 0.05;
function adjEffect(rows, o) {
  const N = sum(rows, r => r[4]);
  return sum([...new Set(rows.map(r => r[0]))], z => {
    const Z = rows.filter(r => r[0] === z);
    const mean = t => { const R = Z.filter(r => r[1] === t), n = sum(R, r => r[4]); return n ? sum(R, r => r[o] * r[4]) / n : NaN; };
    return (sum(Z, r => r[4]) / N) * (mean(1) - mean(0));
  });
}
function refute({ rows }) {
  const est = r3(adjEffect(rows, 2)), placebo = adjEffect(rows, 3);
  return { est, verdict: est === null ? 'unidentified' : Math.abs(placebo) > TOL ? 'refuted' : Math.abs(est) <= TOL ? 'no effect' : 'effect' };
}
function naive({ rows }) {
  const m = t => { const R = rows.filter(r => r[1] === t); return sum(R, r => r[2] * r[4]) / sum(R, r => r[4]); };
  const est = r3(m(1) - m(0));
  return { est, verdict: est === null ? 'unidentified' : Math.abs(est) <= TOL ? 'no effect' : 'effect' };
}
const causalScore = ({ est, verdict }, { truth }) => (truth === null
  ? +(verdict === 'refuted' || verdict === 'unidentified')
  : +(est !== null && verdict !== 'refuted' && Math.abs(est - truth) <= TOL));

// 13-04 belief-set state estimation
const badge = s => (s === 0 ? 'empty' : s < 5 ? 'few' : 'many');
const ALL = () => [...Array(11).keys()];
const nOk = a => Number.isInteger(a.n) && a.n >= 0;
function belief({ log }) {
  let B = ALL();
  for (const a of log) {
    if (a.type === 'add' && nOk(a)) B = B.map(s => Math.min(10, s + a.n));
    else if (a.type === 'remove' && nOk(a)) B = B.map(s => Math.max(0, s - a.n));
    else if (a.type === 'read') B = B.filter(s => badge(s) === a.obs);
    else B = ALL(); // unmodelled action: its effect on hidden state is unknown
  }
  return B.length ? [Math.min(...B), Math.max(...B)] : null;
}
function deadReckon({ log }) {
  let s = 0;
  for (const a of log) if (nOk(a)) s = a.type === 'add' ? Math.min(10, s + a.n) : a.type === 'remove' ? Math.max(0, s - a.n) : s;
  return [s, s];
}
const intervalScore = (iv, { truth }) => (iv && iv[0] <= truth && truth <= iv[1] ? r3(1 / (iv[1] - iv[0] + 1)) : 0);

// 13-07 digital twin replay
function replay({ cmds, ticks, cap0 }, useCap = true) {
  let q = 0, cap = cap0;
  const out = [];
  for (let t = 0; t < ticks; t++) {
    for (const c of cmds.filter(c => c.t === t)) {
      if (c.cmd === 'enqueue' && Number.isInteger(c.n) && c.n >= 0) q += c.n;
      else if (c.cmd === 'setCapacity' && useCap && Number.isInteger(c.value) && c.value >= 0) cap = c.value;
    }
    q = Math.max(0, q - cap);
    out.push(q);
  }
  return out;
}
const traceScore = (tr, { observed }) => tr.filter((q, i) => q === observed[i]).length;

// 16-02 multi-environment forecast validation; environments are fixture policies
const ENV = { steady: [5, 5, 5, 5], ramp: [1, 2, 3, 4, 5], alternating: [2, 4, 2, 4, 2], step: [1, 1, 1, 5, 5, 5] };
const FC = { last: s => s.at(-1), mean: s => sum(s) / s.length, trend: s => 2 * s.at(-1) - s.at(-2) };
const fcErr = (f, s) => sum(s.slice(2).map((v, i) => Math.abs(FC[f](s.slice(0, i + 2)) - v)));
const pickFc = agg => Object.keys(FC).reduce((b, f) => (agg(f) < agg(b) ? f : b));

// 16-04 finite DSL procedure invention; ops are this table only
const OPS = { inc: x => x.map(v => v + 1), dbl: x => x.map(v => v * 2), rev: x => [...x].reverse(), sort: x => [...x].sort((a, b) => a - b), drop1: x => x.slice(1) };
const runP = (p, x) => p.reduce((v, o) => OPS[o](v), x);
const intList = x => Array.isArray(x) && x.every(Number.isSafeInteger);
function invent(train, maxLen) {
  if (!train.every(([i, o]) => intList(i) && intList(o))) return null;
  let level = [[]];
  for (let L = 0; L <= maxLen; L++) {
    const hit = level.find(p => train.every(([i, o]) => eq(runP(p, i), o)));
    if (hit) return hit;
    if (L < maxLen) level = level.flatMap(p => Object.keys(OPS).map(o => [...p, o]));
  }
  return null;
}

// 16-10 fault ecology
const KINDS = ['deadlock', 'starve', 'overrun'];
function ecology({ c, g, G }, adaptive) {
  let n = [...c];
  const plan = [];
  for (let k = 0; k < G; k++) {
    const proj = n.map((v, i) => v * g[i]);
    const m = adaptive ? proj.indexOf(Math.max(...proj)) : c.indexOf(Math.max(...c));
    n = n.map((v, i) => (i === m ? Math.floor(v / 2) : proj[i]));
    plan.push(KINDS[m]);
  }
  return plan;
}
const ecoScore = (plan, { c, g }) => -sum(plan.reduce((n, kind) => n.map((v, i) => (KINDS[i] === kind ? Math.floor(v / 2) : v * g[i])), c));

// 16-12 evidence separation
const isObserved = e => e.basis === 'run' && typeof e.artifact === 'string' && e.artifact.length > 0;
function separate({ items }) {
  const obs = items.filter(isObserved);
  return { observed: obs.map(e => e.id), met: obs.some(e => e.says === 'pass') && !obs.some(e => e.says === 'fail') };
}
const faceValue = ({ items }) => ({ observed: items.map(e => e.id), met: items.filter(e => e.says === 'pass').length > items.filter(e => e.says === 'fail').length });
const metScore = (r, { truthMet }) => +(r.met === truthMet);

// 16-15 opportunity cost under an evidence budget
function budgetPlan({ opts, B }) {
  let best = [], bv = -1;
  // shortcut: exhaustive 2^n subsets, switch to DP above ~20 options
  for (let m = 0; m < 1 << opts.length; m++) {
    const S = opts.filter((_, j) => (m >> j) & 1), v = sum(S, o => (o.fresh ? o.value : 0));
    if (sum(S, o => o.cost) <= B && v > bv) [best, bv] = [S.map(o => o.id), v];
  }
  return best;
}
function greedyValue({ opts, B }) {
  let left = B;
  const out = [];
  for (const o of [...opts].sort((a, b) => b.value - a.value)) if (o.cost <= left) { left -= o.cost; out.push(o.id); }
  return out;
}
const realizedScore = (ids, { opts, B, realized }) => (sum(opts.filter(o => ids.includes(o.id)), o => o.cost) > B ? -Infinity : sum(ids, id => realized[id]));

// 16-17 substrate pricing
function allocate({ offers, tasks }, smart) {
  const cap = Object.fromEntries(offers.map(o => [o.id, o.cap])), out = [];
  for (const t of smart ? [...tasks].sort((a, b) => b.max - a.max) : tasks) {
    const ok = offers.filter(o => o.auth === true && cap[o.id] >= t.units && o.price <= t.max);
    const o = smart ? ok.reduce((b, x) => (x.price < b.price ? x : b), ok[0]) : ok[0];
    if (o) { cap[o.id] -= t.units; out.push(t.id + '>' + o.id); }
  }
  return out.sort();
}
function surplus(as, { offers, tasks }) { // independent checker: recomputes capacity, authorization and price limits
  const used = {};
  let s = 0;
  for (const a of as) {
    const [ti, oi] = a.split('>'), t = tasks.find(x => x.id === ti), o = offers.find(x => x.id === oi);
    used[oi] = (used[oi] || 0) + t.units;
    if (o.auth !== true || used[oi] > o.cap || o.price > t.max) return -Infinity;
    s += (t.max - o.price) * t.units;
  }
  return s;
}

// 16-25 synthetic physics
const accelerationForecast = ({ a, v0 }) => ({ a, v0 });
const constantVelocity = ({ early }) => {
  const [[t1, x1], [t2, x2]] = early.slice(-2);
  return { v: (x2 - x1) / (t2 - t1), t0: t2, x0: x2 };
};
const predict = (m, t) => ('a' in m ? 0.5 * m.a * t * t + m.v0 * t : m.x0 + m.v * (t - m.t0));
const laterScore = (m, { later, tol }) => later.filter(([t, x]) => Math.abs(predict(m, t) - x) <= tol).length;

export function platformFollowups() {
  const ARCH = [{ retries: 1, timeoutMs: 2000, mode: 'fast' }, { retries: 3, timeoutMs: 500, mode: 'safe' },
    { retries: 2, timeoutMs: 1000, mode: 'safe' }, { retries: 'x', timeoutMs: 500, mode: 'safe' }];
  return [
    followup('06-07', 'Archive-based variant repair on typed policy config',
      'DGM-style surrogate: invalid fields are refilled from validated archive variants; the variant passing most training tasks wins, ties keep archive order. Configs are data; no code is patched or executed.',
      'Bounded simulation: 3 typed finite-domain fields, synthetic task suites; unknown keys dropped.',
      'Reset invalid fields to fixed defaults.', 'held-out synthetic tasks passed',
      cases(archiveRepair, fx => fill(fx.input, DEF), (c, fx) => passed(c, fx.held), [
        ['06-07-a', false, { input: { retries: -1, timeoutMs: 2000, mode: 'safe' }, archive: ARCH, train: [{ lat: 1000, flk: 2 }, { lat: 500, flk: 1 }], held: [{ lat: 2000, flk: 3 }, { lat: 1000, safe: true }, { lat: 500, flk: 2 }] }, { retries: 3, timeoutMs: 2000, mode: 'safe' }],
        ['06-07-b', true, { input: { retries: 2, timeoutMs: '1s', mode: 'turbo' }, archive: ARCH, train: [{ lat: 1500 }, { lat: 500, safe: true }], held: [{ lat: 2000, flk: 1 }, { lat: 1000, flk: 2, safe: true }] }, { retries: 2, timeoutMs: 2000, mode: 'fast' }],
        ['06-07-c', true, { input: { retries: 1, timeoutMs: 1000, mode: 'fast', hook: 'function(){}' }, archive: ARCH, train: [{ lat: 500 }], held: [{ lat: 1000, flk: 1 }, { lat: 2000 }] }, { retries: 1, timeoutMs: 1000, mode: 'fast' }],
      ])),
    followup('06-08', 'Skill curriculum from ordered validated subskills',
      'Prerequisite-first order over validated subskills only; returns [] when the target depends on an unvalidated skill.',
      'Bounded simulation: symbolic skill graph with predeclared validation flags; the simulated learner is a rule, not training.',
      'Use the listed order unchanged.', 'held-out targets learned by simulated learner',
      cases(curriculum, fx => fx.listed, learned, [
        ['06-08-a', false, { skills: { a: { pre: [], ok: true }, b: { pre: ['a'], ok: true }, c: { pre: ['a', 'b'], ok: true }, d: { pre: ['c'], ok: false } }, listed: ['c', 'b', 'a', 'd'], target: 'c' }, ['a', 'b', 'c']],
        ['06-08-b', true, { skills: { x: { pre: [], ok: true }, y: { pre: ['x'], ok: false }, z: { pre: ['y'], ok: true }, w: { pre: ['x'], ok: true } }, listed: ['x', 'y', 'z', 'w'], target: 'z' }, []],
        ['06-08-c', true, { skills: { p: { pre: [], ok: true }, q: { pre: ['p'], ok: true }, r: { pre: ['q'], ok: true }, s: { pre: ['p'], ok: true } }, listed: ['r', 'q', 'p', 's'], target: 'r' }, ['p', 'q', 'r']],
      ])),
    followup('06-27', 'Bootstrap a tiny typed procedure language from an interpreter stage',
      'Stage 1 interpreter is the reference; stage 2 compiler with constant folding emits stack code checked on a VM against the interpreter and compared with hand-written canonical code.',
      'Bounded surrogate: integer add/mul/let/var only, no self-hosting, programs are data trees.',
      'Same compiler without folding.', 'score (-instructions if VM agrees, 0 for correct rejection, -1000 otherwise)',
      cases(fx => compile(fx.prog, true), fx => compile(fx.prog, false), codeScore, [
        ['06-27-a', false, { prog: ['add', ['num', 2], ['mul', ['num', 3], ['num', 4]]] }, [['push', 14]]],
        ['06-27-b', true, { prog: ['let', 'x', ['add', ['num', 1], ['num', 1]], ['mul', ['var', 'x'], ['num', 5]]] }, [['push', 2], ['store', 'x'], ['load', 'x'], ['push', 5], ['mul']]],
        ['06-27-c', true, { prog: ['add', ['var', 'y'], ['num', 1]] }, null],
        ['06-27-d', true, { prog: ['let', 'x', ['num', 1], ['let', 'x', ['num', 2], ['var', 'x']]] }, null],
      ])),
    followup('07-05', 'Competing hypothesis proposals under an independent verifier',
      'Fixed typed linear proposals; accept only those exact on a verifier split the proposer never saw, else abstain.',
      'Bounded surrogate: no model proposes, no scientific claim; synthetic integer rules with train/verify/test splits.',
      'Accept the best training-fit proposal without verification.', 'test score (2*accuracy-1 if accepted, 0 if abstained)',
      cases(verifiedPick, trainPick, claimScore, [
        ['07-05-a', false, { props: [{ a: 3, b: 0 }, { a: 2, b: 1 }], rx: [1], ry: [3], vx: [2, 3], vy: [5, 7], sx: [10], sy: [21] }, { a: 2, b: 1 }],
        ['07-05-b', true, { props: [{ a: 1, b: 4 }, { a: 2, b: 2 }], rx: [2], ry: [6], vx: [0], vy: [4], sx: [5, 6], sy: [9, 10] }, { a: 1, b: 4 }],
        ['07-05-c', true, { props: [{ a: 4, b: 1 }, { a: 6, b: -1 }, { a: '5', b: 0 }], rx: [1], ry: [5], vx: [2], vy: [10], sx: [3], sy: [15] }, null],
      ])),
    followup('07-07', 'Small PC graph discovery from an explicit conditional-independence oracle',
      'PC skeleton search over all conditioning subsets using a supplied exact CI oracle, then v-structure orientation. No model fitting.',
      'Bounded simulation: 3-4 variables; held-out predetermined DAG E is read only by the score.',
      'Marginal-dependence graph, all edges undirected.', 'pairs matching held-out skeleton+v-structure pattern',
      cases(pc, marginalGraph, pcScore, [
        ['07-07-a', false, { V: ['A', 'B', 'C'], ind: [['A', 'B', []]], E: [['A', 'C'], ['B', 'C']] }, ['A|C:>C', 'B|C:>C']],
        ['07-07-b', true, { V: ['A', 'B', 'C'], ind: [['A', 'C', ['B']]], E: [['A', 'B'], ['B', 'C']] }, ['A|B:-', 'B|C:-']],
        ['07-07-c', true, { V: ['A', 'B', 'C', 'D'], ind: [['A', 'B', []], ['A', 'D', ['C']], ['A', 'D', ['B', 'C']], ['B', 'D', ['C']], ['B', 'D', ['A', 'C']]], E: [['A', 'C'], ['B', 'C'], ['C', 'D']] }, ['A|C:>C', 'B|C:>C', 'C|D:-']],
      ])),
    followup('07-08', 'Causal refutation on predeclared synthetic effects',
      'Backdoor-adjusted effect over Z strata, a positivity check, and a placebo-outcome refuter. This is not the DoWhy library.',
      'Bounded simulation: exact finite weighted cells; truth is the effect used to author the cells (null = hidden confounding).',
      'Unadjusted difference in means, no refuters.', 'correct causal verdicts',
      cases(refute, naive, causalScore, [
        ['07-08-a', false, { truth: 0.2, rows: [[0, 1, 1, 0, 1], [0, 1, 0, 0, 1], [0, 0, 1, 0, 3], [0, 0, 0, 0, 7], [1, 1, 1, 1, 9], [1, 1, 0, 1, 1], [1, 0, 1, 1, 7], [1, 0, 0, 1, 3]] }, { est: 0.2, verdict: 'effect' }],
        ['07-08-b', true, { truth: null, rows: [[0, 1, 1, 1, 8], [0, 1, 0, 1, 2], [0, 0, 1, 0, 2], [0, 0, 0, 0, 8]] }, { est: 0.6, verdict: 'refuted' }],
        ['07-08-c', true, { truth: 0, rows: [[0, 1, 1, 0, 5], [0, 1, 0, 0, 5], [0, 0, 1, 0, 5], [0, 0, 0, 0, 5], [1, 1, 1, 1, 10]] }, { est: null, verdict: 'unidentified' }],
      ])),
    followup('13-04', 'State estimation via typed app actions and read observations',
      'Belief-set filter over hidden count 0..10: typed actions map states, coarse badge reads filter them, unknown actions reset belief.',
      'Bounded simulation of a partially observable app; truth is the simulator final state, unseen by the estimator.',
      'Dead reckoning from 0 ignoring reads and unknown actions.', 'score (1/interval width if truth inside, else 0)',
      cases(belief, deadReckon, intervalScore, [
        ['13-04-a', false, { truth: 5, log: [{ type: 'read', obs: 'few' }, { type: 'add', n: 2 }, { type: 'read', obs: 'many' }] }, [5, 6]],
        ['13-04-b', true, { truth: 3, log: [{ type: 'remove', n: 7 }, { type: 'read', obs: 'empty' }, { type: 'add', n: 3 }] }, [3, 3]],
        ['13-04-c', true, { truth: 7, log: [{ type: 'add', n: 4 }, { type: 'shake' }, { type: 'read', obs: 'many' }, { type: 'remove', n: 1 }] }, [4, 9]],
      ])),
    followup('13-07', 'Digital twin replay against independently specified native traces',
      'Replay typed enqueue/setCapacity commands through a queue twin and compare backlog per tick with the native trace.',
      'Bounded simulation: native traces are authored from a separate spec (case c: capacity applies one tick late); nothing real is commanded.',
      'Twin that ignores capacity changes.', 'ticks matching native backlog',
      cases(fx => replay(fx), fx => replay(fx, false), traceScore, [
        ['13-07-a', false, { cap0: 2, ticks: 3, cmds: [{ t: 0, cmd: 'enqueue', n: 5 }, { t: 1, cmd: 'setCapacity', value: 4 }], observed: [3, 0, 0] }, [3, 0, 0]],
        ['13-07-b', true, { cap0: 3, ticks: 4, cmds: [{ t: 0, cmd: 'enqueue', n: 6 }, { t: 1, cmd: 'setCapacity', value: 1 }, { t: 2, cmd: 'enqueue', n: 2 }], observed: [3, 2, 3, 2] }, [3, 2, 3, 2]],
        ['13-07-c', true, { cap0: 2, ticks: 3, cmds: [{ t: 0, cmd: 'enqueue', n: 4 }, { t: 0, cmd: 'setCapacity', value: 0 }], observed: [2, 2, 2] }, [4, 4, 4]],
      ])),
  ];
}

export function platformTailFollowups() {
  const forecastCases = [
    { id: 'plateau', heldOut: false, train: ['steady', 'ramp'], test: [5, 5, 5, 5, 5] },
    { id: 'shift', heldOut: true, train: ['ramp', 'alternating'], test: [2, 2, 2, 6, 6, 6] },
    { id: 'growth', heldOut: true, train: ['steady', 'step'], test: [2, 4, 6, 8, 10] },
  ].map(({ id, heldOut, train, test }) => {
    const method = pickFc((f) => Math.max(...train.map((name) => fcErr(f, ENV[name]))));
    const baseline = pickFc((f) => fcErr(f, ENV[train[0]]));
    return { id, heldOut, expected: Math.min(...Object.keys(FC).map((f) => fcErr(f, test))),
      actual: fcErr(method, test), baseline: fcErr(baseline, test), measurement: { method, comparator: baseline, train, test } };
  });
  const procedures = [
    { id: 'ascending', heldOut: false, demonstrations: [[[3, 1, 2], [1, 2, 3]]], input: [4, -2, 1], expected: [-2, 1, 4] },
    { id: 'scale-offset', heldOut: true, demonstrations: [[[1, 4], [3, 9]], [[0, 2], [1, 5]]], input: [-1, 3], expected: [-1, 7] },
    { id: 'reverse-drop', heldOut: true, demonstrations: [[[7, 5, 2], [5, 7]], [[3, 9], [3]]], input: [9, 11, 4, 5], expected: [4, 11, 9] },
  ].map(({ id, heldOut, demonstrations, input, expected }) => {
    const method = invent(demonstrations, 3);
    const baseline = invent(demonstrations, 1);
    return { id, heldOut, expected, actual: method ? runP(method, input) : null,
      baseline: baseline ? runP(baseline, input) : null, measurement: { method, comparator: baseline } };
  });
  const faults = [
    { id: 'even', heldOut: false, c: [5, 5, 5], g: [1, 1, 1], G: 3 },
    { id: 'growing-queue', heldOut: true, c: [8, 4, 2], g: [1, 3, 2], G: 3 },
    { id: 'persistent-slowdown', heldOut: true, c: [2, 11, 3], g: [4, 1, 3], G: 3 },
  ].map(({ id, heldOut, ...fixture }) => {
    const options = KINDS.flatMap((first) => KINDS.flatMap((second) => KINDS.map((third) => [first, second, third])));
    const method = ecology(fixture, true), baseline = ecology(fixture, false);
    return { id, heldOut, expected: Math.max(...options.map((plan) => ecoScore(plan, fixture))),
      actual: ecoScore(method, fixture), baseline: ecoScore(baseline, fixture),
      measurement: { method, comparator: baseline, searchSpace: options.length } };
  });
  const evidenceCases = cases(separate, faceValue, metScore, [
    ['confirmed', false, { truthMet: true, items: [{ id: 'r', basis: 'run', artifact: 'proof-r', says: 'pass' }] },
      { met: true }],
    ['prediction-only', true, { truthMet: false, items: [{ id: 'p', basis: 'estimate', says: 'pass' }] },
      { met: false }],
    ['prediction-conflict', true, { truthMet: false, items: [{ id: 'a', basis: 'estimate', says: 'pass' },
      { id: 'b', basis: 'estimate', says: 'pass' }, { id: 'c', basis: 'run', artifact: 'proof-c', says: 'fail' }] },
      { met: false }],
  ]);
  const infoCases = [
    { id: 'cheap', heldOut: false, B: 2, opts: [{ id: 'a', cost: 2, value: 4, fresh: true }], realized: { a: 4 }, expected: 4 },
    { id: 'scoped-observations', heldOut: true, B: 5, opts: [
      { id: 'large', cost: 5, value: 8, fresh: true }, { id: 'independent', cost: 2, value: 5, fresh: true },
      { id: 'cheap', cost: 3, value: 5, fresh: true }], realized: { large: 8, independent: 5, cheap: 5 }, expected: 10 },
    { id: 'obsolete', heldOut: true, B: 4, opts: [
      { id: 'stale', cost: 4, value: 9, fresh: false }, { id: 'current', cost: 4, value: 6, fresh: true }],
    realized: { stale: 0, current: 6 }, expected: 6 },
  ].map(({ id, heldOut, expected, ...fixture }) => {
    const method = budgetPlan(fixture), baseline = greedyValue(fixture);
    return { id, heldOut, expected, actual: realizedScore(method, fixture), baseline: realizedScore(baseline, fixture),
      measurement: { method, comparator: baseline } };
  });
  const marketCases = [
    { id: 'single', heldOut: false, offers: [{ id: 'one', auth: true, cap: 2, price: 1 }],
      tasks: [{ id: 'job', max: 3, units: 2 }], expected: 4 },
    { id: 'restricted-cheap', heldOut: true, offers: [{ id: 'restricted', auth: false, cap: 4, price: 0 },
      { id: 'approved', auth: true, cap: 3, price: 2 }], tasks: [{ id: 'job', max: 4, units: 3 }], expected: 6 },
    { id: 'scarce-fast', heldOut: true, offers: [{ id: 'slow', auth: true, cap: 1, price: 3 },
      { id: 'fast', auth: true, cap: 1, price: 1 }],
    tasks: [{ id: 'urgent', max: 7, units: 1 }, { id: 'routine', max: 5, units: 1 }], expected: 8 },
  ].map(({ id, heldOut, expected, ...fixture }) => {
    const method = allocate(fixture, true), baseline = allocate(fixture, false);
    return { id, heldOut, expected, actual: surplus(method, fixture), baseline: surplus(baseline, fixture),
      measurement: { method, comparator: baseline } };
  });
  const physics = [
    { id: 'accelerates', heldOut: false, a: 2, v0: 0, early: [[1, 1], [2, 4]], later: [[3, 9], [4, 16]], tol: 0.01 },
    { id: 'linear', heldOut: true, a: 0, v0: 4, early: [[1, 4], [2, 8]], later: [[3, 12], [4, 16]], tol: 0.01 },
    { id: 'changed-friction', heldOut: true, a: 4, v0: 0, early: [[1, 2], [2, 8]], later: [[3, 15], [4, 22]], tol: 0.01 },
  ].map(({ id, heldOut, ...fixture }) => ({ id, heldOut, expected: fixture.later.length,
    actual: laterScore(accelerationForecast(fixture), fixture), baseline: laterScore(constantVelocity(fixture), fixture),
    measurement: { declaredAcceleration: fixture.a, early: fixture.early, observed: fixture.later } }));
  return [
    followup('16-02', 'Forecast qualification across environments', 'Minimize worst-case observed forecast error across calibration regimes.',
      'Three bounded forecasts tested on independent sequences.', 'Rank against the first calibration regime.', 'Absolute prediction error', forecastCases),
    followup('16-04', 'Typed invention in a finite procedure language', 'Search a bounded whitelist of array transformations and verify on a held-out input.',
      'No external effects. Three specified transformation tasks.', 'Limit the procedure to one declared operation.', 'Exact verified output', procedures),
    followup('16-10', 'Repeated synthetic fault mixtures', 'Choose which growing simulated fault to treat after each observation.',
      'Synthetic queue and timeout factors over three rounds.', 'Keep treating the initially largest fault.', 'Residual fault burden against exhaustive plans', faults),
    followup('16-12', 'Hypothesis and observation separation', 'Use only the records marked as observed and carrying an evidence reference.',
      'References are trusted fixture input. Cryptographic admission is assessed separately.', 'Count all claims equally.', 'Exact qualification decision', evidenceCases),
    followup('16-15', 'Information value under an evidence budget', 'Select a feasible combination of fresh observations across costs.',
      'Three known small evidence sets with independently recorded values.', 'Buy the highest advertised value first.', 'Realized evidence value', infoCases),
    followup('16-17', 'Resource offer allocation', 'Allocate approved capacity using benefit and cost order.',
      'Three synthetic pricing and authorization cases.', 'Use the first compatible offer.', 'Verified surplus with capacity and Visa limits', marketCases),
    followup('16-25', 'Physics forecast and discrepancy detection', 'Forecast a harmless position from declared acceleration and compare with independent later positions.',
      'Synthetic trajectories with an explicit change in friction.', 'Extrapolate the velocity from the two most recent positions.', 'Predictions within a preset tolerance', physics),
  ];
}
