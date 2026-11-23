import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkSchedule, associativeMemory, evidenceRevision, graphSearch, policies, retrieval, ruleGate, schedules, scheduling } from './catalog/experiments.mjs';
import { boundedAssignment, boundedSynthesis, decisionUnderUncertainty, deduction, distributionShift, lifecycleBench, replicaMerge, utility } from './catalog/additional.mjs';
import { allocateByContract, bayesianSignals, causalControls, finiteModelCheck, mutationChecks,
  partialOrder, rollingController, rollouts } from './catalog/cpu-probes.mjs';
import { cognitiveProbes } from './catalog/cognitive-probes.mjs';
import { placementSearch } from './catalog/placement-search.mjs';
import { verifyMaintenanceFinding, verifyRun } from '../sdk/index.js';
import { recordDigest } from '../src/custody.js';
import { choiceAblation, declarationModel, grammarProbes, minimizeTrace } from './catalog/quality-probes.mjs';

const args = parseArgs({ options: Object.fromEntries(
  ['out', 'catalog', 'release-log', 'solver-python', 'solver-deps', 'classical-deps', 'model-evidence', 'repair-evidence', 'commit']
    .map((key) => [key, { type: 'string' }])),
}).values;
if (!args.out) throw Error('Provide --out for a new catalog benchmark evidence file.');
if ((args['solver-deps'] || args['classical-deps']) && !args['solver-python']) throw Error('Set the Python interpreter for the selected solver dependencies.');
const source = fs.readFileSync(args.catalog ?? new URL('../fixtures/ai-architecture-catalog.csv', import.meta.url));
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

function readRows(input) {
  const table = [];
  let row = [];
  let field = '';
  let quoted = false;
  const contents = input.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  for (let i = 0; i < contents.length; i++) {
    const c = contents[i];
    if (c === '"') {
      if (quoted && contents[i + 1] === '"') { field += c; i++; }
      else if (quoted || field.length === 0) quoted = !quoted;
      else throw Error('Unexpected CSV quote.');
    } else if (!quoted && (c === ',' || c === '\n')) {
      row.push(field);
      field = '';
      if (c === '\n') { table.push(row); row = []; }
    } else field += c;
  }
  if (quoted) throw Error('The last CSV field was unfinished.');
  if (field || row.length) table.push([...row, field]);
  const header = table.shift();
  if (header.join(',') !== 'id,category,name,score,maturity,compute,effort,risk,application' ||
      table.length !== 299 || table.some((row) => row.length !== header.length || !/^\d{2}-\d{2}$/.test(row[0])) ||
      new Set(table.map(([id]) => id)).size !== 299) throw Error('The input is not the complete, unique 299-entry catalog.');
  return table.map((row) => Object.fromEntries(header.map((field, i) => [field, row[i]])));
}

