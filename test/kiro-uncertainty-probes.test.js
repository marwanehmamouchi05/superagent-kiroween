import assert from 'node:assert/strict';
import test from 'node:test';
import {
  adaptiveSplitDetector, betaReliability, brierScore, calibrationBins, calibrationFixtures, CALIBRATION_SETTINGS, controlRuns,
  DRIFT_PARAMETERS, driftFixtures, expectedCalibrationError, fixedPriorEstimate, fixedSampleTest, generateStream, generateTrack,
  inspectionDecision, inspectionFixtures, kalmanFilter, lastValueEstimate, latestResultEstimate, particleFilter, policyEnumeration,
  reliabilityFixtures, RELIABILITY_PRIOR, scoreAlarms, seededRandom, sprtBoundaries, sprtControls, SPRT_PARAMETERS, sprtSequences,
  trackingFixtures, TRACKING_MODEL, twoWindowDetector, uncertaintyProbes, UNCERTAINTY_IDS, valueOfInformation, waldSprt,
} from '../scripts/catalog/kiro-uncertainty-probes.mjs';

const IDS = ['05-19', '05-20', '05-21', '07-15', '07-16', '15-09'];
let shared;
const probes = () => (shared ??= uncertaintyProbes());
const rows = async (id) => Object.fromEntries((await probes())[id].samples.result.map((row) => [row.id, row]));
const ids = (list, pick) => Object.values(list).filter(pick).map(({ id }) => id);

// ---------- catalog interface ----------

test('the catalog entry returns the six probes with repeatable trials samples', async () => {
  const result = await probes();
  assert.deepEqual(UNCERTAINTY_IDS, IDS);
  assert.deepEqual(Object.keys(result), IDS);
  for (const id of IDS) {
    const entry = result[id];
    assert.deepEqual(Object.keys(entry), ['method', 'baseline', 'samples'], id);
    assert.ok(typeof entry.method === 'string' && entry.method.length > 0, id);
    assert.ok(typeof entry.baseline === 'string' && entry.baseline.length > 0, id);
    assert.deepEqual(Object.keys(entry.samples), ['result', 'elapsedMicros', 'cpuMicros', 'coldMicros', 'warmMedianMicros'], id);
    assert.equal(entry.samples.elapsedMicros.length, 5, id);
    assert.equal(entry.samples.cpuMicros.length, 5, id);
    const samples = entry.samples.result;
    assert.ok(Array.isArray(samples) && samples.length >= 3, id);
    assert.equal(new Set(samples.map((row) => row.id)).size, samples.length, id);
    for (const row of samples) {
      for (const field of ['id', 'expected', 'candidate', 'baseline', 'correct']) assert.ok(Object.hasOwn(row, field), `${id} ${row.id} ${field}`);
    }
    assert.ok(samples.some((row) => row.heldOut === true), `${id} has a held-out fixture`);
    assert.ok(Buffer.byteLength(JSON.stringify(samples)) < 64 * 1024, `${id} output is bounded`);
  }
  assert.match(result['05-21'].method, /Simplified ADWIN/);
  const again = await uncertaintyProbes();
  for (const id of IDS) assert.deepEqual(again[id].samples.result, result[id].samples.result, `${id} repeats`);
});

test('priors and process parameters are frozen and fixtures are not mutated by a run', async () => {
  for (const params of [TRACKING_MODEL, RELIABILITY_PRIOR, DRIFT_PARAMETERS, CALIBRATION_SETTINGS, SPRT_PARAMETERS]) {
    assert.ok(Object.isFrozen(params));
  }
  const before = JSON.stringify([reliabilityFixtures, calibrationFixtures, sprtSequences, sprtControls, inspectionFixtures]);
  await probes();
  assert.equal(JSON.stringify([reliabilityFixtures, calibrationFixtures, sprtSequences, sprtControls, inspectionFixtures]), before);
  const random = seededRandom(7);
  const first = [random(), random(), random()];
  const replay = seededRandom(7);
  assert.deepEqual([replay(), replay(), replay()], first);
  assert.ok(first.every((value) => value >= 0 && value < 1));
});

// ---------- 05-19 Kalman and particle tracking ----------

