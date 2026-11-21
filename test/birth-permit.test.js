import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { canonical } from '../src/station.js';
import { keyFingerprint } from '../src/bridge-crypto.js';
import { createBirthPermit, verifyBirthPermit } from '../src/birth-permit.js';

const isBirthError = (e) => e.name === 'StationError' && e.code === 'BIRTH';

function setup() {
  const owner = crypto.generateKeyPairSync('ed25519');
  const destination = crypto.generateKeyPairSync('ed25519');
  const passport = {
    type: 'passport',
    agentId: crypto.randomUUID(),
    issuerPublicKey: owner.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
  const missionId = crypto.randomUUID();
  return {
    owner,
    destination,
    passport,
    missionId,
    destinationKey: destination.publicKey,
    fingerprint: keyFingerprint(destination.publicKey),
  };
}

function permitFor(s, extra = {}) {
  return createBirthPermit({
    passport: s.passport,
    missionId: s.missionId,
    destination: s.fingerprint,
    privateKey: s.owner.privateKey,
    ...extra,
  });
}

function resign(payload, privateKey) {
  const signature = crypto.sign(null, Buffer.from(canonical(payload)), privateKey).toString('base64');
  return { payload, signature };
}

test('valid permit round-trips with a fresh child ID', () => {
  const s = setup();
  const permit = permitFor(s);
  const p = verifyBirthPermit(permit, s);

  assert.equal(p.type, 'birth-permit');
  assert.equal(p.version, 1);
  assert.equal(p.parentAgentId, s.passport.agentId);
  assert.equal(p.missionId, s.missionId);
  assert.equal(p.destination, s.fingerprint);
  assert.equal(p.job, 'report');
  assert.match(p.childAgentId, /^[0-9a-f-]{36}$/);
  assert.notEqual(p.childAgentId, p.parentAgentId);
  const remaining = Date.parse(p.expiresAt) - Date.now();
  assert.ok(remaining > 29 * 60_000 && remaining <= 30 * 60_000);

  assert.notEqual(permitFor(s).payload.childAgentId, p.childAgentId, 'each permit gets a new child ID');
});

test('wrong parent is rejected', () => {
  const s = setup();
  const permit = permitFor(s);
  const other = { ...s.passport, agentId: crypto.randomUUID() };
  assert.throws(() => verifyBirthPermit(permit, { ...s, passport: other }), isBirthError);
});

test('wrong mission is rejected', () => {
  const s = setup();
  const permit = permitFor(s);
  assert.throws(() => verifyBirthPermit(permit, { ...s, missionId: crypto.randomUUID() }), isBirthError);
});

test('wrong destination (country) is rejected', () => {
  const s = setup();
  const permit = permitFor(s);
  const elsewhere = crypto.generateKeyPairSync('ed25519').publicKey;
  assert.throws(() => verifyBirthPermit(permit, { ...s, destinationKey: elsewhere }), isBirthError);
});

test('wrong signature is rejected, including a creator that is not the original issuer', () => {
  const s = setup();
  const stranger = crypto.generateKeyPairSync('ed25519');

  assert.throws(() => permitFor(s, { privateKey: stranger.privateKey }), isBirthError);

  const forged = resign(permitFor(s).payload, stranger.privateKey);
  assert.throws(() => verifyBirthPermit(forged, s), isBirthError);

  const tampered = structuredClone(permitFor(s));
  tampered.payload.job = 'guard';
  assert.throws(() => verifyBirthPermit(tampered, s), isBirthError);
});

test('expired permit is rejected', () => {
  const s = setup();
  const payload = { ...permitFor(s).payload, expiresAt: new Date(Date.now() - 1000).toISOString() };
  const expired = resign(payload, s.owner.privateKey);
  assert.throws(() => verifyBirthPermit(expired, s), (e) => isBirthError(e) && /expired/.test(e.message));
});

test('invalid creation inputs and unsupported jobs are rejected', () => {
  const s = setup();
  assert.throws(() => permitFor(s, { minutes: 0 }), isBirthError);
  assert.throws(() => permitFor(s, { minutes: 61 }), isBirthError);
  assert.throws(() => permitFor(s, { minutes: 1.5 }), isBirthError);
  assert.throws(() => permitFor(s, { job: 'unknown-job' }), isBirthError);
  assert.throws(() => permitFor(s, { destination: s.fingerprint.toUpperCase() }), isBirthError);
  assert.throws(() => permitFor(s, { missionId: 'not-a-uuid' }), isBirthError);

  const badJob = resign({ ...permitFor(s).payload, job: 'unknown-job' }, s.owner.privateKey);
  assert.throws(() => verifyBirthPermit(badJob, s), isBirthError);

  const extra = resign({ ...permitFor(s).payload, note: 'extra' }, s.owner.privateKey);
  assert.throws(() => verifyBirthPermit(extra, s), isBirthError);
});
