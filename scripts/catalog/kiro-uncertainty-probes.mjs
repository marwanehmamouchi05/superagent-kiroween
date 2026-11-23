// Uncertainty and monitoring catalog probes: 05-19, 05-20, 05-21, 07-15, 07-16 and 15-09.
// Every fixture is synthetic with a fixed seed, prior and process parameters. Nothing is fitted or trained.
import { trials } from './experiments.mjs';

export const UNCERTAINTY_IDS = Object.freeze(['05-19', '05-20', '05-21', '07-15', '07-16', '15-09']);

const fail = (message) => { throw new TypeError(message); };
const round = (value, digits = 6) => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale || 0;
};
const sum = (values) => values.reduce((total, value) => total + value, 0);
const average = (values) => sum(values) / values.length;
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const bits = (text) => [...text].map((char) => char === '1');
const isCount = (value, low, high) => Number.isInteger(value) && value >= low && value <= high;

export function seededRandom(seed) {
  if (!isCount(seed, 0, 0xffffffff)) fail('seed must be an unsigned 32-bit integer');
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussian(random) {
  const radius = Math.sqrt(-2 * Math.log(1 - random()));
  return radius * Math.cos(2 * Math.PI * random());
}

function checkBinary(observations, limit, name = 'observations') {
  if (!Array.isArray(observations) || observations.length > limit) fail(`${name} must be a list of at most ${limit} entries`);
  for (const value of observations) if (typeof value !== 'boolean') fail(`${name} must contain only booleans`);
}

// Lowest non-null scores, in declaration order, so ties stay visible.
function lowest(scores) {
  const values = Object.values(scores).filter((value) => value !== null);
  if (values.length === 0) return [];
  const minimum = Math.min(...values);
  return Object.keys(scores).filter((name) => scores[name] === minimum);
}

// ---------- 05-19 Kalman and particle tracking ----------

export const TRACKING_MODEL = Object.freeze({ q: 0.01, particles: 200 });

function checkSeries(measurements) {
  if (!Array.isArray(measurements) || measurements.length === 0 || measurements.length > 512) {
    fail('measurements must be a list of 1 to 512 entries');
  }
  for (const value of measurements) if (value !== null && !Number.isFinite(value)) fail('each measurement must be a finite number or null');
}

function checkNoise(model) {
  const { q, r } = model ?? {};
  if (!Number.isFinite(q) || q < 0 || q > 1e6) fail('q must be a finite non-negative variance');
  if (!Number.isFinite(r) || r <= 0 || r > 1e6) fail('r must be a finite positive variance');
}

// Random-walk state x[t] = x[t-1] + N(0, q), measurement z[t] = x[t] + N(0, r). A null measurement is a sensor gap.
export function kalmanFilter(measurements, model) {
  checkSeries(measurements);
  checkNoise(model);
  const { q, r } = model;
  let x = null;
  let p = null;
  const estimates = [];
  const variances = [];
  for (const z of measurements) {
    if (x === null) {
      if (z !== null) { x = z; p = r; }
    } else {
      p += q;
      if (z !== null) {
        const gain = p / (p + r);
        x += gain * (z - x);
        p *= 1 - gain;
      }
    }
    estimates.push(x);
    variances.push(p);
  }
  return { estimates, variances };
}

export function lastValueEstimate(measurements) {
  checkSeries(measurements);
  let last = null;
  return { estimates: measurements.map((z) => (last = z ?? last)) };
}

function systematicResample(cloud, weights, total, random) {
  const step = total / cloud.length;
  const next = new Array(cloud.length);
  let pointer = random() * step;
  let index = 0;
  let cumulative = weights[0];
  for (let slot = 0; slot < cloud.length; slot += 1) {
    while (pointer > cumulative && index < cloud.length - 1) { index += 1; cumulative += weights[index]; }
    next[slot] = cloud[index];
    pointer += step;
  }
  return next;
}

// Bootstrap particle filter for the same model, with log-weights so an abrupt shift cannot underflow every weight.
export function particleFilter(measurements, { q, r, particles = TRACKING_MODEL.particles, seed } = {}) {
  checkSeries(measurements);
  checkNoise({ q, r });
  if (!isCount(particles, 1, 1000)) fail('particles must be an integer from 1 to 1000');
  const random = seededRandom(seed);
  const processSd = Math.sqrt(q);
  let cloud = null;
  const estimates = [];
  for (const z of measurements) {
    if (cloud === null) {
      if (z !== null) cloud = Array.from({ length: particles }, () => z + Math.sqrt(r) * gaussian(random));
      estimates.push(cloud === null ? null : average(cloud));
      continue;
    }
    for (let index = 0; index < particles; index += 1) cloud[index] += processSd * gaussian(random);
    if (z === null) { estimates.push(average(cloud)); continue; }
    const logs = cloud.map((x) => -((x - z) ** 2) / (2 * r));
    const top = Math.max(...logs);
    const weights = logs.map((value) => Math.exp(value - top));
    const total = sum(weights);
    estimates.push(sum(cloud.map((x, index) => x * weights[index])) / total);
    cloud = systematicResample(cloud, weights, total, random);
  }
  return { estimates };
}

export const trackingFixtures = [
  { id: 'noisy-constant', seed: 51901, steps: 40, r: 4, truth: () => 10, missing: () => false, expected: { winner: 'filter' } },
  { id: 'sensor-gap', seed: 51902, steps: 40, r: 4, truth: () => 10, missing: (t) => t >= 15 && t < 30, expected: { winner: 'filter' } },
  { id: 'abrupt-shift', seed: 51903, steps: 40, r: 0.25, truth: (t) => (t < 20 ? 0 : 20), missing: () => false,
    expected: { winner: 'last-value' } },
  { id: 'held-out-ramp', seed: 51909, steps: 60, r: 1, truth: (t) => 5 + 0.05 * t, missing: (t) => t % 7 === 6,
    expected: { winner: 'filter' }, heldOut: true },
];

// Noise is drawn at every step, including gaps, so the truth and measurement streams stay aligned.
export function generateTrack({ seed, steps, r, truth, missing }) {
  const random = seededRandom(seed);
  const truthValues = [];
  const measurements = [];
  for (let t = 0; t < steps; t += 1) {
    const value = truth(t);
    const noise = Math.sqrt(r) * gaussian(random);
    truthValues.push(value);
    measurements.push(missing(t) ? null : value + noise);
  }
  return { truth: truthValues, measurements };
}

function rmse(estimates, truth, steps) {
  const used = steps.filter((t) => estimates[t] !== null);
  return used.length ? round(Math.sqrt(average(used.map((t) => (estimates[t] - truth[t]) ** 2)))) : null;
}

export function trackingRows() {
  return trackingFixtures.map((fixture) => {
    const { truth, measurements } = generateTrack(fixture);
    const model = { q: TRACKING_MODEL.q, r: fixture.r };
    const kalman = kalmanFilter(measurements, model);
    const particle = particleFilter(measurements, { ...model, particles: TRACKING_MODEL.particles, seed: fixture.seed + 1 });
    const last = lastValueEstimate(measurements);
    const all = truth.map((_, t) => t);
    const gaps = all.filter((t) => measurements[t] === null);
    const score = ({ estimates }) => ({ rmse: rmse(estimates, truth, all), gapRmse: gaps.length ? rmse(estimates, truth, gaps) : null });
    const covered = all.filter((t) => kalman.variances[t] !== null);
    const inside = covered.filter((t) => Math.abs(kalman.estimates[t] - truth[t]) <= 2 * Math.sqrt(kalman.variances[t]));
    const candidate = { kalman: { ...score(kalman), coverage2Sigma: round(inside.length / covered.length) }, particle: score(particle) };
    const baseline = { lastValue: score(last) };
    const winner = (row) => (row.rmse < baseline.lastValue.rmse ? 'filter' : 'last-value');
    const winners = { kalman: winner(candidate.kalman), particle: winner(candidate.particle) };
    return {
      id: fixture.id, heldOut: fixture.heldOut === true, expected: fixture.expected,
      generator: { steps: fixture.steps, measurementVariance: fixture.r, processVariance: TRACKING_MODEL.q, missingSteps: gaps.length },
      candidate, baseline, winners,
      correct: { kalman: winners.kalman === fixture.expected.winner, particle: winners.particle === fixture.expected.winner },
    };
  });
}

// ---------- 05-20 Bayesian online reliability ----------

export const RELIABILITY_PRIOR = Object.freeze({ alpha: 2, beta: 2 });

function checkPrior(prior) {
  const { alpha, beta } = prior ?? {};
  for (const value of [alpha, beta]) if (!Number.isFinite(value) || value <= 0 || value > 1e6) fail('prior alpha and beta must be positive');
}

// predictions[t] is the probability of success stated before observation t is seen.
export function betaReliability(observations, prior = RELIABILITY_PRIOR) {
  checkBinary(observations, 1024);
  checkPrior(prior);
  let { alpha, beta } = prior;
  const predictions = [];
  for (const success of observations) {
    predictions.push(alpha / (alpha + beta));
    if (success) alpha += 1;
    else beta += 1;
  }
  return { alpha, beta, mean: alpha / (alpha + beta), predictions };
}

// The latest result predicts itself; before any result it falls back to the prior mean.
export function latestResultEstimate(observations, prior = RELIABILITY_PRIOR) {
  checkBinary(observations, 1024);
  checkPrior(prior);
  const fallback = prior.alpha / (prior.alpha + prior.beta);
  return {
    estimate: observations.length ? Number(observations.at(-1)) : null,
    predictions: observations.map((_, t) => (t === 0 ? fallback : Number(observations[t - 1]))),
  };
}

export function fixedPriorEstimate(observations, prior = RELIABILITY_PRIOR) {
  checkBinary(observations, 1024);
  checkPrior(prior);
  const mean = prior.alpha / (prior.alpha + prior.beta);
  return { estimate: mean, predictions: observations.map(() => mean) };
}

function predictiveBrier(predictions, outcomes) {
  return outcomes.length ? round(average(predictions.map((p, t) => (p - Number(outcomes[t])) ** 2))) : null;
}

// Declared outcome sequences. Expected posteriors, errors and latest-result Brier scores are derived by hand.
export const reliabilityFixtures = [
  { id: 'reliable', trueReliability: 0.9, observations: bits('111111' + '0' + '111111' + '0' + '111111'),
    expected: { alpha: 20, beta: 4, posteriorMean: 0.833333, bestEstimate: ['bayes'], bestBrier: ['bayes'], latestBrier: 0.2125 } },
  { id: 'unreliable-recent-success', trueReliability: 0.2, observations: bits('000' + '1' + '0000' + '1' + '000' + '1' + '000000' + '1'),
    expected: { alpha: 6, beta: 18, posteriorMean: 0.25, bestEstimate: ['bayes'], bestBrier: ['bayes'], latestBrier: 0.3625 } },
  { id: 'cold-start', trueReliability: 0.5, observations: bits('11'),
    expected: { alpha: 4, beta: 2, posteriorMean: 0.666667, bestEstimate: ['prior'], bestBrier: ['latest'], latestBrier: 0.125 } },
  { id: 'no-observations', trueReliability: 0.7, observations: [],
    expected: { alpha: 2, beta: 2, posteriorMean: 0.5, bestEstimate: ['bayes', 'prior'], bestBrier: [], latestBrier: null } },
  { id: 'held-out', trueReliability: 0.75, observations: bits('11' + '0' + '1111' + '0' + '111' + '0' + '111' + '0'), heldOut: true,
    expected: { alpha: 14, beta: 6, posteriorMean: 0.7, bestEstimate: ['bayes'], bestBrier: ['bayes'], latestBrier: 0.453125 } },
];

export function reliabilityRows() {
  return reliabilityFixtures.map((fixture) => {
    const { observations, trueReliability: truth, expected } = fixture;
    const bayes = betaReliability(observations, RELIABILITY_PRIOR);
    const latest = latestResultEstimate(observations, RELIABILITY_PRIOR);
    const prior = fixedPriorEstimate(observations, RELIABILITY_PRIOR);
    const error = (estimate) => (estimate === null ? null : round(Math.abs(estimate - truth)));
    const errors = { bayes: error(bayes.mean), latest: error(latest.estimate), prior: error(prior.estimate) };
    const briers = { bayes: predictiveBrier(bayes.predictions, observations), latest: predictiveBrier(latest.predictions, observations),
      prior: predictiveBrier(prior.predictions, observations) };
    const seen = observations.length > 0;
    const candidate = { alpha: bayes.alpha, beta: bayes.beta, posteriorMean: round(bayes.mean), estimationError: errors.bayes,
      brier: briers.bayes, meanPrediction: seen ? round(average(bayes.predictions)) : null,
      observedRate: seen ? round(observations.filter(Boolean).length / observations.length) : null };
    const baseline = { latestResult: { estimate: latest.estimate, estimationError: errors.latest, brier: briers.latest },
      fixedPrior: { estimate: round(prior.estimate), estimationError: errors.prior, brier: briers.prior } };
    const bestEstimate = lowest(errors);
    const bestBrier = lowest(briers);
    return {
      id: fixture.id, heldOut: fixture.heldOut === true, trueReliability: truth, observations: observations.length,
      expected, candidate, baseline, bestEstimate, bestBrier,
      correct: {
        posterior: candidate.alpha === expected.alpha && candidate.beta === expected.beta && candidate.posteriorMean === expected.posteriorMean,
        bestEstimate: same(bestEstimate, expected.bestEstimate), bestBrier: same(bestBrier, expected.bestBrier),
        latestBrier: briers.latest === expected.latestBrier,
      },
    };
  });
}

// ---------- 05-21 stream drift ----------

export const DRIFT_PARAMETERS = Object.freeze({ window: 10, threshold: 0.3, delta: 0.002, minSide: 5, maxWindow: 256 });

function checkStream(stream) {
  if (!Array.isArray(stream) || stream.length === 0 || stream.length > 1024) fail('stream must be a list of 1 to 1024 values');
  for (const value of stream) if (!Number.isFinite(value) || value < 0 || value > 1) fail('stream values must be finite numbers in [0, 1]');
}

// Baseline: compare two adjacent fixed windows and reset after an alarm.
export function twoWindowDetector(stream, { window = 10, threshold = 0.3 } = {}) {
  checkStream(stream);
  if (!isCount(window, 1, 128)) fail('window must be an integer from 1 to 128');
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) fail('threshold must be in (0, 1]');
  let buffer = [];
  const alarms = [];
  stream.forEach((value, t) => {
    buffer.push(value);
    if (buffer.length > 2 * window) buffer.shift();
    if (buffer.length < 2 * window) return;
    if (Math.abs(average(buffer.slice(window)) - average(buffer.slice(0, window))) > threshold) {
      alarms.push(t);
      buffer = [];
    }
  });
  return { alarms };
}

