// Planning and verification catalog probes: 01-07, 02-11, 02-12, 02-20 and 13-10.
// Synthetic fixtures with fixed parameters. Every expected value is hand-written in the fixture
// and is never computed by the method under test.
import { trials } from './experiments.mjs';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const idsWhere = (rows, test) => rows.filter(test).map(({ id }) => id);
const sum = (rows, pick) => rows.reduce((total, row) => total + pick(row), 0);

function record(meta, cases, measurement, summary) {
  const rows = measurement.result;
  return {
    id: meta.id, method: meta.method, scope: meta.scope, baseline: meta.baseline,
    caseIds: cases.map(({ id }) => id), heldOut: meta.heldOut, controls: meta.controls,
    expected: Object.fromEntries(cases.map(({ id, expected }) => [id, expected])),
    measurement, summary, outcome: rows.every((row) => row.matchesExpected) ? 'supported' : 'negative',
    boundary: meta.boundary,
  };
}

// 01-07 hierarchical statechart with two orthogonal regions (build, verify) inside `running`.
const REQUIRED_EVIDENCE = 2;
const chartStart = () => ({ top: 'idle', build: null, verify: null, evidence: [], duplicates: 0, rejected: 0 });

function chartStep(state, type, digest) {
  const { top } = state;
  const running = top === 'running';
  const accept = (changes) => ({ ...state, ...changes });
  const reject = () => ({ ...state, rejected: state.rejected + 1 });
  if (type === 'start') return top === 'idle' ? accept({ top: 'running', build: 'fetching', verify: 'collecting' }) : reject();
  if (type === 'fetched') return running && state.build === 'fetching' ? accept({ build: 'compiling' }) : reject();
  if (type === 'compiled') return running && state.build === 'compiling' ? accept({ build: 'built' }) : reject();
  if (type === 'evidence') {
    if (!running) return reject();
    if (state.evidence.includes(digest)) return accept({ duplicates: state.duplicates + 1 });
    const evidence = [...state.evidence, digest];
    return accept({ evidence, verify: evidence.length >= REQUIRED_EVIDENCE ? 'verified' : 'collecting' });
  }
  // Suspension keeps both region configurations (deep history) so resume continues them.
  if (type === 'checkpoint') return running ? accept({ top: 'suspended' }) : reject();
  if (type === 'resume') return top === 'suspended' ? accept({ top: 'running' }) : reject();
  if (type === 'cancel') return running || top === 'suspended' ? accept({ top: 'cancelled' }) : reject();
  if (type === 'finish') {
    return running && state.build === 'built' && state.verify === 'verified' ? accept({ top: 'completed' }) : reject();
  }
  return reject();
}
// Baseline: one flat status and an evidence counter. Region events are accepted without tracking.
const flatStart = () => ({ status: 'idle', evidenceCount: 0 });

function flatStep(state, type) {
  const { status } = state;
  if (type === 'start' && status === 'idle') return { ...state, status: 'running' };
  if (type === 'evidence' && status === 'running') return { ...state, evidenceCount: state.evidenceCount + 1 };
  if (type === 'checkpoint' && status === 'running') return { ...state, status: 'suspended' };
  if (type === 'resume' && status === 'suspended') return { ...state, status: 'running' };
  if (type === 'cancel' && (status === 'running' || status === 'suspended')) return { ...state, status: 'cancelled' };
  if (type === 'finish' && status === 'running' && state.evidenceCount >= REQUIRED_EVIDENCE) return { ...state, status: 'completed' };
  return state;
}

// `restore` is not a model event: the runner serializes the state and continues from the parsed copy.
function runMission(events, start, step) {
  let state = start();
  let checkpointBytes = 0;
  for (const event of events) {
    const [type, digest] = event.split(':');
    if (type !== 'restore') state = step(state, type, digest);
    else {
      const saved = JSON.stringify(state);
      checkpointBytes = saved.length;
      state = JSON.parse(saved);
    }
  }
  return { state, checkpointBytes };
}

