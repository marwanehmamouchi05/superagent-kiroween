// scripts/catalog/remaining-symbolic.mjs
// Deterministic symbolic-method probes on small invented fixtures. No I/O, no dependencies.

const canon = v => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v;
const eq = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const product = ls => ls.reduce((acc, l) => acc.flatMap(c => l.map(x => [...c, x])), [[]]);
const combos = (xs, k) => k === 0 ? [[]] : xs.flatMap((x, i) => combos(xs.slice(i + 1), k - 1).map(c => [x, ...c]));
const INF = Number.MAX_SAFE_INTEGER;

const mk = (id, heldOut, expected, actual, baseline, m = {}) =>
  ({ id, heldOut, expected, actual, baseline, measurement: { ...m, correct: eq(actual, expected), baselineCorrect: eq(baseline, expected) } });

function row(id, title, method, scope, baseline, metric, adopt, cases) {
  const h = cases.filter(c => c.heldOut);
  const ok = h.filter(c => c.measurement.correct).length, bok = h.filter(c => c.measurement.baselineCorrect).length;
  const decision = `Held-out: candidate ${ok}/${h.length}, baseline ${bok}/${h.length}. ` + (ok < h.length
    ? 'Do not adopt yet: candidate missed held-out labels; inspect failing cases.'
    : (bok === h.length ? 'No measured advantage over baseline on these fixtures. ' : '') + adopt);
  return { id, title, method, scope, baseline, metric, decision, cases };
}

// ---------- 02-03 Horn goals ----------
const isVar = t => /^[A-Z]/.test(t);
const walk = (t, s) => { while (isVar(t) && t in s) t = s[t]; return t; };
function unify(a, b, s) {
  if (a[0] !== b[0] || a.length !== b.length) return null;
  s = { ...s };
  for (let i = 1; i < a.length; i++) {
    const x = walk(a[i], s), y = walk(b[i], s);
    if (x === y) continue;
    if (isVar(x)) s[x] = y; else if (isVar(y)) s[y] = x; else return null;
  }
  return s;
}
function sld(prog, goals, s, depth, out, ctr) {
  if (++ctr.steps > 20000) return;
  if (!goals.length) return void out.push(s);
  if (depth <= 0) return;
  const [g, ...rest] = goals;
  for (const cl of prog) {
    const n = ++ctr.fresh, ren = a => a.map((t, i) => i && isVar(t) ? `${t}_${n}` : t);
    const s2 = unify(g, ren(cl.head), s);
    if (s2) sld(prog, [...cl.body.map(ren), ...rest], s2, depth - 1, out, ctr);
  }
}
const qvars = gs => [...new Set(gs.flatMap(g => g.slice(1).filter(isVar)))].sort();
const fmt = (vs, f) => vs.length ? vs.map(v => `${v}=${f(v)}`).join(',') : '{}';
function prolog(prog, goals) {
  const out = [], ctr = { steps: 0, fresh: 0 }, vs = qvars(goals);
  sld(prog, goals, {}, 24, out, ctr);
  return { answers: [...new Set(out.map(s => fmt(vs, v => walk(v, s))))].sort(), steps: ctr.steps };
}
function herbrandOracle(prog, goals) {
  const consts = [...new Set(prog.flatMap(c => [c.head, ...c.body].flatMap(a => a.slice(1).filter(t => !isVar(t)))))];
  const model = new Set(), key = a => a.join(',');
  const ground = (a, m) => a.map((t, i) => i && isVar(t) ? m[t] : t);
  const assigns = vs => product(vs.map(() => consts)).map(vals => Object.fromEntries(vs.map((v, i) => [v, vals[i]])));
  for (let grew = true; grew;) {
    grew = false;
    for (const c of prog) for (const m of assigns(qvars([c.head, ...c.body]))) {
      const h = key(ground(c.head, m));
      if (!model.has(h) && c.body.every(b => model.has(key(ground(b, m))))) { model.add(h); grew = true; }
    }
  }
  const vs = qvars(goals);
  return assigns(vs).filter(m => goals.every(g => model.has(key(ground(g, m))))).map(m => fmt(vs, v => m[v])).sort();
}
const P = s => s.split(/[(),]/).filter(Boolean);
const clause = (h, ...b) => ({ head: P(h), body: b.map(P) });
const FAM = [clause('par(a,b)'), clause('par(b,c)'), clause('par(c,d)'), clause('par(e,f)'),
  clause('anc(X,Y)', 'par(X,Y)'), clause('anc(X,Y)', 'par(X,Z)', 'anc(Z,Y)'), clause('same(X,X)')];
const FACTS = FAM.filter(c => !c.body.length && c.head.slice(1).every(t => !isVar(t)));
const hornCase = (id, held, ...gs) => {
  const goals = gs.map(P), r = prolog(FAM, goals);
  return mk(id, held, herbrandOracle(FAM, goals), r.answers, prolog(FACTS, goals).answers, { steps: r.steps });
};