// Simplified ADWIN. It scans every split of a bounded window exactly, with no exponential-histogram buckets, and uses the
// variance-based cut bound eps = sqrt(2/m * var * ln(2n/delta)) + 2/(3m) * ln(2n/delta), m = 1/(1/n0 + 1/n1).
// On a cut it drops the whole older side at the largest-margin split instead of shrinking one element at a time.
export function adaptiveSplitDetector(stream, { delta = 0.002, minSide = 5, maxWindow = 256 } = {}) {
  checkStream(stream);
  if (!Number.isFinite(delta) || delta <= 0 || delta >= 1) fail('delta must be in (0, 1)');
  if (!isCount(minSide, 1, 64)) fail('minSide must be an integer from 1 to 64');
  if (!isCount(maxWindow, 2 * minSide, 4096)) fail('maxWindow must hold two sides and be at most 4096');
  let window = [];
  const alarms = [];
  const cuts = [];
  stream.forEach((value, t) => {
    window.push(value);
    if (window.length > maxWindow) window.shift();
    const n = window.length;
    if (n < 2 * minSide) return;
    const total = sum(window);
    const mean = total / n;
    const variance = sum(window.map((item) => (item - mean) ** 2)) / n;
    const log = Math.log((2 * n) / delta);
    let best = null;
    let prefix = 0;
    for (let n0 = 1; n0 < n; n0 += 1) {
      prefix += window[n0 - 1];
      const n1 = n - n0;
      if (n0 < minSide || n1 < minSide) continue;
      const m = 1 / (1 / n0 + 1 / n1);
      const bound = Math.sqrt((2 / m) * variance * log) + (2 / (3 * m)) * log;
      const margin = Math.abs(prefix / n0 - (total - prefix) / n1) - bound;
      if (margin > 0 && (best === null || margin > best.margin)) best = { n0, margin };
    }
    if (best === null) return;
    alarms.push(t);
    cuts.push({ step: t, dropped: best.n0 });
    window = window.slice(best.n0);
  });
  return { alarms, cuts, finalWindow: window.length };
}

