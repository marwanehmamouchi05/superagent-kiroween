import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SHA256, matches } from './backup-records.js';
import { keyFingerprint, verifySignedRecord } from './bridge-crypto.js';
import { receiveAtStation, resendOverBridge, returnOverBridge } from './bridge-delivery.js';
import { exchangeOperator } from './bridge-inbox-wire.js';
import { CATALOG, CAPABILITY_JOB, END_STATES, RESTORE, RUN_ID, SEARCH, checkCapabilityLeg, verifyCapabilityFinding } from './capability-records.js';
import { validateCapabilityInput, validateCapabilityOutput } from './capability-registry.js';
import { recordDigest, verifyCustody } from './custody.js';
import { validPlanBinding } from './mission-plans.js';
import { runStatus } from './operator-run.js';
import { scanCatalogue, searchCatalogue } from './file-catalogue.js';
import { prepareStandby } from './recovery-policy.js';
import { pulseRecovery } from './recovery.js';
import { verifySqliteRestore } from './restore-verifier.js';
import { canonical, publicKeyFromWire, StationError, writeAtomic } from './station.js';
import { withStationLock } from './station-lock.js';
import { loadFileFinder, makeSuitcase } from './suitcase.js';
import { closeVisa, localTravel, readRecord, requireVisa, reserveVisa, returnReason } from './travel.js';
import { openWork } from './work-orders.js';
import { openSlot, readSlot, saveSlot, slotPath } from './operator-store.js';
import { AGENT_CAPABILITY } from './platform/contracts.js';
import { approveIncomingPackage, platformOffer, platformVisaScope, receivePlatformOrder, receivePlatformOrderStatus } from './platform/peers.js';
import { advancePortableVisit, reconcilePortableWrite } from './platform/execute.js';

const OFFER_LIFETIME = 60000;

function deny(message) {
  throw new StationError('CAPABILITY', message);
}

function peerByPin(config, pin) {
  const peer = config.peers.find((entry) => entry.pin === pin);
  if (!peer) throw new StationError('TRUST', 'The Station is outside the paired peer policy.');
  return peer;
}

export async function requestOperator(op, peer, action, data = {}) {
  const request = op.identity.sign({
    type: 'operator-request', version: 1, action, recipient: peer.pin, caller: op.identity.publicKeyB64,
    issuedAt: new Date().toISOString(), data,
  });
  const { key, station, outcome } = await exchangeOperator(peer.endpoint, peer.pin, action, request, peer.bridgeAlternates);
  if (outcome.status === 'declined') {
    throw new StationError(typeof outcome.code === 'string' ? outcome.code : 'CAPABILITY', 'The peer did not approve this operation.');
  }
  return { ...outcome, key, station };
}

function authenticate(op, action, request) {
  const key = publicKeyFromWire(request?.payload?.caller, 'ed25519');
  const pin = keyFingerprint(key);
  const config = op.config();
  const peer = action === 'platform-discover' && pin === op.pin ? { pin } : peerByPin(config, pin);
  const body = verifySignedRecord(request, key);
  const age = Date.now() - Date.parse(body.issuedAt);
  if (body.type !== 'operator-request' || body.version !== 1 || body.action !== action ||
      body.recipient !== op.pin || !Number.isFinite(age) || age < -10000 || age > OFFER_LIFETIME ||
      !body.data || typeof body.data !== 'object' || Array.isArray(body.data)) {
    throw new StationError('TRUST', 'The operator request is invalid or expired.');
  }
  return { pin, peer, config, body };
}

function attestHolder(data, passport, travel, holder) {
  if (!passport.recovery) return;
  const key = publicKeyFromWire(data.authority?.payload?.lighthouse, 'ed25519');
  const proof = verifySignedRecord(data.authority, key);
  if (keyFingerprint(key) !== passport.recovery.pin || proof.type !== 'lighthouse-work-identity' ||
      proof.agentId !== passport.agentId || proof.passport !== recordDigest(travel.passport) ||
      proof.holder !== holder || !(Date.parse(proof.expiresAt) > Date.now())) {
    throw new StationError('FENCED', 'The Lighthouse has not attested this holder.');
  }
}