const rows = readRows(source.toString('utf8'));
const raw = {
  aStar: await graphSearch(1),
  weightedAStar: await graphSearch(2),
  lifecycle: await lifecycleBench(),
  utility: await utility(),
  uncertainty: await decisionUnderUncertainty(),
  rules: await ruleGate(),
  deduction: await deduction(),
  retrieval: await retrieval(),
  evidence: await evidenceRevision(),
  hdc: await associativeMemory(),
  merge: await replicaMerge(),
  schedules: await scheduling(),
  synthesis: await boundedSynthesis(),
  drift: await distributionShift(),
  annealing: await boundedAssignment(),
  uct: await rollouts(),
  protocol: await finiteModelCheck(),
  partialOrder: await partialOrder(),
  horizon: await rollingController(),
  bayesian: await bayesianSignals(),
  causal: await causalControls(),
  mutation: await mutationChecks(),
  contract: await allocateByContract(),
  cognitive: await cognitiveProbes(),
  placementSearch: await placementSearch(),
  grammar: await grammarProbes(),
  minimization: await minimizeTrace(),
  lifecycleModel: await declarationModel(),
  ablation: await choiceAblation(),
};
if (args['solver-deps']) {
  const started = performance.now();
  const result = spawnSync(args['solver-python'], [
    fileURLToPath(new URL('./catalog/solvers.py', import.meta.url)), path.resolve(args['solver-deps']),
  ], { input: JSON.stringify({ schedules, policies }), encoding: 'utf8', timeout: 25000, maxBuffer: 1024 * 1024, windowsHide: true });
  if (result.status !== 0) raw.solverGap = (result.stderr || result.error?.message || 'Solver process failed.').slice(0, 1800);
  else {
    raw.solvers = JSON.parse(result.stdout);
    raw.solvers.processElapsedMicros = Math.round((performance.now() - started) * 1000);
    for (const fixture of raw.solvers.cpSat) {
      fixture.independentFeasibility = fixture.samples.every(({ result }) => checkSchedule(schedules.find(({ id }) => id === fixture.id), result));
    }
  }
}
if (args['classical-deps']) {
  const started = performance.now();
  const result = spawnSync(args['solver-python'], [
    fileURLToPath(new URL('./catalog/classical.py', import.meta.url)), path.resolve(args['classical-deps']),
  ], { encoding: 'utf8', timeout: 12000, maxBuffer: 1024 * 1024, windowsHide: true });
  if (result.status !== 0) raw.classicalGap = (result.stderr || result.error?.message || 'Classical solver process failed.').slice(0, 1800);
  else {
    raw.classical = JSON.parse(result.stdout);
    raw.classical.processElapsedMicros = Math.round((performance.now() - started) * 1000);
  }
}

const sources = {
  '01-01': 'https://www.cs.umd.edu/~nau/papers/nau2003shop2.pdf',
  '01-03': 'https://github.com/aibasel/pyperplan',
  '01-09': 'https://ai.stanford.edu/~nilsson/OnlinePubs-Nils/PublishedPapers/astar.pdf',
  '01-12': 'https://developers.google.com/optimization/scheduling/job_shop',
  '02-04': 'https://microsoft.github.io/z3guide/docs/logic/propositional-logic/',
  '02-05': 'https://microsoft.github.io/z3guide/docs/logic/basiccommands/',
  '02-06': 'https://developers.google.com/optimization/scheduling/job_shop',
  '02-08': 'https://potassco.org/clingo/',
  '02-17': 'https://potassco.org/guide/language/',
  '03-14': 'https://cdn.aaai.org/AAAI/1990/AAAI90-164.pdf',
  '03-16': 'https://arxiv.org/abs/cs/0004001',
  '03-17': 'https://www.sciencedirect.com/science/article/pii/S0019995864902232',
  '04-09': 'https://doi.org/10.1561/1500000019',
  '04-12': 'https://doi.org/10.1007/s12559-009-9009-8',
  '04-14': 'https://webarchive.di.uminho.pt/haslab.uminho.pt/cbm/publications/conflict-free-replicated-data-types.html',
  '06-02': 'https://arxiv.org/abs/2310.03714',
  '06-05': 'https://research.google/pubs/alphaevolve-a-coding-agent-for-scientific-and-algorithmic-discovery/',
  '06-07': 'https://arxiv.org/abs/2505.22954',
  '06-25': 'https://arxiv.org/abs/cs/0309048',
  '09-04': 'https://raft.github.io/raft.pdf',
  '09-06': 'https://webarchive.di.uminho.pt/haslab.uminho.pt/cbm/publications/conflict-free-replicated-data-types.html',
  '10-04': 'https://arxiv.org/abs/2312.00752',
  '10-14': 'https://platform.claude.com/docs/en/build-with-claude/prompt-caching',
  '12-01': 'https://doi.org/10.1007/s12559-009-9009-8',
  '15-01': 'https://arxiv.org/abs/cs/0309048',
  '15-02': 'https://arxiv.org/abs/cs/0004001',
  '15-03': 'https://www.sciencedirect.com/science/article/pii/S0019995864902232',
};

