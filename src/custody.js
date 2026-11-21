// Signed custody history: the original passport plus an ordered chain of hops.
// Each hop is signed by the holder before it and names the next holder.
import crypto from 'node:crypto';
import { canonical, publicKeyFromWire, StationError } from './station.js';
import { keyFingerprint, verifySignedRecord } from './bridge-crypto.js';

export const MAX_HOPS = 32;

const HOP_KEYS = ['agentId', 'index', 'permit', 'prior', 'to', 'type', 'version'];
const RECOVERY_KEYS = ['agentId', 'epoch', 'index', 'lighthouse', 'passport', 'prior', 'to', 'type', 'version'];
const DIGEST_RE = /^[0-9a-f]{64}$/;

function fail(message) {
  return new StationError('CUSTODY', message);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function wireFromPublicKey(key) {
  return key.export({ type: 'spki', format: 'der' }).toString('base64');
}

// SHA-256 (hex) of the canonical UTF-8 JSON of a record.
export function recordDigest(record) {
  const text = canonical(record);
  if (typeof text !== 'string') throw fail('record cannot be digested');
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function verifyPassport(passportEnvelope) {
  if (!isPlainObject(passportEnvelope) || !isPlainObject(passportEnvelope.payload)) {
    throw new StationError('IDENTITY', 'identity verification failed: passport malformed');
  }
  const issuerKey = publicKeyFromWire(passportEnvelope.payload.issuerPublicKey, 'ed25519');
  let passport;
  try {
    passport = verifySignedRecord(passportEnvelope, issuerKey);
  } catch {
    throw new StationError('IDENTITY', 'identity verification failed: signature');
  }
  if (
    passport.type !== 'passport' ||
    typeof passport.agentId !== 'string' ||
    passport.agentId === ''
  ) {
    throw new StationError('IDENTITY', 'identity verification failed: passport malformed');
  }
  return { passport, issuerKey };
}

function requirePermit(permit) {
  if (typeof permit !== 'string' || !DIGEST_RE.test(permit)) {
    throw fail('permit must be a 64-character lowercase hex digest');
  }
}

export function verifyCustody(passportEnvelope, hops = []) {
  if (!Array.isArray(hops)) throw fail('hops must be an array');
  if (hops.length > MAX_HOPS) throw fail(`custody chain exceeds ${MAX_HOPS} hops`);

  const { passport, issuerKey } = verifyPassport(passportEnvelope);

  let holderKey = issuerKey;
  let holder = wireFromPublicKey(issuerKey);
  let head = recordDigest(passportEnvelope);
  let recovered = false;

  hops.forEach((hop, i) => {
    const position = i + 1;
    if (!isPlainObject(hop) || !isPlainObject(hop.payload)) {
      throw fail(`hop ${position} is malformed`);
    }
    const recovery = hop.payload.type === 'custody-recovery';
    let signingKey = holderKey;
    if (recovery) {
      signingKey = publicKeyFromWire(hop.payload.lighthouse, 'ed25519');
      if (recovered || passport.job !== 'capability-mission' || !passport.recovery ||
          keyFingerprint(signingKey) !== passport.recovery.pin ||
          hop.payload.to !== passport.recovery.standby?.payload?.receiver ||
          hop.payload.passport !== recordDigest(passportEnvelope) ||
          !Number.isSafeInteger(hop.payload.epoch) || hop.payload.epoch < 2) throw fail('invalid Lighthouse custody transition');
      recovered = true;
    }
    let p;
    try {
      p = verifySignedRecord(hop, signingKey);
    } catch {
      throw fail(`hop ${position} is not signed by the current holder`);
    }
    const keys = Object.keys(p).sort();
    const expected = recovery ? RECOVERY_KEYS : HOP_KEYS;
    if (keys.length !== expected.length || keys.some((k, n) => k !== expected[n])) {
      throw fail(`hop ${position} has unexpected fields`);
    }
    if ((!recovery && p.type !== 'custody') || p.version !== 1) {
      throw fail(`hop ${position} has an unsupported type or version`);
    }
    if (p.agentId !== passport.agentId) throw fail(`hop ${position} names a different agent`);
    if (p.index !== position) throw fail(`hop ${position} is out of order`);
    if (p.prior !== head) throw fail(`hop ${position} does not follow the previous record`);
    if (!recovery) requirePermit(p.permit);

    let nextKey;
    try {
      nextKey = publicKeyFromWire(p.to, 'ed25519');
    } catch {
      throw fail(`hop ${position} names an invalid key`);
    }
    if (p.to === holder) throw fail(`hop ${position} hands custody to the same key`);

    holderKey = nextKey;
    holder = p.to;
    head = recordDigest(hop);
  });

  return { passport, holder, head };
}

export function appendCustody(passportEnvelope, hops, { to, permit, privateKey } = {}) {
  const existing = hops ?? [];
  const { passport, holder, head } = verifyCustody(passportEnvelope, existing);
  if (existing.length >= MAX_HOPS) throw fail(`custody chain exceeds ${MAX_HOPS} hops`);

  if (
    !privateKey ||
    typeof privateKey !== 'object' ||
    privateKey.type !== 'private' ||
    privateKey.asymmetricKeyType !== 'ed25519'
  ) {
    throw fail('privateKey must be an ed25519 private KeyObject');
  }
  if (wireFromPublicKey(crypto.createPublicKey(privateKey)) !== holder) {
    throw fail('signing key is not the current holder');
  }
  try {
    publicKeyFromWire(to, 'ed25519');
  } catch {
    throw fail('destination key is invalid');
  }
  if (to === holder) throw fail('custody cannot be handed to the same key');
  requirePermit(permit);

  const payload = {
    type: 'custody',
    version: 1,
    agentId: passport.agentId,
    index: existing.length + 1,
    prior: head,
    to,
    permit,
  };
  const signature = crypto.sign(null, Buffer.from(canonical(payload), 'utf8'), privateKey);
  return [...existing, { payload, signature: signature.toString('base64') }];
}