export function generateStream({ seed, length, sd, level }) {
  const random = seededRandom(seed);
  return Array.from({ length }, (_, t) => clamp(level(t) + sd * gaussian(random), 0, 1));
}

// An alarm in [change, change + maxDelay] detects that change; any other alarm is false.
export function scoreAlarms(alarms, changePoints, maxDelay) {
  const delays = changePoints.map((change) => {
    const hit = alarms.find((step) => step >= change && step <= change + maxDelay);
    return hit === undefined ? null : hit - change;
  });
  const falseAlarms = alarms.filter((step) => !changePoints.some((change) => step >= change && step <= change + maxDelay));
  return { delays, falseAlarms, correct: delays.every((delay) => delay !== null) && falseAlarms.length === 0 };
}

export const driftFixtures = [
  { id: 'stable', seed: 52101, length: 200, sd: 0.1, level: () => 0.5, changePoints: [], maxDelay: 40 },
  { id: 'abrupt', seed: 52102, length: 200, sd: 0.05, level: (t) => (t < 100 ? 0.2 : 0.9), changePoints: [100], maxDelay: 40 },
  { id: 'drift-with-noise', seed: 52103, length: 300, sd: 0.1, changePoints: [100], maxDelay: 100, heldOut: true,
    level: (t) => (t < 100 ? 0.2 : t < 150 ? 0.2 + 0.012 * (t - 100) : 0.8) },
  { id: 'held-out-shift', seed: 52109, length: 240, sd: 0.1, level: (t) => (t < 120 ? 0.3 : 0.7), changePoints: [120], maxDelay: 60,
    heldOut: true },
];