const measured = new Map();
function note(id, reference, observation, evidence = 'measured', scope = 'bounded fixtures') {
  if (measured.has(id)) throw Error('Duplicate evidence mapping for ' + id);
  measured.set(id, { evidence, scope, reference, observation });
}
function count(entries, predicate) { return entries.filter(predicate).length; }
const routeSummary = (data) => ({
  matchedOptimal: count(data.result, ({ correct }) => correct), cases: data.result.length,
  visitedCandidate: data.result.reduce((sum, { candidate }) => sum + candidate.expanded, 0),
  visitedBaseline: data.result.reduce((sum, { baseline }) => sum + baseline.expanded, 0),
});
note('01-05', 'raw.lifecycle', { correct: count(raw.lifecycle.result, ({ reactive, expected }) => reactive === expected) },
  'measured-surrogate', 'ordered reactive policy, no behavior-tree library');
note('01-06', 'raw.lifecycle', { correct: count(raw.lifecycle.result, ({ fsm, expected }) => fsm === expected),
  resumed: count(raw.lifecycle.result, ({ resumed, expected }) => resumed === expected) });
note('01-08', 'raw.utility', { candidate: count(raw.utility.result, (x) => x.eligibleUtility === x.expected),
  baseline: count(raw.utility.result, (x) => x.naive === x.expected) });
note('01-09', 'raw.aStar', routeSummary(raw.aStar));
note('01-10', 'raw.weightedAStar', routeSummary(raw.weightedAStar), 'measured-surrogate', 'weighted A* only, without anytime improvement');
note('01-11', 'raw.uct', { batches: raw.uct.result.length,
  optimalChoices: raw.uct.result.map((x) => count(x.candidate, (entry) => entry.selected === x.expected)) },
'measured', 'two-step finite UCT tree against a fixed routing policy');
note('01-13', 'raw.uncertainty', { evaluatedBranches: raw.uncertainty.result.length }, 'measured-surrogate', 'one probe with two outcomes');
note('01-14', 'raw.partialOrder', { ...raw.partialOrder.result }, 'measured-surrogate', 'execute independent steps from a fixed dependency plan');
note('01-15', 'raw.horizon', { adaptive: count(raw.horizon.result, (x) => x.selected === x.expected),
  pinned: count(raw.horizon.result, (x) => x.baseline === x.expected) }, 'measured-surrogate', 'one-step re-optimization using measured availability');
note('01-16', 'raw.uncertainty', { affordableProbeCases: count(raw.uncertainty.result, (x) => x.analytic === 'probe') },
  'measured-surrogate', 'single-step belief model with a perfect probe');
note('01-17', 'raw.uncertainty', { sampledAgreement: count(raw.uncertainty.result, (x) => x.sampled === x.analytic) },
  'measured-surrogate', 'one-step finite expected-cost choice, no general POMDP solver');
note('02-01', 'raw.rules', { correct: count(raw.rules.result, (x) => x.membership === x.expected) });
note('02-02', 'raw.deduction', { correct: count(raw.deduction.result, (x) => JSON.stringify(x.closure) === JSON.stringify(x.expected)) },
  'measured-surrogate', 'fixed transitive relation, no Datalog engine');
note('02-14', 'raw.protocol', raw.protocol.result, 'measured-surrogate', 'finite model for a single effect and two holders');
note('02-19', 'raw.causal', { correctlyDiagnosed: count(raw.causal.result, (x) => x.intervention === x.expected),
  baseline: count(raw.causal.result, (x) => x.correlatedBaseline === x.expected) },
'measured-surrogate', 'fixed synthetic causal model with observed intervention outcomes');
note('03-13', 'raw.bayesian', { posterior: count(raw.bayesian.result, (x) => x.decision === x.actual),
  lastSignal: count(raw.bayesian.result, (x) => x.baseline === x.actual) },
'measured-surrogate', 'one hidden variable and known independent observation likelihoods');
note('04-03', 'raw.evidence', { replays: count(raw.evidence.result, (x) => JSON.stringify(x.snapshot) === JSON.stringify(x.rehydrated)) });
note('04-09', 'raw.retrieval', { ...raw.retrieval.firstMatches, fixtures: raw.retrieval.fixtures.length }, 'measured', 'signed packaged controllers in QuickJS');
for (const id of ['04-12', '12-01']) note(id, 'raw.hdc', { hdc: count(raw.hdc.result, (x) => x.hdc === x.expected),
  overlap: count(raw.hdc.result, (x) => x.overlap === x.expected), fixtures: raw.hdc.result.length },
'measured-surrogate', '512-bit CPU associative memory, no optimizing hardware');
for (const id of ['04-14', '09-06']) note(id, 'raw.merge', { converges: new Set(raw.merge.result.map(({ digest }) => digest)).size === 1 },
  'measured-surrogate', 'last-writer map merge under permutations, no Station replication service');
