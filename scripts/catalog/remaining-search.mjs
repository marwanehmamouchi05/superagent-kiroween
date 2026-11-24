// scripts/catalog/remaining-search.mjs
// Bounded, deterministic search follow-ups on invented fixtures. No I/O, no dependencies.
// Correct = equals a brute-force oracle (or a predeclared label). Labels never feed candidates.

const rng = (s) => () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const ri = (r, n) => Math.floor(r() * n);
const r6 = (v) => Math.round(v * 1e6) / 1e6;
const popc = (a) => { let c = 0; for (; a; a &= a - 1) c++; return c; };

// ---------- scheduling/placement fixture: n tasks, m machines, permission bitmasks ----------
function inst(seed, n = 6, m = 3) {
  const r = rng(seed), dur = [], allow = [];
  for (let i = 0; i < n; i++) {
    dur.push(1 + ri(r, 9));
    let a = 0; for (let k = 0; k < m; k++) if (r() < 0.6) a |= 1 << k;
    allow.push(a || 1 << ri(r, m));
  }
  return { seed, n, m, dur, allow };
}
const FLAT = { seed: 900, n: 6, m: 3, dur: [2, 2, 2, 2, 2, 2], allow: [7, 7, 7, 7, 7, 7] }; // contrast: easy, many optima
const TRAIN = inst(1), HELD = [inst(101), inst(102), inst(103)], TR3 = [inst(1), inst(2), inst(3)];
const SCHED = [[TRAIN, false], ...HELD.map((I) => [I, true]), [FLAT, false]];

function cost(I, x, down = 0) {
  const load = Array(I.m).fill(0); let v = 0;
  for (let i = 0; i < I.n; i++) { load[x[i]] += I.dur[i]; if (!(I.allow[i] >> x[i] & 1) || down >> x[i] & 1) v++; }
  return Math.max(...load) + 100 * v;
}
const loads = (I, x) => { const l = Array(I.m).fill(0); for (let i = 0; i < I.n; i++) l[x[i]] += I.dur[i]; return l; };
const lb = (I, down = 0) => Math.max(...I.dur, Math.ceil(I.dur.reduce((a, b) => a + b, 0) / (I.m - popc(down))));
const sig = (I) => I.dur.join(',') + '|' + I.allow.join(',') + '|' + I.m;
function each(I, f) {
  const x = Array(I.n).fill(0);
  for (let c = 0; c < I.m ** I.n; c++) { let t = c; for (let i = 0; i < I.n; i++) { x[i] = t % I.m; t = (t - x[i]) / I.m; } f(x); }
}
const memo = new Map();
function oracle(I, down = 0) {
  const key = sig(I) + '#' + down;
  if (!memo.has(key)) { let b = Infinity; each(I, (x) => { b = Math.min(b, cost(I, x, down)); }); memo.set(key, b); }
  return memo.get(key);
}
// Greedy list scheduler: order by priority, place on least-loaded permitted live machine.
function construct(I, prio, down = 0) {
  const ord = [...Array(I.n).keys()].sort((a, b) => prio(b) - prio(a) || a - b), load = Array(I.m).fill(0), x = Array(I.n);
  for (const i of ord) {
    let k = -1;
    for (const strict of [true, false]) {
      for (let j = 0; j < I.m; j++) if (!(down >> j & 1) && (!strict || I.allow[i] >> j & 1) && (k < 0 || load[j] < load[k])) k = j;
      if (k >= 0) break;
    }
    if (k < 0) k = 0;
    x[i] = k; load[k] += I.dur[i];
  }
  return cost(I, x, down);
}
const SEEDS = [[1, 0, 0], [0, 1, 0], [0, 0, -1]]; // LPT, most-constrained-first, index order
const wPrio = (I, w) => (i) => w[0] * I.dur[i] - w[1] * popc(I.allow[i]) + w[2] * i;

function schedP(I, down = 0) {
  return {
    f: (x) => cost(I, x, down),
    rand: (r) => Array.from({ length: I.n }, () => ri(r, I.m)),
    mut: (x, r) => { const y = x.slice(), i = ri(r, I.n); y[i] = (y[i] + 1 + ri(r, I.m - 1)) % I.m; return y; },
    nbrs: (x) => { const o = []; for (let i = 0; i < I.n; i++) for (let k = 0; k < I.m; k++) if (k !== x[i]) { const y = x.slice(); y[i] = k; o.push(y); } return o; },
  };
}