export function driftRows() {
  return driftFixtures.map((fixture) => {
    const stream = generateStream(fixture);
    const adaptive = adaptiveSplitDetector(stream, DRIFT_PARAMETERS);
    const windowed = twoWindowDetector(stream, DRIFT_PARAMETERS);
    const candidateScore = scoreAlarms(adaptive.alarms, fixture.changePoints, fixture.maxDelay);
    const baselineScore = scoreAlarms(windowed.alarms, fixture.changePoints, fixture.maxDelay);
    return {
      id: fixture.id, heldOut: fixture.heldOut === true,
      expected: { changePoints: fixture.changePoints, maxDelay: fixture.maxDelay },
      generator: { length: fixture.length, sd: fixture.sd },
      candidate: { alarms: adaptive.alarms, cuts: adaptive.cuts, delays: candidateScore.delays, falseAlarms: candidateScore.falseAlarms },
      baseline: { alarms: windowed.alarms, delays: baselineScore.delays, falseAlarms: baselineScore.falseAlarms },
      correct: { candidate: candidateScore.correct, baseline: baselineScore.correct },
    };
  });
}

// ---------- 07-15 Brier score and calibration ----------

export const CALIBRATION_SETTINGS = Object.freeze({ constant: 0.5, bins: 10 });

function checkForecasts(forecasts, outcomes) {
  if (!Array.isArray(forecasts) || forecasts.length === 0 || forecasts.length > 5000) fail('forecasts must be a list of 1 to 5000 values');
  for (const value of forecasts) if (!Number.isFinite(value) || value < 0 || value > 1) fail('forecasts must be probabilities');
  checkBinary(outcomes, 5000, 'outcomes');
  if (outcomes.length !== forecasts.length) fail('forecasts and outcomes must have the same length');
}