note('04-15', 'raw.evidence', { revision: count(raw.evidence.result, (x) => x.snapshot.answer === x.expected),
  latest: count(raw.evidence.result, (x) => x.baseline === x.expected) });
note('05-17', 'raw.drift', { sustained: count(raw.drift.result, (x) => x.sustained === x.expectedDrift),
  instantaneous: count(raw.drift.result, (x) => x.instant === x.expectedDrift) }, 'measured-surrogate', 'thresholded finite latency window');
note('06-16', 'raw.synthesis', { recipe: raw.synthesis.result.selected, holdout: raw.synthesis.result.test.length },
  'measured-surrogate', 'fixed program grammar and independent negative/positive cases');
note('06-17', 'raw.synthesis', { recipe: raw.synthesis.result.selected, holdout: raw.synthesis.result.test.length },
  'measured-surrogate', 'three candidates and two counterexamples, no general synthesis engine');
note('07-11', 'raw.causal', { effective: count(raw.causal.result, (x) => x.negativeControl) });
note('07-12', 'raw.ablation', raw.ablation.result, 'measured', 'scope invariant ablation on a harmless fixture');
note('08-01', 'raw.grammar', { cases: raw.grammar.result.reduce((n, x) => n + x.cases, 0),
  wrongExpected: raw.grammar.result.reduce((n, x) => n + x.wrongExpected, 0) },
  'measured', 'seeded recipes with required-field and boundary invariants');
note('08-02', 'raw.lifecycleModel', raw.lifecycleModel.result, 'measured-surrogate', 'finite state traces and an independent lifecycle reducer');
note('08-04', 'raw.grammar', { result: raw.grammar.result }, 'measured', 'generated harmless recipe forms and invalid grammar alternatives');
note('08-05', 'raw.lifecycleModel', { disagreements: raw.lifecycleModel.result.disagreements.length },
  'measured', 'compare two independent fixture state reducers');
note('08-06', 'raw.mutation', { invariance: raw.mutation.result.metamorphic });
note('08-07', 'raw.mutation', { killed: raw.mutation.result.killed });
note('08-10', 'raw.protocol', raw.protocol.result, 'measured-surrogate', 'abstract state graph, no network vulnerability reproduction');
note('08-17', 'raw.minimization', raw.minimization.result, 'measured', 'isolate a two-event failure in a synthetic log');
note('09-02', 'raw.contract', { acceptedMatches: count(raw.contract.result, (x) => x.selected === x.expected) },
  'measured-surrogate', 'bounded announce, evaluate and bid selection over synthetic live offers');
note('10-18', 'raw.rules', { bitsetEquivalent: raw.rules.result.every((x) => x.bitset === x.membership) },
  'measured-surrogate', 'scalar bitsets, no SIMD performance inference');
