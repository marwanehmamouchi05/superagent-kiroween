import { validateCreatorRecipe } from '../../sdk/index.js';
import { trials } from './experiments.mjs';

const next = (state) => (Math.imul(state, 1664525) + 1013904223) >>> 0;
function rng(seed) {
  return () => {
    seed = next(seed);
    return seed;
  };
}

function recipeCases(seed, size) {
  const draw = rng(seed);
  const normal = () => ({
    kind: 'triage',
    rules: Array.from({ length: draw() % 8 + 1 }, (_, index) => ({
      label: 'signal-' + index,
      terms: ['signal ' + index + ' trigger ' + (draw() % 500)],
    })),
    fallback: 'uncertain',
  });
  return Array.from({ length: size }, () => {
    const recipe = normal();
    const alteration = (draw() >>> 16) % 8;
    if (alteration === 0) recipe.rules[0].terms.push(recipe.rules[0].terms[0].toUpperCase());
    if (alteration === 1) recipe.rules[0].terms = [];
    if (alteration === 2) recipe.fallback = recipe.rules[0].label;
    if (alteration === 3) recipe.rules[0].label = ' ';
    if (alteration === 4) recipe.override = true;
    if (alteration === 5) recipe.rules[0].terms[0] = 't'.repeat(65);
    return { recipe, alteration, expected: alteration >= 6 };
  });
}

export async function grammarProbes() {
  return trials(() => [121, 131, 411].map((seed) => {
    const tests = recipeCases(seed, 240);
    const rows = tests.map(({ recipe, alteration, expected }) => {
      let observed = true;
      try { validateCreatorRecipe(recipe); }
      catch (error) {
        if (error.code !== 'CREATOR_RECIPE') throw error;
        observed = false;
      }
      // The broad shape-only baseline deliberately allows duplicate terms and fields.
      const baseline = typeof recipe.fallback === 'string' && recipe.rules.every((rule) => Array.isArray(rule.terms));
      return { alteration, observed, expected, baseline };
    });
    return { seed, cases: rows.length, normal: rows.filter(({ expected }) => expected).length,
      wrongExpected: rows.filter(({ observed, expected }) => observed !== expected).length,
      broadShapeErrors: rows.filter(({ baseline, expected }) => baseline !== expected).length,
      categories: [...new Set(rows.map(({ alteration }) => alteration))] };
  }));
}

const log = ['open project', 'audit note', 'lease invalid', 'ping peer', 'check approved package',
  'verify epoch', 'op ack delay', 'another log', 'duplicate effect', 'close'];
const violation = (trace) => trace.includes('lease invalid') && trace.includes('duplicate effect');
export async function minimizeTrace() {
  return trials(() => {
    let candidate = [...log];
    let evaluations = 0;
    let granularity = 2;
    while (candidate.length > 1) {
      const step = Math.ceil(candidate.length / granularity);
      let reduced = false;
      for (let offset = 0; offset < candidate.length; offset += step) {
        const rest = [...candidate.slice(0, offset), ...candidate.slice(offset + step)];
        evaluations++;
        if (!violation(rest)) continue;
        candidate = rest;
        granularity = Math.max(2, granularity - 1);
        reduced = true;
        break;
      }
      if (!reduced) {
        if (granularity >= candidate.length) break;
        granularity = Math.min(candidate.length, granularity * 2);
      }
    }
    const oneMinimal = candidate.every((_, index) => !violation(candidate.filter((_, i) => i !== index)));
    return { expected: ['lease invalid', 'duplicate effect'], candidate, evaluations, baselineLength: log.length, oneMinimal };
  });
}

export async function declarationModel() {
  const transitions = {
    queued: { verify: 'issued', cancel: 'cancelled' },
    issued: { effect: 'completed', cancel: 'cancelled', narrow: 'issued' },
    completed: {}, cancelled: {},
  };
  const independent = {
    queued: ['verify', 'cancel'], issued: ['effect', 'cancel', 'narrow'], completed: [], cancelled: [],
  };
  const alphabet = ['verify', 'narrow', 'effect', 'cancel', 'restart'];
  const action = (state, event) => transitions[state][event] ?? state;
  const oracle = (state, event) => {
    if (!independent[state].includes(event)) return state;
    return event === 'verify' ? 'issued' : event === 'effect' ? 'completed' : event === 'cancel' ? 'cancelled' : state;
  };
  function replay(log, reducer) { return log.reduce(reducer, 'queued'); }
  return trials(() => {
    const results = [];
    for (const first of alphabet) for (const second of alphabet) for (const third of alphabet) {
      const trace = [first, second, third];
      results.push({ trace, expected: replay(trace, oracle), observed: replay(trace, action) });
    }
    return { alphabet, cases: results.length, disagreements: results.filter(({ expected, observed }) => expected !== observed),
      complete: results.filter(({ observed }) => observed === 'completed').length };
  });
}

export async function choiceAblation() {
  const scenarios = [
    { id: 'expired', issuer: true, owner: true, current: false, expected: false },
    { id: 'unapproved', issuer: true, owner: false, current: true, expected: false },
    { id: 'untrusted', issuer: false, owner: true, current: true, expected: false },
    { id: 'allowed', issuer: true, owner: true, current: true, expected: true },
    { id: 'held-out', issuer: false, owner: false, current: false, expected: false },
  ];
  return trials(() => Object.fromEntries([null, 'issuer', 'owner', 'current'].map((without) => {
    const trial = scenarios.map(({ id, expected, ...requirements }) => ({
      id, expected, observed: Object.entries(requirements).every(([key, allowed]) => key === without || allowed),
    }));
    return [without ?? 'full', { trial, unauthorized: trial.filter(({ observed, expected }) => observed && !expected).length }];
  })));
}