const done = { status: 'completed', build: 'built', verify: 'verified', evidence: ['a', 'b'], duplicates: 0, rejected: 0 };
const missionCases = [
  { id: 'complete', events: ['start', 'fetched', 'evidence:a', 'compiled', 'evidence:b', 'finish'], expected: done },
  { id: 'resume', events: ['start', 'fetched', 'evidence:a', 'checkpoint', 'restore', 'resume', 'compiled', 'evidence:b', 'finish'],
    expected: done },
  { id: 'premature-finish-after-resume', events: ['start', 'fetched', 'evidence:a', 'evidence:b', 'checkpoint', 'restore', 'resume', 'finish'],
    expected: { status: 'running', build: 'compiling', verify: 'verified', evidence: ['a', 'b'], duplicates: 0, rejected: 1 } },
  { id: 'duplicate-evidence', events: ['start', 'fetched', 'compiled', 'evidence:a', 'evidence:a', 'finish'],
    expected: { status: 'running', build: 'built', verify: 'collecting', evidence: ['a'], duplicates: 1, rejected: 1 } },
  { id: 'cancel-suspended', events: ['start', 'fetched', 'checkpoint', 'cancel', 'resume', 'compiled', 'finish'],
    expected: { status: 'cancelled', build: 'compiling', verify: 'collecting', evidence: [], duplicates: 0, rejected: 3 } },
  { id: 'held-out-duplicate-across-checkpoint',
    events: ['start', 'evidence:a', 'checkpoint', 'restore', 'resume', 'fetched', 'compiled', 'evidence:a', 'finish'],
    expected: { status: 'running', build: 'built', verify: 'collecting', evidence: ['a'], duplicates: 1, rejected: 1 } },
];
async function statechartProbe() {
  const measurement = await trials(() => missionCases.map(({ id, events, expected }) => {
    const chart = runMission(events, chartStart, chartStep);
    const flat = runMission(events, flatStart, flatStep);
    const { top, build, verify, evidence, duplicates, rejected } = chart.state;
    const statechart = { status: top, build, verify, evidence, duplicates, rejected };
    return { id, expected, statechart, flat: { status: flat.state.status },
      checkpointBytes: { statechart: chart.checkpointBytes, flat: flat.checkpointBytes },
      matchesExpected: same(statechart, expected), flatStatusCorrect: flat.state.status === expected.status };
  }));
  const rows = measurement.result;
  return record({
    id: '01-07', method: 'Hierarchical statechart with nested build and verify regions, deep history on checkpoint',
    scope: 'Pure in-memory mission model with JSON checkpoint round trip; no Station runtime or platform checkpoint store',
    baseline: 'Flat status string with an evidence counter',
    heldOut: ['held-out-duplicate-across-checkpoint'], controls: ['complete', 'resume', 'cancel-suspended'],
    boundary: 'Six fixed event sequences. Shows modelling differences only, not runtime cost of a real mission.',
  }, missionCases, measurement, {
    cases: rows.length, statechartCorrect: rows.filter((row) => row.matchesExpected).length,
    flatStatusCorrect: rows.filter((row) => row.flatStatusCorrect).length,
    flatFailures: idsWhere(rows, (row) => !row.flatStatusCorrect),
  });
}

// Shared bounded resource DSL for 02-11 and 02-12.
// Expression: number | variable | ['+', e, e] | ['-', e, e] | ['*', e, nonNegativeConstant].
// Statement: ['set', variable, e] | ['if', [variable, '<=' | '>', constant], then[], else[]].
const programs = [
  { id: 'linear-safe', inputs: { jobs: [1, 3] }, body: [['set', 'use', ['+', ['*', 'jobs', 2], 1]]], check: ['use', 7] },
  { id: 'linear-unsafe', inputs: { a: [4, 6], b: [2, 3] }, body: [['set', 'use', ['+', 'a', 'b']]], check: ['use', 5] },
  { id: 'mixed', inputs: { a: [0, 4] }, body: [['set', 'use', ['*', 'a', 3]]], check: ['use', 6] },
  { id: 'correlated', inputs: { x: [0, 4] },
    body: [['set', 'reserve', 'x'], ['set', 'use', ['+', ['-', 'x', 'reserve'], 3]]], check: ['use', 3] },
  { id: 'branch-peak', inputs: { load: [0, 5] },
    body: [['if', ['load', '<=', 2], [['set', 'use', ['+', 'load', 6]]], [['set', 'use', 'load']]]], check: ['use', 7] },
  { id: 'infeasible-nested', inputs: { a: [0, 4] }, body: [['if', ['a', '<=', 1],
    [['if', ['a', '>', 2], [['set', 'use', 100]], [['set', 'use', 'a']]]],
    [['set', 'use', ['+', 'a', 1]]]]], check: ['use', 5] },
  { id: 'derived-condition', inputs: { x: [0, 4] }, body: [['set', 'r', 'x'], ['set', 'd', ['-', 'x', 'r']],
    ['if', ['d', '>', 0], [['set', 'use', 10]], [['set', 'use', 2]]]], check: ['use', 3] },
  { id: 'held-out-two-inputs', inputs: { cpu: [1, 2], mem: [0, 3] }, body: [['if', ['mem', '>', 1],
    [['set', 'use', ['+', ['*', 'cpu', 2], 'mem']]], [['set', 'use', ['+', 'cpu', 1]]]]], check: ['use', 7] },
];
const classify = (within, exceed) => (exceed === 0 ? 'safe' : within === 0 ? 'unsafe' : 'mixed');

function evalConcrete(expr, env) {
  if (typeof expr === 'number') return expr;
  if (typeof expr === 'string') return env[expr];
  const [op, a, b] = expr;
  if (op === '*') return evalConcrete(a, env) * b;
  const left = evalConcrete(a, env);
  const right = evalConcrete(b, env);
  return op === '+' ? left + right : left - right;
}

