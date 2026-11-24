import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import { makeKiroReviewApproval, resolveKiroReviewApproval } from '../../src/environment/kiro-approval.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const bytes = (payload) => Buffer.from(JSON.stringify(payload));
const identity = {
  sign: (payload) => ({ payload, signature: sign(null, bytes(payload), privateKey).toString('base64') }),
  verifies: (record) => verify(null, bytes(record.payload), publicKey, Buffer.from(record.signature, 'base64')),
};
const digest = (text) => createHash('sha256').update(text).digest('hex');
const T = 1_700_000_000_000;
const connection = {
  type: 'kiro-connection', format: 1, auth: 'google', executable: 'C:/Kiro/kiro-cli.exe',
  executableDigest: digest('kiro'), models: ['claude-sonnet-4.5', 'auto'], defaultModel: 'auto', checkedAt: T - 1000,
};
const budget = { bucket: 'kiro-google', fresh: true, headroom: 5000, used: 100 };
const request = { id: 'review-1', model: 'claude-sonnet-4.5', brief: '  Review this.\n', limit: 1200 };
const ctx = (over = {}) => ({ connection, budget, now: T, ...over });
const rejects = (fn, code) => assert.throws(fn, { code });
const make = (req = request, over) => makeKiroReviewApproval(identity, req, ctx(over));

test('valid roundtrip returns the runKiroReview input', () => {
  const signed = make();
  assert.equal(signed.payload.expiresAt, T + 600000);
  assert.deepEqual(resolveKiroReviewApproval(identity, signed, ctx({ now: T + 599999 })),
    { ...request, executable: connection.executable, bucket: 'kiro-google' });
  const guided = { ...request, guidance: { id: 'house-guide', sha256: digest('g') } };
  assert.deepEqual(resolveKiroReviewApproval(identity, make(guided), ctx()).guidance, guided.guidance);
});

test('tampered brief is refused', () => {
  const signed = structuredClone(make());
  signed.payload.request.brief += ' and push to main';
  rejects(() => resolveKiroReviewApproval(identity, signed, ctx()), 'KIRO_APPROVAL');
});

test('changed executable, connection or bucket is refused', () => {
  const signed = make();
  rejects(() => resolveKiroReviewApproval(identity, signed, ctx({ connection: { ...connection, executable: 'C:/evil.exe' } })), 'KIRO_APPROVAL');
  rejects(() => resolveKiroReviewApproval(identity, signed, ctx({ connection: { ...connection, checkedAt: T } })), 'KIRO_APPROVAL');
  rejects(() => resolveKiroReviewApproval(identity, signed, ctx({ budget: { ...budget, bucket: 'other' } })), 'KIRO_APPROVAL');
  rejects(() => make(request, { connection: { ...connection, auth: 'github' } }), 'KIRO_ACCOUNT');
});

test('expired and future approvals are refused', () => {
  rejects(() => resolveKiroReviewApproval(identity, make(), ctx({ now: T + 600000 })), 'KIRO_APPROVAL');
  rejects(() => resolveKiroReviewApproval(identity, make(request, { now: T + 1 }), ctx()), 'KIRO_APPROVAL');
});

test('unknown model is refused', () => rejects(() => make({ ...request, model: 'gpt-x' }), 'KIRO_APPROVAL'));

test('stale or insufficient credits are refused', () => {
  rejects(() => make(request, { budget: { ...budget, fresh: false } }), 'KIRO_USAGE_STALE');
  rejects(() => make({ ...request, limit: 5001 }), 'KIRO_LIMIT');
  const signed = make();
  rejects(() => resolveKiroReviewApproval(identity, signed, ctx({ budget: { ...budget, fresh: false } })), 'KIRO_USAGE_STALE');
  rejects(() => resolveKiroReviewApproval(identity, signed, ctx({ budget: { ...budget, headroom: 1199 } })), 'KIRO_LIMIT');
});

test('unapproved fields, bad limits and bad briefs are refused', () => {
  for (const extra of [{ bucket: 'x' }, { path: 'C:/repo' }, { timeout: 1 }, { cwd: '.' }]) {
    rejects(() => make({ ...request, ...extra }), 'KIRO_APPROVAL');
  }
  for (const limit of [0, -1, 1.5, '10']) rejects(() => make({ ...request, limit }), 'KIRO_APPROVAL');
  for (const id of ['constructor', 'Bad ID']) rejects(() => make({ ...request, id }), 'KIRO_APPROVAL');
  rejects(() => make({ ...request, brief: '   ' }), 'KIRO_APPROVAL');
  assert.ok(make({ ...request, brief: 'é'.repeat(16384) }));
  rejects(() => make({ ...request, brief: 'é'.repeat(16384) + 'a' }), 'KIRO_APPROVAL');
});

test('guidance shape is exact', () => {
  const sha256 = digest('g');
  for (const guidance of [
    { id: 'house-guide' }, { id: 'house-guide', sha256, path: 'x' }, { id: 'toString', sha256 },
    { id: 'house-guide', sha256: sha256.toUpperCase() }, null,
  ]) rejects(() => make({ ...request, guidance }), 'KIRO_APPROVAL');
});