// ---------- 02-09 propositional prover ----------
const pvars = f => typeof f === 'string' ? [f] : [...new Set(f.slice(1).flatMap(pvars))].sort();
function ev(f, m) {
  if (typeof f === 'string') return m[f];
  const [op, a, b] = f;
  return op === 'not' ? !ev(a, m) : op === 'and' ? ev(a, m) && ev(b, m) : op === 'or' ? ev(a, m) || ev(b, m) : !ev(a, m) || ev(b, m);
}
function tableau(todo, lits, ctr) {
  if (++ctr.nodes > 5000) throw new Error('tableau budget exceeded');
  if (!todo.length) return lits;
  const [[s, f], ...rest] = todo;
  if (typeof f === 'string') return f in lits ? (lits[f] === s ? tableau(rest, lits, ctr) : null) : tableau(rest, { ...lits, [f]: s }, ctr);
  const [op, a, b] = f;
  if (op === 'not') return tableau([[!s, a], ...rest], lits, ctr);
  const sa = op === 'imp' ? !s : s;
  if (op === 'and' ? s : !s) return tableau([[sa, a], [s, b], ...rest], lits, ctr);
  return tableau([[sa, a], ...rest], lits, ctr) ?? tableau([[s, b], ...rest], lits, ctr);
}
function proofCase(id, held, f) {
  const ctr = { nodes: 0 }, m = tableau([[false, f]], {}, ctr), vs = pvars(f);
  const cm = m && Object.fromEntries(vs.map(v => [v, m[v] ?? false]));
  const oracle = product(vs.map(() => [true, false])).every(vals => ev(f, Object.fromEntries(vs.map((v, i) => [v, vals[i]]))));
  const oneCase = ev(f, Object.fromEntries(vs.map(v => [v, true])));
  return mk(id, held, oracle, m === null, oneCase, { nodes: ctr.nodes, countermodel: cm, countermodelFalsifies: cm ? !ev(f, cm) : null });
}
const I = (a, b) => ['imp', a, b], O = (a, b) => ['or', a, b], A = (a, b) => ['and', a, b], N = a => ['not', a];

// ---------- 02-15 LTLf ----------
function ltl(f, t, i = 0) {
  const [op, a, b] = f;
  switch (op) {
    case 'ap': return t[i].includes(a);
    case 'not': return !ltl(a, t, i);
    case 'and': return ltl(a, t, i) && ltl(b, t, i);
    case 'or': return ltl(a, t, i) || ltl(b, t, i);
    case 'imp': return !ltl(a, t, i) || ltl(b, t, i);
    case 'X': return i + 1 < t.length && ltl(a, t, i + 1);
    case 'G': for (let j = i; j < t.length; j++) if (!ltl(a, t, j)) return false; return true;
    case 'F': for (let j = i; j < t.length; j++) if (ltl(a, t, j)) return true; return false;
    case 'U': for (let j = i; j < t.length; j++) { if (ltl(b, t, j)) return true; if (!ltl(a, t, j)) return false; } return false;
  }
  throw new Error(`unknown LTL op ${op}`);
}
const strip = ([op, a, b]) => op === 'ap' ? ['ap', a] : 'XGF'.includes(op) ? strip(a) : op === 'U' ? strip(b) : op === 'not' ? ['not', strip(a)] : [op, strip(a), strip(b)];
const ap = p => ['ap', p];
const ltlCase = (id, held, label, f, t) => mk(id, held, label, ltl(f, t), ltl(strip(f), t, t.length - 1), { traceLength: t.length });

// ---------- 02-18 defeasible ----------
const neg = l => l[0] === '-' ? l.slice(1) : '-' + l;
function defeasible(th, q) {
  const args = th.facts.map(f => ({ concl: f, rule: null, subs: [] })), seen = new Set();
  const key = a => `${a.concl}<${a.rule}(${a.subs.map(key).join(',')})`;
  const uses = (a, r) => a.rule === r || a.subs.some(s => uses(s, r));
  for (let grew = true, round = 0; grew && round < 10; round++) {
    grew = false;
    for (const r of th.rules) for (const combo of product(r.body.map(b => args.filter(a => a.concl === b)))) {
      if (combo.some(a => uses(a, r.id))) continue;
      const a = { concl: r.head, rule: r.id, subs: combo }, k = key(a);
      if (!seen.has(k)) { seen.add(k); args.push(a); grew = true; }
    }
  }
  const higher = (x, y) => th.prio.some(([h, l]) => h === x && l === y);
  const subs = a => [a, ...a.subs.flatMap(subs)];
  const defeats = (X, Y) => subs(Y).some(S => S.rule && X.concl === neg(S.concl) && !(X.rule && higher(S.rule, X.rule)));
  const lab = new Map();
  for (let ch = true; ch;) {
    ch = false;
    for (const B of args) if (!lab.has(B)) {
      const ds = args.filter(X => defeats(X, B));
      if (ds.every(X => lab.get(X) === 'out')) { lab.set(B, 'in'); ch = true; }
      else if (ds.some(X => lab.get(X) === 'in')) { lab.set(B, 'out'); ch = true; }
    }
  }
  const IN = args.filter(a => lab.get(a) === 'in').map(a => a.concl);
  return { status: IN.includes(q) ? 'yes' : IN.includes(neg(q)) ? 'no' : 'undecided', args: args.length };
}
function defaultPrecedence(th, q) {
  if (th.facts.includes(q)) return 'yes';
  if (th.facts.includes(neg(q))) return 'no';
  const D = new Set(th.facts);
  for (let grew = true; grew;) { grew = false; for (const r of th.rules) if (r.body.every(b => D.has(b)) && !D.has(r.head)) { D.add(r.head); grew = true; } }
  const r = th.rules.find(r => (r.head === q || r.head === neg(q)) && r.body.every(b => D.has(b)));
  return r ? (r.head === q ? 'yes' : 'no') : 'undecided';
}
const R = (id, body, head) => ({ id, body, head });
const TW = { facts: ['penguin'], rules: [R('r1', ['penguin'], 'bird'), R('r2', ['bird'], 'flies'), R('r3', ['penguin'], '-flies')], prio: [['r3', 'r2']] };
const NX = { facts: ['quaker', 'republican'], rules: [R('q', ['quaker'], 'pacifist'), R('r', ['republican'], '-pacifist')], prio: [] };
const SP = { facts: ['bird'], rules: [R('r2', ['bird'], 'flies')], prio: [] };
const INJ = { facts: ['bird', 'injured'], rules: [R('r2', ['bird'], 'flies'), R('r4', ['injured'], '-flies'), R('r5', ['healed'], 'flies')], prio: [['r4', 'r2'], ['r5', 'r4']] };
const HEAL = { ...INJ, facts: ['bird', 'injured', 'healed'] };
const defCase = (id, held, label, th, q) => { const r = defeasible(th, q); return mk(id, held, label, r.status, defaultPrecedence(th, q), { arguments: r.args }); };