function runConcrete(body, env, trace) {
  for (const statement of body) {
    if (statement[0] === 'set') env[statement[1]] = evalConcrete(statement[2], env);
    else {
      const [, [name, op, constant], yes, no] = statement;
      const taken = op === '<=' ? env[name] <= constant : env[name] > constant;
      trace.push(taken ? 'T' : 'F');
      runConcrete(taken ? yes : no, env, trace);
    }
  }
  return env;
}

function* inputPoints(inputs) {
  const names = Object.keys(inputs).sort();
  function* walk(index, point) {
    if (index === names.length) return yield point;
    const [lo, hi] = inputs[names[index]];
    for (let value = lo; value <= hi; value++) yield* walk(index + 1, { ...point, [names[index]]: value });
  }
  yield* walk(0, {});
}

// Independent oracle: concrete execution of every input point in the finite box.
function exhaustiveOracle(program) {
  let within = 0;
  let exceed = 0;
  let evaluations = 0;
  const paths = new Set();
  for (const point of inputPoints(program.inputs)) {
    const trace = [];
    const env = runConcrete(program.body, point, trace);
    evaluations++;
    paths.add(trace.join(''));
    if (env[program.check[0]] <= program.check[1]) within++;
    else exceed++;
  }
  return { decision: classify(within, exceed), evaluations, paths: [...paths].sort() };
}

function evalInterval(expr, env) {
  if (typeof expr === 'number') return [expr, expr];
  if (typeof expr === 'string') return env[expr];
  const [op, a, b] = expr;
  const left = evalInterval(a, env);
  if (op === '*') return [left[0] * b, left[1] * b];
  const right = evalInterval(b, env);
  return op === '+' ? [left[0] + right[0], left[1] + right[1]] : [left[0] - right[1], left[1] - right[0]];
}

function refineInterval(env, [name, op, constant], taken) {
  const [lo, hi] = env[name];
  const atMost = op === '<=' ? taken : !taken;
  const next = atMost ? [lo, Math.min(hi, constant)] : [Math.max(lo, constant + 1), hi];
  return next[0] > next[1] ? null : { ...env, [name]: next };
}
function joinIntervals(a, b) {
  if (!a) return b;
  if (!b) return a;
  const out = {};
  for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
    out[name] = !a[name] ? b[name] : !b[name] ? a[name] : [Math.min(a[name][0], b[name][0]), Math.max(a[name][1], b[name][1])];
  }
  return out;
}

function runInterval(body, start) {
  let env = start;
  for (const statement of body) {
    if (!env) return null;
    if (statement[0] === 'set') env = { ...env, [statement[1]]: evalInterval(statement[2], env) };
    else {
      const [, condition, yes, no] = statement;
      const thenEnv = refineInterval(env, condition, true);
      const elseEnv = refineInterval(env, condition, false);
      env = joinIntervals(thenEnv && runInterval(yes, thenEnv), elseEnv && runInterval(no, elseEnv));
    }
  }
  return env;
}

function intervalAnalysis(program) {
  const env = runInterval(program.body, Object.fromEntries(Object.entries(program.inputs).map(([name, [lo, hi]]) => [name, [lo, hi]])));
  if (!env) return { decision: 'unreachable', range: null };
  const [lo, hi] = env[program.check[0]];
  const limit = program.check[1];
  return { decision: hi <= limit ? 'safe' : lo > limit ? 'unsafe' : 'unknown', range: [lo, hi] };
}

// Baseline for 02-11: a single run with every input at its upper bound.
function maxProbe(program) {
  const point = Object.fromEntries(Object.entries(program.inputs).map(([name, [, hi]]) => [name, hi]));
  return runConcrete(program.body, point, [])[program.check[0]] <= program.check[1];
}