function checkCatalog(op, policy, data, passport) {
  const proof = verifyCapabilityFinding(data.catalog, data.catalogVisa);
  const key = publicKeyFromWire(proof.station, 'ed25519');
  const pin = keyFingerprint(key);
  requireVisa(data.catalogVisa, key, { allowExpired: true });
  const { input } = data;
  if (!policy.catalogs.includes(pin) || proof.terms.id !== CATALOG || proof.agentId !== passport.agentId ||
      proof.terms.missionId !== data.missionId || proof.terms.passport !== recordDigest(data.travel.passport) ||
      canonical(proof.terms.plan) !== canonical(data.plan) ||
      proof.terms.input.project !== input.project || !proof.result.backups.some((backup) =>
        backup.backupId === input.backupId && backup.checksum === input.checksum && backup.copies.includes(op.pin))) {
    deny('The named backup and checksum require a finding from an approved catalog.');
  }
}

function addressFile(op, recipient) {
  if (!matches(SHA256, recipient)) deny('The encrypted capsule has an invalid recipient.');
  return path.join(op.storage, 'addresses', recipient + '.json');
}

function registerAddress(op, recipient, target) {
  const file = addressFile(op, recipient);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeAtomic(file, JSON.stringify(op.identity.sign(target)), 0o600);
}

export function registerReturn(op, kind, id, departure) {
  const key = crypto.createPublicKey(crypto.createPrivateKey(departure.returnPrivateKey));
  registerAddress(op, keyFingerprint(key), { kind, id });
}

async function negotiate(op, { body, pin, config }) {
  const data = body.data;
  const { travel, capability: id, input, missionId, plan, retryId } = data;
  const { passport, holder, head } = verifyCustody(travel?.passport, travel?.hops);
  if (holder !== body.caller || passport.job !== CAPABILITY_JOB || !matches(RUN_ID, missionId)) {
    throw new StationError('TRUST', 'The requester does not hold this mission Passport.');
  }
  attestHolder(data, passport, travel, holder);
  validateCapabilityInput(id, input);
  if (plan !== undefined && !validPlanBinding(plan)) deny('Request the exact pinned plan and step.');
  if (retryId !== undefined && ((!plan && id !== AGENT_CAPABILITY) || !matches(RUN_ID, retryId))) deny('Use a saved retry request for this operation.');
  const issuer = keyFingerprint(publicKeyFromWire(passport.issuerPublicKey, 'ed25519'));
  if (id === AGENT_CAPABILITY) {
    if (plan !== undefined) deny('A portable package requires its own approved operation.');
    const { scope, folder } = await platformVisaScope(op, { body, pin, config }, passport);
    return reserveOperatorVisit(op, { id, input, approved: scope, missionId, travel, issuer, pin, head, folder, retryId });
  }
  const offer = verifySignedRecord(data.offer, op.identity.publicKey);
  if (offer.type !== 'capability-offer' || offer.requester !== pin || !offer.capabilities?.includes(id) ||
      !(Date.parse(offer.expiresAt) > Date.now())) deny('Request a current offer from this Station.');
  const policy = config.approvals.find((entry) => entry.id === id && entry.project === input.project &&
    entry.owners.includes(issuer) && entry.owners.includes(pin));
  if (!policy) deny('The Station owner declined the capability or project.');
  let approved = input;
  if (id === RESTORE) {
    checkCatalog(op, policy, data, passport);
    if (!policy.archives.some(({ backupId }) => backupId === input.backupId) ||
        canonical(policy.probe) !== canonical(input.probe)) deny('The backup ID or restore probe is outside the archive policy.');
    if (policy.report === 'checks') approved = { ...input, report: 'checks' };
  }
  return reserveOperatorVisit(op, { id, input, approved, missionId, travel, issuer, pin, head, folder: policy.folder, plan, retryId });
}

