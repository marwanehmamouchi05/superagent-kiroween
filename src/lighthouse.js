import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { keyFingerprint, verifySignedRecord } from './bridge-crypto.js';
import { requireApprovedRelease } from './airport.js';
import { MAX_HOPS, recordDigest, verifyCustody } from './custody.js';
import { advanceLedger, createLedger, visitDepth } from './lighthouse-ledger.js';
import { readMessage } from './lighthouse-wire.js';
import { diskAuthority, quorumAuthority } from './lighthouse-store.js';
import { checkProtectedVisit, FINGERPRINT, verifyRecoveryPlan } from './recovery-policy.js';
import { requireApprovedSuitcase } from './suitcase.js';
import { canonical, openStation, publicKeyFromWire, StationError, writeAtomic } from './station.js';
import { requireVisa } from './travel.js';
import { checkClosure } from './visit-closure.js';

export const AGENT_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const MAX_CHALLENGES = 256;
const CHALLENGE_MS = 10000;

function advanceCapabilityCustody(identity, passport, ledger, next, op, data) {
  if (passport.payload.job !== 'capability-mission') return next;
  const previous = ledger.custodyHops ?? [];
  if (op === 'visit-open' && canonical(data.hops) !== canonical(previous)) {
    throw new StationError('CUSTODY', 'the proposed itinerary differs from current Lighthouse custody');
  }
  if (op === 'visit-arrive' || op === 'visit-return') {
    const { holder } = verifyCustody(passport, data.hops);
    const replay = canonical(data.hops) === canonical(previous);
    if (holder !== next.holder || data.hops?.at(-1)?.payload.permit !== ledger.trip?.visaId ||
        (!replay && (data.hops.length !== previous.length + 1 ||
          canonical(data.hops.slice(0, -1)) !== canonical(previous)))) {
      throw new StationError('CUSTODY', 'the Station did not supply the signed custody hop for this visit');
    }
    return { ...next, custodyHops: data.hops };
  }
  if (op !== 'claim') return next;
  if (previous.length >= MAX_HOPS) throw new StationError('CUSTODY', 'this Passport has used its custody hop allowance');
  const { head } = verifyCustody(passport, previous);
  const recovered = identity.sign({
    type: 'custody-recovery', version: 1, epoch: next.epoch, agentId: passport.payload.agentId,
    passport: recordDigest(passport), index: previous.length + 1, prior: head,
    to: next.holder, lighthouse: identity.publicKeyB64,
  });
  return { ...next, custodyHops: [...previous, recovered] };
}

