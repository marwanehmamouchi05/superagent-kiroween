import test from 'node:test';
import assert from 'node:assert/strict';

import { scoreEvidenceTerms } from '../src/workspace/context-relevance.js';

// Expected values are pinned from hand derivations, not from a second copy of
// the formula. BM25 with k1 = 1.2, b = 0.75 and
// idf = ln(1 + (N - df + 0.5) / (df + 0.5)).
// Constants: ln2 = 0.6931471805599453, ln3 = 1.0986122886681098,
// ln7 = 1.9459101090932196, ln10 = 2.302585092994046.

function assertClose(actual, expected, message) {
  assert.equal(typeof actual, 'number', message);
  assert.ok(
    Math.abs(actual - expected) <= 1e-12,
    `${message ?? 'score'}: expected ${expected}, got ${actual}`,
  );
}

function deepFreeze(value) {
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

test('single matching document uses smoothed idf ln(4/3)', () => {
  const [result] = scoreEvidenceTerms([['alpha']], ['alpha']);
  // N = 1, df = 1, tf = 1, dl = avgdl = 1: tf factor = 2.2 / 2.2 = 1.
  assertClose(result.score, 0.2876820724517808);
  assert.deepEqual(result.matchedTerms, ['alpha']);
});

test('repeated terms raise the score with saturation', () => {
  const results = scoreEvidenceTerms(
    [
      ['alpha', 'x', 'y'],
      ['alpha', 'alpha', 'y'],
      ['alpha', 'alpha', 'alpha'],
      ['z', 'z', 'z'],
    ],
    ['alpha'],
  );
  // N = 4, df = 3: idf = ln(10/7) = 0.3566749439387264. All lengths 3, norm 1.
  // tf 1 -> 2.2/2.2 = 1; tf 2 -> 4.4/3.2 = 1.375; tf 3 -> 6.6/4.2 = 11/7.
  assertClose(results[0].score, 0.3566749439387264, 'tf 1');
  assertClose(results[1].score, 0.4904280479157488, 'tf 2');
  assertClose(results[2].score, 0.5604891976179986, 'tf 3');
  assert.equal(results[3].score, 0);
  assert.deepEqual(results[3].matchedTerms, []);

  const firstGain = results[1].score - results[0].score;
  const secondGain = results[2].score - results[1].score;
  assert.ok(secondGain < firstGain, 'each extra occurrence adds less');
});

test('repeated term with uneven corpus pins tf 2 against ln 2', () => {
  const results = scoreEvidenceTerms(
    [
      ['alpha', 'alpha', 'beta'],
      ['beta', 'gamma', 'delta'],
    ],
    ['alpha'],
  );
  // N = 2, df = 1: idf = ln 2. Lengths 3 and 3. tf 2 -> 1.375.
  assertClose(results[0].score, 0.9530773732699248);
  assert.deepEqual(results[0].matchedTerms, ['alpha']);
  assert.equal(results[1].score, 0);
});

test('rarer matches outweigh common matches', () => {
  const results = scoreEvidenceTerms(
    [
      ['rare', 'x'],
      ['common', 'y'],
      ['common', 'z'],
      ['common', 'w'],
    ],
    ['common', 'rare'],
  );
  // N = 4. rare df = 1 -> ln(10/3) = 1.2039728043259362.
  // common df = 3 -> ln(10/7) = 0.3566749439387264. Lengths all 2, tf 1.
  assertClose(results[0].score, 1.2039728043259362, 'rare');
  assertClose(results[1].score, 0.3566749439387264, 'common');
  assert.ok(results[0].score > results[1].score);
  assert.deepEqual(results[0].matchedTerms, ['rare']);
  assert.deepEqual(results[1].matchedTerms, ['common']);
});

test('ranking orders combined, rare, common and unmatched evidence', () => {
  const results = scoreEvidenceTerms(
    [
      ['w', 'v'],
      ['common', 'y'],
      ['rare', 'x'],
      ['common', 'rare'],
      ['common', 'z'],
    ],
    ['common', 'rare'],
  );
  const ranked = results
    .map((result, index) => ({ index, score: result.score }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map((entry) => entry.index);
  assert.deepEqual(ranked, [3, 2, 1, 4, 0]);
  assert.equal(results[1].score, results[4].score, 'common-only documents tie');
  assert.deepEqual(results[3].matchedTerms, ['common', 'rare']);
});

test('longer documents are normalized below shorter ones', () => {
  const results = scoreEvidenceTerms(
    [
      ['alpha'],
      ['alpha', 'beta', 'gamma'],
    ],
    ['alpha'],
  );
  // N = 2, df = 2: idf = ln 1.2 = 0.1823215567939546. avgdl = 2.
  // Short: norm 0.625, factor 2.2 / 1.75 = 44/35.
  // Long: norm 1.375, factor 2.2 / 2.65 = 44/53.
  assertClose(results[0].score, 0.22920424282668578, 'short');
  assertClose(results[1].score, 0.151361292432717, 'long');
  assert.ok(results[0].score > results[1].score);
});

test('document length counts every supplied token, including repeats', () => {
  const results = scoreEvidenceTerms(
    [
      ['alpha'],
      ['alpha', 'noise', 'noise'],
    ],
    ['alpha'],
  );
  // Same corpus shape as the normalization test: lengths 1 and 3.
  assertClose(results[0].score, 0.22920424282668578, 'short');
  assertClose(results[1].score, 0.151361292432717, 'long');
});

test('identical and reordered documents tie exactly', () => {
  const results = scoreEvidenceTerms(
    [
      ['alpha', 'beta', 'gamma'],
      ['gamma', 'alpha', 'beta'],
      ['alpha', 'beta', 'gamma'],
    ],
    ['beta', 'alpha'],
  );
  assert.equal(results[0].score, results[1].score);
  assert.equal(results[0].score, results[2].score);
  assert.ok(results[0].score > 0);
  for (const result of results) {
    assert.deepEqual(result.matchedTerms, ['beta', 'alpha']);
  }
});

test('duplicate query terms count once and matches follow first query order', () => {
  const corpus = [['a', 'b', 'c'], ['d']];
  const single = scoreEvidenceTerms(corpus, ['c', 'a', 'b']);
  const repeated = scoreEvidenceTerms(corpus, ['c', 'a', 'c', 'b', 'a']);
  assert.equal(repeated[0].score, single[0].score);
  assert.deepEqual(single[0].matchedTerms, ['c', 'a', 'b']);
  assert.deepEqual(repeated[0].matchedTerms, ['c', 'a', 'b']);

  const [partial] = scoreEvidenceTerms(corpus, ['b', 'missing', 'a', 'b']);
  assert.deepEqual(partial.matchedTerms, ['b', 'a']);
});

test('empty inputs and no matches produce zero scores', () => {
  assert.deepEqual(scoreEvidenceTerms([], ['alpha']), []);
  assert.deepEqual(scoreEvidenceTerms([], []), []);
  assert.deepEqual(scoreEvidenceTerms([['alpha']], []), [
    { score: 0, matchedTerms: [] },
  ]);
  assert.deepEqual(scoreEvidenceTerms([[], []], ['alpha']), [
    { score: 0, matchedTerms: [] },
    { score: 0, matchedTerms: [] },
  ]);
  assert.deepEqual(scoreEvidenceTerms([['beta'], []], ['alpha']), [
    { score: 0, matchedTerms: [] },
    { score: 0, matchedTerms: [] },
  ]);
});

test('an empty document beside a match scores zero and shifts the average length', () => {
  const results = scoreEvidenceTerms([[], ['alpha']], ['alpha']);
  // N = 2, df = 1: idf = ln 2. avgdl = 0.5, dl = 1: norm = 0.25 + 1.5 = 1.75.
  // factor = 2.2 / (1 + 2.1) = 22/31.
  assert.deepEqual(results[0], { score: 0, matchedTerms: [] });
  assertClose(results[1].score, Math.LN2 * 22 / 31);
});

test('prototype-like tokens are ordinary terms', () => {
  const [result] = scoreEvidenceTerms([['__proto__', 'constructor']], ['constructor', '__proto__']);
  assert.ok(result.score > 0);
  assert.deepEqual(result.matchedTerms, ['constructor', '__proto__']);
});

test('inputs are not mutated and results are fresh', () => {
  const documents = deepFreeze([
    ['alpha', 'beta', 'alpha'],
    ['gamma'],
    [],
  ]);
  const terms = deepFreeze(['alpha', 'gamma', 'alpha']);
  const snapshot = JSON.stringify({ documents, terms });

  const first = scoreEvidenceTerms(documents, terms);
  assert.equal(JSON.stringify({ documents, terms }), snapshot);
  assert.equal(first.length, documents.length);

  first[0].matchedTerms.push('tampered');
  first[0].score = -1;
  const second = scoreEvidenceTerms(documents, terms);
  assert.deepEqual(second[0].matchedTerms, ['alpha']);
  assert.ok(second[0].score > 0);
  assert.notEqual(second[0], first[0]);
});

test('malformed input is rejected', () => {
  assert.throws(() => scoreEvidenceTerms(null, ['a']), TypeError);
  assert.throws(() => scoreEvidenceTerms([['a']], 'a'), TypeError);
  assert.throws(() => scoreEvidenceTerms(['a'], ['a']), TypeError);
  assert.throws(() => scoreEvidenceTerms([['a', 1]], ['a']), TypeError);
  assert.throws(() => scoreEvidenceTerms([['a']], ['a', null]), TypeError);
});
