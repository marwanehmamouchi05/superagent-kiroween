import crypto from 'node:crypto';
import fs from 'node:fs';
import { keyFingerprint, openCapsule, sealCapsule, verifySignedRecord } from './bridge-crypto.js';
import { recordDigest, verifyCustody } from './custody.js';
import { lighthouseRequest } from './lighthouse-wire.js';
import { endpointUrl, verifyRecoveryPlan } from './recovery-policy.js';
import { connectRecovery } from './recovery.js';
import { publicKeyFromWire, StationError, writeAtomic } from './station.js';
import { exportPassport, exportRecord, localTravel, readRecord, requireOutput, requirePin } from './travel.js';
import { isWorkJob, validateWorkOrder, verifyWorkFinding, verifyWorkInvitation, WORK_ID } from './work-order-records.js';

function slotFile(id) {
  if (typeof id !== 'string' || !WORK_ID.test(id)) throw new StationError('WORK_ORDER', 'provide a valid work order ID');
  return `work-order-${id}.json`;
}

function workIdentity(station) {
  const passport = station.loadPassport();
  const grant = station.executionGrant(passport);
  if (grant.folder !== station.folderReal()) throw new StationError('GOVERNOR', 'use the currently approved work folder');
  return { passport, passportDigest: recordDigest(localTravel(station).passport), grant };
}

export async function openWork(station) {
  const identity = workIdentity(station);
  const { passport } = identity;
  const initial = station.requireCheckpoint(passport);
  const managed = passport.recovery ? await connectRecovery(station, passport, initial) : undefined;
  return {
    ...identity, checkpoint: managed?.checkpoint ?? initial,
    async commit(checkpoint, label, update, { kind = 'compute' } = {}) {
      return managed ? managed.work(checkpoint, label, kind, update) : station.writeCheckpoint(await update());
    },
  };
}

function loadSlot(station, id) {
  const record = station.readEnvelope(slotFile(id), 'WORK_ORDER', 'approved work order');
  const slot = record.payload;
  if (!station.verifies(record) || slot.type !== 'work-slot' || slot.invitation?.payload?.id !== id ||
      !['offered', 'queued', 'complete', 'closed'].includes(slot.status)) {
    throw new StationError('WORK_ORDER', 'the local work record is invalid');
  }
  const terms = verifyWorkInvitation(slot.invitation, { allowExpired: true });
  if (terms.receiver !== station.publicKeyB64) throw new StationError('WORK_ORDER', 'the invitation belongs to a different Station');
  return { slot, terms };
}

export async function exportWorkIdentity(station, { out }) {
  const { passport, passportDigest } = workIdentity(station);
  if (!passport.recovery) return exportPassport(station, { out });
  const file = requireOutput(station, out);
  const authority = await lighthouseRequest(station, passport.recovery, passport.agentId, 'work-identity');
  if (authority?.payload?.passport !== passportDigest || authority.payload.holder !== station.publicKeyB64) {
    throw new StationError('TRUST', 'the Lighthouse returned a different work identity');
  }
  exportRecord(file, { passport: localTravel(station).passport, authority });
  return { agentId: passport.agentId, stationFingerprint: keyFingerprint(station.publicKey), identityFile: file,
    expiresAt: authority.payload.expiresAt };
}

function requesterIdentity(bundle) {
  const record = bundle?.passport ?? bundle;
  const { passport, holder } = verifyCustody(record, bundle?.hops);
  if (!bundle?.authority) return { agentId: passport.agentId, holder, digest: recordDigest(record) };
  const key = publicKeyFromWire(bundle.authority.payload?.lighthouse, 'ed25519');
  const proof = verifySignedRecord(bundle.authority, key);
  const digest = recordDigest(record);
  const expiry = Date.parse(proof.expiresAt);
  if (!verifyRecoveryPlan(passport) || keyFingerprint(key) !== passport.recovery.pin || proof.type !== 'lighthouse-work-identity' ||
      proof.version !== 1 || proof.agentId !== passport.agentId || proof.passport !== digest ||
      !Number.isFinite(expiry) || expiry <= Date.now()) {
    throw new StationError('TRUST', 'provide a current Lighthouse work identity for the requester');
  }
  return { agentId: passport.agentId, holder: proof.holder, digest };
}

function saveSlot(station, slot, exclusive = false) {
  writeAtomic(station.file(slotFile(slot.invitation.payload.id)), JSON.stringify(station.sign(slot)), 0o600, { exclusive });
}

export async function inviteWork(station, { passportFile, pin, endpoint, out, approved, minutes = 30 }) {
  if (!approved || !Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
    throw new StationError('WORK_ORDER', 'explicitly approve a work invitation with a duration from 1 to 60 minutes');
  }
  const filename = requireOutput(station, out);
  const context = await openWork(station);
  if (!isWorkJob(context.passport.job) || station.admissionStatus() !== 'open') {
    throw new StationError('WORK_ORDER', 'an open librarian or log guard must approve the invitation');
  }
  const coordinator = requesterIdentity(readRecord(passportFile));
  requirePin(publicKeyFromWire(coordinator.holder, 'ed25519'), pin);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const expires = Date.now() + minutes * 60000;
  const expiresAt = new Date(context.grant.expiresAt ? Math.min(expires, Date.parse(context.grant.expiresAt)) : expires).toISOString();
  const invitation = station.sign({
    type: 'work-invitation', version: 1, id: crypto.randomUUID(),
    worker: context.passport.agentId, workerPassport: context.passportDigest,
    receiver: station.publicKeyB64, receiverBox: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    requester: coordinator.agentId, requesterPassport: coordinator.digest, requesterStation: coordinator.holder,
    job: context.passport.job, endpoint: endpointUrl(endpoint, 'Bridge'), expiresAt,
  });
  verifyWorkInvitation(invitation);
  saveSlot(station, {
    type: 'work-slot', invitation, grant: recordDigest(context.grant), status: 'offered',
    box: privateKey.export({ format: 'pem', type: 'pkcs8' }),
  }, true);
  exportRecord(filename, invitation);
  return { status: 'approved', id: invitation.payload.id, worker: context.passport.agentId, invitationFile: filename, expiresAt };
}