// ---------- integer allocation fixture: x_i in [0,hi_i], sum x = B, maximize sum a_i sqrt(x_i) - c x0 x1 ----------
function alloc(seed, flat = false) {
  const r = rng(seed), n = 4, hi = [], a = [];
  for (let i = 0; i < n; i++) { hi.push(3 + ri(r, 3)); a.push(flat ? 2 : 1 + ri(r, 5)); }
  return { seed, n, hi, a, B: Math.floor(hi.reduce((s, v) => s + v, 0) * 0.6), c: flat ? 0 : 0.2 + 0.1 * ri(r, 3) };
}
const util = (Q, x) => { let u = -Q.c * x[0] * x[1]; for (let i = 0; i < Q.n; i++) u += Q.a[i] * Math.sqrt(x[i]); return r6(u); };
// Deterministic, objective-blind repair: clamp, round, then shave max / fill min until sum = B.
function repair(Q, v) {
  const x = v.map((t, i) => Math.min(Q.hi[i], Math.max(0, Math.round(t)))); let s = x.reduce((p, q) => p + q, 0);
  while (s > Q.B) { let j = 0; for (let i = 1; i < Q.n; i++) if (x[i] > x[j]) j = i; x[j]--; s--; }
  while (s < Q.B) { let j = -1; for (let i = 0; i < Q.n; i++) if (x[i] < Q.hi[i] && (j < 0 || x[i] < x[j])) j = i; x[j]++; s++; }
  return x;
}
function allocOracle(Q) {
  let best = -Infinity;
  const rec = (i, x, s) => { if (i === Q.n) { if (s === Q.B) best = Math.max(best, util(Q, x)); return; } for (let k = 0; k <= Q.hi[i] && s + k <= Q.B; k++) { x[i] = k; rec(i + 1, x, s + k); } };
  rec(0, [], 0); return best;
}
function allocP(Q) {
  const ok = (y) => y.every((v, i) => v >= 0 && v <= Q.hi[i]);
  return {
    f: (x) => -util(Q, x),
    rand: (r) => repair(Q, Q.hi.map((h) => r() * h)),
    mut: (x, r) => { const i = ri(r, Q.n), j = (i + 1 + ri(r, Q.n - 1)) % Q.n, y = x.slice(); y[i]--; y[j]++; return ok(y) ? y : x.slice(); },
    nbrs: (x) => { const o = []; for (let i = 0; i < Q.n; i++) for (let j = 0; j < Q.n; j++) if (i !== j) { const y = x.slice(); y[i]--; y[j]++; if (ok(y)) o.push(y); } return o; },
  };
}
const ALLOC = [[alloc(1), false], [alloc(101), true], [alloc(102), true], [alloc(103), true], [alloc(900, true), false]];