export function brierScore(forecasts, outcomes) {
  checkForecasts(forecasts, outcomes);
  return average(forecasts.map((p, index) => (p - Number(outcomes[index])) ** 2));
}

// Equal-width bins; a forecast of exactly 1 joins the top bin. Empty bins are omitted.
export function calibrationBins(forecasts, outcomes, bins = CALIBRATION_SETTINGS.bins) {
  checkForecasts(forecasts, outcomes);
  if (!isCount(bins, 1, 100)) fail('bins must be an integer from 1 to 100');
  const rows = Array.from({ length: bins }, (_, bin) => ({ bin, count: 0, forecastSum: 0, hits: 0 }));
  forecasts.forEach((p, index) => {
    const row = rows[Math.min(bins - 1, Math.floor(p * bins))];
    row.count += 1;
    row.forecastSum += p;
    row.hits += Number(outcomes[index]);
  });
  return rows.filter(({ count }) => count > 0)
    .map(({ bin, count, forecastSum, hits }) => ({ bin, count, meanForecast: forecastSum / count, observedRate: hits / count }));
}

export function expectedCalibrationError(forecasts, outcomes, bins = CALIBRATION_SETTINGS.bins) {
  const rows = calibrationBins(forecasts, outcomes, bins);
  return sum(rows.map(({ count, meanForecast, observedRate }) => (count / forecasts.length) * Math.abs(meanForecast - observedRate)));
}

// Forecast probabilities sit on a fixed grid; outcomes come from a separate seeded draw at the stated true rate.
export function calibrationData(fixture) {
  if (fixture.forecasts) return { forecasts: fixture.forecasts, outcomes: fixture.outcomes };
  const { seed, count, forecast, rate } = fixture.generate;
  const random = seededRandom(seed);
  const forecasts = [];
  const outcomes = [];
  for (let index = 0; index < count; index += 1) {
    const p = (index + 0.5) / count;
    forecasts.push(forecast(p));
    outcomes.push(random() < rate(p));
  }
  return { forecasts, outcomes };
}

const generated = (seed, forecast, rate = (p) => p) => ({ seed, count: 1000, forecast, rate });
const eceSide = (side) => ({ ece: side, eceThreshold: 0.08 });

export const calibrationFixtures = [
  { id: 'hand-check', forecasts: [0.9, 0.9, 0.1, 0.1, 0.5, 0.5], outcomes: bits('100011'),
    expected: { brier: 0.223333, ece: 0.333333, constantBrier: 0.25, constantEce: 0, winner: 'forecast' } },
  { id: 'calibrated', generate: generated(71501, (p) => p), expected: { winner: 'forecast', ...eceSide('below') } },
  { id: 'overconfident', generate: generated(71502, (p) => clamp(0.5 + 2.5 * (p - 0.5), 0.02, 0.98)),
    expected: { winner: 'forecast', ...eceSide('above') } },
  { id: 'uninformative', generate: generated(71503, (p) => p, () => 0.7), expected: { winner: 'constant', ...eceSide('above') } },
  { id: 'held-out-underconfident', generate: generated(71509, (p) => 0.5 + 0.5 * (p - 0.5)), heldOut: true,
    expected: { winner: 'forecast', ...eceSide('above') } },
];

function calibrationSummary(forecasts, outcomes) {
  return {
    brier: round(brierScore(forecasts, outcomes)),
    ece: round(expectedCalibrationError(forecasts, outcomes)),
    bins: calibrationBins(forecasts, outcomes).map(({ bin, count, meanForecast, observedRate }) =>
      ({ bin, count, meanForecast: round(meanForecast), observedRate: round(observedRate) })),
  };
}

export function calibrationRows() {
  return calibrationFixtures.map((fixture) => {
    const { forecasts, outcomes } = calibrationData(fixture);
    const candidate = calibrationSummary(forecasts, outcomes);
    const baseline = calibrationSummary(forecasts.map(() => CALIBRATION_SETTINGS.constant), outcomes);
    const winner = candidate.brier < baseline.brier ? 'forecast' : 'constant';
    const { expected } = fixture;
    const correct = expected.eceThreshold === undefined
      ? { winner: winner === expected.winner, brier: candidate.brier === expected.brier, ece: candidate.ece === expected.ece,
        constant: baseline.brier === expected.constantBrier && baseline.ece === expected.constantEce }
      : { winner: winner === expected.winner, ece: (candidate.ece > expected.eceThreshold ? 'above' : 'below') === expected.ece };
    return { id: fixture.id, heldOut: fixture.heldOut === true, count: forecasts.length, expected, candidate, baseline, winner, correct };
  });
}