// ---------- 03-04 BDI ----------
function bdi(w, eager) {
  let pos = w.start, intent = null, switches = 0;
  for (let t = 0; t <= w.budget; t++) {
    const L = w.targets.filter(g => t < g.until);
    if (L.some(g => g.pos === pos)) return { achieved: true, steps: t, switches };
    if (!L.length) continue;
    if (eager || !L.some(g => g.id === intent)) {
      const u = g => g.v[t % 2] - Math.abs(g.pos - pos);
      const best = L.reduce((a, b) => u(b) > u(a) ? b : a);
      if (intent && best.id !== intent) switches++;
      intent = best.id;
    }
    pos += Math.sign(L.find(g => g.id === intent).pos - pos);
  }
  return { achieved: false, steps: w.budget, switches };
}
function reachOracle(w) {
  let S = new Set([w.start]);
  for (let t = 0; t <= w.budget; t++) {
    if (w.targets.some(g => t < g.until && S.has(g.pos))) return true;
    S = new Set([...S].flatMap(p => [p - 1, p, p + 1]));
  }
  return false;
}
const tg = (id, pos, until, v) => ({ id, pos, until, v });
const bdiCase = (id, held, w) => {
  const c = bdi(w, false), e = bdi(w, true);
  return mk(id, held, reachOracle(w), c.achieved, e.achieved, { commitSteps: c.steps, commitSwitches: c.switches, eagerSteps: e.steps, eagerSwitches: e.switches, budget: w.budget });
};

// ---------- 03-09 blackboard ----------
const EXPERTS = [{ id: 'acoustic', needs: ['hum'], adds: 'bearing_suspect' }, { id: 'thermal', needs: ['bearing_suspect', 'hot'], adds: 'bearing_fault' },
  { id: 'vibration', needs: ['spike'], adds: 'hum' }, { id: 'electrical', needs: ['flicker'], adds: 'supply_issue' }];
const fires = (x, bb) => x.needs.every(n => bb.has(n)) && !bb.has(x.adds);
const newFacts = (bb, obs) => [...bb].filter(f => !obs.includes(f)).sort();
function blackboard(obs) {
  const bb = new Set(obs); let cycles = 0;
  for (let x; cycles < 50 && (x = EXPERTS.find(e => fires(e, bb))); cycles++) bb.add(x.adds);
  return { derived: newFacts(bb, obs), cycles };
}
function onePass(obs) { const bb = new Set(obs); for (const x of EXPERTS) if (fires(x, bb)) bb.add(x.adds); return newFacts(bb, obs); }
const bbCase = (id, held, label, obs) => { const r = blackboard(obs); return mk(id, held, label, r.derived, onePass(obs), { cycles: r.cycles }); };

// ---------- 03-11 analogy ----------
function align(base, target) {
  const bE = Object.keys(base.ents), tE = Object.keys(target.ents), T = new Set(target.rels.map(r => r.join('|')));
  const hits = m => base.rels.filter(([r, a, b]) => a in m && b in m && T.has([r, m[a], m[b]].join('|')));
  let best = { score: 0, map: {} }, nodes = 0;
  const rec = (i, m, used) => {
    nodes++;
    if (i === bE.length) { const s = hits(m).length; if (s > best.score) best = { score: s, map: { ...m } }; return; }
    const e = bE[i];
    rec(i + 1, m, used);
    for (const t of tE) if (!used.has(t) && target.ents[t] === base.ents[e]) { m[e] = t; used.add(t); rec(i + 1, m, used); delete m[e]; used.delete(t); }
  };
  rec(0, {}, new Set());
  const support = new Set(hits(best.map).flatMap(([, a, b]) => [a, b]));
  return { map: Object.fromEntries(Object.entries(best.map).filter(([e]) => support.has(e))), score: best.score, nodes };
}
const jac = (a, b) => { const X = a.split('_'), Y = b.split('_'); return X.filter(x => Y.includes(x)).length / new Set([...X, ...Y]).size; };
function labelOverlap(base, target) {
  const map = {}, used = new Set();
  for (const e of Object.keys(base.ents)) {
    let best = null, bs = 0;
    for (const t of Object.keys(target.ents)) if (!used.has(t) && target.ents[t] === base.ents[e] && jac(e, t) > bs) { best = t; bs = jac(e, t); }
    if (best) { map[e] = best; used.add(best); }
  }
  return map;
}
const SOLAR = { ents: { sun: 'obj', planet: 'obj' }, rels: [['attracts', 'sun', 'planet'], ['revolves', 'planet', 'sun'], ['more_massive', 'sun', 'planet']] };
const ATOM = { ents: { sun_lamp: 'obj', nucleus: 'obj', electron: 'obj' }, rels: [['attracts', 'nucleus', 'electron'], ['revolves', 'electron', 'nucleus'], ['more_massive', 'nucleus', 'electron'], ['illuminates', 'sun_lamp', 'electron']] };
const WATER = { ents: { beaker: 'container', vial: 'container', pipe: 'conduit' }, rels: [['greater', 'beaker', 'vial'], ['connects', 'pipe', 'beaker'], ['connects', 'pipe', 'vial']] };
const HEAT = { ents: { glass_vial: 'container', coffee: 'container', ice_cube: 'container', bar: 'conduit' }, rels: [['greater', 'coffee', 'ice_cube'], ['connects', 'bar', 'coffee'], ['connects', 'bar', 'ice_cube']] };
const CAT1 = { ents: { cat: 'animal', mouse: 'animal' }, rels: [['chases', 'cat', 'mouse']] };
const CAT2 = { ents: { cat: 'animal', mouse: 'animal', dog: 'animal' }, rels: [['chases', 'cat', 'mouse']] };
const LAMP = { ents: { lamp: 'obj', desk: 'obj', sun_spot: 'obj' }, rels: [['illuminates', 'lamp', 'desk']] };
const anaCase = (id, held, label, b, t) => { const r = align(b, t); return mk(id, held, label, r.map, labelOverlap(b, t), { matchedRelations: r.score, searchNodes: r.nodes }); };