// ---------- budgeted evaluator and search methods (minimize P.f) ----------
function counter(P, B) {
  const e = { n: 0, best: Infinity, x: null, f(x) { if (e.n >= B) return Infinity; e.n++; const c = P.f(x); if (c < e.best) { e.best = c; e.x = x.slice(); } return c; } };
  return e;
}
function randomSearch(P, B, seed) { const r = rng(seed), e = counter(P, B); while (e.n < B) e.f(P.rand(r)); return e; }
function mutSearch(P, B, seed) {
  const r = rng(seed), e = counter(P, B), E = [];
  for (let k = 0; k < 4; k++) { const x = P.rand(r); E.push([e.f(x), x]); }
  while (e.n < B) { const y = P.mut(E[ri(r, E.length)][1], r); E.push([e.f(y), y]); E.sort((a, b) => a[0] - b[0]); E.length = 4; }
  return e;
}
function hill(P, B, seed, start) {
  const r = rng(seed), e = counter(P, B); let x = start ? start.slice() : P.rand(r), c = e.f(x);
  while (e.n < B) {
    let bx = null, bc = c;
    for (const y of P.nbrs(x)) { if (e.n >= B) break; const cy = e.f(y); if (cy < bc) { bc = cy; bx = y; } }
    if (bx) { x = bx; c = bc; } else { x = P.rand(r); c = e.f(x); }
  }
  return e;
}
// UCT over single-edit actions from a fixed start; reward = lowerBound/cost in (0,1].
function mcts(P, B, seed, start, low, D = 6) {
  const r = rng(seed), e = counter(P, B), node = (x, d) => ({ x, d, N: 0, W: 0, ch: null }), root = node(start, 0);
  e.f(start);
  const uct = (p, c) => c.W / c.N + 1.4 * Math.sqrt(Math.log(p.N) / c.N);
  while (e.n < B) {
    let nd = root; const path = [root];
    while (nd.d < D && nd.ch && nd.ch.every((c) => c.N > 0)) { const p = nd; nd = p.ch.reduce((b, c) => (uct(p, c) > uct(p, b) ? c : b)); path.push(nd); }
    if (nd.d < D) { if (!nd.ch) nd.ch = P.nbrs(nd.x).map((y) => node(y, nd.d + 1)); const un = nd.ch.filter((c) => c.N === 0); nd = un[ri(r, un.length)]; path.push(nd); }
    let y = nd.x; for (let d = nd.d; d < D; d++) { const a = P.nbrs(y); y = a[ri(r, a.length)]; }
    const c = Math.min(e.f(nd.x), e.f(y));
    for (const p of path) { p.N++; p.W += c === Infinity ? 0 : low / c; }
  }
  return e;
}
function ga(P, B, seed, local) {
  const r = rng(seed), e = counter(P, B);
  const pop = Array.from({ length: 6 }, () => { const x = P.rand(r); return [e.f(x), x]; });
  const pick = () => { const a = pop[ri(r, 6)], b = pop[ri(r, 6)]; return a[0] <= b[0] ? a[1] : b[1]; };
  while (e.n < B) {
    const p = pick(), q = pick(); let y = p.map((v, i) => (r() < 0.5 ? v : q[i])); if (r() < 0.3) y = P.mut(y, r);
    let c = e.f(y);
    if (local) for (const z of P.nbrs(y)) { if (e.n >= B) break; const cz = e.f(z); if (cz < c) { y = z; c = cz; } }
    pop.sort((a, b) => b[0] - a[0]); if (c < pop[0][0]) pop[0] = [c, y];
  }
  return e;
}
// Same archive/mutation loop; only parent selection differs (novelty vs objective).
function evoSel(P, B, seed, novelty, desc) {
  const r = rng(seed), e = counter(P, B), A = [];
  const add = (x) => A.push({ x, c: e.f(x), d: desc(x) });
  for (let k = 0; k < 4; k++) add(P.rand(r));
  const nov = (a) => A.map((b) => a.d.reduce((s, v, i) => s + Math.abs(v - b.d[i]), 0)).sort((p, q) => p - q).slice(1, 4).reduce((s, v) => s + v, 0);
  while (e.n < B) { const a = A[ri(r, A.length)], b = A[ri(r, A.length)]; add(P.mut((novelty ? nov(a) >= nov(b) : a.c <= b.c) ? a.x : b.x, r)); }
  return e;
}
function de(Q, B, seed) {
  const r = rng(seed), e = counter(allocP(Q), B), NP = 6;
  const X = Array.from({ length: NP }, () => Q.hi.map((h) => r() * h)), F = X.map((x) => e.f(repair(Q, x)));
  while (e.n < B) for (let i = 0; i < NP && e.n < B; i++) {
    let a, b, c; do a = ri(r, NP); while (a === i); do b = ri(r, NP); while (b === i || b === a); do c = ri(r, NP); while (c === i || c === a || c === b);
    const jr = ri(r, Q.n), u = X[i].map((v, d) => (d === jr || r() < 0.9 ? Math.min(Q.hi[d], Math.max(0, X[a][d] + 0.6 * (X[b][d] - X[c][d]))) : v));
    const fu = e.f(repair(Q, u)); if (fu <= F[i]) { X[i] = u; F[i] = fu; }
  }
  return e;
}
function abc(Q, B, seed) {
  const r = rng(seed), e = counter(allocP(Q), B), SN = 4, LIMIT = 4, ph = { employed: 0, onlooker: 0, scout: 0 };
  const fresh = () => Q.hi.map((h) => r() * h), X = Array.from({ length: SN }, fresh), F = X.map((x) => e.f(repair(Q, x))), T = Array(SN).fill(0);
  const tryI = (i, name) => {
    let k; do k = ri(r, SN); while (k === i);
    const d = ri(r, Q.n), v = X[i].slice(); v[d] = Math.min(Q.hi[d], Math.max(0, v[d] + (r() * 2 - 1) * (v[d] - X[k][d])));
    const f = e.f(repair(Q, v)); ph[name]++; if (f < F[i]) { X[i] = v; F[i] = f; T[i] = 0; } else T[i]++;
  };
  while (e.n < B) {
    for (let i = 0; i < SN && e.n < B; i++) tryI(i, 'employed');
    const mx = Math.max(...F), fit = F.map((f) => mx - f + 1e-6), S = fit.reduce((p, q) => p + q, 0);
    for (let o = 0; o < SN && e.n < B; o++) { let t = r() * S, i = 0; while (t > fit[i] && i < SN - 1) { t -= fit[i]; i++; } tryI(i, 'onlooker'); }
    for (let i = 0; i < SN && e.n < B; i++) if (T[i] > LIMIT) { X[i] = fresh(); F[i] = e.f(repair(Q, X[i])); T[i] = 0; ph.scout++; break; }
  }
  e.phases = ph; return e;
}

// ---------- case construction and decision ----------
function trial(run, base, exp, sign = 1) {
  const v = [], n = [];
  for (let s = 1; s <= 5; s++) { const e = run(base * 31 + s); v.push(r6(sign * e.best)); n.push(e.n); }
  return { med: v.slice().sort((a, b) => a - b)[2], hits: v.filter((c) => Math.abs(c - exp) < 1e-9).length, evals: Math.max(...n) };
}
function pairCase(id, heldOut, exp, runM, runB, base, sign, extra) {
  const m = trial(runM, base, exp, sign), b = trial(runB, base, exp, sign);
  return { id, heldOut, expected: exp, actual: m.med, baseline: b.med, measurement: { seeds: 5, methodHits: m.hits, baselineHits: b.hits, methodEvals: m.evals, baselineEvals: b.evals, ...extra } };
}
const schedCases = (M, Bl, B = 60) => SCHED.map(([I, h]) => { const P = schedP(I); return pairCase(`sched-${I.seed}`, h, oracle(I), (s) => M(P, B, s, I), (s) => Bl(P, B, s, I), I.seed, 1, { budget: B, contrast: I === FLAT }); });
const allocCases = (M, Bl, B = 48, ex = () => ({})) => ALLOC.map(([Q, h]) => pairCase(`alloc-${Q.seed}`, h, allocOracle(Q), (s) => M(Q, B, s), (s) => Bl(Q, B, s), Q.seed, -1, { budget: B, contrast: Q.seed === 900, ...ex(Q) }));
const progCases = (pm, pb, extra) => SCHED.map(([I, h]) => ({ id: `sched-${I.seed}`, heldOut: h, expected: oracle(I), actual: construct(I, pm(I)), baseline: construct(I, pb(I)), measurement: { contrast: I === FLAT, ...extra } }));
const eq = (v, c) => Math.abs(v - c.expected) < 1e-9, dist = (v, c) => Math.abs(v - c.expected);
function decide(cases, ok, gap) {
  const H = cases.filter((c) => c.heldOut), n = H.length;
  const mc = H.filter((c) => ok(c.actual, c)).length, bc = H.filter((c) => ok(c.baseline, c)).length;
  const mg = r6(H.reduce((s, c) => s + gap(c.actual, c), 0)), bg = r6(H.reduce((s, c) => s + gap(c.baseline, c), 0));
  const v = mc > bc || (mc === bc && mg < bg) ? 'adopt' : mc === bc && mg === bg ? 'no-benefit' : 'reject';
  const rec = { adopt: 'use only inside the stated bounded scope; re-verify before widening it', 'no-benefit': 'keep the cheaper baseline; no measured gain here', reject: 'do not use; the baseline was more often correct on held-out cases' }[v];
  return `${v}: held-out correct ${mc}/${n} vs baseline ${bc}/${n}; summed held-out gap ${mg} vs ${bg}; ${rec}.`;
}
const row = (id, title, method, scope, baseline, metric, cases, ok = eq, gap = dist) => ({ id, title, method, scope, baseline, metric, decision: decide(cases, ok, gap), cases });

