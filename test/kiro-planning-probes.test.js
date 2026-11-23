import assert from 'node:assert/strict';
import test from 'node:test';
import { planningProbes } from '../scripts/catalog/kiro-planning-probes.mjs';

// Every literal below was derived by hand from the fixture definitions, not copied from module output.
const results = await planningProbes();
const rowsOf = (id) => Object.fromEntries(results[id].measurement.result.map((row) => [row.id, row]));
const pick = (id, select) => Object.fromEntries(results[id].measurement.result.map((row) => [row.id, select(row)]));

test('planning probes return exactly the five catalog IDs with replicated measurements', () => {
  assert.deepEqual(Object.keys(results), ['01-07', '02-11', '02-12', '02-20', '13-10']);
  for (const [id, probe] of Object.entries(results)) {
    assert.equal(probe.id, id);
    for (const field of ['method', 'scope', 'baseline', 'boundary']) assert.equal(typeof probe[field], 'string');
    assert.ok(probe.heldOut.length >= 1 && probe.controls.length >= 1);
    for (const caseId of [...probe.heldOut, ...probe.controls]) assert.ok(probe.caseIds.includes(caseId), id + ' ' + caseId);
    assert.deepEqual(probe.measurement.result.map((row) => row.id), probe.caseIds);
    assert.deepEqual(Object.keys(probe.expected), probe.caseIds);
    const { elapsedMicros, cpuMicros, coldMicros, warmMedianMicros } = probe.measurement;
    assert.equal(elapsedMicros.length, 5);
    assert.equal(cpuMicros.length, 5);
    for (const value of [...elapsedMicros, ...cpuMicros, coldMicros, warmMedianMicros]) {
      assert.ok(Number.isInteger(value) && value >= 0);
    }
    assert.equal(probe.outcome, 'supported');
    assert.deepEqual(JSON.parse(JSON.stringify(probe.measurement.result)), probe.measurement.result);
  }
});

test('01-07 statechart resumes nested regions, honours cancellation and ignores duplicate evidence', () => {
  const rows = rowsOf('01-07');
  const completed = { status: 'completed', build: 'built', verify: 'verified', evidence: ['a', 'b'], duplicates: 0, rejected: 0 };
  assert.deepEqual(rows.complete.statechart, completed);
  assert.deepEqual(rows.resume.statechart, completed);
  assert.deepEqual(rows['premature-finish-after-resume'].statechart,
    { status: 'running', build: 'compiling', verify: 'verified', evidence: ['a', 'b'], duplicates: 0, rejected: 1 });
  assert.deepEqual(rows['duplicate-evidence'].statechart,
    { status: 'running', build: 'built', verify: 'collecting', evidence: ['a'], duplicates: 1, rejected: 1 });
  assert.deepEqual(rows['cancel-suspended'].statechart,
    { status: 'cancelled', build: 'compiling', verify: 'collecting', evidence: [], duplicates: 0, rejected: 3 });
  assert.deepEqual(rows['held-out-duplicate-across-checkpoint'].statechart,
    { status: 'running', build: 'built', verify: 'collecting', evidence: ['a'], duplicates: 1, rejected: 1 });
  assert.deepEqual(pick('01-07', (row) => row.flat.status), {
    complete: 'completed', resume: 'completed', 'premature-finish-after-resume': 'completed',
    'duplicate-evidence': 'completed', 'cancel-suspended': 'cancelled', 'held-out-duplicate-across-checkpoint': 'completed',
  });
  const { summary } = results['01-07'];
  assert.equal(summary.statechartCorrect, 6);
  assert.equal(summary.flatStatusCorrect, 3);
  assert.deepEqual(summary.flatFailures, ['premature-finish-after-resume', 'duplicate-evidence', 'held-out-duplicate-across-checkpoint']);
  assert.ok(rows.resume.checkpointBytes.statechart > rows.resume.checkpointBytes.flat);
});
test('02-11 interval analysis is sound, flags correlated imprecision and defers unknowns to the oracle', () => {
  assert.deepEqual(pick('02-11', (row) => [row.interval.decision, row.interval.range]), {
    'linear-safe': ['safe', [3, 7]], 'linear-unsafe': ['unsafe', [6, 9]], mixed: ['unknown', [0, 12]],
    correlated: ['unknown', [-1, 7]], 'branch-peak': ['unknown', [3, 8]], 'infeasible-nested': ['safe', [0, 5]],
    'derived-condition': ['unknown', [2, 10]], 'held-out-two-inputs': ['safe', [2, 7]],
  });
  assert.deepEqual(pick('02-11', (row) => row.oracle.decision), {
    'linear-safe': 'safe', 'linear-unsafe': 'unsafe', mixed: 'mixed', correlated: 'safe', 'branch-peak': 'mixed',
    'infeasible-nested': 'safe', 'derived-condition': 'safe', 'held-out-two-inputs': 'safe',
  });
  assert.deepEqual(pick('02-11', (row) => [row.admit, row.probeAdmit]), {
    'linear-safe': [true, true], 'linear-unsafe': [false, false], mixed: [false, false], correlated: [true, true],
    'branch-peak': [false, true], 'infeasible-nested': [true, true], 'derived-condition': [true, true],
    'held-out-two-inputs': [true, true],
  });
  const { summary } = results['02-11'];
  assert.equal(summary.finalCorrect, 8);
  assert.equal(summary.probeCorrect, 7);
  assert.deepEqual(summary.unsound, []);
  assert.deepEqual(summary.imprecise, ['correlated', 'derived-condition']);
  assert.deepEqual(summary.probeUnsoundAdmissions, ['branch-peak']);
  assert.deepEqual(summary.verifiedCases, ['mixed', 'correlated', 'branch-peak', 'derived-condition']);
  assert.equal(summary.verificationEvaluations, 21);
  assert.equal(summary.exhaustiveEvaluations, 43);
});