function verifySnapshot(snapshot, writer, passport, standby, visitorBox) {
  if (!snapshot || snapshot.writer !== writer) {
    throw new StationError('RECOVERY', 'the checkpoint does not identify the current writer');
  }
  const key = publicKeyFromWire(writer, 'ed25519');
  const expected = [['standby', standby.box]];
  if (writer !== standby.receiver) expected.push(['primary', passport.recovery.primaryBox]);
  if (visitorBox) expected.push(['visitor', visitorBox]);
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

function openTrip({ visa: visaRecord, transferId, hops }, caller, record, activeTrip, now) {
  const passport = record.payload;
  const receiverKey = publicKeyFromWire(visaRecord?.payload?.receiverPublicKey, 'ed25519');
  const visa = requireVisa(visaRecord, receiverKey, { now });
  checkProtectedVisit(passport, visa);
  publicKeyFromWire(visa.receiverEncryptionKey, 'x25519');
  const parent = activeTrip?.status === 'admitted' ? activeTrip : undefined;
  if (visa.version !== (parent ? 5 : 4) || caller !== visa.senderPublicKey || visa.agentId !== passport.agentId ||
      visa.homePublicKey !== passport.issuerPublicKey || visa.controllerDigest !== passport.controllerDigest ||
      visa.job !== passport.job || visa.modelProfile !== passport.modelProfile ||
      canonical(visa.suitcase) !== canonical(passport.suitcase) ||
      !FINGERPRINT.test(transferId ?? '') || Date.parse(visa.expiresAt) > now + 60 * 60000) {
    throw new StationError('VISA', 'the protected departure does not match its signed Visa');
  }
  if (parent && Date.parse(visa.expiresAt) > Date.parse(parent.expiresAt)) {
    throw new StationError('VISA', 'an onward Visa must expire before its parent visit');
  }
  if (parent || hops !== undefined) {
    const custody = verifyCustody(record, hops);
    if (custody.holder !== caller || custody.head !== visa.head || hops.length + visitDepth(parent) + 2 > MAX_HOPS) {
      throw new StationError('CUSTODY', 'the protected Visa needs matching custody and room for its returns');
    }
  }
  for (let ancestor = parent; ancestor; ancestor = ancestor.parent) {
    if (ancestor.receiverPublicKey === visa.receiverPublicKey) {
      throw new StationError('VISA', 'an earlier visit requires an explicit return');
    }
  }
  return {
    status: 'reserved', transferId, visaId: recordDigest(visaRecord), expiresAt: visa.expiresAt,
    senderPublicKey: caller, receiverPublicKey: visa.receiverPublicKey, receiverBox: visa.receiverEncryptionKey,
  };
}

function ledgerView(passport, { rollbackSnapshot, snapshot, ...ledger }, options = {}) {
  if (options.view !== 'authority') return { passport, ...ledger, snapshot };
  const digest = recordDigest(snapshot);
  const changed = Object.hasOwn(options, 'checkpointIfChanged') && options.checkpointIfChanged !== digest;
  return { passport, ...ledger, snapshotDigest: digest, ...(changed ? { snapshot } : {}) };
}

function canObserve(ledger, passport, caller) {
  if ([ledger.holder, ledger.standby, passport.issuerPublicKey, ledger.lastTrip?.receiverPublicKey].includes(caller)) {
    return true;
  }
  for (let trip = ledger.trip; trip; trip = trip.parent) {
    if ([trip.senderPublicKey, trip.receiverPublicKey].includes(caller)) return true;
  }
  return false;
}

async function projectObjects(identity, storage, record, ledger, standby, { caller, op, data }, now) {
  const passport = record.payload;
  const passportHash = recordDigest(record);
  const proof = data.recoveryOperation && op !== 'project-get'
    ? verifySignedRecord(data.recoveryOperation, identity.publicKey) : null;
  const savingCommittedEffect = proof?.type === 'recovery-operation' && proof.agentId === passport.agentId &&
    proof.writer === caller && proof.passport === passportHash && proof.epoch === ledger.epoch &&
    proof.revision === ledger.revision && proof.kind === 'effect' && ledger.ticket?.kind === 'effect' &&
    ledger.ticket.id === proof.id;
  if (!passport.agentPackage || caller !== ledger.holder || ledger.released ||
      (ledger.leaseUntil <= now && !savingCommittedEffect) || ledger.trip?.status === 'reserved') {
    throw new StationError('FENCED', 'only the authorized portable holder may access recovery objects');
  }
  const filename = (digest) => 'project-' + passport.agentId + '-' + digest + '.json';
  if (op === 'project-get') {
    if (caller !== standby.receiver || !FINGERPRINT.test(data.digest ?? '')) {
      throw new StationError('RECOVERY', 'the requested object is only available to the approved standby');
    }
    const saved = await storage.read(filename(data.digest));
    if (!saved) throw new StationError('APP_SNAPSHOT', 'a committed application checkpoint object is unavailable');
    return verifySignedRecord(saved, identity.publicKey);
  }
  if (!ledger.ticket) throw new StationError('RECOVERY', 'reserve a checkpoint operation before saving recovery objects');
  const objects = op === 'project-need' ? data.digests : data.objects?.map(({ digest }) => digest);
  if (!Array.isArray(objects) || !objects.length || objects.length > 8 ||
      objects.some((digest) => typeof digest !== 'string' || !FINGERPRINT.test(digest)) ||
      new Set(objects).size !== objects.length) {
    throw new StationError('APP_SNAPSHOT', 'provide up to eight distinct application object digests');
  }
  const missing = [];
  const recipient = keyFingerprint(publicKeyFromWire(standby.box, 'x25519'));
  for (const [index, digest] of objects.entries()) {
    const name = filename(digest);
    if (await storage.read(name)) continue;
    if (op === 'project-need') { missing.push(digest); continue; }
    const { capsule } = data.objects[index];
    const wire = verifySignedRecord(capsule, publicKeyFromWire(caller, 'ed25519'));
    if (wire.version !== 1 || wire.recipient !== recipient ||
        typeof wire.ciphertext !== 'string' || wire.ciphertext.length > 90000) {
      throw new StationError('APP_SNAPSHOT', 'the recovery object is not sealed to the approved standby');
    }
    storage.write(name, identity.sign({ passport: passportHash, digest, writer: caller, capsule }));
  }
  return { missing };
}

function lateFile(agentId, superseded) {
  return `findings-${agentId}-${superseded.epoch}.json`;
}

async function reconcile(identity, storage, filename, passport, ledger, standby, caller, data, now) {
  const { agentId, recovery } = passport.payload;
  const proof = verifySignedRecord(data.authorization, identity.publicKey);
  if (proof.type !== 'recovery-operation' || proof.agentId !== agentId || proof.writer !== caller ||
      proof.passport !== recordDigest(passport)) {
    throw new StationError('FENCED', 'this Station has no authorization for that saved result');
  }
  verifySnapshot(data.snapshot, caller, passport.payload, standby, proof.visitorBox);
  const digest = recordDigest(data.snapshot);
  const old = ledger.superseded;
  const summary = { agentId, epoch: proof.epoch, operation: proof.id, retired: old?.station === caller };
  const alreadySaved = [ledger.lastCommit, old?.lastCommit].some((last) => last?.digest === digest &&
    last.id === proof.id && last.writer === caller && last.epoch === proof.epoch && last.revision === proof.revision);
  if (alreadySaved) return { ...summary, status: 'committed' };
  if (ledger.holder === caller && !ledger.released && proof.epoch === ledger.epoch && proof.revision === ledger.revision &&
      proof.id === ledger.ticket?.id && proof.kind === ledger.ticket.kind) {
    const next = advanceLedger(ledger, {
      ...proof, op: 'commit', snapshot: data.snapshot, snapshotDigest: digest,
    }, caller, recovery.leaseMs, now);
    storage.write(filename, identity.sign({ passport, ledger: next }));
    return { ...summary, status: 'committed' };
  }
  if (old?.station !== caller || old.epoch !== proof.epoch || old.revision !== proof.revision ||
      old.ticket?.id !== proof.id || old.ticket.kind !== 'compute' || proof.kind !== 'compute') {
    throw new StationError('STALE', 'the saved result does not belong to the outstanding operation');
  }
  const reportFile = lateFile(agentId, old);
  const report = await storage.read(reportFile);
  if (report) {
    const previous = verifySignedRecord(report, identity.publicKey);
    if (previous.digest !== digest) throw new StationError('STALE', 'the Lighthouse already received a different result');
  } else {
    storage.write(reportFile, identity.sign({ authorization: data.authorization, snapshot: data.snapshot, digest }));
  }
  return { ...summary, status: 'reported' };
}

async function apply(identity, storage, request, now, owners) {
  const { agentId, caller, op, data } = request;
  if (typeof agentId !== 'string' || !AGENT_ID.test(agentId) || !data || typeof data !== 'object' || Array.isArray(data)) {
    throw new StationError('LIGHTHOUSE', 'invalid Lighthouse command');
  }
  const filename = 'agent-' + agentId + '.json';
  const record = await storage.read(filename);
  if (!record) {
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
    storage.write(filename, identity.sign({ passport: data.passport, ledger }));
    return ledgerView(data.passport, ledger, data);
  }
  const { passport, ledger } = verifySignedRecord(record, identity.publicKey);
  const p = passport.payload;
  const standby = verifyRecoveryPlan(p);
  const trip = ledger.trip;
  if (['project-need', 'project-put', 'project-get'].includes(op)) {
    return projectObjects(identity, storage, passport, ledger, standby, request, now);
  }
  if (op === 'reconcile') return reconcile(identity, storage, filename, passport, ledger, standby, caller, data, now);
  if (op === 'findings' && [ledger.holder, p.issuerPublicKey].includes(caller)) {
    const report = ledger.superseded && await storage.read(lateFile(agentId, ledger.superseded));
    if (!report) return { status: 'empty', agentId };
    return { status: 'reported', passport, ...verifySignedRecord(report, identity.publicKey) };
  }
  if (op === 'observe' && canObserve(ledger, p, caller)) {
    return ledgerView(passport, ledger, data);
  }
  if (caller !== ledger.holder && (op !== 'claim' || caller !== ledger.standby) &&
      (op !== 'visit-cancel' || caller !== trip?.senderPublicKey)) {
    throw new StationError('FENCED', 'this Station no longer holds authority for this agent');
  }
  if (op === 'enroll') {
    if (caller !== ledger.holder || recordDigest(data.passport) !== recordDigest(passport)) {
      throw new StationError('FENCED', 'the existing enrollment has different authority');
    }
    return ledgerView(passport, ledger, data);
  }
  if (op === 'work-identity') {
    const expires = trip?.status === 'admitted' ? Math.min(now + 300000, Date.parse(trip.expiresAt)) : now + 300000;
    if (ledger.released || trip?.status === 'reserved' || expires <= now) {
      throw new StationError('FENCED', 'the Agent has no current work identity');
    }
    return identity.sign({
      type: 'lighthouse-work-identity', version: 1, agentId, passport: recordDigest(passport),
      holder: caller, lighthouse: identity.publicKeyB64, expiresAt: new Date(expires).toISOString(),
    });
  }
  if (op === 'run-attestation') {
    if (p.job !== 'capability-mission' || ledger.released || ledger.ticket || ledger.leaseUntil <= now ||
        ['reserved', 'admitted'].includes(trip?.status) || !FINGERPRINT.test(data.digest ?? '') ||
        !AGENT_ID.test(data.missionId ?? '')) {
      throw new StationError('FENCED', 'the holder needs a current settled Lighthouse checkpoint to seal a run');
    }
    return identity.sign({
      type: 'lighthouse-mission-record', version: 1, agentId, missionId: data.missionId,
      passport: recordDigest(passport), digest: data.digest, holder: caller, lighthouse: identity.publicKeyB64,
      custodyHead: verifyCustody(passport, ledger.custodyHops ?? []).head,
      epoch: ledger.epoch, revision: ledger.revision, snapshot: recordDigest(ledger.snapshot),
      issuedAt: new Date(now).toISOString(), leaseUntil: new Date(ledger.leaseUntil).toISOString(),
    });
  }
  if (op === 'platform-order') {
    const expires = trip?.status === 'admitted' ? Math.min(now + 20000, Date.parse(trip.expiresAt)) : now + 20000;
    if (!p.agentPackage || ledger.released || ledger.leaseUntil <= now || trip?.status === 'reserved' ||
        expires <= now || !FINGERPRINT.test(data.order ?? '')) {
      throw new StationError('FENCED', 'Only the current portable holder can authorize a work order.');
    }
    return identity.sign({ type: 'lighthouse-platform-order', version: 1, agentId, passport: recordDigest(passport),
      holder: caller, lighthouse: identity.publicKeyB64, order: data.order, epoch: ledger.epoch,
      issuedAt: new Date(now).toISOString(), expiresAt: new Date(expires).toISOString() });
  }
  const motion = { ...data, op };
  if (op === 'visit-open') {
    motion.trip = openTrip(data, caller, passport, trip, now);
    motion.recoveredCapabilityVisit = p.job === 'capability-mission' && !ledger.standby &&
      caller === standby.receiver && ledger.custodyHops?.some(({ payload }) =>
        payload.type === 'custody-recovery' && payload.to === caller);
    verifySnapshot(data.snapshot, caller, p, standby, motion.trip.receiverBox);
  }
  if (op === 'visit-cancel') {
    if (!trip || data.transferId !== trip.transferId) throw new StationError('STALE', 'the visit has changed');
    checkClosure(data.closure, publicKeyFromWire(trip.receiverPublicKey, 'ed25519'), { ...trip, agentId });
  }
  if (op === 'visit-return') {
    if (!FINGERPRINT.test(data.transferId ?? '')) throw new StationError('TRANSFER', 'invalid protected return ID');
    verifySnapshot(data.snapshot, caller, p, standby, trip?.parent?.receiverBox);
  }
  if (op === 'commit') {
    verifySnapshot(data.snapshot, caller, p, standby, trip?.status === 'admitted' ? trip.receiverBox : undefined);
    motion.snapshotDigest = recordDigest(data.snapshot);
  }
  const advanced = advanceLedger(ledger, motion, caller, p.recovery.leaseMs, now);
  const next = advanceCapabilityCustody(identity, passport, ledger, advanced, op, data);
  storage.write(filename, identity.sign({ passport, ledger: next }));
  if (op === 'begin') {
    const authorization = identity.sign({
      type: 'recovery-operation', agentId, passport: recordDigest(passport), writer: caller,
      epoch: next.epoch, revision: next.revision, id: next.ticket.id, kind: next.ticket.kind,
      ...(trip?.status === 'admitted' ? { visitorBox: trip.receiverBox } : {}),
    });
    return { ...ledgerView(passport, next, data), authorization };
  }
  return ledgerView(passport, next, data);
}

export function createLighthouseServer({ stateDir, tls, now = Date.now, ownerPins = [], quorum }) {
  if (!Array.isArray(ownerPins) || ownerPins.some((pin) => !FINGERPRINT.test(pin))) {
    throw new StationError('CONFIG', 'Lighthouse enrollment requires verified owner fingerprints');
  }
  const owners = new Set(ownerPins);
  const identity = openStation({ stateDir });
  const pin = keyFingerprint(identity.publicKey);
  if (quorum && (!owners.size || fs.readdirSync(identity.dir).some((name) => /^agent-.*\.json$/.test(name)))) {
    throw new StationError('CONFIG', 'quorum Lighthouse needs explicit owner pins and a separate state directory');
  }
  const storage = quorum ? quorumAuthority(quorum, pin) : diskAuthority(identity);
  const mode = quorum ? { mode: 'quorum', clusterId: quorum.clusterId, namespace: quorum.namespace } : { mode: 'disk' };
  const authority = recordDigest(mode);
  const binding = quorum ? { ...mode, owners: [...owners].sort() } : mode;
  const filename = 'lighthouse-store.json';
  if (identity.has(filename)) {
    const saved = identity.readEnvelope(filename, 'LIGHTHOUSE', 'authority store');
    if (!identity.verifies(saved) || canonical(saved.payload) !== canonical(binding)) {
      throw new StationError('CONFIG', 'the Lighthouse state directory is bound to a different authority store or owner policy');
    }
  } else {
    writeAtomic(identity.file(filename), JSON.stringify(identity.sign(binding)), 0o600, { exclusive: true });
  }
  let configuration;
  function verifyConfiguration() {
    if (!quorum) return;
    configuration ??= storage.transaction('policy', async (state) => {
      const policy = await state.read('quorum-policy.json');
      if (!policy) state.write('quorum-policy.json', identity.sign(binding));
      else if (canonical(verifySignedRecord(policy, identity.publicKey)) !== canonical(binding)) {
        throw new StationError('CONFIG', 'the quorum gateways disagree on their owner policy');
      }
    }).catch((error) => { configuration = undefined; throw error; });
    return configuration;
  }
  const active = new Map();
  const handler = async (req, res) => {
    const reply = (body, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && req.url === '/health') return reply({ lighthouse: pin, authority });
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
        return reply(identity.sign({ type: 'challenge', server: identity.publicKeyB64, nonce, authority }));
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
      if (typeof request.agentId !== 'string' || !AGENT_ID.test(request.agentId)) {
        throw new StationError('LIGHTHOUSE', 'invalid Lighthouse agent ID');
      }
      await verifyConfiguration();
      const result = await storage.transaction(request.agentId, (state) => apply(identity, state, request, now(), owners));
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
  return { server, pin, authority };
}