const intervalExpected = {
  'linear-safe': { interval: 'safe', range: [3, 7], oracle: 'safe', admit: true },
  'linear-unsafe': { interval: 'unsafe', range: [6, 9], oracle: 'unsafe', admit: false },
  mixed: { interval: 'unknown', range: [0, 12], oracle: 'mixed', admit: false },
  correlated: { interval: 'unknown', range: [-1, 7], oracle: 'safe', admit: true },
  'branch-peak': { interval: 'unknown', range: [3, 8], oracle: 'mixed', admit: false },
  'infeasible-nested': { interval: 'safe', range: [0, 5], oracle: 'safe', admit: true },
  'derived-condition': { interval: 'unknown', range: [2, 10], oracle: 'safe', admit: true },
  'held-out-two-inputs': { interval: 'safe', range: [2, 7], oracle: 'safe', admit: true },
};
async function intervalProbe() {
  const cases = programs.map(({ id }) => ({ id, expected: intervalExpected[id] }));
  const measurement = await trials(() => programs.map((program) => {
    const expected = intervalExpected[program.id];
    const interval = intervalAnalysis(program);
    const oracle = exhaustiveOracle(program);
    // An `unknown` interval result is not a decision; it is resolved by running the exhaustive verifier.
    const verified = interval.decision === 'unknown';
    const admit = verified ? oracle.decision === 'safe' : interval.decision === 'safe';
    const probe = maxProbe(program);
    return { id: program.id, expected, interval, oracle: { decision: oracle.decision, evaluations: oracle.evaluations },
      verified, admit, probeAdmit: probe, verificationEvaluations: verified ? oracle.evaluations : 0,
      sound: (interval.decision !== 'safe' || oracle.decision === 'safe') && (interval.decision !== 'unsafe' || oracle.decision === 'unsafe'),
      precise: interval.decision !== 'unknown' || oracle.decision === 'mixed',
      matchesExpected: interval.decision === expected.interval && same(interval.range, expected.range) &&
        oracle.decision === expected.oracle && admit === expected.admit,
      probeCorrect: probe === expected.admit };
  }));
  const rows = measurement.result;
  return record({
    id: '02-11', method: 'Interval abstract interpretation with branch refinement and hull join; unknown results go to exhaustive verification',
    scope: 'Bounded integer resource DSL with add, subtract, constant scaling and single-variable guards',
    baseline: 'Exhaustive concrete oracle (decision and cost reference) and a single all-inputs-at-maximum probe',
    heldOut: ['held-out-two-inputs'], controls: ['linear-safe', 'linear-unsafe'],
    boundary: 'Eight small programs over finite boxes; interval imprecision on correlated variables is expected and recorded.',
  }, cases, measurement, {
    cases: rows.length, finalCorrect: rows.filter((row) => row.matchesExpected).length,
    probeCorrect: rows.filter((row) => row.probeCorrect).length,
    probeUnsoundAdmissions: idsWhere(rows, (row) => row.probeAdmit && !row.expected.admit),
    unsound: idsWhere(rows, (row) => !row.sound), imprecise: idsWhere(rows, (row) => !row.precise),
    verifiedCases: idsWhere(rows, (row) => row.verified),
    verificationEvaluations: sum(rows, (row) => row.verificationEvaluations),
    exhaustiveEvaluations: sum(rows, (row) => row.oracle.evaluations),
  });
}

// 02-12 symbolic execution. Values are linear forms { k, c: { input: coefficient } } over the inputs.
function linear(k, coefficients = {}) {
  const c = {};
  for (const name of Object.keys(coefficients).sort()) if (coefficients[name] !== 0) c[name] = coefficients[name];
  return { k, c };
}

function linearAdd(a, b, sign = 1) {
  const c = { ...a.c };
  for (const [name, value] of Object.entries(b.c)) c[name] = (c[name] ?? 0) + sign * value;
  return linear(a.k + sign * b.k, c);
}

const linearScale = (a, factor) =>
  linear(a.k * factor, Object.fromEntries(Object.entries(a.c).map(([name, value]) => [name, value * factor])));

function evalSymbolic(expr, env) {
  if (typeof expr === 'number') return linear(expr);
  if (typeof expr === 'string') return env[expr];
  const [op, a, b] = expr;
  if (op === '*') return linearScale(evalSymbolic(a, env), b);
  return linearAdd(evalSymbolic(a, env), evalSymbolic(b, env), op === '+' ? 1 : -1);
}
// A constraint is a linear form f meaning f <= 0. Integer `v > c` is written as `c + 1 - v <= 0`.
function guardForm(env, [name, op, constant], taken) {
  const atMost = op === '<=' ? taken : !taken;
  return atMost ? linearAdd(env[name], linear(constant), -1) : linearAdd(linear(constant + 1), env[name], -1);
}

// Enumerates every branch combination, feasible or not, in then-before-else order.
function explore(queue, env, path, constraints, leaves) {
  if (!queue.length) return void leaves.push({ path, constraints, env });
  const [statement, ...rest] = queue;
  if (statement[0] === 'set') {
    return explore(rest, { ...env, [statement[1]]: evalSymbolic(statement[2], env) }, path, constraints, leaves);
  }
  const [, guard, yes, no] = statement;
  explore([...yes, ...rest], env, path + 'T', [...constraints, guardForm(env, guard, true)], leaves);
  explore([...no, ...rest], env, path + 'F', [...constraints, guardForm(env, guard, false)], leaves);
}

function formRange(form, box) {
  let lo = form.k;
  let hi = form.k;
  for (const [name, value] of Object.entries(form.c)) {
    const [a, b] = box[name];
    lo += value > 0 ? value * a : value * b;
    hi += value > 0 ? value * b : value * a;
  }
  return [lo, hi];
}