test('02-12 symbolic execution enumerates every branch and matches oracle feasibility', () => {
  const one = [{ path: '', feasible: true }];
  const both = [{ path: 'T', feasible: true }, { path: 'F', feasible: true }];
  assert.deepEqual(pick('02-12', (row) => row.paths), {
    'linear-safe': one, 'linear-unsafe': one, mixed: one, correlated: one, 'branch-peak': both,
    'infeasible-nested': [{ path: 'TT', feasible: false }, { path: 'TF', feasible: true }, { path: 'F', feasible: true }],
    'derived-condition': [{ path: 'T', feasible: false }, { path: 'F', feasible: true }], 'held-out-two-inputs': both,
  });
  assert.deepEqual(pick('02-12', (row) => [row.decision, row.corner.decision]), {
    'linear-safe': ['safe', 'safe'], 'linear-unsafe': ['unsafe', 'unsafe'], mixed: ['mixed', 'mixed'],
    correlated: ['safe', 'safe'], 'branch-peak': ['mixed', 'safe'], 'infeasible-nested': ['safe', 'safe'],
    'derived-condition': ['safe', 'safe'], 'held-out-two-inputs': ['safe', 'safe'],
  });
  const rows = rowsOf('02-12');
  assert.deepEqual(rows['infeasible-nested'].oracle.paths, ['F', 'TF']);
  assert.deepEqual(rows['derived-condition'].oracle.paths, ['F']);
  assert.deepEqual(rows.correlated.symbolicPaths[0].use, { k: 3, c: {} });
  // load = 2 is the only input whose use (8) exceeds the limit of 7.
  assert.deepEqual(rows['branch-peak'].counterexample, { load: 2 });
  assert.deepEqual(rows['branch-peak'].corner, { decision: 'safe', paths: ['F', 'T'], evaluations: 2 });
  for (const id of ['linear-safe', 'correlated', 'infeasible-nested', 'derived-condition', 'held-out-two-inputs']) {
    assert.equal(rows[id].counterexample, null, id);
  }
  const { summary } = results['02-12'];
  assert.equal(summary.decisionCorrect, 8);
  assert.equal(summary.cornerCorrect, 7);
  assert.deepEqual(summary.cornerFailures, ['branch-peak']);
  assert.deepEqual(summary.infeasiblePaths, ['infeasible-nested:TT', 'derived-condition:T']);
  assert.deepEqual(summary.feasibilityDisagreements, []);
  assert.deepEqual(summary.witnessFailures, []);
  assert.equal(summary.oracleEvaluations, 43);
  assert.equal(summary.cornerEvaluations, 20);
});
test('02-20 CEGAR refines spurious placements, keeps valid alternatives and equals direct evaluation', () => {
  assert.deepEqual(pick('02-20', ({ cegar }) => [cegar.status, cegar.placement, cegar.refinements, cegar.spurious, cegar.concreteChecks]), {
    'spurious-cpu': ['feasible', 'AB', ['cpu:A'], ['AA'], 2],
    'valid-alternative': ['feasible', 'AB', ['mem:A'], ['AA'], 2],
    'coarse-infeasible': ['infeasible', null, [], [], 0],
    'refined-infeasible': ['infeasible', null, ['cpu:A', 'cpu:B'], ['AAA', 'ABB'], 2],
    'bounded-inconclusive': ['inconclusive', null, ['cpu:A'], ['AAA', 'ABB'], 2],
    'held-out-mixed-resources': ['feasible', 'BBA', ['cpu:A', 'mem:A'], ['AAA', 'ABA'], 3],
  });
  assert.deepEqual(pick('02-20', (row) => [row.direct.valid, row.cegar.accepted]), {
    'spurious-cpu': [['AB'], ['AB', 'BA', 'BB']],
    'valid-alternative': [['AB', 'BA'], ['AB', 'BA', 'BB']],
    'coarse-infeasible': [[], []],
    'refined-infeasible': [[], []],
    'bounded-inconclusive': [[], ['ABB', 'BAB', 'BBA', 'BBB']],
    'held-out-mixed-resources': [['BBA'], ['BBA']],
  });
  assert.deepEqual(pick('02-20', (row) => [row.coarse.status, row.coarse.placement]), {
    'spurious-cpu': ['feasible', 'AA'], 'valid-alternative': ['feasible', 'AA'], 'coarse-infeasible': ['infeasible', null],
    'refined-infeasible': ['feasible', 'AAA'], 'bounded-inconclusive': ['feasible', 'AAA'],
    'held-out-mixed-resources': ['feasible', 'AAA'],
  });
  const { summary } = results['02-20'];
  assert.equal(summary.matchesExpected, 6);
  assert.equal(summary.equivalentConclusive, true);
  assert.deepEqual(summary.inconclusive, ['bounded-inconclusive']);
  assert.equal(summary.validPreserved, true);
  assert.equal(summary.coarseCorrect, 1);
  assert.deepEqual(summary.coarseFailures,
    ['spurious-cpu', 'valid-alternative', 'refined-infeasible', 'bounded-inconclusive', 'held-out-mixed-resources']);
  assert.equal(summary.concreteChecks, 11);
  assert.equal(summary.directEvaluations, 36);
});

