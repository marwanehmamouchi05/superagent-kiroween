import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openOperator } from '../src/operator-store.js';
import { kiroBudgetStatus, stationKiroBudget, transitionKiroBudget } from '../src/environment/kiro-budget.js';

const opening = { type: 'start', bucket: 'kiroween2026', used: 39245, limit: 200000 };
const at = 10_000;
const change = (state, event, when = at) => transitionKiroBudget(state, event, when);

test('reservation is idempotent and blocks a dispatch that exceeds the approved remaining budget', () => {
  const opened = change(null, opening);
  const next = change(opened, { type: 'reserve', jobId: 'i01', limit: 9500 });
  assert.equal(kiroBudgetStatus(next, at).headroom, 190500);
  assert.equal(change(next, { type: 'reserve', jobId: 'i01', limit: 9500 }), next);
  assert.throws(() => change(next, { type: 'reserve', jobId: 'i01', limit: 9600 }), { code: 'KIRO_BUDGET' });
  assert.throws(() => change(next, { type: 'reserve', jobId: 'i02', limit: 191000 }), { code: 'KIRO_LIMIT' });
  assert.throws(() => change(next, { type: 'reserve', jobId: 'i02', limit: 10 }, at + 360001), { code: 'KIRO_USAGE_STALE' });
});

test('a delayed or duplicate reading keeps unposted work reserved until reconciliation', () => {
  const reserved = change(change(null, opening), { type: 'reserve', jobId: 'i01', limit: 5000 });
  const reported = change(reserved, { type: 'report', jobId: 'i01', used: 3800 });
  const delayed = change(reported, { type: 'observe', bucket: opening.bucket, used: opening.used }, at + 2);
  assert.equal(kiroBudgetStatus(delayed, at + 2).unposted, 5000);
  assert.throws(() => change(delayed, { type: 'observe', bucket: opening.bucket, used: 42000, posted: ['i01'] }, at + 3),
    { code: 'KIRO_BUDGET' });
  const snapshot = { type: 'observe', bucket: opening.bucket, used: 43045, posted: ['i01'] };
  const posted = change(delayed, snapshot, at + 4);
  const repeated = change(posted, snapshot, at + 4);
  assert.deepEqual(kiroBudgetStatus(repeated, at + 4), kiroBudgetStatus(posted, at + 4));
  assert.equal(kiroBudgetStatus(posted, at + 4).committed, 3800);
  assert.throws(() => change(posted, { ...snapshot, used: 40000 }, at + 5), { code: 'KIRO_BUDGET' });
  assert.throws(() => change(posted, { ...snapshot, bucket: 'another' }, at + 5), { code: 'KIRO_BUDGET' });
});

test('concurrent admissions and reopened Stations preserve a single signed budget', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'superagent-kiro-credit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  openOperator(root, { init: 'Budget Test' });
  await stationKiroBudget(root, { ...opening, limit: 100 });
  const results = await Promise.allSettled([
    stationKiroBudget(root, { type: 'reserve', jobId: 'a', limit: 60 }),
    stationKiroBudget(root, { type: 'reserve', jobId: 'b', limit: 60 }),
  ]);
  assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.equal(results.find(({ status }) => status === 'rejected').reason.code, 'KIRO_LIMIT');
  const state = await stationKiroBudget(root);
  assert.equal(state.reserved, 60);
  assert.equal(state.headroom, 40);
});