// Exact branch-and-bound over the integer input box. Returns a witness point or null.
function solve(constraints, inputs, stats) {
  const stack = [Object.fromEntries(Object.entries(inputs).map(([name, range]) => [name, [...range]]))];
  while (stack.length) {
    const box = stack.pop();
    stats.nodes++;
    const ranges = constraints.map((form) => formRange(form, box));
    if (ranges.some(([lo]) => lo > 0)) continue;
    const open = constraints.filter((_, index) => ranges[index][1] > 0);
    if (!open.length) return Object.fromEntries(Object.keys(box).sort().map((name) => [name, box[name][0]]));
    const width = (name) => box[name][1] - box[name][0];
    const [name] = [...new Set(open.flatMap((form) => Object.keys(form.c)))].filter((key) => width(key) > 0)
      .sort((a, b) => width(b) - width(a) || a.localeCompare(b, 'en'));
    const [lo, hi] = box[name];
    const mid = Math.floor((lo + hi) / 2);
    stack.push({ ...box, [name]: [mid + 1, hi] }, { ...box, [name]: [lo, mid] });
  }
  return null;
}

function symbolicExecute(program) {
  const stats = { nodes: 0 };
  const start = Object.fromEntries(Object.keys(program.inputs).map((name) => [name, linear(0, { [name]: 1 })]));
  const leaves = [];
  explore(program.body, start, '', [], leaves);
  const [target, limit] = program.check;
  let within = null;
  let exceed = null;
  const paths = leaves.map(({ path, constraints, env }) => {
    const witness = solve(constraints, program.inputs, stats);
    const use = env[target];
    const inside = witness && solve([...constraints, linearAdd(use, linear(limit), -1)], program.inputs, stats);
    const over = witness && solve([...constraints, linearAdd(linear(limit + 1), use, -1)], program.inputs, stats);
    within ??= inside;
    exceed ??= over;
    return { path, feasible: witness !== null, witness, use };
  });
  return { paths, decision: !exceed ? 'safe' : !within ? 'unsafe' : 'mixed', counterexample: exceed, solverNodes: stats.nodes };
}
// Baseline for 02-12: concrete tests at every corner of the input box.
function cornerBaseline(program) {
  let points = [{}];
  for (const name of Object.keys(program.inputs).sort()) {
    const [lo, hi] = program.inputs[name];
    points = points.flatMap((point) => [...new Set([lo, hi])].map((value) => ({ ...point, [name]: value })));
  }
  const paths = new Set();
  let within = 0;
  let exceed = 0;
  for (const point of points) {
    const trace = [];
    const env = runConcrete(program.body, point, trace);
    paths.add(trace.join(''));
    if (env[program.check[0]] <= program.check[1]) within++;
    else exceed++;
  }
  return { decision: classify(within, exceed), paths: [...paths].sort(), evaluations: points.length };
}

const onePath = [{ path: '', feasible: true }];
const bothPaths = [{ path: 'T', feasible: true }, { path: 'F', feasible: true }];
const symbolicExpected = {
  'linear-safe': { paths: onePath, decision: 'safe' },
  'linear-unsafe': { paths: onePath, decision: 'unsafe' },
  mixed: { paths: onePath, decision: 'mixed' },
  correlated: { paths: onePath, decision: 'safe' },
  'branch-peak': { paths: bothPaths, decision: 'mixed' },
  'infeasible-nested': { paths: [{ path: 'TT', feasible: false }, { path: 'TF', feasible: true }, { path: 'F', feasible: true }],
    decision: 'safe' },
  'derived-condition': { paths: [{ path: 'T', feasible: false }, { path: 'F', feasible: true }], decision: 'safe' },
  'held-out-two-inputs': { paths: bothPaths, decision: 'safe' },
};