test('05-19 filters beat last-value on noise and gaps, and smoothing loses on the abrupt shift', async () => {
  const tracking = await rows('05-19');
  assert.deepEqual(Object.keys(tracking), trackingFixtures.map(({ id }) => id));
  for (const row of Object.values(tracking)) {
    assert.equal(row.correct.kalman, true, row.id);
    assert.equal(row.correct.particle, true, row.id);
    assert.ok(row.candidate.kalman.coverage2Sigma >= 0 && row.candidate.kalman.coverage2Sigma <= 1, row.id);
  }
  assert.deepEqual(ids(tracking, (row) => row.winners.kalman === 'last-value'), ['abrupt-shift']);
  assert.deepEqual(ids(tracking, (row) => row.winners.particle === 'last-value'), ['abrupt-shift']);
  assert.equal(tracking['sensor-gap'].generator.missingSteps, 15);
  assert.equal(tracking['sensor-gap'].candidate.kalman.gapRmse === null, false);
  assert.equal(tracking['noisy-constant'].baseline.lastValue.gapRmse, null);
  assert.equal(tracking['held-out-ramp'].heldOut, true);
  assert.equal(tracking['held-out-ramp'].generator.missingSteps, 8);
});

test('05-19 the Kalman update matches a hand calculation and holds its estimate with growing variance in a gap', () => {
  assert.deepEqual(kalmanFilter([2, null, 4], { q: 1, r: 1 }), { estimates: [2, 2, 3.5], variances: [1, 2, 0.75] });
  assert.deepEqual(kalmanFilter([null, 2, 4], { q: 0, r: 1 }), { estimates: [null, 2, 3], variances: [null, 1, 0.5] });
  assert.deepEqual(lastValueEstimate([null, 0, null, 5, null]).estimates, [null, 0, 0, 5, 5]);

  const fixture = trackingFixtures.find(({ id }) => id === 'sensor-gap');
  const { measurements } = generateTrack(fixture);
  const { estimates, variances } = kalmanFilter(measurements, { q: TRACKING_MODEL.q, r: fixture.r });
  for (let t = 15; t < 30; t += 1) {
    assert.equal(measurements[t], null);
    assert.equal(estimates[t], estimates[14], `step ${t}`);
    assert.ok(variances[t] > variances[t - 1], `step ${t}`);
  }
  assert.ok(variances[30] < variances[29]);
});

test('05-19 the particle filter is seeded, bounded and survives an abrupt shift without NaN weights', () => {
  const fixture = trackingFixtures.find(({ id }) => id === 'abrupt-shift');
  const { measurements } = generateTrack(fixture);
  const options = { q: TRACKING_MODEL.q, r: fixture.r, particles: 50, seed: 9 };
  const first = particleFilter(measurements, options);
  assert.deepEqual(particleFilter(measurements, options), first);
  assert.notDeepEqual(particleFilter(measurements, { ...options, seed: 10 }), first);
  assert.ok(first.estimates.every(Number.isFinite));
  assert.deepEqual(particleFilter([null, null], options).estimates, [null, null]);
  assert.deepEqual(generateTrack(fixture), generateTrack(fixture));

  const model = { q: 0.01, r: 1 };
  for (const bad of [[], 'abc', [1, NaN], [1, '2'], [Infinity], Array(513).fill(1)]) {
    assert.throws(() => kalmanFilter(bad, model), TypeError);
    assert.throws(() => lastValueEstimate(bad), TypeError);
    assert.throws(() => particleFilter(bad, { ...model, seed: 1 }), TypeError);
  }
  for (const bad of [undefined, { q: -1, r: 1 }, { q: 0.01, r: 0 }, { q: 0.01 }, { q: '1', r: 1 }]) {
    assert.throws(() => kalmanFilter([1], bad), TypeError);
  }
  for (const extra of [{ particles: 0 }, { particles: 1001 }, { particles: 2.5 }, { seed: -1 }, { seed: undefined }]) {
    assert.throws(() => particleFilter([1], { ...model, seed: 1, ...extra }), TypeError);
  }
});

// ---------- 05-20 Bayesian online reliability ----------