// ---------- program-family search (06-06), GP trees (11-02) ----------
function progScorer(ver) {
  const cache = new Map(), st = { n: 0, hits: 0 };
  st.score = (w) => { const k = ver + ':' + w.map((v) => v.toFixed(6)).join(','); if (cache.has(k)) { st.hits++; return cache.get(k); } st.n++; const s = TR3.reduce((a, I) => a + construct(I, wPrio(I, w)), 0); cache.set(k, s); return s; };
  return st;
}
function islands(PB, seed) {
  const r = rng(seed), ver = 'sched-v1', sc = progScorer(ver), archive = [], trim = (P) => { P.sort((a, b) => a[0] - b[0]); P.length = Math.min(P.length, 4); };
  const isl = SEEDS.map((w) => [[sc.score(w), w]]);
  for (let g = 1; sc.n < PB && g < 1000; g++) {
    for (let i = 0; i < 3 && sc.n < PB; i++) { const P = isl[i], w = P[ri(r, P.length)][1].map((v) => v + r() - 0.5), s = sc.score(w); archive.push({ ver, island: i, gen: g, score: s }); P.push([s, w]); trim(P); }
    if (g % 3 === 0) { const best = isl.map((P) => P[0]); isl.forEach((P, i) => { P.push(best[(i + 2) % 3]); trim(P); }); }
  }
  return { w: isl.flat().sort((a, b) => a[0] - b[0])[0][1], n: sc.n, hits: sc.hits, archive: archive.length, ver };
}
function randomProg(PB, seed) {
  const r = rng(seed), sc = progScorer('sched-v1'); let best = null;
  const t = (w) => { const s = sc.score(w); if (!best || s < best[0]) best = [s, w]; };
  SEEDS.forEach(t); while (sc.n < PB) t([0, 0, 0].map(() => r() * 2 - 1));
  return { w: best[1], n: sc.n };
}
const FE = ['dur', 'flex', 'idx'], OPS = ['add', 'sub', 'mul', 'max'];
const rtree = (r, d) => (d <= 0 || r() < 0.3 ? (r() < 0.7 ? { t: 'f', k: FE[ri(r, 3)] } : { t: 'c', v: ri(r, 5) - 2 }) : { t: 'op', o: OPS[ri(r, 4)], a: rtree(r, d - 1), b: rtree(r, d - 1) });
function ev(n, f) { if (n.t === 'f') return f[n.k]; if (n.t === 'c') return n.v; const a = ev(n.a, f), b = ev(n.b, f); return n.o === 'add' ? a + b : n.o === 'sub' ? a - b : n.o === 'mul' ? a * b : Math.max(a, b); }
const typed = (n, d = 0) => d <= 4 && (n.t === 'f' ? FE.includes(n.k) : n.t === 'c' ? Number.isInteger(n.v) : n.t === 'op' && OPS.includes(n.o) && typed(n.a, d + 1) && typed(n.b, d + 1));
function subMut(n, r, d = 3) { if (d <= 1 || n.t !== 'op' || r() < 0.3) return rtree(r, Math.min(2, d)); const s = r() < 0.5 ? 'a' : 'b'; return { ...n, [s]: subMut(n[s], r, d - 1) }; }
const treePrio = (I, t) => (i) => ev(t, { dur: I.dur[i], flex: popc(I.allow[i]), idx: i });
function gp(TB, seed, evolve) {
  const r = rng(seed); let n = 0;
  const sc = (t) => { if (!typed(t)) throw new Error('untyped tree'); n++; return TR3.reduce((a, I) => a + construct(I, treePrio(I, t)), 0); };
  const pop = []; for (let k = 0; k < 8; k++) { const t = rtree(r, 3); pop.push([sc(t), t]); }
  while (n < TB) {
    let t; if (evolve) { const a = pop[ri(r, 8)], b = pop[ri(r, 8)]; t = subMut(a[0] <= b[0] ? a[1] : b[1], r); } else t = rtree(r, 3);
    const s = sc(t); pop.sort((x, y) => y[0] - x[0]); if (s < pop[0][0]) pop[0] = [s, t];
  }
  pop.sort((x, y) => x[0] - y[0]); return { t: pop[0][1], n };
}