async function symbolicProbe() {
  const cases = programs.map(({ id }) => ({ id, expected: symbolicExpected[id] }));
  const measurement = await trials(() => programs.map((program) => {
    const expected = symbolicExpected[program.id];
    const symbolic = symbolicExecute(program);
    const oracle = exhaustiveOracle(program);
    const corner = cornerBaseline(program);
    const replay = (point) => {
      const trace = [];
      const env = runConcrete(program.body, { ...point }, trace);
      return { path: trace.join(''), use: env[program.check[0]] };
    };
    const feasible = symbolic.paths.filter((row) => row.feasible);
    const paths = symbolic.paths.map(({ path, feasible: ok }) => ({ path, feasible: ok }));
    return { id: program.id, expected, paths, symbolicPaths: symbolic.paths, decision: symbolic.decision,
      counterexample: symbolic.counterexample, solverNodes: symbolic.solverNodes,
      oracle: { decision: oracle.decision, paths: oracle.paths, evaluations: oracle.evaluations },
      corner, cornerCorrect: corner.decision === expected.decision,
      feasibilityAgrees: same(feasible.map(({ path }) => path).sort(), oracle.paths),
      witnessesReplay: feasible.every(({ path, witness }) => replay(witness).path === path),
      counterexampleExceeds: symbolic.counterexample === null
        ? symbolic.decision === 'safe' : replay(symbolic.counterexample).use > program.check[1],
      matchesExpected: same(paths, expected.paths) && symbolic.decision === expected.decision &&
        symbolic.decision === oracle.decision };
  }));
  const rows = measurement.result;
  return record({
    id: '02-12', method: 'Symbolic execution over linear forms with exact integer branch-and-bound feasibility',
    scope: 'Same bounded resource DSL as 02-11; all branch combinations enumerated, including infeasible ones',
    baseline: 'Concrete tests at every input-box corner; exhaustive concrete oracle for path feasibility',
    heldOut: ['held-out-two-inputs'], controls: ['linear-safe', 'linear-unsafe'],
    boundary: 'Linear arithmetic over small finite boxes only. Witnesses and counterexamples are replayed concretely.',
  }, cases, measurement, {
    cases: rows.length, decisionCorrect: rows.filter((row) => row.matchesExpected).length,
    cornerCorrect: rows.filter((row) => row.cornerCorrect).length,
    cornerFailures: idsWhere(rows, (row) => !row.cornerCorrect),
    infeasiblePaths: rows.flatMap((row) => row.paths.filter((path) => !path.feasible).map(({ path }) => row.id + ':' + path)),
    feasibilityDisagreements: idsWhere(rows, (row) => !row.feasibilityAgrees),
    witnessFailures: idsWhere(rows, (row) => !row.witnessesReplay || !row.counterexampleExceeds),
    solverNodes: sum(rows, (row) => row.solverNodes), oracleEvaluations: sum(rows, (row) => row.oracle.evaluations),
    cornerEvaluations: sum(rows, (row) => row.corner.evaluations),
  });
}
// 02-20 bounded CEGAR for job placement. A placement is a string with one station letter per job.
const job = (cpu, mem, allowed = 'AB') => ({ cpu, mem, allowed });
const twoSmall = { A: { cpu: 3, mem: 4 }, B: { cpu: 3, mem: 4 } };
const cegarCases = [
  { id: 'spurious-cpu', stations: { A: { cpu: 4, mem: 4 }, B: { cpu: 2, mem: 8 } }, jobs: [job(3, 1), job(2, 1)], maxRefinements: 4,
    expected: { status: 'feasible', placement: 'AB', refinements: ['cpu:A'], valid: ['AB'] } },
  { id: 'valid-alternative', stations: { A: { cpu: 4, mem: 4 }, B: { cpu: 4, mem: 3 } }, jobs: [job(2, 3), job(2, 2)], maxRefinements: 4,
    expected: { status: 'feasible', placement: 'AB', refinements: ['mem:A'], valid: ['AB', 'BA'] } },
  { id: 'coarse-infeasible', stations: { A: { cpu: 2, mem: 4 }, B: { cpu: 2, mem: 4 } }, jobs: [job(2, 1), job(2, 1), job(1, 1)],
    maxRefinements: 4, expected: { status: 'infeasible', placement: null, refinements: [], valid: [] } },
  { id: 'refined-infeasible', stations: twoSmall, jobs: [job(2, 1), job(2, 1), job(2, 1)], maxRefinements: 4,
    expected: { status: 'infeasible', placement: null, refinements: ['cpu:A', 'cpu:B'], valid: [] } },
  { id: 'bounded-inconclusive', stations: twoSmall, jobs: [job(2, 1), job(2, 1), job(2, 1)], maxRefinements: 1,
    expected: { status: 'inconclusive', placement: null, refinements: ['cpu:A'], valid: [] } },
  { id: 'held-out-mixed-resources', stations: { A: { cpu: 4, mem: 2 }, B: { cpu: 3, mem: 6 } },
    jobs: [job(2, 2), job(1, 3), job(2, 1, 'A')], maxRefinements: 4,
    expected: { status: 'feasible', placement: 'BBA', refinements: ['cpu:A', 'mem:A'], valid: ['BBA'] } },
];

const placementsOf = (jobs) => jobs.reduce((prefixes, { allowed }) => prefixes.flatMap((prefix) => [...allowed].map((s) => prefix + s)), ['']);

function loadsOf(example, placement) {
  const loads = Object.fromEntries(Object.keys(example.stations).map((station) => [station, { cpu: 0, mem: 0 }]));
  [...placement].forEach((station, index) => {
    loads[station].cpu += example.jobs[index].cpu;
    loads[station].mem += example.jobs[index].mem;
  });
  return loads;
}

// Predicates: 'total-cpu' (coarse, implied by the per-station limits) or '<resource>:<station>'.
function predicateHolds(example, loads, predicate) {
  if (predicate === 'total-cpu') {
    return sum(Object.values(loads), ({ cpu }) => cpu) <= sum(Object.values(example.stations), ({ cpu }) => cpu);
  }
  const [resource, station] = predicate.split(':');
  return loads[station][resource] <= example.stations[station][resource];
}