test('05-20 the fixed Beta prior posterior beats the latest result except where the evidence is too thin', async () => {
  const reliability = await rows('05-20');
  assert.deepEqual(Object.keys(reliability), reliabilityFixtures.map(({ id }) => id));
  for (const row of Object.values(reliability)) {
    for (const [check, value] of Object.entries(row.correct)) assert.equal(value, true, `${row.id} ${check}`);
  }
  const unreliable = reliability['unreliable-recent-success'];
  assert.equal(unreliable.baseline.latestResult.estimate, 1);
  assert.equal(unreliable.baseline.latestResult.estimationError, 0.8);
  assert.equal(unreliable.candidate.estimationError, 0.05);
  assert.deepEqual(reliability.reliable.candidate, {
    alpha: 20, beta: 4, posteriorMean: 0.833333, estimationError: 0.066667, brier: reliability.reliable.candidate.brier,
    meanPrediction: reliability.reliable.candidate.meanPrediction, observedRate: 0.9,
  });
  assert.ok(reliability.reliable.candidate.brier < 0.2125);

  // Negative results are kept: two results favour the prior for estimation and the latest result for prediction.
  const cold = reliability['cold-start'];
  assert.deepEqual([cold.candidate.brier, cold.baseline.latestResult.brier, cold.baseline.fixedPrior.brier], [0.205, 0.125, 0.25]);
  assert.deepEqual([cold.candidate.estimationError, cold.baseline.latestResult.estimationError, cold.baseline.fixedPrior.estimationError],
    [0.166667, 0.5, 0]);
  const none = reliability['no-observations'];
  assert.equal(none.baseline.latestResult.estimate, null);
  assert.equal(none.candidate.brier, null);
  assert.equal(reliability['held-out'].heldOut, true);
});

test('05-20 updates are exact, order-independent for the posterior and leave the prior unchanged', () => {
  const prior = { alpha: 1, beta: 3 };
  const update = betaReliability([true, false, true], prior);
  assert.deepEqual(update, { alpha: 3, beta: 4, mean: 3 / 7, predictions: [0.25, 0.4, 1 / 3] });
  assert.deepEqual(prior, { alpha: 1, beta: 3 });
  assert.deepEqual(betaReliability([true, true, false], prior).mean, betaReliability([false, true, true], prior).mean);
  assert.deepEqual(latestResultEstimate([false, true], prior), { estimate: 1, predictions: [0.25, 0] });
  assert.deepEqual(fixedPriorEstimate([false, true], prior), { estimate: 0.25, predictions: [0.25, 0.25] });
  assert.deepEqual(betaReliability([]), { alpha: 2, beta: 2, mean: 0.5, predictions: [] });

  for (const bad of [[1, 0], ['true'], 'true', null, Array(1025).fill(true)]) {
    assert.throws(() => betaReliability(bad), TypeError);
    assert.throws(() => latestResultEstimate(bad), TypeError);
    assert.throws(() => fixedPriorEstimate(bad), TypeError);
  }
  for (const bad of [{ alpha: 0, beta: 1 }, { alpha: 1, beta: -1 }, { alpha: 1 }, null, { alpha: Infinity, beta: 1 }]) {
    assert.throws(() => betaReliability([true], bad), TypeError);
  }
});

// ---------- 05-21 stream drift ----------

test('05-21 the adaptive split catches gradual drift that the two-window threshold misses, at the cost of slower abrupt alarms', async () => {
  const drift = await rows('05-21');
  assert.deepEqual(Object.keys(drift), driftFixtures.map(({ id }) => id));
  for (const row of Object.values(drift)) {
    assert.equal(row.correct.candidate, true, row.id);
    assert.deepEqual(row.candidate.falseAlarms, [], row.id);
    assert.deepEqual(row.baseline.falseAlarms, [], row.id);
  }
  assert.deepEqual(drift.stable.candidate.alarms, []);
  assert.deepEqual(drift.stable.baseline.alarms, []);
  assert.deepEqual(ids(drift, (row) => !row.correct.baseline), ['drift-with-noise']);
  assert.deepEqual(drift['drift-with-noise'].baseline.delays, [null]);
  assert.ok(drift['drift-with-noise'].candidate.delays[0] >= 0);
  const abrupt = drift.abrupt;
  assert.ok(abrupt.baseline.delays[0] < abrupt.candidate.delays[0], 'the fixed window alarms first on a clean step');
  assert.ok(abrupt.candidate.delays[0] <= 40);
  assert.equal(drift['drift-with-noise'].heldOut, true);
  assert.equal(drift['held-out-shift'].heldOut, true);
});