// ---------- 07-16 Wald sequential probability ratio test ----------

export const SPRT_PARAMETERS = Object.freeze({ p0: 0.2, p1: 0.5, alpha: 0.05, beta: 0.05, maxSamples: 40, fixedSamples: 30 });

function checkSprt(params) {
  const { p0, p1, alpha, beta, maxSamples, fixedSamples } = params ?? {};
  if (!(Number.isFinite(p0) && Number.isFinite(p1) && p0 > 0 && p0 < p1 && p1 < 1)) fail('rates must satisfy 0 < p0 < p1 < 1');
  for (const value of [alpha, beta]) if (!Number.isFinite(value) || value <= 0 || value >= 0.5) fail('alpha and beta must be in (0, 0.5)');
  if (!isCount(maxSamples, 1, 4096) || !isCount(fixedSamples, 1, 4096)) fail('sample limits must be integers from 1 to 4096');
}

export function sprtBoundaries(params = SPRT_PARAMETERS) {
  checkSprt(params);
  const { p0, p1, alpha, beta } = params;
  return { upper: Math.log((1 - beta) / alpha), lower: Math.log(beta / (1 - alpha)),
    success: Math.log(p1 / p0), failure: Math.log((1 - p1) / (1 - p0)) };
}

// Stops at the first boundary crossing; a run that reaches maxSamples or its end without one stays undecided.
export function waldSprt(observations, params = SPRT_PARAMETERS) {
  checkBinary(observations, 4096);
  const { upper, lower, success, failure } = sprtBoundaries(params);
  const limit = Math.min(observations.length, params.maxSamples);
  let llr = 0;
  for (let index = 0; index < limit; index += 1) {
    llr += observations[index] ? success : failure;
    if (llr >= upper) return { decision: 'H1', samples: index + 1, llr: round(llr) };
    if (llr <= lower) return { decision: 'H0', samples: index + 1, llr: round(llr) };
  }
  return { decision: 'undecided', samples: limit, llr: round(llr) };
}

// Baseline: always decides from the first fixedSamples observations; a zero log-likelihood ratio keeps H0.
export function fixedSampleTest(observations, params = SPRT_PARAMETERS) {
  checkBinary(observations, 4096);
  const { success, failure } = sprtBoundaries(params);
  if (observations.length < params.fixedSamples) fail(`the fixed test needs ${params.fixedSamples} observations`);
  const llr = sum(observations.slice(0, params.fixedSamples).map((value) => (value ? success : failure)));
  return { decision: llr > 0 ? 'H1' : 'H0', samples: params.fixedSamples, llr: round(llr) };
}

export const sprtSequences = [
  { id: 'early-h1', observations: bits('1111' + '10'.repeat(13)),
    expected: { sequential: { decision: 'H1', samples: 4, llr: 3.665163 }, fixed: 'H1' } },
  { id: 'early-h0', observations: bits('0000000' + '001'.repeat(7) + '00'),
    expected: { sequential: { decision: 'H0', samples: 7, llr: -3.290025 }, fixed: 'H0' } },
  { id: 'balanced-undecided', observations: bits('100'.repeat(13) + '1'),
    expected: { sequential: { decision: 'undecided', samples: 40, llr: 0.607976 }, fixed: 'H0' } },
];

export const sprtControls = [
  { id: 'control-p0', seed: 71601, rate: 0.2, runs: 200, truth: 'H0' },
  { id: 'control-p1', seed: 71602, rate: 0.5, runs: 200, truth: 'H1' },
  { id: 'held-out-midpoint', seed: 71609, rate: 0.35, runs: 200, truth: null, heldOut: true },
];

export function controlRuns({ seed, rate, runs }, length = SPRT_PARAMETERS.maxSamples) {
  const random = seededRandom(seed);
  return Array.from({ length: runs }, () => Array.from({ length }, () => random() < rate));
}

function tally(results, truth) {
  const counts = { H0: 0, H1: 0, undecided: 0 };
  for (const { decision } of results) counts[decision] += 1;
  const wrong = truth === null ? null : counts[truth === 'H0' ? 'H1' : 'H0'];
  return { ...counts, wrongRate: wrong === null ? null : round(wrong / results.length),
    undecidedRate: round(counts.undecided / results.length), averageSamples: round(average(results.map(({ samples }) => samples))) };
}