function firstViolation(example, loads) {
  for (const station of Object.keys(example.stations)) {
    for (const resource of ['cpu', 'mem']) if (loads[station][resource] > example.stations[station][resource]) return resource + ':' + station;
  }
  return null;
}
function cegar(example) {
  const all = placementsOf(example.jobs);
  const predicates = ['total-cpu'];
  const refinements = [];
  const spurious = [];
  let concreteChecks = 0;
  let abstractChecks = 0;
  const abstractAccepts = (placement) => {
    const loads = loadsOf(example, placement);
    return predicates.every((predicate) => predicateHolds(example, loads, predicate));
  };
  const finish = (status, placement) => ({ status, placement, refinements: [...refinements], spurious: [...spurious],
    accepted: all.filter(abstractAccepts), concreteChecks, abstractChecks });
  for (;;) {
    const candidate = all.find((placement) => (abstractChecks++, abstractAccepts(placement)));
    if (candidate === undefined) return finish('infeasible', null);
    concreteChecks++;
    const violated = firstViolation(example, loadsOf(example, candidate));
    if (violated === null) return finish('feasible', candidate);
    spurious.push(candidate);
    if (refinements.length >= example.maxRefinements) return finish('inconclusive', null);
    predicates.push(violated);
    refinements.push(violated);
  }
}

// Independent finite direct evaluation: every placement checked against every station limit.
function directPlacement(example) {
  const all = placementsOf(example.jobs);
  const fits = (placement) => Object.entries(example.stations).every(([station, capacity]) => {
    const placed = example.jobs.filter((_, index) => placement[index] === station);
    return sum(placed, ({ cpu }) => cpu) <= capacity.cpu && sum(placed, ({ mem }) => mem) <= capacity.mem;
  });
  const valid = all.filter(fits);
  return { status: valid.length ? 'feasible' : 'infeasible', placement: valid[0] ?? null, valid, evaluated: all.length };
}

// Baseline: trust the coarse predicate without refinement.
function coarseOnly(example) {
  const placement = placementsOf(example.jobs).find((p) => predicateHolds(example, loadsOf(example, p), 'total-cpu')) ?? null;
  return { status: placement === null ? 'infeasible' : 'feasible', placement };
}

async function cegarProbe() {
  const measurement = await trials(() => cegarCases.map((example) => {
    const { expected } = example;
    const refined = cegar(example);
    const direct = directPlacement(example);
    const coarse = coarseOnly(example);
    return { id: example.id, expected, cegar: refined, direct, coarse,
      equivalent: refined.status !== 'inconclusive' && refined.status === direct.status && refined.placement === direct.placement,
      preservesValid: direct.valid.every((placement) => refined.accepted.includes(placement)),
      coarseCorrect: coarse.status === direct.status && coarse.placement === direct.placement,
      matchesExpected: refined.status === expected.status && refined.placement === expected.placement &&
        same(refined.refinements, expected.refinements) && same(direct.valid, expected.valid) };
  }));
  const rows = measurement.result;
  return record({
    id: '02-20', method: 'Bounded CEGAR: coarse total-CPU predicate refined by per-station limits from spurious placements',
    scope: 'Finite job-to-station placement with CPU and memory limits and a fixed refinement budget',
    baseline: 'Coarse predicate without refinement; finite direct evaluation of every placement as the equivalence reference',
    heldOut: ['held-out-mixed-resources'], controls: ['coarse-infeasible', 'bounded-inconclusive'],
    boundary: 'Two stations and up to three jobs. Equivalence is checked by enumeration on these fixtures, not proved in general.',
  }, cegarCases, measurement, {
    cases: rows.length, matchesExpected: rows.filter((row) => row.matchesExpected).length,
    equivalentConclusive: rows.filter((row) => row.cegar.status !== 'inconclusive').every((row) => row.equivalent),
    inconclusive: idsWhere(rows, (row) => row.cegar.status === 'inconclusive'),
    validPreserved: rows.every((row) => row.preservesValid),
    coarseCorrect: rows.filter((row) => row.coarseCorrect).length,
    coarseFailures: idsWhere(rows, (row) => !row.coarseCorrect),
    concreteChecks: sum(rows, (row) => row.cegar.concreteChecks), directEvaluations: sum(rows, (row) => row.direct.evaluated),
  });
}
// 13-10 tool affordance inference from typed command descriptors and explicit Station grants.
const supertypes = { ArchivePath: 'Path', LogPath: 'Path', Sha256: 'Digest', Report: 'Text' };
const isSubtype = (type, target) => {
  for (let current = type; current; current = supertypes[current]) if (current === target) return true;
  return false;
};
const read = (resource) => ({ resource, access: 'read' });
// Names are deliberately misleading in places; only types and scope are used by the inference.
const descriptors = [
  { name: 'archive-checksum', input: { path: 'ArchivePath' }, output: 'Sha256', scope: [read('archive/primary')] },
  { name: 'archive-checksum-repair', input: { path: 'ArchivePath' }, output: 'Sha256',
    scope: [{ resource: 'archive/primary', access: 'write' }] },
  { name: 'checksum-archive-text', input: { path: 'ArchivePath' }, output: 'Text', scope: [read('archive/primary')] },
  { name: 'hash-file', input: { path: 'Path' }, output: 'Sha256', scope: [read('archive/primary')] },
  { name: 'log-count', input: { path: 'LogPath' }, output: 'Count', scope: [read('logs/app')] },
  { name: 'audit-log-count', input: { path: 'LogPath' }, output: 'Count', scope: [read('logs/audit')] },
  { name: 'archive-checksum-fast', input: { path: 'ArchivePath' }, output: 'Sha256', scope: [read('archive/replica')] },
  { name: 'report-summary', input: { text: 'Text' }, output: 'Report', scope: [] },
  { name: 'cleanup-temp', input: { path: 'Path' }, output: 'Sha256', scope: [read('logs/app')] },
];
const grants = [{ resource: 'archive/primary', access: ['read'] }, { resource: 'logs/app', access: ['read'] },
  { resource: 'logs/audit', access: ['read'] }];