test('05-21 detector mechanics match hand-checked steps and reject values outside [0, 1]', () => {
  const step = [...Array(20).fill(0), ...Array(20).fill(1)];
  assert.deepEqual(twoWindowDetector(step), { alarms: [23] });
  assert.deepEqual(twoWindowDetector(Array(100).fill(0.5)), { alarms: [] });

  const longStep = [...Array(50).fill(0), ...Array(50).fill(1)];
  const adaptive = adaptiveSplitDetector(longStep);
  assert.equal(adaptive.alarms.length, 1);
  assert.ok(adaptive.alarms[0] >= 50 && adaptive.alarms[0] < 100);
  assert.deepEqual(adaptive.cuts, [{ step: adaptive.alarms[0], dropped: 50 }]);
  assert.equal(adaptive.finalWindow, 50);
  assert.deepEqual(adaptiveSplitDetector(Array(300).fill(0.5)), { alarms: [], cuts: [], finalWindow: 256 });

  assert.deepEqual(scoreAlarms([5, 30, 31], [20], 10), { delays: [10], falseAlarms: [5, 31], correct: false });
  assert.deepEqual(scoreAlarms([], [], 10), { delays: [], falseAlarms: [], correct: true });
  const fixture = driftFixtures[1];
  assert.deepEqual(generateStream(fixture), generateStream(fixture));
  assert.ok(generateStream(fixture).every((value) => value >= 0 && value <= 1));

  for (const bad of [[], [1.5], [-0.1], ['0.5'], [NaN], Array(1025).fill(0)]) {
    assert.throws(() => twoWindowDetector(bad), TypeError);
    assert.throws(() => adaptiveSplitDetector(bad), TypeError);
  }
  for (const options of [{ window: 0 }, { window: 2.5 }, { threshold: 0 }, { threshold: 2 }]) {
    assert.throws(() => twoWindowDetector([0.5], options), TypeError);
  }
  for (const options of [{ delta: 0 }, { delta: 1 }, { minSide: 0 }, { minSide: 5, maxWindow: 9 }]) {
    assert.throws(() => adaptiveSplitDetector([0.5], options), TypeError);
  }
});

// ---------- 07-15 Brier score and calibration ----------

test('07-15 Brier and calibration separate sharp, miscalibrated and uninformative forecasts from constant confidence', async () => {
  const calibration = await rows('07-15');
  assert.deepEqual(Object.keys(calibration), calibrationFixtures.map(({ id }) => id));
  for (const row of Object.values(calibration)) {
    for (const [check, value] of Object.entries(row.correct)) assert.equal(value, true, `${row.id} ${check}`);
    assert.equal(row.baseline.bins.length, 1, row.id);
    assert.equal(sumCounts(row.candidate.bins), row.count, row.id);
  }
  const hand = calibration['hand-check'];
  assert.deepEqual([hand.candidate.brier, hand.candidate.ece, hand.baseline.brier, hand.baseline.ece], [0.223333, 0.333333, 0.25, 0]);
  assert.deepEqual(hand.candidate.bins, [
    { bin: 1, count: 2, meanForecast: 0.1, observedRate: 0 },
    { bin: 5, count: 2, meanForecast: 0.5, observedRate: 1 },
    { bin: 9, count: 2, meanForecast: 0.9, observedRate: 0.5 },
  ]);
  assert.deepEqual(ids(calibration, (row) => row.winner === 'constant'), ['uninformative']);
  for (const id of ['overconfident', 'uninformative', 'held-out-underconfident']) {
    assert.ok(calibration[id].candidate.ece > calibration.calibrated.candidate.ece, id);
  }
  assert.equal(calibration['held-out-underconfident'].heldOut, true);
  assert.equal(calibration.calibrated.count, 1000);
});

function sumCounts(bins) {
  return bins.reduce((total, { count }) => total + count, 0);
}

