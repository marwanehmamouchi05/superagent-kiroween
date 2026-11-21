import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { keyFingerprint, verifySignedRecord } from './bridge-crypto.js';
import { requireApprovedRelease } from './airport.js';
import { recordDigest } from './custody.js';
import { advanceLedger, createLedger } from './lighthouse-ledger.js';
import { readMessage } from './lighthouse-wire.js';
import { FINGERPRINT, verifyRecoveryPlan } from './recovery-policy.js';
import { requireApprovedSuitcase } from './suitcase.js';
import { openStation, publicKeyFromWire, StationError, writeAtomic } from './station.js';

export const AGENT_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const MAX_CHALLENGES = 256;
const CHALLENGE_MS = 10000;

function verifySnapshot(snapshot, writer, passport, standby) {
  if (!snapshot || snapshot.writer !== writer) {
    throw new StationError('RECOVERY', 'the checkpoint does not identify the current writer');
  }
  const key = publicKeyFromWire(writer, 'ed25519');
  const expected = writer === passport.issuerPublicKey
    ? [['primary', passport.recovery.primaryBox], ['standby', standby.box]]
    : [['standby', standby.box]];
  for (const [name, recipient] of expected) {
    const seal = verifySignedRecord(snapshot[name], key);
    if (seal.version !== 1 || seal.recipient !== keyFingerprint(publicKeyFromWire(recipient, 'x25519'))) {
      throw new StationError('RECOVERY', 'the checkpoint is encrypted to the wrong Station');
    }
  }
  if (Object.keys(snapshot).length !== expected.length + 1) {
    throw new StationError('RECOVERY', 'unexpected checkpoint recipients');
  }
}

function save(identity, filename, record) {
  writeAtomic(identity.file(filename), JSON.stringify(identity.sign(record)), 0o600);
}

function apply(identity, request, now, owners) {
  const { agentId, caller, op, data } = request;
  if (typeof agentId !== 'string' || !AGENT_ID.test(agentId) || !data || typeof data !== 'object' || Array.isArray(data)) {
    throw new StationError('LIGHTHOUSE', 'invalid Lighthouse command');
  }
  const filename = 'agent-' + agentId + '.json';
  if (!identity.has(filename)) {
    if (op !== 'enroll') throw new StationError('RECOVERY', 'the Lighthouse has no saved copy of this agent');
    const owner = publicKeyFromWire(caller, 'ed25519');
    if (owners.size && !owners.has(keyFingerprint(owner))) {
      throw new StationError('TRUST', 'this owner is outside the Lighthouse enrollment policy');
    }
    const passport = verifySignedRecord(data.passport, owner);
    const standby = verifyRecoveryPlan(passport);
    if (passport.type !== 'passport' || passport.agentId !== agentId || passport.issuerPublicKey !== caller ||
        !standby || passport.recovery.pin !== keyFingerprint(identity.publicKey)) {
      throw new StationError('RECOVERY', 'enrollment does not match the original owner and Lighthouse');
    }
    requireApprovedRelease(passport);
    requireApprovedSuitcase(passport.suitcase, passport.job);
    verifySnapshot(data.snapshot, caller, passport, standby);
    const ledger = createLedger(caller, standby.receiver, data.snapshot, passport.recovery.leaseMs, now);
    save(identity, filename, { passport: data.passport, ledger });
    return { passport: data.passport, ...ledger };
  }
  const record = identity.readEnvelope(filename, 'RECOVERY', 'Lighthouse ledger');
  const { passport, ledger } = verifySignedRecord(record, identity.publicKey);
  const p = passport.payload;
  const standby = verifyRecoveryPlan(p);
  if (caller !== ledger.holder && caller !== ledger.standby) {
    throw new StationError('FENCED', 'this Station no longer holds authority for this agent');
  }
  if (op === 'observe') return { passport, ...ledger };
  if (op === 'enroll') {
    if (caller !== ledger.holder || recordDigest(data.passport) !== recordDigest(passport)) {
      throw new StationError('FENCED', 'the existing enrollment has different authority');
    }
    return { passport, ...ledger };
  }
  if (op === 'commit') verifySnapshot(data.snapshot, caller, p, standby);
  const next = advanceLedger(ledger, { ...data, op }, caller, p.recovery.leaseMs, now);
  save(identity, filename, { passport, ledger: next });
  return { passport, ...next };
}

export function createLighthouseServer({ stateDir, tls, now = Date.now, ownerPins = [] }) {
  if (!Array.isArray(ownerPins) || ownerPins.some((pin) => !FINGERPRINT.test(pin))) {
    throw new StationError('CONFIG', 'Lighthouse enrollment requires verified owner fingerprints');
  }
  const owners = new Set(ownerPins);
  const identity = openStation({ stateDir });
  const pin = keyFingerprint(identity.publicKey);
  const active = new Map();
  const handler = async (req, res) => {
    const reply = (body, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && req.url === '/health') return reply({ lighthouse: pin });
    let nonce;
    try {
      if (req.method !== 'POST' || !['/v1/challenge', '/v1/request'].includes(req.url)) {
        return reply({ error: 'unknown route' }, 404);
      }
      const envelope = await readMessage(req);
      if (req.url === '/v1/challenge') {
        const stamp = now();
        for (const [key, expires] of active) if (expires <= stamp) active.delete(key);
        if (active.size >= MAX_CHALLENGES) return reply({ error: 'challenge capacity reached' }, 503);
        nonce = crypto.randomBytes(32).toString('hex');
        active.set(nonce, stamp + CHALLENGE_MS);
        return reply(identity.sign({ type: 'challenge', server: identity.publicKeyB64, nonce }));
      }
      nonce = envelope?.payload?.nonce;
      const expires = active.get(nonce);
      if (!expires || expires <= now()) return reply({ error: 'challenge missing or expired' }, 409);
      const key = publicKeyFromWire(envelope.payload.caller, 'ed25519');
      const request = verifySignedRecord(envelope, key);
      if (request.type !== 'lighthouse-request' || request.pin !== pin) {
        throw new StationError('TRUST', 'request is not addressed to this Lighthouse');
      }
      active.delete(nonce);
      const result = apply(identity, request, now(), owners);
      return reply(identity.sign({ type: 'lighthouse-reply', nonce, result }));
    } catch (error) {
      const body = error instanceof StationError
        ? { code: error.code, message: error.message }
        : { code: 'LIGHTHOUSE', message: 'the Lighthouse could not verify or save the request' };
      return reply(identity.sign({ type: 'lighthouse-reply', nonce: nonce ?? null, error: body }));
    }
  };
  const options = { requestTimeout: 10000, headersTimeout: 5000, keepAliveTimeout: 1000 };
  const server = tls ? https.createServer({ ...options, ...tls }, handler) : http.createServer(options, handler);
  return { server, pin };
}
