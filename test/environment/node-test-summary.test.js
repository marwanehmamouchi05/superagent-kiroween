// test/environment/node-test-summary.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNodeTestSummary as parse } from '../../scripts/lib/node-test-summary.mjs';

const MAX = 4 * 1024 * 1024;
const GOOD = { tests: '443', suites: '0', pass: '442', fail: '0', cancelled: '0', skipped: '1', todo: '0', duration_ms: '224316.7123' };
const block = (over = {}, eol = '\n') => Object.keys(GOOD).map((k) => `ℹ ${k} ${over[k] ?? GOOD[k]}`).join(eol);
const PRE = '▶ suite\n  ✔ works (1.1ms)\n▶ suite (2ms)\n✔ other (0.5ms)\n';
const expected = { tests: 443, suites: 0, pass: 442, fail: 0, cancelled: 0, skipped: 1, todo: 0 };

test('parses a good LF block after test output', () => {
  assert.deepEqual(parse(PRE + block() + '\n'), expected);
});

test('parses a good CRLF block', () => {
  assert.deepEqual(parse(PRE.replace(/\n/g, '\r\n') + block({}, '\r\n') + '\r\n'), expected);
});

test('preserves failed and cancelled counters with trailing failure details', () => {
  const log = block({ tests: '5', pass: '2', fail: '2', cancelled: '1', skipped: '0' }) +
    '\n\n✖ failing tests:\n\ntest at test/a.test.js:3:1\n✖ bad (2.1ms)\n  AssertionError [ERR_ASSERTION]: boom\n';
  assert.deepEqual(parse(log), { tests: 5, suites: 0, pass: 2, fail: 2, cancelled: 1, skipped: 0, todo: 0 });
});

test('rejects incomplete evidence', () => {
  const lines = block().split('\n');
  for (const log of [
    '',
    PRE,
    lines.slice(0, 7).join('\n'), // no duration line
    lines.filter((l) => !l.startsWith('ℹ todo')).join('\n'),
    block({ duration_ms: '' }),
    block().replace(/ℹ duration_ms .*/, 'ℹ duration_ms'),
    block({ duration_ms: '224316.' }),
    lines.slice(0, 4).join('\n') + '\n\n' + lines.slice(4).join('\n'), // gap inside block
    [lines[1], lines[0], ...lines.slice(2)].join('\n'), // out of order
  ]) assert.throws(() => parse(log), Error);
});

test('rejects duplicate blocks and counters', () => {
  assert.throws(() => parse(block() + '\n' + block()), /found 16/);
  assert.throws(() => parse(block().replace('ℹ fail 0', 'ℹ fail 0\nℹ fail 0')), Error);
  assert.throws(() => parse('ℹ pass 1\n' + PRE + block()), Error);
});

test('rejects contradictory totals', () => {
  assert.throws(() => parse(block({ pass: '441' })), /inconsistent/);
  assert.throws(() => parse(block({ tests: '444' })), /inconsistent/);
});

test('rejects malformed and unsafe integers', () => {
  for (const pass of ['4.5', '-1', '+442', '0442', '1e3', 'abc', '', ' 442', '442 ']) {
    assert.throws(() => parse(block({ pass })), /malformed/);
  }
  assert.throws(() => parse(block({ tests: '9007199254740993', pass: '9007199254740992' })), /safe integer/);
});

test('enforces the 4 MiB UTF-8 byte limit', () => {
  const tail = '\n' + block();
  const fit = 'x'.repeat(MAX - new TextEncoder().encode(tail).length) + tail;
  assert.deepEqual(parse(fit), expected);
  assert.throws(() => parse('x' + fit), /4 MiB/);
  assert.throws(() => parse('é'.repeat(MAX / 2) + tail), /4 MiB/); // under 4 Mi chars, over 4 MiB bytes
});

test('rejects non-string input', () => {
  for (const v of [null, undefined, 42, {}, Buffer.from('x')]) assert.throws(() => parse(v), TypeError);
});

test('errors do not echo log content', () => {
  for (const log of [block({ pass: 'SECRET' }), 'SECRET', block({ pass: '1' }) + '\nSECRET']) {
    assert.throws(() => parse(log), (e) => !e.message.includes('SECRET'));
  }
});