// ---------- MAP-Elites (06-14 / 11-10) ----------
const cellOf = (I, x) => { let v = 0, u = 0; for (let i = 0; i < I.n; i++) if (!(I.allow[i] >> x[i] & 1)) v++; for (let k = 0; k < I.m; k++) if (x.includes(k)) u++; return u * 4 + Math.min(v, 3); };
function meRun(I, B, seed, elites) {
  const r = rng(seed), P = schedP(I), M = new Map(); let n = 0;
  const put = (x) => { n++; const c = P.f(x), k = cellOf(I, x), o = M.get(k); if (!o || c < o[0]) M.set(k, [c, x]); };
  for (let k = 0; k < 6; k++) put(P.rand(r));
  while (n < B) { if (elites) { const es = [...M.values()]; let y = P.mut(es[ri(r, es.length)][1], r); if (r() < 0.5) y = P.mut(y, r); put(y); } else put(P.rand(r)); }
  return M;
}
function meCases(B = 80) {
  return SCHED.map(([I, h]) => {
    const O = new Map(); each(I, (x) => { const k = cellOf(I, x), c = cost(I, x); if (!O.has(k) || c < O.get(k)) O.set(k, c); });
    const run = (el) => { const ms = [1, 2, 3, 4, 5].map((s) => meRun(I, B, I.seed * 31 + s, el)); return { opt: ms.map((M) => [...O].filter(([k, c]) => M.has(k) && M.get(k)[0] === c).length), filled: ms.map((M) => M.size) }; };
    const a = run(true), b = run(false), med = (v) => v.slice().sort((p, q) => p - q)[2];
    return { id: `cells-${I.seed}`, heldOut: h, expected: O.size, actual: med(a.opt), baseline: med(b.opt), measurement: { budget: B, seeds: 5, methodOptimalCells: a.opt, baselineOptimalCells: b.opt, methodFilled: a.filled, baselineFilled: b.filled, contrast: I === FLAT } };
  });
}

// ---------- coevolution (06-15) ----------
const outI = (I, o) => { const dur = I.dur.slice(); if (o.slow >= 0 && o.slow < I.n) dur[o.slow] *= 2; return { ...I, dur }; };
function policyEvo(TR, budget, seed, coevolve) {
  const r = rng(seed); let n = 0, swaps = 0;
  const ev1 = (w, I, o) => { n++; const J = outI(I, o); return construct(J, wPrio(J, w), o.down) / lb(J, o.down); };
  const O = [{ down: 0, slow: -1 }, { down: 1, slow: 0 }, { down: 2, slow: -1 }], W = SEEDS.map((w) => w.slice());
  const fit = (w) => Math.max(...TR.flatMap((I) => O.map((o) => ev1(w, I, o))));
  let F = W.map(fit);
  while (n < budget) {
    const w = W[ri(r, W.length)].map((v) => v + r() - 0.5), f = fit(w), j = F.indexOf(Math.max(...F));
    if (f < F[j]) { W[j] = w; F[j] = f; }
    if (coevolve) {
      const bw = W[F.indexOf(Math.min(...F))], i = ri(r, O.length), o = { down: r() < 0.3 ? 0 : 1 << ri(r, 3), slow: r() < 0.3 ? -1 : ri(r, TR[0].n) };
      const s = (t) => Math.max(...TR.map((I) => ev1(bw, I, t)));
      if (s(o) > s(O[i])) { O[i] = o; swaps++; F = W.map(fit); }
    }
  }
  return { w: W[F.indexOf(Math.min(...F))], n, swaps };
}

// ---------- curriculum (06-21) ----------
function curriculum(adaptive, seed) {
  const r = rng(seed), hist = [], lv = []; let w = [0, 0, 0], L = 3, evals = 0;
  for (let t = 0; t < 20; t++) {
    const d = adaptive ? L : 3 + (t % 5); lv.push(d);
    const I = inst(5000 + t * 10 + d, d), sc = (v) => { evals++; return construct(I, wPrio(I, v)) / lb(I); };
    let cur = sc(w);
    for (let k = 0; k < 3; k++) { const v = w.map((a) => a + r() - 0.5), s = sc(v); if (s < cur) { w = v; cur = s; } }
    hist.push(cur <= 1 + 1e-9); // reaching the lower bound proves optimality without the oracle
    const h2 = hist.slice(-2);
    if (adaptive && h2.length === 2) { if (h2.every(Boolean)) L = Math.min(7, L + 1); else if (!h2.some(Boolean)) L = Math.max(3, L - 1); }
  }
  return { w, evals, levels: lv.join('') };
}