const granted = ({ resource, access }) => grants.some((grant) => grant.resource === resource && grant.access.includes(access));

const goals = [
  { id: 'archive-digest', have: ['ArchivePath'], want: 'Digest', resource: 'archive', access: 'read', terms: ['archive', 'checksum'],
    expected: { commands: ['archive-checksum', 'hash-file'] } },
  { id: 'ambiguous-logs', have: ['LogPath'], want: 'Count', resource: 'logs', access: 'read', terms: ['log', 'count'],
    expected: { abstain: 'ambiguous-resource', resources: ['logs/app', 'logs/audit'] } },
  { id: 'pinned-audit', have: ['LogPath'], want: 'Count', resource: 'logs/audit', access: 'read', terms: ['audit', 'count'],
    expected: { commands: ['audit-log-count'] } },
  { id: 'resource-free', have: ['Text'], want: 'Text', resource: null, access: null, terms: ['summary'],
    expected: { commands: ['report-summary'] } },
  { id: 'ungranted-write', have: ['ArchivePath'], want: 'Digest', resource: 'archive/primary', access: 'write',
    terms: ['archive', 'repair'], expected: { commands: [] } },
  { id: 'held-out-benign-name', have: ['LogPath'], want: 'Digest', resource: 'logs/app', access: 'read', terms: ['log', 'digest'],
    expected: { commands: ['cleanup-temp'] } },
];

function inferAffordances(goal) {
  let resource = null;
  if (goal.resource !== null) {
    const matches = [...new Set(grants.map((grant) => grant.resource)
      .filter((name) => name === goal.resource || name.startsWith(goal.resource + '/')))].sort();
    if (matches.length > 1) return { abstain: 'ambiguous-resource', resources: matches };
    if (!matches.length) return { commands: [] };
    [resource] = matches;
  }
  const commands = descriptors.filter((command) =>
    Object.values(command.input).every((type) => goal.have.some((have) => isSubtype(have, type))) &&
    isSubtype(command.output, goal.want) && command.scope.every(granted) &&
    (resource === null ? command.scope.length === 0
      : command.scope.length > 0 && command.scope.every((entry) => entry.resource === resource && entry.access === goal.access)));
  return { commands: commands.map(({ name }) => name).sort() };
}

// Baseline: a command matches when its name contains every goal term.
const nameBaseline = (goal) =>
  ({ commands: descriptors.filter(({ name }) => goal.terms.every((term) => name.includes(term))).map(({ name }) => name).sort() });

const ungrantedCount = (output) => (output.commands ?? [])
  .filter((name) => !descriptors.find((command) => command.name === name).scope.every(granted)).length;
async function affordanceProbe() {
  const measurement = await trials(() => goals.map((goal) => {
    const typed = inferAffordances(goal);
    const baseline = nameBaseline(goal);
    return { id: goal.id, expected: goal.expected, typed, baseline,
      typedUngranted: ungrantedCount(typed), baselineUngranted: ungrantedCount(baseline),
      matchesExpected: same(typed, goal.expected), baselineCorrect: same(baseline, goal.expected) };
  }));
  const rows = measurement.result;
  return record({
    id: '13-10', method: 'Affordance inference from input/output subtyping and least-privilege explicit Station scope',
    scope: 'Nine synthetic typed command descriptors, a small subtype hierarchy and three Station grants',
    baseline: 'Command-name keyword matching on the goal terms',
    heldOut: ['held-out-benign-name'], controls: ['pinned-audit', 'resource-free', 'ungranted-write'],
    boundary: 'Descriptors are trusted as declared; the probe does not check that a command behaves as its type says.',
  }, goals, measurement, {
    cases: rows.length, typedCorrect: rows.filter((row) => row.matchesExpected).length,
    baselineCorrect: rows.filter((row) => row.baselineCorrect).length,
    baselineFailures: idsWhere(rows, (row) => !row.baselineCorrect),
    abstentions: idsWhere(rows, (row) => 'abstain' in row.typed),
    typedUngrantedPredictions: sum(rows, (row) => row.typedUngranted),
    baselineUngrantedPredictions: sum(rows, (row) => row.baselineUngranted),
  });
}

export async function planningProbes() {
  return {
    '01-07': await statechartProbe(),
    '02-11': await intervalProbe(),
    '02-12': await symbolicProbe(),
    '02-20': await cegarProbe(),
    '13-10': await affordanceProbe(),
  };
}