test('07-15 scores match exact edge cases and reject malformed forecasts', () => {
  assert.equal(brierScore([1, 0], [true, false]), 0);
  assert.equal(brierScore([0, 1], [true, false]), 1);
  assert.equal(brierScore([0.25, 0.25, 0.25, 0.25], [true, false, false, false]), 0.1875);
  assert.equal(expectedCalibrationError([0.25, 0.25, 0.25, 0.25], [true, false, false, false]), 0);
  assert.deepEqual(calibrationBins([0, 1, 0.999], [false, true, true]).map(({ bin, count }) => [bin, count]), [[0, 1], [9, 2]]);
  assert.deepEqual(calibrationBins([0.2, 0.7], [true, false], 2).map(({ bin }) => bin), [0, 1]);
  for (const [forecasts, outcomes] of [
    [[], []], [[1.2], [true]], [[-0.1], [true]], [[NaN], [true]], [[0.5], [1]], [[0.5, 0.5], [true]], ['0.5', [true]],
  ]) {
    assert.throws(() => brierScore(forecasts, outcomes), TypeError);
    assert.throws(() => expectedCalibrationError(forecasts, outcomes), TypeError);
  }
  assert.throws(() => calibrationBins([0.5], [true], 0), TypeError);
  assert.throws(() => calibrationBins([0.5], [true], 101), TypeError);
});

// ---------- 07-16 Wald sequential probability ratio test ----------

test('07-16 the SPRT stops early at both endpoints, keeps error rates bounded and preserves undecided runs', async () => {
  const sprt = await rows('07-16');
  assert.deepEqual(Object.keys(sprt), [...sprtSequences, ...sprtControls].map(({ id }) => id));
  for (const id of ['early-h1', 'early-h0', 'balanced-undecided', 'control-p0', 'control-p1', 'held-out-midpoint']) {
    assert.equal(sprt[id].correct.candidate, true, id);
  }
  assert.deepEqual(sprt['early-h1'].candidate, { decision: 'H1', samples: 4, llr: 3.665163 });
  assert.deepEqual(sprt['early-h0'].candidate, { decision: 'H0', samples: 7, llr: -3.290025 });
  assert.deepEqual(sprt['balanced-undecided'].candidate, { decision: 'undecided', samples: 40, llr: 0.607976 });
  // The fixed test is forced to choose on balanced evidence.
  assert.deepEqual(sprt['balanced-undecided'].baseline, { decision: 'H0', samples: 30, llr: -0.237165 });

  for (const id of ['control-p0', 'control-p1']) {
    const { candidate, baseline, runs } = sprt[id];
    assert.equal(candidate.H0 + candidate.H1 + candidate.undecided, runs, id);
    assert.ok(candidate.wrongRate <= 0.1, id);
    assert.ok(candidate.averageSamples < baseline.averageSamples, id);
    assert.equal(baseline.averageSamples, 30, id);
    assert.equal(baseline.undecided, 0, id);
  }
  const midpoint = sprt['held-out-midpoint'];
  assert.equal(midpoint.heldOut, true);
  assert.ok(midpoint.candidate.undecided >= 1);
  assert.equal(midpoint.candidate.wrongRate, null);
  assert.equal(midpoint.baseline.undecided, 0);
  assert.equal(midpoint.correct.baseline, false);
});

