import crypto from 'node:crypto';
import fs from 'node:fs';
import { keyFingerprint, verifySignedRecord } from './bridge-crypto.js';
import { checkShield, runtimeShield } from './airport.js';
import { jobPolicy } from './job-policy.js';
import { MAX_LEASE_MS, MIN_LEASE_MS } from './lighthouse-ledger.js';
import { canonical, publicKeyFromWire, StationError, writeAtomic } from './station.js';
import { exportRecord, readRecord, requireOutput, requirePin } from './travel.js';
import { FIXTURE_PROFILE } from './model.js';

export const FINGERPRINT = /^[0-9a-f]{64}$/;

export function endpointUrl(value, service = 'Lighthouse') {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new StationError('CONFIG', 'provide the ' + service + ' URL');
  }
  if (url.username || url.password || url.hash || url.search || url.pathname !== '/' ||
      (url.protocol !== 'https:' &&
        (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new StationError('CONFIG', 'use a ' + service + ' HTTPS origin or a loopback HTTP origin');
  }
  return url.href;
}

export function alternateLighthouses(value, main) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 2) throw new StationError('CONFIG', 'list up to two Lighthouse alternatives');
  const urls = value.map((endpoint) => endpointUrl(endpoint));
  if (urls.includes(main) || new Set(urls).size !== urls.length) {
    throw new StationError('CONFIG', 'use distinct origins for Lighthouse gateways');
  }
  return urls;
}

export function makeRecoveryKey(station) {
  const file = station.file('recovery-key.pem');
  if (!station.has('recovery-key.pem')) {
    const { privateKey } = crypto.generateKeyPairSync('x25519');
    writeAtomic(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), 0o600, { exclusive: true });
  }
  return readRecoveryKey(station);
}

export function readRecoveryKey(station, filename = 'recovery-key.pem') {
  try {
    const key = crypto.createPrivateKey(fs.readFileSync(station.file(filename)));
    if (key.asymmetricKeyType === 'x25519') return key;
  } catch { /* use one error for missing and invalid keys */ }
  throw new StationError('RECOVERY', 'the Station recovery key is unavailable');
}

export function recoveryWire(privateKey) {
  return crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).toString('base64');
}

export function verifyStandby(record) {
  const key = publicKeyFromWire(record?.payload?.receiver, 'ed25519');
  const offer = verifySignedRecord(record, key);
  if (offer.type !== 'standby' || offer.version !== 1 || !FINGERPRINT.test(offer.source ?? '') ||
      typeof offer.profile !== 'string' || !jobPolicy(offer.job) || offer.shield?.runtime !== 'node-esm') {
    throw new StationError('RECOVERY', 'invalid signed standby offer');
  }
  publicKeyFromWire(offer.box, 'x25519');
  return offer;
}

export function prepareStandby(station, { pin, job, out }) {
  if (!FINGERPRINT.test(pin ?? '') || pin === keyFingerprint(station.publicKey) ||
      !jobPolicy(job) || station.admissionStatus() !== 'open' ||
      ['passport.json', 'arrival.json', 'offer.json', 'checkpoint.json'].some((name) => station.has(name))) {
    throw new StationError('RECOVERY', 'use an open, empty Station and the verified original owner fingerprint');
  }
  const file = requireOutput(station, out);
  const folder = station.folderReal();
  if (!fs.statSync(folder).isDirectory()) throw new StationError('CONFIG', 'approve an existing standby folder');
  const body = {
    type: 'standby',
    version: 1,
    receiver: station.publicKeyB64,
    box: recoveryWire(makeRecoveryKey(station)),
    source: pin,
    profile: station.model.profile,
    ...(job === undefined ? {} : { job }),
    shield: runtimeShield(),
  };
  const offer = station.sign(body);
  if (station.has('standby.json')) {
    const saved = station.readEnvelope('standby.json', 'RECOVERY', 'standby approval');
    if (!station.verifies(saved) || saved.payload.folder !== folder ||
        canonical(saved.payload.offer) !== canonical(offer)) {
      throw new StationError('RECOVERY', 'this Station already has a different standby approval');
    }
  } else {
    writeAtomic(station.file('standby.json'), JSON.stringify(station.sign({ folder, offer })), 0o600);
  }
  exportRecord(file, offer);
  return { stationFingerprint: keyFingerprint(station.publicKey), standbyFile: file };
}