function reserveOperatorVisit(op, { id, input, approved, missionId, travel, issuer, pin, head, folder, plan, retryId }) {
  const terms = { id, input: approved, missionId, passport: recordDigest(travel.passport), ...(plan ? { plan } : {}) };
  const slot = recordDigest(retryId ? [terms, head, retryId] : [terms, head]);
  return withStationLock(slotPath(op, 'visits', slot), () => {
    const visit = openSlot(op, 'visits', slot, folder, true);
    const visa = reserveVisa(visit, { bundle: travel, pin, returnOnExpiry: true, minutes: 2, capability: terms });
    saveSlot(visit, 'operator-visit', { id: slot, owner: issuer, sender: pin, folder, capability: terms });
    registerAddress(op, keyFingerprint(publicKeyFromWire(visa.payload.receiverEncryptionKey, 'x25519')), { kind: 'visits', id: slot });
    return { status: canonical(approved) === canonical(input) ? 'approved' : 'narrowed', visa };
  });
}

function approveStandby(op, { config, pin, body }) {
  const { id, agentId, lighthouse } = body.data;
  if (!config.standbyOwners.includes(pin) || !matches(RUN_ID, id) || !matches(RUN_ID, agentId)) {
    throw new StationError('RECOVERY', 'This owner is outside the approved standby policy.');
  }
  const peer = peerByPin(config, lighthouse);
  return withStationLock(slotPath(op, 'standbys', id), () => {
    const standby = openSlot(op, 'standbys', id, config.folder, true);
    const run = { id, agentId, owner: pin, lighthouse: peer, folder: config.folder, createdAt: body.issuedAt };
    if (standby.has('run.json')) {
      const saved = readSlot(standby, 'run');
      if (saved.owner !== pin || saved.agentId !== agentId || saved.lighthouse.pin !== peer.pin) {
        throw new StationError('RECOVERY', 'The standby slot already belongs to another mission.');
      }
    } else saveSlot(standby, 'run', run, true);
    const out = path.join(op.storage, 'standby-' + id + '.json');
    if (!fs.existsSync(out)) prepareStandby(standby, { pin, job: CAPABILITY_JOB, out });
    return { status: 'approved', offer: readRecord(out) };
  });
}

// Find the slot that issued this Visa. Each reservation registers a Station-signed
// address under the Visa's one-time receiver key, which also covers retried slots.
// Slots without an address record use the original allocator's ID.
function visitSlotFor(op, visa) {
  const recipient = keyFingerprint(publicKeyFromWire(visa.receiverEncryptionKey, 'x25519'));
  const file = addressFile(op, recipient);
  if (!fs.existsSync(file)) return recordDigest([visa.capability, visa.head]);
  const address = readRecord(file);
  if (!op.identity.verifies(address) || address.payload.kind !== 'visits' || !matches(SHA256, address.payload.id)) {
    throw new StationError('TRUST', 'The Visa does not name a reserved visit at this Station.');
  }
  return address.payload.id;
}

function cancelVisit(op, { body, config, pin }) {
  const record = body.data.visa;
  const visa = requireVisa(record, op.identity.publicKey, { allowExpired: true });
  if (!visa.capability || visa.senderPublicKey !== body.caller) {
    throw new StationError('TRUST', 'The Visa does not authorize this cancellation.');
  }
  const id = visitSlotFor(op, visa);
  return withStationLock(slotPath(op, 'visits', id), () => {
    const stub = openSlot(op, 'visits', id, config.folder);
    if (!stub.has('operator-visit.json') || !stub.has('offer.json')) {
      throw new StationError('TRUST', 'The Visa does not name a reserved visit at this Station.');
    }
    const meta = readSlot(stub, 'operator-visit');
    if (meta.sender !== pin) throw new StationError('TRUST', 'This visit belongs to another paired sender.');
    const station = openSlot(op, 'visits', id, meta.folder);
    const offer = verifySignedRecord(station.readEnvelope('offer.json', 'VISA', 'offer'), op.identity.publicKey);
    if (!['offer', 'closed-offer'].includes(offer.type) || recordDigest(offer.visa) !== recordDigest(record) ||
        canonical(meta.capability) !== canonical(visa.capability)) {
      throw new StationError('TRUST', 'The Visa does not match the reserved visit.');
    }
    if (station.departure() || station.has('retired.json')) return { status: 'settled' };
    if (station.visit()) station.setAdmission('unsafe');
    else closeVisa(station);
    return { status: 'closing' };
  });
}