function assertWorker(context, slot, terms) {
  if (context.passportDigest !== terms.workerPassport || context.passport.agentId !== terms.worker ||
      context.passport.job !== terms.job || recordDigest(context.grant) !== slot.grant) {
    throw new StationError('WORK_ORDER', 'worker Passport and permissions must match the invitation');
  }
}

function outcome(terms, arrivalStatus, finding) {
  return { agentId: terms.worker, arrivalStatus, ...(finding ? { finding } : {}) };
}

function finishFromCheckpoint(station, slot) {
  const cached = station.readCheckpoint()?.workResult;
  if (cached?.id !== slot.invitation.payload.id || cached.request !== slot.request) return undefined;
  const complete = { ...slot, status: 'complete', finding: cached.finding };
  saveSlot(station, complete);
  return complete;
}

export async function receiveWorkOrder(station, { workId, capsule }) {
  const { slot, terms } = loadSlot(station, workId);
  const request = recordDigest(capsule);
  if (slot.request && slot.request !== request) {
    throw new StationError('WORK_ORDER', 'the work invitation has already been used for a different order');
  }
  if (slot.status === 'complete') return outcome(terms, 'complete', slot.finding);
  if (slot.status === 'queued') {
    const complete = finishFromCheckpoint(station, slot);
    if (complete) return outcome(terms, 'complete', complete.finding);
    return outcome(terms, Date.parse(terms.expiresAt) <= Date.now() ? 'expired' : 'queued');
  }
  if (slot.request && slot.status === 'closed') return outcome(terms, 'closed');

  // A first submission proves the exact approved sender and the scope of the order.
  const sender = publicKeyFromWire(terms.requesterStation, 'ed25519');
  const order = validateWorkOrder(openCapsule(capsule, crypto.createPrivateKey(slot.box), sender), terms, recordDigest(slot.invitation));
  if (slot.status === 'closed') return outcome(terms, 'closed');
  if (Date.parse(terms.expiresAt) <= Date.now()) return outcome(terms, 'expired');
  const context = await openWork(station);
  assertWorker(context, slot, terms);
  if (station.admissionStatus() !== 'open') throw new StationError('ADMISSION', 'the Station has closed new work orders');
  const { box, ...saved } = slot;
  saveSlot(station, { ...saved, status: 'queued', request, order });
  return outcome(terms, 'queued');
}

export function closeWorkOrder(station, { id, approved }) {
  if (!approved) throw new StationError('WORK_ORDER', 'closing a work order requires local owner approval');
  const { slot } = loadSlot(station, id);
  const current = slot.status === 'queued' ? (finishFromCheckpoint(station, slot) ?? slot) : slot;
  if (current.status === 'complete') return { status: 'complete', id };
  saveSlot(station, { ...current, status: 'closed' });
  return { status: 'closed', id };
}

export async function runWorkOrder(station) {
  const identity = workIdentity(station);
  if (!isWorkJob(identity.passport.job)) throw new StationError('WORK_ORDER', 'this worker has no read-only work-order role');
  for (const name of fs.readdirSync(station.dir).sort()) {
    if (!name.startsWith('work-order-') || !name.endsWith('.json')) continue;
    const id = name.slice('work-order-'.length, -'.json'.length);
    const { slot, terms } = loadSlot(station, id);
    if (slot.status !== 'queued') continue;
    if (finishFromCheckpoint(station, slot)) return { status: 'recorded', id };
    if (Date.parse(terms.expiresAt) <= Date.now()) continue;
    const context = await openWork(station);
    assertWorker(context, slot, terms);
    // Opening a protected checkpoint can have recovered an acknowledged result.
    if (finishFromCheckpoint(station, slot)) return { status: 'recorded', id };
    const cp = context.checkpoint;
    const expected = { id, request: slot.request, worker: terms.worker, requester: terms.requester, job: terms.job, planId: slot.order.planId };
    const replyBox = publicKeyFromWire(slot.order.replyBox, 'x25519');
    const saved = await context.commit(cp, `work-result-${id}`, async () => {
      const result = await station.readWorkFinding(context.passport, cp, slot.order.input);
      const completedAt = new Date().toISOString();
      if (Date.parse(completedAt) >= Date.parse(terms.expiresAt)) {
        throw new StationError('WORK_EXPIRED', 'the work authorization expired before the finding was saved');
      }
      const proof = station.sign({ type: 'work-finding', version: 1, ...expected, completedAt, result });
      verifyWorkFinding(proof, station.publicKey, expected);
      const finding = sealCapsule(proof, replyBox, station.privateKey);
      return { ...cp, workResult: { id, request: slot.request, finding } };
    });
    saveSlot(station, { ...slot, status: 'complete', finding: saved.workResult.finding });
    return { status: 'complete', id, job: terms.job };
  }
  return { status: 'idle' };
}