export function buildRecoveryPlan(station, { endpoint, alternates, authority, pin, standbyFile, standbyPin, leaseMs, job }) {
  const offer = readRecord(standbyFile);
  const standby = verifyStandby(offer);
  requirePin(publicKeyFromWire(standby.receiver, 'ed25519'), standbyPin);
  const plan = {
    version: 1, endpoint: endpointUrl(endpoint), pin, leaseMs,
    primaryBox: recoveryWire(makeRecoveryKey(station)), standby: offer,
  };
  if (alternates?.length) plan.alternates = alternateLighthouses(alternates, plan.endpoint);
  if (authority !== undefined) plan.authority = authority;
  verifyRecoveryPlan({
    issuerPublicKey: station.publicKeyB64, job, modelProfile: station.model.profile, recovery: plan,
  });
  return plan;
}

export function verifyRecoveryPlan(passport) {
  const plan = passport.recovery;
  if (plan === undefined) return;
  if (!plan || plan.version !== 1 || !FINGERPRINT.test(plan.pin ?? '') ||
      !Number.isInteger(plan.leaseMs) || plan.leaseMs < MIN_LEASE_MS || plan.leaseMs > MAX_LEASE_MS ||
      endpointUrl(plan.endpoint) !== plan.endpoint) {
    throw new StationError('RECOVERY', 'invalid recovery policy');
  }
  if (plan.alternates && canonical(alternateLighthouses(plan.alternates, plan.endpoint)) !== canonical(plan.alternates)) {
    throw new StationError('RECOVERY', 'invalid Lighthouse alternatives');
  }
  if ((plan.authority !== undefined || plan.alternates?.length) && !FINGERPRINT.test(plan.authority ?? '')) {
    throw new StationError('RECOVERY', 'pin the shared authority store when using Lighthouse alternatives');
  }
  const standby = verifyStandby(plan.standby);
  const issuer = publicKeyFromWire(passport.issuerPublicKey, 'ed25519');
  if (standby.source !== keyFingerprint(issuer) || standby.receiver === passport.issuerPublicKey ||
      standby.profile !== (passport.modelProfile ?? FIXTURE_PROFILE) || standby.job !== passport.job) {
    throw new StationError('RECOVERY', 'standby approval does not cover this owner, model or job');
  }
  publicKeyFromWire(plan.primaryBox, 'x25519');
  return standby;
}

export function checkProtectedVisit(passport, { senderPublicKey, receiverPublicKey, returnOnExpiry, settlement }) {
  const standby = verifyRecoveryPlan(passport);
  if (!standby || receiverPublicKey === standby.receiver || receiverPublicKey === passport.issuerPublicKey ||
      receiverPublicKey === senderPublicKey || !returnOnExpiry || settlement) {
    throw new StationError('RECOVERY', 'a protected visit needs an owner-approved return and a separate recovery standby');
  }
}

export function checkStandby(station, passport) {
  const standby = verifyRecoveryPlan(passport);
  const saved = station.readEnvelope('standby.json', 'RECOVERY', 'standby approval');
  if (!standby || standby.receiver !== station.publicKeyB64 ||
      !station.verifies(saved) || canonical(saved.payload.offer) !== canonical(passport.recovery.standby) ||
      saved.payload.folder !== station.folderReal() || station.admissionStatus() !== 'open' ||
      recoveryWire(readRecoveryKey(station)) !== standby.box) {
    throw new StationError('RECOVERY', 'this Station has no matching, open standby approval');
  }
  checkShield(standby.shield);
  station.assertModel(passport);
  return saved.payload.folder;
}