note('11-14', 'raw.annealing', raw.annealing.result);
for (const [id, method] of Object.entries({
  '06-11': 'random', '09-08': 'particles', '09-09': 'ants', '11-01': 'genetic', '11-05': 'particles',
  '11-06': 'ants', '11-15': 'tabu', '11-16': 'distribution',
})) {
  const summary = raw.placementSearch.result.map((row) => ({
    id: row.id, optimal: count(row.techniques[method], ({ score }) => score === row.exact.score),
    randomOptimal: count(row.techniques.random, ({ score }) => score === row.exact.score),
    feasible: count(row.techniques[method], ({ over }) => over === 0),
    runs: row.techniques[method].length, evaluationsPerRun: row.techniques[method][0].evaluations,
  }));
  note(id, 'raw.placementSearch', { method, summary }, 'measured', 'fixed binary Station placements with exhaustive optima and independently constrained offers');
}
note('07-13', 'raw.placementSearch', { seeds: raw.placementSearch.result[0].techniques.random.map(({ seed }) => seed),
  cases: raw.placementSearch.result.length }, 'measured', 'replication across four specified seeds');
note('16-05', 'raw.uncertainty', { savedNegativeCost: count(raw.uncertainty.result, (x) => x.realizedBetter) },
  'measured-surrogate', 'fixed costs for measuring or acting, no durable debt log');
note('16-11', 'raw.evidence', { retractedCase: raw.evidence.result.find(({ id }) => id === 'retracted') },
  'measured-surrogate', 'observation retraction, no learned memory falsification engine');
note('16-08', 'raw.causal', { ruledOutConfounding: count(raw.causal.result, (x) => x.intervention === x.expected) },
  'measured-surrogate', 'cause-directed intervention in a fixed diagnostic model');
note('16-21', 'raw.protocol', { negativeControl: raw.protocol.result.missingGuardControl.violated },
  'measured-surrogate', 'one invariant and a finite witness search');
for (const [id, probe] of Object.entries(raw.cognitive)) {
  note(id, 'raw.cognitive.' + id, { method: probe.method, baseline: probe.baseline,
    cases: probe.samples.result.length, correctCandidate: count(probe.samples.result, (row) => row.correct.candidate) },
  'measured', 'Kiro-authored bounded CPU fixtures');
}
if (raw.classical) {
  const pddl = raw.classical.pddl;
  const asp = raw.classical.asp;
  const correct = (scenarios, expected) => count(scenarios, (row) =>
    row.samples.every(({ result }) => JSON.stringify(result) === JSON.stringify(expected(row))));
  note('01-03', 'raw.classical.pddl', { correct: correct(pddl, (row) => row.expected), cases: pddl.length }, 'measured', 'Pyperplan STRIPS subset');
  note('02-08', 'raw.classical.asp', { correct: correct(asp, (row) => [row.expected]), cases: asp.length }, 'measured', 'native clingo stable-model solver');
  note('02-17', 'raw.classical.asp', { revoked: asp.find(({ id }) => id === 'revoked').samples[0].result }, 'measured', 'one defeasible rule using negation as failure');
}
if (raw.solvers) {
  note('02-04', 'raw.solvers.sat', raw.solvers.sat[0].result, 'measured', 'Z3 boolean fragment positive/negative control');
  note('02-05', 'raw.solvers.smt', { correct: count(raw.solvers.smt, (rows) =>
    rows.every(({ result }) => result.expected === result.permitted)) }, 'measured', 'Z3 booleans and integer epochs');
  for (const id of ['01-12', '02-06', '07-10']) note(id, 'raw.solvers.cpSat + raw.schedules', {
    candidate: raw.solvers.cpSat.map((x) => ({ id: x.id, feasible: x.independentFeasibility,
      makespanMs: x.samples[0].result.makespanMs, unscheduled: x.samples[0].result.unscheduled?.length, bytes: x.samples[0].result.bytes })),
    release: raw.schedules.result.map((x) => ({ id: x.id, feasible: x.feasible, makespanMs: x.selected.makespanMs,
      unscheduled: x.selected.unscheduled.length, bytes: x.selected.bytes })),
  }, 'measured', 'OR-Tools CP-SAT compared with shipped planner on the same finite scheduling constraints');
}
if (args['model-evidence']) {
  const bytes = fs.readFileSync(args['model-evidence']);
  const result = JSON.parse(bytes);
  if (!result.accepted || !result.local || result.accelerator !== 'cpu' || result.trials.length !== 2) throw Error('Supply the successful CPU learning trial.');
  const checked = result.trials.map(({ record, trust, mode, wallMs }) => ({
    mode, wallMs, ...verifyRun(record, trust),
  }));
  if (checked[0].metrics.modelCalls !== 1 || checked[1].metrics.modelCalls !== 0 ||
      checked.some(({ outcome }) => outcome !== 'completed')) throw Error('The model and reuse calls differ from the signed results.');
  raw.model = { sha256: hash(bytes), weightSha256: result.weights, checked };
  note('10-02', 'raw.model', { checked, weightSha256: result.weights }, 'measured', 'approved quantized Qwen on CPU and verified offline reuse');
}
if (args['repair-evidence']) {
  const bytes = fs.readFileSync(args['repair-evidence']);
  const result = JSON.parse(bytes);
  const checked = verifyRun(result.record, result.trust);
  const finding = verifyMaintenanceFinding(result.signed, result.trust.stations[0]);
  if (!finding.accepted || checked.outcome !== 'completed' ||
      result.record.payload.run.result.output.finding !== recordDigest(result.signed)) {
    throw Error('Supply the successful independently verified source repair.');
  }
  raw.repair = { sha256: hash(bytes), checked, baseline: finding.baseline, candidate: finding.accepted.id, trials: finding.candidates };
  note('16-18', 'raw.repair', { checked, candidate: finding.accepted.id }, 'measured-surrogate', 'signed bounded planner fragment candidate with independent acceptance checks');
}