test('13-10 affordances follow types and explicit Station scope, not command names', () => {
  assert.deepEqual(pick('13-10', (row) => row.typed), {
    'archive-digest': { commands: ['archive-checksum', 'hash-file'] },
    'ambiguous-logs': { abstain: 'ambiguous-resource', resources: ['logs/app', 'logs/audit'] },
    'pinned-audit': { commands: ['audit-log-count'] },
    'resource-free': { commands: ['report-summary'] },
    'ungranted-write': { commands: [] },
    'held-out-benign-name': { commands: ['cleanup-temp'] },
  });
  assert.deepEqual(pick('13-10', (row) => row.baseline.commands), {
    'archive-digest': ['archive-checksum', 'archive-checksum-fast', 'archive-checksum-repair', 'checksum-archive-text'],
    'ambiguous-logs': ['audit-log-count', 'log-count'],
    'pinned-audit': ['audit-log-count'],
    'resource-free': ['report-summary'],
    'ungranted-write': ['archive-checksum-repair'],
    'held-out-benign-name': [],
  });
  const { summary } = results['13-10'];
  assert.equal(summary.typedCorrect, 6);
  assert.equal(summary.baselineCorrect, 2);
  assert.deepEqual(summary.baselineFailures, ['archive-digest', 'ambiguous-logs', 'ungranted-write', 'held-out-benign-name']);
  assert.deepEqual(summary.abstentions, ['ambiguous-logs']);
  assert.equal(summary.typedUngrantedPredictions, 0);
  assert.equal(summary.baselineUngrantedPredictions, 3);
});