export function sprtRows() {
  const sequences = sprtSequences.map(({ id, observations, expected }) => {
    const candidate = waldSprt(observations);
    const baseline = fixedSampleTest(observations);
    return { id, heldOut: false, expected, candidate, baseline,
      correct: { candidate: same(candidate, expected.sequential), baseline: baseline.decision === expected.fixed } };
  });
  const controls = sprtControls.map((control) => {
    const runs = controlRuns(control);
    const candidate = tally(runs.map((run) => waldSprt(run)), control.truth);
    const baseline = tally(runs.map((run) => fixedSampleTest(run)), control.truth);
    const expected = control.truth === null
      ? { truth: null, rate: control.rate, minUndecided: 1 }
      : { truth: control.truth, rate: control.rate, maxWrongRate: 0.1, maxAverageSamples: SPRT_PARAMETERS.fixedSamples };
    const correct = control.truth === null
      ? { candidate: candidate.undecided >= 1, baseline: baseline.undecided >= 1 }
      : { candidate: candidate.wrongRate <= 0.1 && candidate.averageSamples < SPRT_PARAMETERS.fixedSamples, baseline: baseline.wrongRate <= 0.1 };
    return { id: control.id, heldOut: control.heldOut === true, runs: control.runs, expected, candidate, baseline, correct };
  });
  return [...sequences, ...controls];
}

// ---------- 15-09 value of an additional observation ----------

const SLUG = /^[a-z][a-z0-9-]{0,31}$/;
const TOLERANCE = 1e-9;

function checkNames(names, low, high, label) {
  if (names.length < low || names.length > high) fail(`${label} must have ${low} to ${high} entries`);
  if (names.some((name) => typeof name !== 'string' || !SLUG.test(name)) || new Set(names).size !== names.length) {
    fail(`${label} must be distinct lowercase slugs`);
  }
}

function checkProblem(problem) {
  if (!problem || typeof problem !== 'object') fail('problem must be an object');
  const { states, prior, actions, observations } = problem;
  if (!Array.isArray(states)) fail('states must be a list');
  checkNames(states, 1, 8, 'states');
  if (!Array.isArray(prior) || prior.length !== states.length || prior.some((p) => !Number.isFinite(p) || p < 0)) {
    fail('prior must give a non-negative probability per state');
  }
  if (Math.abs(sum(prior) - 1) > TOLERANCE) fail('prior must sum to 1');
  for (const [table, high, label] of [[actions, 6, 'actions'], [observations, 4, 'observations']]) {
    if (!table || typeof table !== 'object' || Array.isArray(table)) fail(`${label} must be an object`);
    checkNames(Object.keys(table), 1, high, label);
    for (const row of Object.values(table)) {
      if (!Array.isArray(row) || row.length !== states.length || row.some((value) => !Number.isFinite(value) || Math.abs(value) > 1e9)) {
        fail(`each ${label} entry needs one finite value per state`);
      }
    }
  }
  for (let state = 0; state < states.length; state += 1) {
    const column = Object.values(observations).map((row) => row[state]);
    if (column.some((p) => p < 0 || p > 1) || Math.abs(sum(column) - 1) > TOLERANCE) fail('observation likelihoods must sum to 1 per state');
  }
}

// First action with the highest value, compared at nine decimals so float noise cannot flip a tie.
function bestAction(actions, weights) {
  let best = null;
  for (const [name, utilities] of Object.entries(actions)) {
    const value = sum(utilities.map((utility, state) => weights[state] * utility));
    if (best === null || round(value, 9) > round(best[1], 9)) best = [name, value];
  }
  return best;
}

export function valueOfInformation(problem) {
  checkProblem(problem);
  const { prior, actions, observations } = problem;
  const [priorAction, priorValue] = bestAction(actions, prior);
  const policy = {};
  let withInformation = 0;
  for (const [outcome, likelihood] of Object.entries(observations)) {
    const [action, value] = bestAction(actions, prior.map((p, state) => p * likelihood[state]));
    policy[outcome] = action;
    withInformation += value;
  }
  const perfect = sum(prior.map((p, state) => p * Math.max(...Object.values(actions).map((utilities) => utilities[state]))));
  return { priorAction, priorValue: round(priorValue), valueWithInformation: round(withInformation),
    evsi: round(withInformation - priorValue), evpi: round(perfect - priorValue), policy };
}

// Inspect only when the expected value of the observation strictly exceeds its cost.
export function inspectionDecision(problem, cost) {
  if (!Number.isFinite(cost) || cost < 0 || cost > 1e9) fail('cost must be a finite non-negative number');
  const value = valueOfInformation(problem);
  const inspect = value.evsi > round(cost);
  const neverInspect = value.priorValue;
  const alwaysInspect = round(value.valueWithInformation - cost);
  return { ...value, inspect, netValue: inspect ? alwaysInspect : neverInspect, neverInspect, alwaysInspect };
}

// Independent oracle: score every deterministic observation-to-action policy.
export function policyEnumeration(problem) {
  checkProblem(problem);
  const { prior, actions, observations } = problem;
  const likelihoods = Object.values(observations);
  let best = -Infinity;
  let policies = 0;
  const visit = (index, value) => {
    if (index === likelihoods.length) { policies += 1; best = Math.max(best, value); return; }
    for (const utilities of Object.values(actions)) {
      visit(index + 1, value + sum(prior.map((p, state) => p * likelihoods[index][state] * utilities[state])));
    }
  };
  visit(0, 0);
  return { bestValue: round(best), policies };
}