const replay = {
  '01-01': 'a hierarchy hands off typed findings and resumes the unfinished leaf under narrowed authority',
  '01-02': 'false is distinct from unknown in requirements and goals',
  '01-04': 'repair and recheck follows a verified relevant change and leaves unrelated failures suppressed',
  '03-10': 'a signed model-free run yields provenance for its approved package and grants nothing else',
  '04-01': 'links and corrections cannot carry an entry into a wider or sibling scope',
  '04-04': 'threaded consultation reopens signed turns, isolates sibling chats, and replays a saved answer',
  '04-06': 'a signed model-free run yields provenance for its approved package and grants nothing else',
  '04-07': 'an operator can save a model exchange as evidence and retrieve it in a later session',
  '06-01': 'model-assisted Creator gates learned skills on new checks, pins them, and can roll back',
  '06-22': 'independent checks reject an overfit planner edit and sign the meaningful replacement',
  '08-08': 'a lost application object acknowledgment does not repeat a durable native edit',
  '08-12': 'schema limits are enforced at their exact boundaries',
  '08-23': 'independent checks reject an overfit planner edit and sign the meaningful replacement',
  '09-01': 'independent packages cooperate and recover a native project under the original Passport',
  '10-14': 'Anthropic default caches stable history and leaves each observation after the breakpoint',
  '13-11': 'installed Creator authoring flow pins instructions, verifies two packages and runs both children',
  '14-01': 'methods only process configured projects, commands, keys, actors, and inputs',
  '14-02': 'a signed model-free run yields provenance for its approved package and grants nothing else',
  '14-03': 'independent checks reject an overfit planner edit and sign the meaningful replacement',
  '14-04': 'a signed package verifies to its exact content address without evaluating source',
  '14-05': 'a changed byte, signature, publisher, or forged shape is denied',
  '14-06': 'methods only process configured projects, commands, keys, actors, and inputs',
  '14-07': 'independent checks reject an overfit planner edit and sign the meaningful replacement',
  '14-08': 'independent packages cooperate and recover a native project under the original Passport',
  '14-09': 'retrieval reads private scopes only with matching caller IDs, and the query cannot widen them',
  '14-10': 'a user controller has a bounded VM with no Station host APIs',
  '14-11': 'journal growth is bounded to 32 commands and replay still works at the bound',
  '14-12': 'the operator approves intent and a Dot revision, resumes context, and runs the pinned version',
  '14-13': 'independent checks reject an overfit planner edit and sign the meaningful replacement',
  '14-14': 'model-assisted Creator gates learned skills on new checks, pins them, and can roll back',
  '16-13': 'model-assisted Creator gates learned skills on new checks, pins them, and can roll back',
};

