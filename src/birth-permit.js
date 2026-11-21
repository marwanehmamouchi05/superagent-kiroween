// Owner-signed approval for one child of a parent agent, bound to one mission and
// one destination. A destination operator must still approve separately before an
// inactive child passport is issued.
import crypto from 'node:crypto';
import { canonical, publicKeyFromWire, StationError } from './station.js';
import { keyFingerprint, verifySignedRecord } from './bridge-crypto.js';
import { jobPolicy } from './job-policy.js';

export const MAX_PERMIT_MINUTES = 60;

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const FINGERPRINT = /^[0-9a-f]{64}$/;
const PERMIT_KEYS = [
  'childAgentId',
  'destination',
  'expiresAt',
  'job',
  'missionId',
  'parentAgentId',
  'type',
  'version',
];

function fail(message) {
  return new StationError('BIRTH', message);
}

function isEd25519(key, type) {
  return Boolean(key) && typeof key === 'object' && key.type === type && key.asymmetricKeyType === 'ed25519';
}

function requireJob(job) {
  if (typeof job !== 'string' || !jobPolicy(job)) throw fail('unsupported job');
}

function parentIssuerKey(passport) {
  if (!passport || typeof passport !== 'object' || typeof passport.agentId !== 'string' || !UUID.test(passport.agentId)) {
    throw fail('parent passport is invalid');
  }
  try {
    return publicKeyFromWire(passport.issuerPublicKey, 'ed25519');
  } catch {
    throw fail('parent passport issuer key is invalid');
  }
}

export function createBirthPermit({
  passport,
  missionId,
  destination,
  job = 'report',
  privateKey,
  minutes = 30,
} = {}) {
  const issuerKey = parentIssuerKey(passport);
  if (typeof missionId !== 'string' || !UUID.test(missionId)) throw fail('missionId must be a UUID');
  if (typeof destination !== 'string' || !FINGERPRINT.test(destination)) {
    throw fail('destination must be a lowercase hex SHA-256 fingerprint');
  }
  requireJob(job);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_PERMIT_MINUTES) {
    throw fail(`minutes must be an integer from 1 to ${MAX_PERMIT_MINUTES}`);
  }
  if (!isEd25519(privateKey, 'private')) throw fail('privateKey must be an ed25519 private KeyObject');
  if (keyFingerprint(crypto.createPublicKey(privateKey)) !== keyFingerprint(issuerKey)) {
    throw fail('signing key is not the original issuer of the parent passport');
  }

  const payload = {
    type: 'birth-permit',
    version: 1,
    parentAgentId: passport.agentId,
    missionId,
    destination,
    childAgentId: crypto.randomUUID(),
    job,
    expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
  };
  const signature = crypto.sign(null, Buffer.from(canonical(payload), 'utf8'), privateKey);
  return { payload, signature: signature.toString('base64') };
}

export function verifyBirthPermit(record, { passport, missionId, destinationKey } = {}) {
  const issuerKey = parentIssuerKey(passport);
  if (typeof missionId !== 'string' || !UUID.test(missionId)) throw fail('missionId must be a UUID');
  if (!isEd25519(destinationKey, 'public')) throw fail('destinationKey must be an ed25519 public KeyObject');

  let p;
  try {
    p = verifySignedRecord(record, issuerKey);
  } catch {
    throw fail('birth permit is not signed by the original owner');
  }

  const keys = Object.keys(p).sort();
  if (keys.length !== PERMIT_KEYS.length || keys.some((k, i) => k !== PERMIT_KEYS[i])) {
    throw fail('birth permit has unexpected fields');
  }
  if (p.type !== 'birth-permit' || p.version !== 1) throw fail('unsupported birth permit type or version');
  if (p.parentAgentId !== passport.agentId) throw fail('birth permit names a different parent');
  if (p.missionId !== missionId) throw fail('birth permit names a different mission');
  if (typeof p.destination !== 'string' || p.destination !== keyFingerprint(destinationKey)) {
    throw fail('birth permit names a different destination');
  }
  if (typeof p.childAgentId !== 'string' || !UUID.test(p.childAgentId) || p.childAgentId === p.parentAgentId) {
    throw fail('birth permit child ID is invalid');
  }
  requireJob(p.job);

  const expires = typeof p.expiresAt === 'string' ? Date.parse(p.expiresAt) : Number.NaN;
  if (!Number.isFinite(expires) || new Date(expires).toISOString() !== p.expiresAt) {
    throw fail('birth permit expiry is invalid');
  }
  const now = Date.now();
  if (expires <= now) throw fail('birth permit has expired');
  if (expires > now + MAX_PERMIT_MINUTES * 60_000) throw fail('birth permit expiry is too far ahead');
  return p;
}