const release = (prior, observations) => ({ states: ['sound', 'faulty'], prior, actions: { deploy: [10, -40], hold: [0, 0] }, observations });
const perfectTest = { pass: [1, 0], fail: [0, 1] };
const perfectValue = { priorAction: 'hold', priorValue: 0, valueWithInformation: 7, evsi: 7, evpi: 7, policy: { pass: 'deploy', fail: 'hold' } };

export const inspectionFixtures = [
  { id: 'worth-inspecting', problem: release([0.7, 0.3], perfectTest), cost: 2,
    expected: { ...perfectValue, inspect: true, netValue: 5 } },
  { id: 'cannot-change-choice', problem: release([0.95, 0.05], { pass: [0.9, 0.6], fail: [0.1, 0.4] }), cost: 0.5,
    expected: { priorAction: 'deploy', priorValue: 7.5, valueWithInformation: 7.5, evsi: 0, evpi: 2,
      policy: { pass: 'deploy', fail: 'deploy' }, inspect: false, netValue: 7.5 } },
  { id: 'too-costly', problem: release([0.7, 0.3], perfectTest), cost: 8, expected: { ...perfectValue, inspect: false, netValue: 0 } },
  { id: 'break-even', problem: release([0.7, 0.3], perfectTest), cost: 7, expected: { ...perfectValue, inspect: false, netValue: 0 } },
  { id: 'held-out-capacity', heldOut: true, cost: 1,
    problem: { states: ['low', 'mid', 'high'], prior: [0.5, 0.3, 0.2],
      actions: { small: [6, 2, -10], medium: [3, 5, 0], large: [0, 3, 6] },
      observations: { quiet: [0.9, 0.5, 0.1], busy: [0.1, 0.5, 0.9] } },
    expected: { priorAction: 'medium', priorValue: 3, valueWithInformation: 4.33, evsi: 1.33, evpi: 2.7,
      policy: { quiet: 'small', busy: 'large' }, inspect: true, netValue: 3.33 } },
];

export function inspectionRows() {
  return inspectionFixtures.map(({ id, problem, cost, expected, heldOut }) => {
    const decision = inspectionDecision(problem, cost);
    const oracle = policyEnumeration(problem);
    const candidate = Object.fromEntries(Object.keys(expected).map((key) => [key, decision[key]]));
    const baseline = { neverInspect: decision.neverInspect, alwaysInspect: decision.alwaysInspect };
    return { id, heldOut: heldOut === true, cost, expected, candidate, baseline, oracle,
      correct: { candidate: same(candidate, expected), oracle: oracle.bestValue === decision.valueWithInformation,
        dominant: decision.netValue === Math.max(baseline.neverInspect, baseline.alwaysInspect) } };
  });
}

// ---------- catalog interface ----------

const PROBES = {
  '05-19': ['Scalar random-walk Kalman filter and a 200-particle seeded bootstrap particle filter with systematic resampling, '
    + 'fixed process variance 0.01 and the declared sensor variance, on generated trajectories with gaps, noise and an abrupt shift.',
  'Last-value estimate that holds the latest measurement through gaps.', trackingRows],
  '05-20': ['Beta-Bernoulli online reliability from a fixed Beta(2, 2) prior over declared binary outcomes, scored by estimation '
    + 'error against the declared reliability and by one-step predictive Brier score. No parameter is fitted.',
  'Latest single result, and the fixed prior mean without updates.', reliabilityRows],
  '05-21': ['Simplified ADWIN: exact scan of every split of a bounded 256-value window in [0, 1] with the variance-based cut bound '
    + 'at delta 0.002 and five values per side; a cut drops the older side at the largest-margin split. No exponential histogram.',
  'Two adjacent ten-value windows with a 0.3 absolute mean-difference threshold, reset after each alarm.', driftRows],
  '07-15': ['Brier score and ten-bin expected calibration error of fixed forecast probabilities against outcomes drawn by a '
    + 'separate seeded generator, plus a hand-derived case.', 'Constant 0.5 confidence on the same outcomes.', calibrationRows],
  '07-16': ['Wald sequential probability ratio test of p0 = 0.2 against p1 = 0.5 with alpha = beta = 0.05, truncated at 40 '
    + 'observations, reporting undecided runs.', 'Fixed-sample likelihood-ratio test on the first 30 observations of the same runs.',
  sprtRows],
  '15-09': ['Expected value of sample information in a finite decision problem with fixed prior, likelihoods and utilities; inspect '
    + 'only when it strictly exceeds the cost, checked against exhaustive policy enumeration.', 'Never inspect, and always inspect.',
  inspectionRows],
};

export async function uncertaintyProbes() {
  const result = {};
  for (const id of UNCERTAINTY_IDS) {
    const [method, baseline, rows] = PROBES[id];
    result[id] = { method, baseline, samples: await trials(rows) };
  }
  return result;
}