const narrowReplays = new Set(['01-02', '03-10', '04-01', '04-04', '04-07', '06-22', '08-23', '10-14', '14-02', '14-04', '14-05', '14-07', '14-08', '14-09', '14-11', '14-13']);
const logPath = args['release-log'];
const log = logPath && fs.readFileSync(logPath, 'utf8');
if (log) {
  const lines = log.split(/\r?\n/);
  for (const [id, check] of Object.entries(replay)) {
    if (lines.some((line) => line.includes('✔ ' + check))) {
      note(id, 'installed regression log', { check }, narrowReplays.has(id) ? 'installed-narrow-check' : 'installed-verified',
        id === '10-14' ? 'fixture transport cache behaviour, no live provider billing' : 'specific regression only');
    }
  }
}

const evaluation = {
  '01': ['planning and recovery', '1.2.0 finite goal search and hierarchy', 'Given the same typed actions, compare goal completion, cost, and safe recovery on normal, blocked and held-out routes.'],
  '02': ['scope reasoning and constraints', 'existing Station grant and finite independent evaluator', 'Check known valid and invalid grants, conflicting facts and a held-out conjunction. Compare correctness and proof or counterexample cost.'],
  '03': ['conflicting observations and decisions', 'current scoped evidence and explicit decision points', 'Introduce disagreeing sources and retract one. Check both the original and resumed decision against independent outcomes.'],
  '04': ['scoped project memory', 'signed project history and lexical retrieval', 'Retrieve the intended record and test that a stale or out-of-scope record cannot steer the next decision. Measure first result accuracy, abstention and lookup cost.'],
  '05': ['resource or error adaptation', 'fixed dispatch and thresholds', 'Predict on genuinely later synthetic workload runs from an independently validated data split. Compare decision quality, false positives and call or compute cost.'],
  '06': ['supervised Creator improvement', 'existing verified skill and signed patch checks', 'Submit independent positive, negative and held-out cases. Compare candidate correctness and cost with the existing version, then verify rollback.'],
  '07': ['diagnosing a controlled Station or app failure', 'predeclared verification and known root cause', 'Create a test with one known intervention and irrelevant simultaneous changes. Measure whether the method proposes the right discriminating check.'],
  '08': ['software quality on bounded local fixtures', 'existing regression suite and invariant checks', 'Run on the same benign SDK, planner and checkpoint fixtures. Compare independent invariant violations or test defects found under the same resource limit.'],
  '09': ['coordination and Station placement', 'approved offers, durable batches and exclusive custody', 'Run scarce-resource scheduling and a partition or delayed replica. Count verified completions, convergence, transfers and redundant effects.'],
  '10': ['local and remote inference efficiency', 'deterministic CPU route and pinned ordinary provider', 'Hold task success and minimum quality fixed. Compare cold and warm memory, elapsed time and verified inference token/compute costs.'],
  '11': ['candidate search over resource placements', 'greedy and exhaustive results on small named fixtures', 'Give each search the same fitness budget and held-out seeds. Compare the best valid objective, time, and constraint violations.'],
  '12': ['low-footprint local computation', 'software CPU reference for the same abstract operation', 'Establish the input-to-output interface, then compare quality, time, measured device cost and transfer overhead with CPU on the same inputs.'],
  '13': ['operator description and native application state', 'typed native app state and command schema', 'Compare approved observations on clean, ambiguous and held-out workspace inputs. Count exact valid intents, false actions, and clarification costs.'],
  '14': ['independent verification of permitted work', 'Passport, Visa, signed receipts and Lighthouse fencing', 'Replay valid, mutated and stale records on local authorized fixtures. Require zero invalid acceptances and check costs for valid operations.'],
  '15': ['theoretical decision or learning design', 'bounded existing deterministic policy', 'Identify the theorem assumptions. If a finite approximation is useful, define its cutoff and compare outcomes and cost against the bounded baseline.'],
  '16': ['bounded research candidate for SuperAgent', 'shipped planner, verified evidence and maintenance loop', 'Translate the proposed mechanism into one testable change. Compare an ablation on fixed targets, independent holdout and authority invariants.'],
};
const sameFamily = {
  '03-16': '15-02', '03-17': '15-03', '03-15': '15-04', '03-18': '15-05', '06-25': '15-01',
  '06-26': '15-07', '09-08': '11-05', '09-09': '11-06', '06-13': '11-03', '06-14': '11-10',
  '04-14': '09-06', '04-12': '12-01', '02-06': '01-12',
};
const physical = new Set(['12-03','12-04','12-05','12-06','12-07','12-08','12-09','12-10','12-11','12-12','12-13','12-14','12-15','12-17','12-18','12-19','12-20','13-05','13-06']);

