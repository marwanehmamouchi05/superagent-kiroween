import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { evaluateLogs } from '../suitcases/log-watch/detect.mjs';

const detectUrl = new URL('../suitcases/log-watch/detect.mjs', import.meta.url);
const policyUrl = new URL('../suitcases/log-watch/policy.json', import.meta.url);
const policy = JSON.parse(fs.readFileSync(policyUrl, 'utf8'));

const BASE = Date.UTC(2025, 0, 1, 10, 0, 0);
const at = (seconds) => new Date(BASE + seconds * 1000).toISOString();
const line = (id, seconds, type, extra = {}) => JSON.stringify({ id, at: at(seconds), type, ...extra });
const user = { account: 'acct-1', source: 'host-a' };
const run = (...texts) => evaluateLogs(texts.map((t) => (Array.isArray(t) ? t.join('\n') : t)), policy);
const ruleIds = (result) => result.alerts.map((a) => a.id);

test('policy asset has the exact content', () => {
  assert.deepEqual(policy, { version: 1, failures: 3, windowMs: 30000, approvedTickets: ['LAB-CHG-42'] });
});

test('legitimate maintenance raises no alerts', () => {
  const result = run([
    line('e1', 0, 'info'),
    line('e2', 5, 'service_restart'),
    line('e3', 10, 'privilege_granted', { account: 'ops-1', ticket: 'LAB-CHG-42' }),
    line('e4', 15, 'integrity_changed', { source: 'host-a', ticket: 'LAB-CHG-42' }),
    line('e5', 20, 'auth_succeeded', user),
    line('e6', 25, 'auth_failed', user),
  ]);
  assert.deepEqual(result, { alerts: [], invalidLines: 0 });
});

test('separated failure groups do not trigger a burst', () => {
  // Two groups of two, far apart.
  const apart = run([
    line('f1', 0, 'auth_failed', user),
    line('f2', 10, 'auth_failed', user),
    line('f3', 100, 'auth_failed', user),
    line('f4', 110, 'auth_failed', user),
  ]);
  assert.deepEqual(apart.alerts, []);

  // Three failures that never fit inside one 30 second window.
  const spread = run([
    line('g1', 0, 'auth_failed', user),
    line('g2', 20, 'auth_failed', user),
    line('g3', 40, 'auth_failed', user),
  ]);
  assert.deepEqual(spread.alerts, []);

  // Different pairs do not combine.
  const mixed = run([
    line('h1', 0, 'auth_failed', { account: 'acct-1', source: 'host-a' }),
    line('h2', 1, 'auth_failed', { account: 'acct-2', source: 'host-a' }),
    line('h3', 2, 'auth_failed', { account: 'acct-1', source: 'host-b' }),
  ]);
  assert.deepEqual(mixed.alerts, []);
});

test('a burst across rotated logs is found once, with duplicates removed', () => {
  const rotated = [line('r1', 0, 'auth_failed', user), line('r2', 10, 'auth_failed', user)];
  const current = [
    line('r2', 10, 'auth_failed', user), // repeated across the rotation
    line('r3', 20, 'auth_failed', user),
    line('r4', 22, 'auth_failed', user),
  ];
  const result = run(rotated, current);
  assert.deepEqual(result.alerts, [
    { id: 'auth-burst:r3', rule: 'auth-burst', eventId: 'r3', eventAt: at(20), severity: 'warning' },
  ]);

  // Without the third distinct failure the duplicate alone must not trigger it.
  assert.deepEqual(run(rotated, [line('r2', 10, 'auth_failed', user)]).alerts, []);
});

test('events are evaluated in chronological order, stable for equal times', () => {
  const result = run([
    line('o3', 20, 'auth_failed', user),
    line('o1', 0, 'auth_failed', user),
    line('o2', 10, 'auth_failed', user),
  ]);
  assert.deepEqual(ruleIds(result), ['auth-burst:o3']);

  const sameTime = run([
    line('s1', 0, 'auth_failed', user),
    line('s2', 0, 'auth_failed', user),
    line('s3', 0, 'auth_failed', user),
    line('s4', 0, 'auth_failed', user),
  ]);
  assert.deepEqual(ruleIds(sameTime), ['auth-burst:s3']);
});

test('success after a burst raises access-after-burst once', () => {
  const result = run([
    line('a1', 0, 'auth_failed', user),
    line('a2', 5, 'auth_failed', user),
    line('a3', 10, 'auth_failed', user),
    line('a4', 25, 'auth_succeeded', user),
    line('a5', 30, 'auth_succeeded', user),
  ]);
  assert.deepEqual(result.alerts, [
    { id: 'auth-burst:a3', rule: 'auth-burst', eventId: 'a3', eventAt: at(10), severity: 'warning' },
    { id: 'access-after-burst:a4', rule: 'access-after-burst', eventId: 'a4', eventAt: at(25), severity: 'high' },
  ]);

  const edge = run([
    line('b1', 0, 'auth_failed', user),
    line('b2', 5, 'auth_failed', user),
    line('b3', 10, 'auth_failed', user),
    line('b4', 40, 'auth_succeeded', user),
  ]);
  assert.deepEqual(ruleIds(edge), ['auth-burst:b3', 'access-after-burst:b4'], 'exactly the window counts');

  const late = run([
    line('c1', 0, 'auth_failed', user),
    line('c2', 5, 'auth_failed', user),
    line('c3', 10, 'auth_failed', user),
    line('c4', 41, 'auth_succeeded', user),
  ]);
  assert.deepEqual(ruleIds(late), ['auth-burst:c3']);

  const otherPair = run([
    line('d1', 0, 'auth_failed', user),
    line('d2', 5, 'auth_failed', user),
    line('d3', 10, 'auth_failed', user),
    line('d4', 15, 'auth_succeeded', { account: 'acct-2', source: 'host-a' }),
    line('d5', 16, 'auth_succeeded', { account: 'acct-1' }),
  ]);
  assert.deepEqual(ruleIds(otherPair), ['auth-burst:d3']);
});