export async function handleOperatorExchange(op, { action, request }) {
  const auth = authenticate(op, action, request);
  if (action === 'platform-features') return { status: 'available', features: ['signed-planner-pause-v1'] };
  if (action === 'platform-discover') return { status: 'available', offer: await platformOffer(op, auth.config, auth.pin, auth.body.data) };
  if (action === 'platform-package') return approveIncomingPackage(op, auth);
  if (action === 'platform-work') return receivePlatformOrder(op, auth);
  if (action === 'platform-work-status') return receivePlatformOrderStatus(op, auth);
  if (action === 'discover') {
    const project = auth.body.data.project;
    const capabilities = [...new Set(auth.config.approvals.filter((entry) =>
      entry.owners.includes(auth.pin) && (!project || entry.id === SEARCH || entry.project === project)).map(({ id }) => id))];
    return { status: 'available', offer: op.identity.sign({
      type: 'capability-offer', version: 1, requester: auth.pin, station: op.identity.publicKeyB64,
      capabilities, expiresAt: new Date(Date.now() + OFFER_LIFETIME).toISOString(),
    }) };
  }
  if (action === 'negotiate') return negotiate(op, auth);
  if (action === 'standby') return approveStandby(op, auth);
  if (action === 'cancel-visit') return cancelVisit(op, auth);
  const runId = auth.body.data.id;
  const slot = openSlot(op, 'standbys', runId, auth.config.folder);
  const run = readSlot(slot, 'run');
  if (run.owner !== auth.pin) throw new StationError('TRUST', 'Only the original owner can request the recovered run.');
  if (action === 'cancel-run') {
    return withStationLock(slotPath(op, 'standbys', runId), () => {
      saveSlot(slot, 'operator-cancel', { requestedAt: new Date().toISOString() });
      return { status: 'closing' };
    });
  }
  if (action === 'retry-run') {
    const { retryId } = auth.body.data;
    if (!matches(RUN_ID, retryId)) deny('Supply a retry request ID.');
    return withStationLock(slotPath(op, 'standbys', runId), () => {
      const settled = slot.has('status.json') && END_STATES.includes(readSlot(slot, 'status').state);
      const previous = slot.has('operator-retry.json') && readSlot(slot, 'operator-retry');
      if (!settled && previous?.id !== retryId) {
        saveSlot(slot, 'operator-retry', { id: retryId });
        if (slot.has('operator-error.json')) fs.unlinkSync(slot.file('operator-error.json'));
      }
      return { status: 'retry-received' };
    });
  }
  const record = slot.has('status.json') ? runStatus(slot, readSlot(slot, 'status')) : undefined;
  return { status: 'available', ...(record ? { run: record } : {}) };
}

export async function receiveOperatorCapsule(op, request) {
  const record = readRecord(addressFile(op, request.capsule.payload.recipient));
  if (!op.identity.verifies(record)) throw new StationError('TRUST', 'The Bridge address record is invalid.');
  const { kind, id } = record.payload;
  if (kind === 'visits' ? !['visit', 'resolve'].includes(request.direction) : request.direction !== 'return') {
    throw new StationError('TRANSFER', 'The capsule does not match the reserved route.');
  }
  return withStationLock(slotPath(op, kind, id), () => {
    const profile = op.config();
    let station = openSlot(op, kind, id, profile.folder);
    const { folder, sender } = readSlot(station, kind === 'visits' ? 'operator-visit' : 'run');
    if (request.direction === 'visit') peerByPin(profile, sender);
    station = openSlot(op, kind, id, folder);
    return receiveAtStation(station, request);
  });
}

async function runCapability(context, visa, policy) {
  const { id, input } = visa.capability;
  const folder = context.grant.folder;
  if (id === CATALOG) return { backups: policy.backups };
  if (id === RESTORE) {
    const entry = policy.archives.find(({ backupId }) => backupId === input.backupId);
    if (!entry || canonical(policy.probe) !== canonical(input.probe) || (policy.report === 'checks' && input.report !== 'checks')) {
      deny('The archive withdrew the approved restore input.');
    }
    return verifySqliteRestore({
      folder, staging: policy.staging, file: entry.file, ...input, expiresAt: visa.expiresAt,
    });
  }
  const checkedPath = (relative) => {
    const real = fs.realpathSync(path.resolve(folder, relative));
    const rel = path.relative(folder, real);
    if (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep)) {
      throw new StationError('OUT_OF_SCOPE', 'The library path is outside the approved folder.');
    }
    return real;
  };
  const catalogue = scanCatalogue(checkedPath);
  const suitcase = makeSuitcase('file-finder', 'librarian');
  const search = await loadFileFinder(suitcase.descriptor, 'librarian', suitcase.bundle);
  return { matches: searchCatalogue(search, input.query, catalogue.documents).slice(0, input.limit), partial: catalogue.partial };
}