const ledger = rows.map((row) => {
  const family = row.id.slice(0, 2);
  const [task, baseline, resolvingTest] = evaluation[family];
  const evidence = measured.get(row.id);
  const unavailable = physical.has(row.id);
  const prerequisite = unavailable ? 'Access to the stated apparatus and a repeatable bridge from Station inputs to that apparatus.' :
    row.maturity === 'T' ? 'A finite specification or an explicitly bounded tractable approximation.' :
    'Runnable version, fixture with independent expected outputs, equivalent permission and resource limits, and an auditable adapter.';
  return {
    ...row, task, baseline, hypothesis: 'On the named workload, test whether this method can ' +
      row.application.charAt(0).toLowerCase() + row.application.slice(1).replace(/[.]+$/, '') +
      ' with a measurable advantage while preserving permission and outcome correctness.',
    prerequisite, related: sameFamily[row.id] ?? null, primarySource: sources[row.id] ?? null,
    nextTest: row.name + ' for ' + row.application.charAt(0).toLowerCase() + row.application.slice(1).replace(/[.]+$/, '') + '. ' + resolvingTest,
    ...(evidence ?? { evidence: unavailable ? 'apparatus-required' : row.maturity === 'T' ? 'theoretical' : 'not-run',
      observation: unavailable ? 'No accessible device was available for a measured hardware run.' :
        row.maturity === 'T' ? 'Full mechanism requires formal analysis or a precisely defined bounded surrogate.' :
        'No method-specific executable evidence has been collected for this entry.' }),
  };
});
const counts = Object.groupBy(ledger, ({ evidence }) => evidence);
const byStatus = Object.fromEntries(Object.entries(counts).map(([key, values]) => [key, values.length]));
const runnerInputs = ['./catalog-benchmark.mjs', './catalog/experiments.mjs', './catalog/additional.mjs',
  './catalog/solvers.py', './catalog/cpu-probes.mjs', './catalog/cognitive-probes.mjs', './catalog/classical.py',
  './catalog/placement-search.mjs', './catalog/quality-probes.mjs'];
const report = {
  format: 1, catalogSha256: hash(source), rows: ledger.length, byStatus, commit: args.commit ?? null,
  runtime: { os: process.platform, version: os.release(), arch: process.arch, node: process.version, cpus: os.availableParallelism() },
  runnerDigests: Object.fromEntries(runnerInputs.map((file) => [file, hash(fs.readFileSync(new URL(file, import.meta.url)))])),
  releaseLogSha256: log && hash(fs.readFileSync(logPath)),
  metrics: 'CPU microseconds and elapsed microseconds for finite trials. Planned transfer bytes in scheduling are fixture inputs.',
  raw, ledger,
};
fs.writeFileSync(path.resolve(args.out), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ rows: report.rows, byStatus, catalogSha256: report.catalogSha256,
  retrieval: report.raw.retrieval.firstMatches, solverGap: report.raw.solverGap, classicalGap: report.raw.classicalGap,
  output: path.resolve(args.out) }, null, 2));
