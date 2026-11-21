import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { canonical } from '../src/station.js';
import { sealCapsule, openCapsule, verifySignedRecord } from '../src/bridge-crypto.js';

const sender = crypto.generateKeyPairSync('ed25519');
const receiver = crypto.generateKeyPairSync('x25519');
const sample = { agentId: 'synthetic-agent', nextStep: 2, work: ['note-1', 'note-2'] };

const seal = () => sealCapsule(sample, receiver.publicKey, sender.privateKey);
const open = (record, rx = receiver.privateKey, tx = sender.publicKey) => openCapsule(record, rx, tx);

test('round trip returns the payload and leaks no private key', () => {
  const record = seal();
  assert.deepEqual(open(record), sample);

  const text = JSON.stringify(record);
  for (const priv of [sender.privateKey, receiver.privateKey]) {
    const der = priv.export({ type: 'pkcs8', format: 'der' }).toString('base64');
    assert.ok(!text.includes(der));
    assert.ok(!text.includes('PRIVATE KEY'));
  }
  assert.ok(!text.includes('synthetic-agent'), 'payload is encrypted');
  assert.equal(record.payload.version, 1);
});

test('each seal uses a fresh ephemeral key and nonce', () => {
  const a = seal();
  const b = seal();
  assert.notEqual(a.payload.ephemeralPublicKey, b.payload.ephemeralPublicKey);
  assert.notEqual(a.payload.nonce, b.payload.nonce);
});

test('wrong receiver is rejected', () => {
  const other = crypto.generateKeyPairSync('x25519');
  assert.throws(() => open(seal(), other.privateKey), (e) => e.code === 'WRONG_RECIPIENT');
});

test('wrong sender is rejected before decryption', () => {
  const impostor = crypto.generateKeyPairSync('ed25519');
  assert.throws(() => open(seal(), receiver.privateKey, impostor.publicKey), (e) => e.code === 'BAD_SIGNATURE');
  assert.throws(() => verifySignedRecord(seal(), impostor.publicKey), (e) => e.code === 'BAD_SIGNATURE');
});

test('modified ciphertext is rejected', () => {
  const record = seal();
  const bytes = Buffer.from(record.payload.ciphertext, 'base64');
  bytes[0] ^= 0xff;

  // Edited in transit: the signature no longer matches.
  const edited = structuredClone(record);
  edited.payload.ciphertext = bytes.toString('base64');
  assert.throws(() => open(edited), (e) => e.code === 'BAD_SIGNATURE');

  // Re-signed by the trusted sender key: the GCM tag still catches it.
  const resigned = structuredClone(edited);
  resigned.signature = crypto
    .sign(null, Buffer.from(canonical(resigned.payload)), sender.privateKey)
    .toString('base64');
  assert.throws(() => open(resigned), (e) => e.code === 'DECRYPT_FAILED');
});

test('verifySignedRecord returns the payload for a valid envelope', () => {
  const payload = { hello: 'world' };
  const signature = crypto.sign(null, Buffer.from(canonical(payload)), sender.privateKey).toString('base64');
  assert.deepEqual(verifySignedRecord({ payload, signature }, sender.publicKey), payload);
  assert.throws(() => verifySignedRecord({ payload: { hello: 'x' }, signature }, sender.publicKey));
});

test('oversized ciphertext and unsupported version are rejected', () => {
  const big = structuredClone(seal());
  big.payload.ciphertext = 'A'.repeat(2 * 1024 * 1024);
  assert.throws(() => open(big), (e) => e.code === 'TOO_LARGE');

  const v2 = structuredClone(seal());
  v2.payload.version = 2;
  v2.signature = crypto.sign(null, Buffer.from(canonical(v2.payload)), sender.privateKey).toString('base64');
  assert.throws(() => open(v2), (e) => e.code === 'BAD_VERSION');
});