// ---------- 04-02 bitemporal ----------
const BT = [{ key: 'price', value: 10, author: 'ana', vf: 0, vt: 10, tf: 1, tt: 8 }, { key: 'price', value: 12, author: 'ben', vf: 0, vt: 10, tf: 8, tt: INF },
  { key: 'price', value: 15, author: 'cy', vf: 10, vt: INF, tf: 10, tt: INF }, { key: 'qty', value: 2, author: 'dee', vf: 0, vt: INF, tf: 2, tt: INF }];
const asOf = (key, v, tx) => { const r = BT.find(r => r.key === key && r.vf <= v && v < r.vt && r.tf <= tx && tx < r.tt); return r ? { value: r.value, author: r.author } : null; };
const latest = key => { const r = BT.filter(r => r.key === key).reduce((a, b) => b.tf > a.tf ? b : a); return { value: r.value, author: r.author }; };
const total = get => { const p = get('price'), q = get('qty'); return p && q ? { value: p.value * q.value, authors: { price: p.author, qty: q.author } } : null; };

// ---------- 04-05 semantic memory ----------
const ALIAS = { pup: 'dog', puppy: 'dog', hound: 'dog', tux: 'penguin' };
const EPIS = [{ s: 'dog', r: 'isa', o: 'mammal' }, { s: 'mammal', r: 'isa', o: 'animal' }, { s: 'bird', r: 'isa', o: 'animal' }, { s: 'penguin', r: 'isa', o: 'bird' },
  { s: 'mammal', r: 'has', k: 'legs', v: 4 }, { s: 'bird', r: 'has', k: 'legs', v: 2 }, { s: 'bird', r: 'has', k: 'flies', v: true },
  { s: 'penguin', r: 'has', k: 'flies', v: false }, { s: 'dog', r: 'has', k: 'sound', v: 'bark' }, { s: 'pup', r: 'has', k: 'color', v: 'brown' }];
function semantic(eps) {
  const c = x => ALIAS[x] ?? x, isa = {}, props = {};
  for (const e of eps) { const s = c(e.s); if (e.r === 'isa') (isa[s] ??= []).push(c(e.o)); else (props[s] ??= {})[e.k] = e.v; }
  const ancestors = s => { const o = [c(s)]; for (let i = 0; i < o.length; i++) for (const p of isa[o[i]] ?? []) if (!o.includes(p)) o.push(p); return o; };
  return q => {
    const anc = ancestors(q.s);
    if ('isa' in q) return anc.slice(1).includes(c(q.isa));
    for (const n of anc) if (props[n] && q.k in props[n]) return props[n][q.k];
    return null;
  };
}
const episodeLookup = (eps, q) => {
  const hits = eps.filter(e => e.s === q.s && ('isa' in q ? e.r === 'isa' && e.o === q.isa : e.r === 'has' && e.k === q.k));
  return 'isa' in q ? hits.length > 0 : hits.at(-1)?.v ?? null;
};
const SEM = semantic(EPIS);
const semCase = (id, held, label, q) => mk(id, held, label, SEM(q), episodeLookup(EPIS, q), { episodes: EPIS.length });

// ---------- 07-09 abduction ----------
const DIAG = { causes: { f1: ['a1', 'a4'], f2: ['a2'], f3: ['a1', 'a2'], f4: ['a1'], f5: ['a5'] }, conj: { a3: ['f1', 'f2'] } };
function predict(F) { const s = new Set(F.flatMap(f => DIAG.causes[f])); for (const [a, req] of Object.entries(DIAG.conj)) if (req.every(f => F.includes(f))) s.add(a); return s; }
function abduce(obs, maxK = 3) {
  let checked = 0;
  for (let k = 0; k <= maxK; k++) {
    const sols = combos(Object.keys(DIAG.causes), k).filter(F => { checked++; const p = predict(F); return obs.present.every(a => p.has(a)) && !obs.absent.some(a => p.has(a)); });
    if (sols.length) return { sols, checked };
  }
  return { sols: [], checked };
}
const singleObs = obs => { const f = Object.keys(DIAG.causes).find(f => DIAG.causes[f].includes(obs.present[0])); return f ? [[f]] : []; };
const abdCase = (id, held, label, present, absent) => { const o = { present, absent }, r = abduce(o); return mk(id, held, label, r.sols, singleObs(o), { hypothesesChecked: r.checked }); };

// ---------- 09-03 auction ----------
function auction(C) {
  const n = C.length, price = Array(n).fill(0), owner = Array(n).fill(-1), asg = Array(n).fill(-1), eps = 1 / (n + 1), queue = [...C.keys()];
  let bids = 0;
  while (queue.length && bids < 10000) {
    const i = queue.shift(); bids++;
    const val = C[i].map((c, j) => -c - price[j]), j1 = val.indexOf(Math.max(...val));
    const w2 = n > 1 ? Math.max(...val.filter((_, j) => j !== j1)) : val[j1];
    price[j1] += val[j1] - w2 + eps;
    if (owner[j1] >= 0) { asg[owner[j1]] = -1; queue.push(owner[j1]); }
    owner[j1] = i; asg[i] = j1;
  }
  return { asg, bids, cost: asg.reduce((s, j, i) => s + C[i][j], 0) };
}
const greedyCheapest = C => { const used = new Set(); return C.reduce((s, r) => { let j = -1; r.forEach((c, k) => { if (!used.has(k) && (j < 0 || c < r[j])) j = k; }); used.add(j); return s + r[j]; }, 0); };
const perms = a => a.length ? a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map(p => [x, ...p])) : [[]];
const bruteAssign = C => Math.min(...perms([...C.keys()]).map(p => p.reduce((s, j, i) => s + C[i][j], 0)));
const aucCase = (id, held, C) => { const r = auction(C); return mk(id, held, bruteAssign(C), r.cost, greedyCheapest(C), { bids: r.bids, assignment: r.asg }); };