// ---------- open-ended generator (07-18) ----------
function mkInst(r, n = 5) { const dur = [], allow = []; for (let i = 0; i < n; i++) { dur.push(1 + ri(r, 6)); allow.push(1 + ri(r, 7)); } return { seed: -1, n, m: 3, dur, allow }; }
const lptCost = (I) => construct(I, wPrio(I, SEEDS[0]));
const hard = (I) => { const o = oracle(I); return o < 100 && lptCost(I) > o; }; // minimal criterion: feasible and LPT-suboptimal
function openEnded(oe) {
  const r0 = rng(77); let s0 = null;
  for (let k = 0; k < 2000 && !s0; k++) { const c = mkInst(r0); if (hard(c)) s0 = c; }
  if (!s0) throw new Error('no seed artifact');
  const r = rng(11), A = [s0], seen = new Set([sig(s0)]), win = [0, 0, 0, 0, 0], kinds = new Set();
  for (let t = 0; t < 100; t++) {
    let J;
    if (oe) { const p = A[ri(r, A.length)], dur = p.dur.slice(), allow = p.allow.slice(), i = ri(r, p.n); if (r() < 0.5) dur[i] = 1 + ri(r, 6); else allow[i] ^= 1 << ri(r, 3); J = { ...p, dur, allow }; } else J = mkInst(r);
    const k = sig(J); if (seen.has(k) || !hard(J)) continue;
    seen.add(k); A.push(J); win[Math.floor(t / 20)]++; kinds.add(oracle(J) + ':' + (lptCost(J) - oracle(J)));
  }
  return { win, archive: A.length, variety: kinds.size };
}

// ---------- selector tournament (16-03) ----------
function selector() {
  const S = { random: randomSearch, evolve: mutSearch, local: (P, B, s) => hill(P, B, s) }, names = Object.keys(S);
  const T = { sched: { P: schedP, orc: (I) => oracle(I), train: [inst(1), inst(2)], held: [inst(101), inst(102)] }, alloc: { P: allocP, orc: (Q) => -allocOracle(Q), train: [alloc(1), alloc(2)], held: [alloc(101), alloc(102)] } };
  const med = (name, ty, X) => { if (!T[ty]) throw new Error('untyped task'); return trial((s) => S[name](T[ty].P(X), 40, s), X.seed, NaN).med; };
  const wins = {}, total = Object.fromEntries(names.map((k) => [k, 0])), arg = (o) => names.reduce((b, k) => (o[k] > o[b] ? k : b));
  for (const ty in T) {
    wins[ty] = Object.fromEntries(names.map((k) => [k, 0]));
    for (const X of T[ty].train) { const v = Object.fromEntries(names.map((k) => [k, med(k, ty, X)])); for (const a of names) for (const b of names) if (a !== b && v[a] < v[b]) { wins[ty][a]++; total[a]++; } }
  }
  const sel = { sched: arg(wins.sched), alloc: arg(wins.alloc) }, single = arg(total), cases = [];
  for (const ty in T) for (const X of T[ty].held) cases.push({ id: `${ty}-${X.seed}`, heldOut: true, expected: T[ty].orc(X), actual: med(sel[ty], ty, X), baseline: med(single, ty, X), measurement: { type: ty, selected: sel[ty], singleBest: single, budget: 40, trainWins: wins[ty] } });
  cases.push({ id: 'sched-900', heldOut: false, expected: oracle(FLAT), actual: med(sel.sched, 'sched', FLAT), baseline: med(single, 'sched', FLAT), measurement: { type: 'sched', contrast: true, selected: sel.sched, singleBest: single } });
  return cases;
}

const SC = '6 tasks x 3 machines with permission bitmasks; cost = makespan + 100 per permission violation; train instance 1, held-out 101-103, flat contrast 900';
const BF = 'Correct = value equals brute-force optimum over all 3^6 assignments; gap = |value - optimum|; median of 5 seeds';