export async function advanceCapabilityVisit(op, id) {
  return withStationLock(slotPath(op, 'visits', id), async () => {
    const profile = op.config();
    const stub = openSlot(op, 'visits', id, profile.folder);
    if (!stub.has('arrival.json')) return;
    const meta = readSlot(stub, 'operator-visit');
    const station = openSlot(op, 'visits', id, meta.folder);
    if (station.has('operator-finished.json') || station.has('retired.json')) return;
    const sender = peerByPin(profile, meta.sender);
    if (station.departure()) {
      await resendOverBridge(station, { endpoint: sender.endpoint, pin: sender.pin, bridgeAlternates: sender.bridgeAlternates });
      saveSlot(station, 'operator-finished', { status: 'returned' });
      return;
    }
    const visit = station.visit();
    const policy = profile.approvals.find((entry) => entry.id === meta.capability.id &&
      entry.project === meta.capability.input.project && entry.folder === meta.folder &&
      entry.owners.includes(meta.owner) && entry.owners.includes(meta.sender));
    const portable = meta.capability.id === AGENT_CAPABILITY;
    if (!policy && !portable) station.setAdmission('unsafe');
    const reason = returnReason(station, visit);
    if (!reason) {
      const context = await openWork(station);
      const cp = context.checkpoint;
      const state = cp.capability;
      const visaRecord = state.pending.visa;
      const visa = requireVisa(visaRecord, station.publicKey);
      checkCapabilityLeg(cp, localTravel(station).passport, visa, visit.permit);
      if (context.grant.folder !== station.folderReal() || !context.grant.ops.includes(visa.capability.id)) {
        throw new StationError('GOVERNOR', 'The application has no capability grant for this folder.');
      }
      if (portable) {
        await advancePortableVisit(op, station, context, visaRecord, meta);
        if (station.has('operator-error.json') && readSlot(station, 'operator-error').code === 'LIGHTHOUSE_OFFLINE') {
          fs.unlinkSync(station.file('operator-error.json'));
        }
        return;
      }
      if (!state.stage) {
        const stage = { permit: visit.permit, committedAt: new Date().toISOString() };
        const saved = await context.commit(cp, 'stage-' + visit.permit, () => ({ ...cp, capability: { ...state, stage } }));
        saveSlot(station, 'operator-stage', { agentId: saved.agentId, missionId: saved.missionId, ...stage });
        return;
      }
      if (!station.has('operator-stage.json')) {
        saveSlot(station, 'operator-stage', { agentId: cp.agentId, missionId: cp.missionId, ...state.stage });
      }
      if ((policy.hold || (visa.capability.id === RESTORE && policy.holdBackupId === visa.capability.input.backupId)) &&
          !station.has('operator-release.json')) {
        if (context.passport.recovery) await pulseRecovery(station);
        return;
      }
      await context.commit(cp, 'verify-' + visit.permit, async () => {
        const result = await runCapability(context, visa, policy);
        validateCapabilityOutput(visa.capability.id, visa.capability.input, result);
        station.executionGrant(context.passport);
        const finding = station.sign({
          type: 'capability-finding', version: 1, agentId: cp.agentId, terms: visa.capability,
          station: station.publicKeyB64, permit: visit.permit, completedAt: new Date().toISOString(), result,
        });
        verifyCapabilityFinding(finding, visaRecord);
        return { ...cp, capability: { ...state, findings: [...state.findings, finding] } };
      });
    }
    if (portable && reason === 'expired') await reconcilePortableWrite(op, station, meta);
    await returnOverBridge(station, { endpoint: sender.endpoint, pin: sender.pin, bridgeAlternates: sender.bridgeAlternates });
    saveSlot(station, 'operator-finished', { status: 'returned' });
  });
}