// ---------- 09-07 chain DCOP ----------
function chainDP(u, pair) {
  const n = u.length, D = u[0].length, util = Array.from({ length: n + 1 }, () => Array(D).fill(0));
  const local = (i, a, b) => pair[i - 1][a][b] + u[i][b] + util[i + 1][b];
  for (let i = n - 1; i >= 1; i--) for (let a = 0; a < D; a++) util[i][a] = Math.min(...u[i].map((_, b) => local(i, a, b)));
  const argmin = f => { let k = 0; for (let b = 1; b < D; b++) if (f(b) < f(k)) k = b; return k; };
  const x = [argmin(a => u[0][a] + util[1][a])];
  for (let i = 1; i < n; i++) x.push(argmin(b => local(i, x[i - 1], b)));
  return { x, messages: 2 * (n - 1) };
}
const dcopCost = (u, pair, x) => x.reduce((s, v, i) => s + u[i][v] + (i ? pair[i - 1][x[i - 1]][v] : 0), 0);
const pen = (D, f) => Array.from({ length: D }, (_, a) => Array.from({ length: D }, (_, b) => f(a, b)));
function dcopCase(id, held, u, pair) {
  const r = chainDP(u, pair), indep = u.map(r => r.indexOf(Math.min(...r)));
  const opt = Math.min(...product(u.map(r => [...r.keys()])).map(x => dcopCost(u, pair, x)));
  return mk(id, held, opt, dcopCost(u, pair, r.x), dcopCost(u, pair, indep), { assignment: r.x, messages: r.messages, messageFields: 'UTIL min-vectors and chosen values only; unary tables never sent' });
}

// ---------- 09-10 shadow prices ----------
function shadowPrice(T, iters = 60) {
  const lam = T.caps.map(() => 0);
  const pick = () => T.tasks.map(v => v.reduce((b, x, r) => x - lam[r] > (b < 0 ? 0 : v[b] - lam[b]) ? r : b, -1));
  const load = ch => T.caps.map((_, r) => ch.filter(c => c === r).length);
  let ch = pick(), it = 0;
  for (; it < iters && load(ch).some((d, r) => d > T.caps[r]); it++) { load(ch).forEach((d, r) => { if (d > T.caps[r]) lam[r]++; }); ch = pick(); }
  // budget exhausted while over capacity: keep the highest-value holders
  T.caps.forEach((cap, r) => ch.map((_, i) => i).filter(i => ch[i] === r).sort((a, b) => T.tasks[b][r] - T.tasks[a][r]).slice(cap).forEach(i => { ch[i] = -1; }));
  return { welfare: ch.reduce((s, c, i) => s + (c < 0 ? 0 : T.tasks[i][c]), 0), prices: lam, iterations: it, choice: ch };
}
function unpricedGreedy(T) {
  const left = [...T.caps];
  return T.tasks.reduce((s, v) => { const r = v.reduce((b, x, k) => left[k] > 0 && x > 0 && (b < 0 || x > v[b]) ? k : b, -1); if (r < 0) return s; left[r]--; return s + v[r]; }, 0);
}
function bestWelfare(T) {
  let best = 0;
  for (const ch of product(T.tasks.map(v => [-1, ...v.keys()])))
    if (T.caps.every((cap, r) => ch.filter(c => c === r).length <= cap)) best = Math.max(best, ch.reduce((s, c, i) => s + (c < 0 ? 0 : T.tasks[i][c]), 0));
  return best;
}
const spCase = (id, held, T) => { const r = shadowPrice(T); return mk(id, held, bestWelfare(T), r.welfare, unpricedGreedy(T), { prices: r.prices, priceIterations: r.iterations, choice: r.choice }); };

// ---------- 09-11 typed blackboard gate ----------
const EDGES = { 'A-B': 2, 'B-D': 2, 'A-C': 1, 'C-D': 5, 'A-D': 9 };
const w = (u, v) => EDGES[`${u}-${v}`] ?? EDGES[`${v}-${u}`];
function gate(slot, props) {
  let best = null, checked = 0;
  for (const p of props) {
    checked++;
    if (p.type !== slot.type || !Array.isArray(p.payload)) continue;
    const path = p.payload;
    if (path[0] !== slot.from || path.at(-1) !== slot.to || new Set(path).size !== path.length || path.some(n => slot.avoid.includes(n))) continue;
    const legs = path.slice(1).map((n, i) => w(path[i], n));
    if (legs.some(x => x === undefined)) continue;
    const cost = legs.reduce((a, b) => a + b, 0);
    if (!best || cost < best.cost || (cost === best.cost && p.t < best.t)) best = { id: p.id, cost, t: p.t };
  }
  return { id: best?.id ?? null, cost: best?.cost ?? null, checked };
}
const firstResponder = (slot, props) => [...props].sort((a, b) => a.t - b.t).find(p => p.type === slot.type)?.id ?? null;
const Pr = (id, t, by, path, type = 'route') => ({ id, t, by, type, payload: type === 'route' ? path.split('') : path });
const slot = (avoid = []) => ({ type: 'route', from: 'A', to: 'D', avoid });
const gateCase = (id, held, label, s, props) => { const r = gate(s, props); return mk(id, held, label, r.id, firstResponder(s, props), { selectedCost: r.cost, proposalsChecked: r.checked }); };