export function searchFollowups() {
  const rows = [];
  rows.push(row('06-05', 'Elite mutation search on finite schedule evaluator (AlphaEvolve-inspired, no model)',
    'Pool of 4 elite assignments; each step mutates one task to another machine on a uniformly chosen elite and keeps the best 4. Only the evaluate-mutate-select loop is approximated; the full AlphaEvolve system (LLM code proposer, program database) is unavailable and not claimed.',
    `${SC}; 60 evaluations per run.`, 'Uniform random assignments, same evaluator and 60-evaluation budget.', BF,
    schedCases((P, B, s) => mutSearch(P, B, s), (P, B, s) => randomSearch(P, B, s))));

  const isl = islands(45, 7), rp = randomProg(45, 7);
  rows.push(row('06-06', 'Seed-program family with island archive and versioned evaluation',
    'Programs are weight vectors of a greedy list scheduler (priority = w0*dur - w1*permittedMachines + w2*index). 3 islands, each seeded with one family member (LPT, most-constrained-first, index order); uniform perturbation, keep best 4, ring migration every 3 generations; every archive entry and cache key carries evaluator version sched-v1.',
    'Program fitness = summed cost on training instances 1-3; 45 program evaluations; best program applied once to unseen instances.',
    'Same 3 seed programs plus random weights in [-1,1]^3, same 45 program evaluations and evaluator version.',
    'Correct = program schedule cost equals brute-force optimum on that instance; gap = |cost - optimum|.',
    progCases((I) => wPrio(I, isl.w), (I) => wPrio(I, rp.w), { programEvals: isl.n, baselineProgramEvals: rp.n, cacheHits: isl.hits, archiveEntries: isl.archive, evaluatorVersion: isl.ver })));

  rows.push(row('06-12', 'MCTS over bounded single-edit actions vs greedy edits',
    'UCT (c=1.4) tree over actions "move task i to machine k" from the all-on-machine-0 start, depth 6; random edit rollouts; reward = lower bound / cost; both expanded node and rollout end are evaluated and counted.',
    `${SC}; 120 evaluations per run.`, 'Best-improvement greedy edits from the same start, random restart at local optima, same 120 evaluations.', BF,
    schedCases((P, B, s, I) => mcts(P, B, s, Array(I.n).fill(0), lb(I)), (P, B, s, I) => hill(P, B, s, Array(I.n).fill(0)), 120)));

  const me = meCases(), meArgs = ['MAP-Elites grid keyed by (machines used 1-3, permission violations 0-3+); each step mutates one or two genes of a random elite and keeps the cell best. One shared run is ledgered under 06-14 and 11-10.',
    `${SC}; 80 evaluations per run.`, 'Uniform random sampling inserted into the same grid, same 80 evaluations.',
    'Expected = number of reachable cells found by enumerating all 729 assignments; value = cells whose elite equals the oracle cell optimum (median of 5 seeds); correct = all reachable cells optimal.'];
  rows.push(row('06-14', 'Quality-diversity search (MAP-Elites) over schedule descriptors', ...meArgs, me));
  rows.push(row('11-10', 'MAP-Elites (same experiment as 06-14)', ...meArgs, me));

  const TRc = [inst(1), inst(2)], co = policyEvo(TRc, 300, 5, true), fx = policyEvo(TRc, 300, 5, false), Hc = inst(104);
  const outs = [[Hc, { down: 1, slow: 2 }, true], [Hc, { down: 4, slow: 0 }, true], [Hc, { down: 2, slow: 5 }, true], [Hc, { down: 0, slow: -1 }, true], [TRAIN, { down: 4, slow: 3 }, false]];
  rows.push(row('06-15', 'Alternating coevolution of outages and placement policies',
    'Alternates (a) policy step: perturb a scheduler weight vector, keep if worst-case cost/lowerBound over the current outage set improves; (b) outage step: propose machine-down plus doubled-duration outage, replace a set member if it raises the best policy ratio. Outage fitness uses the lower bound, not the oracle.',
    'Training instances 1-2, 3 outages at a time, 300 scheduler calls; held-out instance 104 under 4 outage scenarios (one is no-outage contrast).',
    'Same policy evolution against the fixed outage set {none, machine0 down + task0 slow, machine1 down}, same 300-call budget.',
    'Correct = policy cost equals brute-force optimum under that outage; gap = |cost - optimum|.',
    outs.map(([I, o, h]) => { const J = outI(I, o); return { id: `out-${I.seed}-${o.down}-${o.slow}`, heldOut: h, expected: oracle(J, o.down), actual: construct(J, wPrio(J, co.w), o.down), baseline: construct(J, wPrio(J, fx.w), o.down), measurement: { coevoCalls: co.n, fixedCalls: fx.n, outageSwaps: co.swaps } }; })));

  const ca = curriculum(true, 3), cf = curriculum(false, 3);
  rows.push(row('06-21', 'Adaptive curriculum over synthetic permission/scheduling exercises',
    'Learner is a scheduler weight vector updated by 3 accepted-if-better perturbations per exercise. Adaptive curriculum raises task count after 2 consecutive provably optimal results (cost = lower bound) and lowers it after 2 failures, levels 3-7 tasks.',
    '20 exercises, 4 evaluations each; held-out exercises are unseen 7-task instances; one unseen 3-task contrast.',
    'Fixed sequencing cycling 3,4,5,6,7 tasks, same 20 exercises and 80 evaluations.',
    'Correct = learned policy cost equals brute-force optimum; gap = |cost - optimum|.',
    [[inst(9001, 7), true], [inst(9002, 7), true], [inst(9003, 7), true], [inst(9100, 3), false]].map(([I, h]) => ({ id: `ex-${I.seed}`, heldOut: h, expected: oracle(I), actual: construct(I, wPrio(I, ca.w)), baseline: construct(I, wPrio(I, cf.w)), measurement: { adaptiveLevels: ca.levels, fixedLevels: cf.levels, adaptiveEvals: ca.evals, fixedEvals: cf.evals, contrast: !h } }))));

  const oe = openEnded(true), rg = openEnded(false);
  rows.push(row('07-18', 'Bounded open-ended exercise generation with continuation metric',
    'Minimal-criterion novelty generator: mutate an archived 5-task exercise (one duration or permission bit); accept if signature unseen, feasible, and LPT is provably suboptimal (brute force); accepted items join the archive as parents. Approximation of open-ended systems, not POET.',
    '100 proposals in 5 windows of 20, shared seed artifact; later windows (3-5) are held out to measure continuation.',
    'Fresh random exercises under the same minimal criterion and proposal budget.',
    'Expected = predeclared minimum of 1 accepted novel item per window; correct = value >= 1; gap = -accepted (lower is better).',
    oe.win.map((v, k) => ({ id: `win-${k}`, heldOut: k >= 2, expected: 1, actual: v, baseline: rg.win[k], measurement: { proposals: 20, methodArchive: oe.archive, baselineArchive: rg.archive, methodVariety: oe.variety, baselineVariety: rg.variety } })),
    (v, c) => v >= c.expected, (v) => -v));

  const g = gp(48, 9, true), gr = gp(48, 9, false);
  rows.push(row('11-02', 'Genetic programming over typed non-executable priority trees',
    'Trees are JSON data over features {dur, flex, idx}, integer constants and ops {add, sub, mul, max}, depth <= 3; interpreted by a whitelist evaluator (no eval/Function); type/depth validated before every evaluation; tournament selection plus subtree mutation, replace worst.',
    'Fitness = summed greedy-schedule cost on training instances 1-3; 48 tree evaluations; best tree applied to unseen instances.',
    'Random typed trees of the same depth, same 48 evaluations, keep best.',
    'Correct = tree-driven schedule cost equals brute-force optimum; gap = |cost - optimum|.',
    progCases((I) => treePrio(I, g.t), (I) => treePrio(I, gr.t), { treeEvals: g.n, baselineTreeEvals: gr.n })));

  const AS = '4 integer allocation variables with per-variable bounds and an exact budget constraint; utility = sum a_i*sqrt(x_i) - c*x0*x1; train 1, held-out 101-103, flat contrast 900; 48 evaluations';
  const AM = 'Correct = median best utility equals brute-force optimum over all feasible integer allocations; gap = |utility - optimum|.';
  rows.push(row('11-04', 'Differential evolution with bounded allocation variables and deterministic repair',
    'DE/rand/1/bin (NP=6, F=0.6, CR=0.9) on real vectors clamped to bounds; each trial vector is repaired deterministically (round, shave largest / fill smallest until sum = budget) before evaluation.',
    AS, 'Uniform random vectors through the same repair, same 48 evaluations.', AM,
    allocCases(de, (Q, B, s) => randomSearch(allocP(Q), B, s))));
  rows.push(row('11-07', 'Artificial bee colony with employed, onlooker and scout phases',
    'ABC with 4 food sources: employed phase perturbs one dimension toward/away from a random partner; onlooker phase picks sources by fitness roulette; scout phase replaces one source whose trial counter exceeds 4. Same repair as 11-04.',
    AS, 'Differential evolution from 11-04 (stronger comparator than random), same repair and 48 evaluations.', AM,
    allocCases(abc, de, 48, (Q) => ({ phases: abc(Q, 48, Q.seed * 31 + 1).phases }))));

  rows.push(row('11-09', 'Novelty search with behavior-descriptor archive vs objective-only',
    'Archive of all evaluated assignments with descriptor = per-machine load vector; parent chosen by 2-way tournament on novelty (sum of L1 distances to 3 nearest archive descriptors); one-gene mutation; best cost tracked separately.',
    `${SC}; 60 evaluations per run.`, 'Identical archive loop with tournament on cost instead of novelty, same 60 evaluations.', BF,
    schedCases((P, B, s, I) => evoSel(P, B, s, true, (x) => loads(I, x)), (P, B, s, I) => evoSel(P, B, s, false, (x) => loads(I, x)))));

  rows.push(row('11-13', 'Memetic optimizer with matched evaluations',
    'Steady-state GA (6 individuals, tournament, uniform crossover, 30% mutation) where every child gets one pass of single-edit local improvement; every local-search evaluation counts against the budget.',
    `${SC}; 90 evaluations per run.`, 'Same GA without local improvement, same 90 evaluations.', BF,
    schedCases((P, B, s) => ga(P, B, s, true), (P, B, s) => ga(P, B, s, false), 90)));

  rows.push(row('16-03', 'Selector tournament over independent search strategies on typed tasks',
    'Strategies: random sampling, elite mutation, hill climbing with restarts (search heuristics, not cognitive architectures). Round-robin tournament on 2 training tasks per type (sched, alloc) picks a per-type winner; untyped tasks are rejected.',
    'Typed tasks: 2 schedule and 2 allocation held-out instances, 40 evaluations per strategy run, 5 seeds; flat schedule contrast.',
    'Single-best strategy by total tournament wins across both types, same budget.',
    'Correct = median best objective (cost, or negated utility) equals brute-force optimum; gap = |value - optimum|.',
    selector()));
  return rows;
}

// Assert-style self-check for the oracles, repair invariant, tree typing and budget accounting.
export function selfCheck() {
  const fail = (m) => { throw new Error('selfCheck: ' + m); };
  if (oracle({ n: 2, m: 2, dur: [3, 4], allow: [3, 3] }) !== 4) fail('sched oracle');
  if (oracle({ n: 2, m: 2, dur: [3, 4], allow: [1, 1] }) !== 7) fail('permission oracle');
  const Q = alloc(101), r = rng(1);
  for (let k = 0; k < 50; k++) { const x = repair(Q, Q.hi.map(() => r() * 10 - 3)); if (x.reduce((a, b) => a + b, 0) !== Q.B || x.some((v, i) => v < 0 || v > Q.hi[i])) fail('repair'); if (util(Q, x) > allocOracle(Q) + 1e-9) fail('alloc oracle'); }
  if (typed({ t: 'op', o: 'exec', a: { t: 'c', v: 1 }, b: { t: 'c', v: 1 } })) fail('typing');
  if (randomSearch(schedP(TRAIN), 37, 1).n !== 37 || de(Q, 30, 1).n !== 30) fail('budget');
  return true;
}