test('07-16 boundaries are exact and malformed rates, sequences and short fixed runs are rejected', () => {
  const bounds = sprtBoundaries();
  for (const [name, value] of [['upper', Math.log(19)], ['lower', -Math.log(19)], ['success', Math.log(2.5)], ['failure', Math.log(0.625)]]) {
    assert.ok(Math.abs(bounds[name] - value) < 1e-12, name);
  }
  // Three successes stay below the upper bound; the fourth crosses it. Six failures stay above the lower bound.
  assert.equal(waldSprt([true, true, true]).decision, 'undecided');
  assert.equal(waldSprt(Array(6).fill(false)).decision, 'undecided');
  assert.equal(waldSprt(Array(6).fill(false)).samples, 6);
  assert.deepEqual(waldSprt([]), { decision: 'undecided', samples: 0, llr: 0 });
  assert.equal(waldSprt(Array(50).fill(true)).samples, 4);
  assert.deepEqual(controlRuns(sprtControls[0]), controlRuns(sprtControls[0]));
  assert.equal(controlRuns(sprtControls[0]).length, 200);
  assert.ok(controlRuns(sprtControls[0]).every((run) => run.length === SPRT_PARAMETERS.maxSamples));

  for (const params of [
    { ...SPRT_PARAMETERS, p0: 0.5, p1: 0.2 }, { ...SPRT_PARAMETERS, p0: 0 }, { ...SPRT_PARAMETERS, p1: 1 },
    { ...SPRT_PARAMETERS, alpha: 0 }, { ...SPRT_PARAMETERS, beta: 0.5 }, { ...SPRT_PARAMETERS, maxSamples: 0 }, null,
  ]) {
    assert.throws(() => waldSprt([true], params), TypeError);
  }
  assert.throws(() => waldSprt([1, 0]), TypeError);
  assert.throws(() => fixedSampleTest(Array(29).fill(true)), TypeError);
  assert.equal(fixedSampleTest(Array(30).fill(false)).decision, 'H0');
});

// ---------- 15-09 value of an additional observation ----------

test('15-09 inspection is chosen only when its value exceeds the cost and never when it cannot change the choice', async () => {
  const inspection = await rows('15-09');
  assert.deepEqual(Object.keys(inspection), inspectionFixtures.map(({ id }) => id));
  for (const row of Object.values(inspection)) {
    for (const [check, value] of Object.entries(row.correct)) assert.equal(value, true, `${row.id} ${check}`);
    assert.ok(row.candidate.evpi >= row.candidate.evsi && row.candidate.evsi >= 0, row.id);
  }
  assert.deepEqual(ids(inspection, (row) => row.candidate.inspect), ['worth-inspecting', 'held-out-capacity']);
  const unchanged = inspection['cannot-change-choice'];
  assert.equal(unchanged.candidate.evsi, 0);
  assert.equal(unchanged.candidate.evpi, 2, 'perfect information would still be worth something');
  assert.deepEqual(unchanged.baseline, { neverInspect: 7.5, alwaysInspect: 7 });
  assert.deepEqual(inspection['too-costly'].baseline, { neverInspect: 0, alwaysInspect: -1 });
  assert.deepEqual(inspection['break-even'].baseline, { neverInspect: 0, alwaysInspect: 0 });
  assert.deepEqual(inspection['held-out-capacity'].oracle, { bestValue: 4.33, policies: 9 });
  assert.deepEqual(inspection['worth-inspecting'].oracle, { bestValue: 7, policies: 4 });
});

test('15-09 an uninformative test has zero value and malformed problems are rejected', () => {
  const base = inspectionFixtures[0].problem;
  const flat = { ...base, observations: { heads: [0.5, 0.5], tails: [0.5, 0.5] } };
  assert.equal(valueOfInformation(flat).evsi, 0);
  assert.equal(inspectionDecision(flat, 0).inspect, false);
  assert.equal(inspectionDecision(base, 0).inspect, true);
  assert.deepEqual(policyEnumeration(flat), { bestValue: 0, policies: 4 });

  for (const problem of [
    null, { ...base, prior: [0.6, 0.3] }, { ...base, prior: [1.2, -0.2] }, { ...base, states: ['sound', 'sound'] },
    { ...base, states: ['Sound', 'faulty'] }, { ...base, actions: { deploy: [10] } }, { ...base, actions: {} },
    { ...base, observations: { pass: [0.9, 0.5], fail: [0.2, 0.5] } }, { ...base, observations: { pass: [1.5, 0], fail: [-0.5, 1] } },
    { ...base, observations: Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((name) => [name, [0.2, 0.2]])) },
    { ...base, actions: Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => [name, [0, 0]])) },
    { ...base, actions: { deploy: [10, NaN], hold: [0, 0] } },
  ]) {
    assert.throws(() => valueOfInformation(problem), TypeError);
    assert.throws(() => policyEnumeration(problem), TypeError);
  }
  for (const cost of [-1, NaN, '1', Infinity]) assert.throws(() => inspectionDecision(base, cost), TypeError);
});