// ---------- 13-12 bounded induction ----------
const OPS = { inc: x => x + 1, dec: x => x - 1, dbl: x => 2 * x, sq: x => x * x, neg: x => -x };
function induce(demos, maxLen = 3) {
  let tried = 0;
  for (let k = 1; k <= maxLen; k++) for (const prog of product(Array(k).fill(Object.keys(OPS)))) {
    tried++;
    if (demos.every(([x, y]) => prog.reduce((v, o) => OPS[o](v), x) === y)) return { prog, tried };
  }
  return { prog: null, tried };
}
const runProg = (prog, x) => prog ? prog.reduce((v, o) => OPS[o](v), x) : null;
const nearestConst = (demos, x) => demos.reduce((a, b) => Math.abs(b[0] - x) < Math.abs(a[0] - x) ? b : a)[1];
const hiddenA = x => 2 * x + 1, hiddenB = x => x * x - 1; // oracles; never passed to induce
const DEMO_A = [[1, 3], [2, 5]], DEMO_B = [[2, 3], [3, 8]], DEMO_BAD = [[2, 3], [2, 4]];
const indCase = (id, held, demos, x, expected) => {
  const r = induce(demos);
  return mk(id, held, expected, runProg(r.prog, x), nearestConst(demos, x), { program: r.prog, programsTried: r.tried, inputInTraining: demos.some(d => d[0] === x) });
};