test('unauthorized privilege and integrity events alert', () => {
  const result = run([
    line('p1', 0, 'privilege_granted', { account: 'ops-1' }),
    line('p2', 1, 'privilege_granted', { account: 'ops-1', ticket: 'LAB-CHG-99' }),
    line('p3', 2, 'privilege_granted', { account: 'ops-1', ticket: 'LAB-CHG-42' }),
    line('i1', 3, 'integrity_changed', { source: 'host-a' }),
    line('i2', 4, 'integrity_changed', { source: 'host-a', ticket: 'lab-chg-42' }),
    line('i3', 5, 'integrity_changed', { source: 'host-a', ticket: 'LAB-CHG-42' }),
  ]);
  assert.deepEqual(result.alerts, [
    { id: 'unapproved-privilege:p1', rule: 'unapproved-privilege', eventId: 'p1', eventAt: at(0), severity: 'high' },
    { id: 'unapproved-privilege:p2', rule: 'unapproved-privilege', eventId: 'p2', eventAt: at(1), severity: 'high' },
    { id: 'unexpected-integrity:i1', rule: 'unexpected-integrity', eventId: 'i1', eventAt: at(3), severity: 'warning' },
    { id: 'unexpected-integrity:i2', rule: 'unexpected-integrity', eventId: 'i2', eventAt: at(4), severity: 'warning' },
  ]);
});

test('malformed lines are ignored and counted, and valid lines still count', () => {
  const bad = [
    'not json',
    '[]',
    '"text"',
    'null',
    '{"id":"x1"}',
    JSON.stringify({ id: 'x2', at: at(0), type: 'delete_everything' }),
    JSON.stringify({ id: 'x3', at: '2025-02-30T10:00:00Z', type: 'info' }),
    JSON.stringify({ id: 'x4', at: '2025-01-01T10:00:00+00:00', type: 'info' }),
    JSON.stringify({ id: 'x5', at: '2025-01-01T10:00:00', type: 'info' }),
    JSON.stringify({ id: 'x6 bad', at: at(0), type: 'info' }),
    JSON.stringify({ id: 'y'.repeat(65), at: at(0), type: 'info' }),
    JSON.stringify({ id: 'x7', at: at(0), type: 'info', account: 5 }),
    JSON.stringify({ id: 'x8', at: at(0), type: 'info', message: 'extra field' }),
    JSON.stringify({ id: 'x9', at: 12345, type: 'info' }),
  ];
  const text = [
    ...bad,
    '',
    '   ',
    line('v1', 0, 'privilege_granted', { account: 'ops-1' }) + '\r',
    line('v2', 1, 'info'),
  ].join('\n');
  const result = evaluateLogs([text], policy);
  assert.equal(result.invalidLines, bad.length);
  assert.deepEqual(ruleIds(result), ['unapproved-privilege:v1']);
});

test('alerts hold only the five documented fields and no raw values', () => {
  const result = run([
    line('z1', 0, 'privilege_granted', { account: 'secretive-account', source: 'secretive-source', ticket: 'TKT-1' }),
  ]);
  assert.equal(result.alerts.length, 1);
  assert.deepEqual(Object.keys(result.alerts[0]).sort(), ['eventAt', 'eventId', 'id', 'rule', 'severity']);
  const text = JSON.stringify(result);
  for (const value of ['secretive-account', 'secretive-source', 'TKT-1']) assert.ok(!text.includes(value));
});

test('no alerts come from other event types', () => {
  const result = run([
    line('n1', 0, 'info', { ticket: 'ANY-1', account: 'a', source: 's' }),
    line('n2', 1, 'service_restart', { ticket: 'ANY-1' }),
    line('n3', 2, 'auth_succeeded', user),
  ]);
  assert.deepEqual(result, { alerts: [], invalidLines: 0 });
});

test('input bounds and policy shape are validated', () => {
  assert.deepEqual(evaluateLogs([], policy), { alerts: [], invalidLines: 0 });
  assert.throws(() => evaluateLogs('text', policy), TypeError);
  assert.throws(() => evaluateLogs(['', '', ''], policy), RangeError);
  assert.throws(() => evaluateLogs([5], policy), TypeError);
  assert.throws(() => evaluateLogs(['x'.repeat(262145)], policy), RangeError);
  assert.doesNotThrow(() => evaluateLogs([`${'x'.repeat(262143)}\n`, ''], policy));

  assert.throws(() => evaluateLogs([], null), TypeError);
  assert.throws(() => evaluateLogs([], { ...policy, extra: 1 }), TypeError);
  assert.throws(() => evaluateLogs([], { ...policy, version: 2 }), RangeError);
  assert.throws(() => evaluateLogs([], { ...policy, failures: 0 }), RangeError);
  assert.throws(() => evaluateLogs([], { ...policy, failures: 1.5 }), RangeError);
  assert.throws(() => evaluateLogs([], { ...policy, windowMs: -1 }), RangeError);
  assert.throws(() => evaluateLogs([], { ...policy, approvedTickets: 'LAB-CHG-42' }), TypeError);
  assert.throws(() => evaluateLogs([], { ...policy, approvedTickets: ['bad ticket'] }), TypeError);
});

test('detect module stays portable: no imports or ambient authority', () => {
  const source = fs.readFileSync(detectUrl, 'utf8');
  assert.ok(!/\b(import|require|process|eval|fetch|globalThis|Function|Buffer)\b/.test(source));
  assert.ok(!source.includes('node:'));
});