export function symbolicFollowups() {
  return [
    row('02-03', 'Finite Horn-goal resolution with unification',
      'Depth-bounded SLD resolution: left-to-right goal selection, clause renaming, unification of flat atoms including repeated variables (same(X,X)) and recursive rules.',
      'Function-free invented family program, 7 clauses, 6 constants, depth 24, 20k-step cap. No negation, cut, or function symbols.',
      'Fact lookup: the same unifier over ground facts only, no rules; same data and step budget.',
      'Correct iff the sorted answer list equals a bottom-up Herbrand fixpoint oracle that enumerates every ground substitution.',
      'Adopt SLD for catalog goals needing rule chaining or variable sharing over small finite programs; fact lookup is enough for ground fact checks.',
      [hornCase('c1', false, 'par(a,b)'), hornCase('h1', true, 'anc(a,d)'), hornCase('h2', true, 'anc(X,d)'),
        hornCase('h3', true, 'same(b,W)', 'par(W,c)'), hornCase('h4', true, 'anc(X,Z)', 'anc(Z,X)')]),
    row('02-09', 'Sound bounded propositional proof with countermodels',
      'Signed analytic tableau (alpha/beta expansion, branch closure on complementary literals); an open branch yields a countermodel that is re-evaluated.',
      'Propositional formulas over at most 2 atoms, 5000-node budget (throws if exceeded). No first-order quantifiers.',
      'Material success on one chosen case: evaluate the formula under the all-true assignment only.',
      'Correct iff the validity verdict equals a full truth-table oracle; measurement.countermodelFalsifies must be true for invalid formulas.',
      'Adopt tableau checking for small propositional entailment claims; one-case evaluation cannot detect invalid implications.',
      [proofCase('c1', false, I('p', 'p')), proofCase('h1', true, I(I('p', 'q'), I('q', 'p'))), proofCase('h2', true, I(I(I('p', 'q'), 'p'), 'p')),
        proofCase('h3', true, I(O('p', 'q'), 'p')), proofCase('h4', true, I(A('p', N('p')), 'q'))]),
    row('02-15', 'LTL on finite traces',
      'Recursive LTLf evaluator with strong next (X fails at the last position), G, F and U over every suffix position.',
      'Hand-written traces of length 2 to 4 over named atoms.',
      'Final-state only: drop temporal operators (U keeps its right side) and evaluate at the last state.',
      'Correct iff the verdict equals a predeclared hand label for each trace and formula.',
      'Adopt LTLf for checking safety, until and next obligations on recorded run traces; final-state checks miss violations mid-trace.',
      [ltlCase('h1', true, false, ['G', ap('ok')], [['ok'], ['ok'], [], ['ok']]),
        ltlCase('h2', true, true, ['U', ap('req'), ap('grant')], [['req'], ['req'], ['grant'], []]),
        ltlCase('c1', false, true, ['X', ap('b')], [['a'], ['b']]),
        ltlCase('h3', true, false, ['X', ['X', ap('b')]], [['b'], ['b']]),
        ltlCase('h4', true, true, ['F', ap('alarm')], [[], ['alarm'], []]),
        ltlCase('h5', true, false, ['G', ['imp', ap('req'), ['F', ap('grant')]]], [['req'], [], []])]),
    row('02-18', 'Prioritized defeasible argumentation',
      'Build rule-chain arguments, apply rebutting defeat on any subargument unless the attacked rule has strict priority, and compute grounded labelling (in/out/undecided).',
      'Propositional literals, at most 3 rules per theory, 10 construction rounds.',
      'Default precedence: the first listed applicable rule about the queried atom decides it.',
      'Correct iff the status (yes/no/undecided) equals a predeclared hand label.',
      'Adopt for policy rules with exceptions and explicit priorities; it reports undecided on unresolved conflicts instead of picking by order.',
      [defCase('h1', true, 'no', TW, 'flies'), defCase('h2', true, 'undecided', NX, 'pacifist'), defCase('c1', false, 'yes', SP, 'flies'),
        defCase('h3', true, 'no', INJ, 'flies'), defCase('h4', true, 'yes', HEAL, 'flies')]),
    row('03-04', 'BDI intention commitment',
      'Close approximation of single-minded BDI commitment, not a full PRS/Jason interpreter: keep the chosen intention until it is achieved or its target vanishes, then deliberate again.',
      'One-dimensional grid, unit moves, deterministic target schedules with values that alternate each step, budget 6 to 8 steps.',
      'Eager replan: re-deliberate every step with the same utility (value minus distance) and the same information.',
      'Correct iff "goal achieved within budget" equals a breadth-first reachability oracle with full schedule knowledge.',
      'Adopt commitment with reconsideration-on-impossibility when preferences fluctuate; it costs nothing when targets are static.',
      [bdiCase('h1', true, { start: 5, budget: 8, targets: [tg('L', 0, INF, [10, 7]), tg('R', 10, INF, [7, 10])] }),
        bdiCase('c1', false, { start: 3, budget: 6, targets: [tg('A', 1, INF, [5, 5]), tg('B', 9, INF, [5, 5])] }),
        bdiCase('h2', true, { start: 5, budget: 8, targets: [tg('A', 2, 2, [9, 9]), tg('B', 8, INF, [5, 5])] }),
        bdiCase('h3', true, { start: 5, budget: 8, targets: [tg('A', 0, 3, [9, 9]), tg('B', 10, 3, [9, 9])] })]),
    row('03-09', 'Multi-expert blackboard closure',
      'Blackboard control loop: repeatedly fire the first knowledge source whose preconditions hold and whose contribution is new, until quiescence.',
      '4 invented diagnostic experts, monotone contributions, 50-cycle cap.',
      'One-pass resolver: each expert runs once in registration order on the same blackboard.',
      'Correct iff the derived fact set equals a predeclared hand label.',
      'Adopt closure when experts depend on each other\'s outputs in an order that does not match registration.',
      [bbCase('h1', true, ['bearing_fault', 'bearing_suspect', 'hum'], ['spike', 'hot']), bbCase('c1', false, ['bearing_fault', 'bearing_suspect'], ['hum', 'hot']),
        bbCase('h2', true, ['bearing_suspect', 'hum'], ['spike']), bbCase('h3', true, ['supply_issue'], ['flicker', 'hot'])]),
    row('03-11', 'Typed structural analogical alignment',
      'Exhaustive search over injective, type-preserving partial entity maps that maximizes identical-relation matches (SME-style first-order structure only; no higher-order relations or systematicity weighting).',
      'Base and target have at most 3 and 4 entities; binary relations; tie-break is first found.',
      'Typed label overlap: map each base entity to the same-type target with the highest name-token Jaccard score.',
      'Correct iff the supported mapping equals the predeclared intended mapping.',
      'Adopt structural alignment for small typed analogy retrieval where names are misleading; it returns an empty map when no structure matches.',
      [anaCase('h1', true, { sun: 'nucleus', planet: 'electron' }, SOLAR, ATOM), anaCase('h2', true, { beaker: 'coffee', vial: 'ice_cube', pipe: 'bar' }, WATER, HEAT),
        anaCase('c1', false, { cat: 'cat', mouse: 'mouse' }, CAT1, CAT2), anaCase('h3', true, {}, SOLAR, LAMP)]),
    row('04-02', 'Bitemporal dependency queries with as-of authorship',
      'Rows carry valid-time and transaction-time intervals; queries select the row valid at v and believed at tx, and derived values carry the author of each dependency.',
      '4 invented rows (one retroactive correction, one future-valid change), a total = price * qty dependency.',
      'Latest value: the row with the greatest transaction start, ignoring both intervals.',
      'Correct iff the value and author object equals a predeclared hand label (null when nothing was recorded yet).',
      'Adopt for audit questions about what was believed when and who supplied it; latest value only answers current-state questions.',
      [mk('h1', true, { value: 10, author: 'ana' }, asOf('price', 3, 5), latest('price')),
        mk('h2', true, { value: 12, author: 'ben' }, asOf('price', 3, 9), latest('price')),
        mk('c1', false, { value: 15, author: 'cy' }, asOf('price', 12, 11), latest('price')),
        mk('h3', true, { value: 20, authors: { price: 'ana', qty: 'dee' } }, total(k => asOf(k, 3, 5)), total(latest)),
        mk('h4', true, null, asOf('price', 3, 0), latest('price'))]),
    row('04-05', 'Semantic memory of canonical concept relationships',
      'Consolidate episodes into canonical concepts through an alias table, build an is-a graph, and answer by nearest-first inheritance in which specific facts override general ones.',
      '10 invented episodes, 4 aliases, at most 3 is-a hops.',
      'Episode lookup: latest episode whose literal subject and relation match; same episodes and alias table available.',
      'Correct iff the answer (value, boolean, or null) equals a predeclared hand label.',
      'Adopt for queries using aliases or inherited properties; episode lookup is enough for verbatim recall.',
      [semCase('h1', true, 4, { s: 'puppy', k: 'legs' }), semCase('h2', true, false, { s: 'tux', k: 'flies' }), semCase('h3', true, true, { s: 'hound', isa: 'animal' }),
        semCase('c1', false, 'brown', { s: 'pup', k: 'color' }), semCase('h4', true, null, { s: 'tux', k: 'sound' })]),
    row('07-09', 'Minimal abductive explanation',
      'Increasing-cardinality search for fault sets whose predictions (including conjunctive alarms) cover the present alarms and contain no observed-absent alarm; returns all minimum-size sets.',
      '5 faults, 1 conjunctive alarm, at most 3 faults per explanation.',
      'Single-observation heuristic: the first listed fault that causes the first present alarm.',
      'Correct iff the list of minimum explanations equals a predeclared hand label.',
      'Adopt when alarms are joint or when absent evidence must rule out causes; the heuristic is acceptable only for single-cause alarms.',
      [abdCase('h1', true, [['f3']], ['a1', 'a2'], []), abdCase('h2', true, [['f1', 'f2']], ['a3'], []),
        abdCase('h3', true, [['f4']], ['a1'], ['a2', 'a4']), abdCase('c1', false, [['f5']], ['a5'], [])]),
    row('09-03', 'Price auction assignment',
      'Bertsekas forward auction: unassigned tasks bid for agents and raise prices by (best minus second-best value) plus eps; eps = 1/(n+1) makes integer-cost results optimal.',
      'Square integer cost matrices up to 5x5, 10k-bid cap.',
      'Immediate cheapest first: each task in order takes its cheapest free agent.',
      'Correct iff the total cost equals the brute-force minimum over all permutations.',
      'Adopt auction for contested task placement up to tens of tasks; greedy is fine only when preferences do not collide.',
      [aucCase('h1', true, [[1, 2], [1, 10]]), aucCase('c1', false, [[4, 1, 3], [2, 0, 5], [3, 2, 2]]),
        aucCase('h2', true, [[1, 2, 3, 4], [1, 9, 9, 9], [9, 1, 9, 9], [9, 9, 1, 9]]),
        aucCase('h3', true, Array.from({ length: 5 }, (_, i) => Array.from({ length: 5 }, (_, j) => ((i + 1) * (j + 3) * 7) % 11)))]),
    row('09-07', 'Exact chain DCOP with private local costs',
      'DPOP restricted to a chain: UTIL min-sum messages from leaf to root, then VALUE propagation; each agent folds its private unary cost into its own message.',
      'Chains of 3 to 5 agents, domain size 3. Agents are simulated in one process, so this is message-structure privacy only, not cryptographic privacy.',
      'Independent local assignment: each agent minimizes its own unary cost.',
      'Correct iff the total cost equals the brute-force optimum over all joint assignments.',
      'Adopt exact chain or tree messages when the constraint graph is a tree; general graphs need pseudo-tree DPOP, which is not tested here.',
      [dcopCase('h1', true, [[0, 5, 5], [5, 0, 5], [5, 5, 0]], [pen(3, (a, b) => a === b ? 0 : 10), pen(3, (a, b) => a === b ? 0 : 10)]),
        dcopCase('h2', true, Array(4).fill([0, 2, 3]), Array(3).fill(pen(3, (a, b) => a === b ? 6 : 0))),
        dcopCase('c1', false, [[3, 1, 2], [0, 4, 1], [2, 2, 0]], Array(2).fill(pen(3, () => 0))),
        dcopCase('h3', true, Array.from({ length: 5 }, (_, i) => [0, 1, 2].map(v => (i * 7 + v * 3) % 5)),
          Array.from({ length: 4 }, (_, i) => pen(3, (a, b) => ((a + 2 * b + i) % 4) * 2)))]),
    row('09-10', 'Shadow-price capacity coordination',
      'Ascending shadow prices: tasks pick their best positive surplus (value minus price); each over-demanded resource raises its price by 1 until demand fits, with a capacity repair if the budget runs out. This is a heuristic, not an LP dual solver.',
      'At most 3 tasks and 2 resources with integer values, 60 price rounds. The baseline gets one pass.',
      'Per-task unpriced allocation: tasks in order take their best resource with spare capacity.',
      'Correct iff the result is feasible and its welfare equals the brute-force optimum.',
      'Adopt for small capacity-contended placement where an iterative price exchange is acceptable; check optimality per instance because the heuristic is not guaranteed optimal.',
      [spCase('h1', true, { caps: [1, 1], tasks: [[10, 9], [10, 1]] }), spCase('h2', true, { caps: [2, 1], tasks: [[5, 4], [5, 1], [5, 3]] }),
        spCase('c1', false, { caps: [1, 1], tasks: [[5, 1], [1, 5]] }), spCase('h3', true, { caps: [1], tasks: [[3], [7]] })]),
    row('09-11', 'Typed blackboard with independent selection gate',
      'Specialists post typed proposals; an independent gate checks type, endpoints, edge existence, no repeated nodes and avoided nodes, then picks the cheapest valid route (earliest on ties).',
      'One invented 4-node weighted graph, 2 to 3 proposals per slot.',
      'First responder: the earliest proposal of the slot type, without validation.',
      'Correct iff the chosen proposal id (or null) equals a predeclared hand label.',
      'Adopt the gate whenever several specialists may answer; first responder only works when the first answer is trusted.',
      [gateCase('h1', true, 'p2', slot(), [Pr('p1', 1, 'fast', 'ACD'), Pr('p2', 2, 'careful', 'ABD'), Pr('p3', 3, 'direct', 'AD')]),
        gateCase('h2', true, 'p2', slot(), [Pr('p1', 1, 'fast', 'ABCD'), Pr('p2', 2, 'careful', 'ACD')]),
        gateCase('h3', true, 'p3', slot(['B']), [Pr('p1', 1, 'fast', 'ABD'), Pr('p2', 2, 'notes', 'try B', 'note'), Pr('p3', 3, 'careful', 'ACD')]),
        gateCase('c1', false, 'p1', slot(), [Pr('p1', 1, 'fast', 'ABD'), Pr('p2', 2, 'direct', 'AD')]),
        gateCase('h4', true, null, slot(['C']), [Pr('p1', 1, 'fast', 'ACD'), Pr('p2', 2, 'loop', 'ABAD')])]),
    row('13-12', 'Bounded induction from demonstrations',
      'Enumerate integer programs of up to 3 composed primitives (inc, dec, dbl, sq, neg) in fixed order and return the first one consistent with every demonstration.',
      '2 demonstrations per task; held-out inputs are disjoint from training inputs; 155-program bound.',
      'Template constant: return the output of the nearest demonstration input.',
      'Correct iff the output equals a hidden oracle function that is never given to the inducer, or null when the demonstrations contradict each other.',
      'Adopt for small numeric transforms within the DSL; it reports null when no bounded program fits.',
      [indCase('c1', false, DEMO_A, 2, hiddenA(2)), indCase('h1', true, DEMO_A, 7, hiddenA(7)), indCase('h2', true, DEMO_A, 10, hiddenA(10)),
        indCase('h3', true, DEMO_B, 5, hiddenB(5)), indCase('h4', true, DEMO_BAD, 5, null)]),
  ];
}

export function checkRows(rows = symbolicFollowups()) {
  for (const r of rows) {
    const ids = r.cases.map(c => c.id), held = r.cases.filter(c => c.heldOut);
    if (r.cases.length < 3 || held.length < 2 || new Set(ids).size !== ids.length) throw new Error(`bad row ${r.id}`);
    if (held.some(c => c.measurement.inputInTraining)) throw new Error(`leak in ${r.id}`);
  }
  return rows.length;
}
