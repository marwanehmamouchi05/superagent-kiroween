import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { keyFingerprint, openCapsule, sealCapsule, verifySignedRecord } from './bridge-crypto.js';
import { appendCustody, MAX_HOPS, recordDigest, verifyCustody } from './custody.js';
import { jobPolicy } from './job-policy.js';
import {
  backupOperation, backupResultFor, checkBackupLeg, requireBackupState, validBackupVisa, verifyBackupReturn,
} from './backup-records.js';
import {
  capabilityFindingFor, checkCapabilityLeg, checkCapabilityReturn, checkCapabilityVisa, requireCapabilityState,
} from './capability-records.js';
import { requireCapability } from './capability-registry.js';
import { isPackageRef } from './platform/packages.js';
import { requireAgentLeg } from './platform/contracts.js';
import { visitPauseFor } from './platform/visit-pause.js';
import { MAX_CONTROLLER_BYTES, checkShield, requireApprovedRelease, runtimeShield, screenController } from './airport.js';
import { FIXTURE_PROFILE } from './model.js';
import { approveProgramBinding, confirmProgramBinding, validProgramBinding } from './program-access.js';
import { checkProtectedVisit } from './recovery-policy.js';
import { extendsAlertHistory, readAlertLedger, validAlertHistory } from './log-monitor.js';
import { requireApprovedSuitcase, screenSuitcase } from './suitcase.js';
import { readVisitClosure } from './visit-closure.js';
import {
  canonical,
  publicKeyFromWire,
  realResolve,
  StationError,
  writeAtomic,
} from './station.js';

const MAX_RECORD_BYTES = 2 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function readRecord(filename) {
  if (!filename) throw new StationError('CONFIG', 'a record file is required');
  try {
    const stat = fs.statSync(filename);
    if (!stat.isFile() || stat.size > MAX_RECORD_BYTES) throw new Error('size');
    const text = fs.readFileSync(filename, 'utf8');
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new StationError('TRANSFER', 'record is missing, too large, or invalid JSON');
  }
}

export function requirePin(key, pin) {
  const actual = keyFingerprint(key);
  if (typeof pin !== 'string' || pin.toLowerCase() !== actual) {
    throw new StationError('TRUST', 'verify the Station fingerprint with its owner and pass it with --pin');
  }
  return actual;
}

export function requireOutput(station, filename) {
  if (!filename) throw new StationError('CONFIG', 'specify an output file with --out');
  const outPath = realResolve(filename);
  const relative = path.relative(realResolve(station.dir), outPath);
  if (relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
    throw new StationError('CONFIG', 'export files must be outside the Station state directory');
  }
  return outPath;
}

export function exportRecord(filename, record) {
  const text = JSON.stringify(record, null, 2) + '\n';
  try {
    const fd = fs.openSync(filename, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    if (error.code === 'EEXIST' && fs.readFileSync(filename, 'utf8') === text) return;
    throw new StationError('STORAGE', 'choose a writable output path that does not contain another file');
  }
}

function requireCustody(record, hops) {
  const custody = verifyCustody(record, hops);
  const { passport } = custody;
  if (passport.type !== 'passport' || typeof passport.agentId !== 'string' || !UUID.test(passport.agentId) ||
      typeof passport.controllerDigest !== 'string' || !/^[a-f0-9]{64}$/.test(passport.controllerDigest) ||
      !jobPolicy(passport.job) || (passport.agentPackage !== undefined &&
        (passport.job !== 'capability-mission' || !isPackageRef(passport.agentPackage)))) {
    throw new StationError('IDENTITY', 'invalid passport payload');
  }
  requireApprovedSuitcase(passport.suitcase, passport.job);
  return custody;
}

export function requireVisa(record, receiverKey, { allowExpired = false, now = Date.now() } = {}) {
  const visa = verifySignedRecord(record, receiverKey);
  const expires = Date.parse(visa.expiresAt);
  const policy = jobPolicy(visa.job);
  if (visa.type !== 'visa' || ![1, 2, 3, 4, 5].includes(visa.version) ||
      typeof visa.offerId !== 'string' || !UUID.test(visa.offerId) ||
      !Number.isFinite(expires) || (!allowExpired && expires <= now) || !policy ||
      !validBackupVisa(visa) || !checkCapabilityVisa(visa) ||
      (!policy.backup && !policy.capability && canonical(visa.ops) !== canonical(policy.ops))) {
    throw new StationError('VISA', 'visa is invalid or expired');
  }
  if (visa.version >= 2 && (typeof visa.senderPublicKey !== 'string' || typeof visa.head !== 'string' ||
      typeof visa.returnOnExpiry !== 'boolean' ||
      (visa.version < 5 && visa.returnOnExpiry && visa.senderPublicKey !== visa.homePublicKey &&
        !(policy.capability && visa.version === 4)))) {
    throw new StationError('VISA', 'visa has invalid custody or return terms');
  }
  if (visa.settlement !== undefined && (typeof visa.settlement !== 'boolean' || (visa.settlement && !visa.returnOnExpiry))) {
    throw new StationError('VISA', 'settlement must include an approved fallback return');
  }
  if (visa.version >= 3 && (visa.shield?.runtime !== 'node-esm' ||
      typeof visa.shield.platform !== 'string' || typeof visa.shield.architecture !== 'string' ||
      visa.shield.minimumNode !== 24)) {
    throw new StationError('VISA', 'visa has an invalid destination Shield');
  }
  requireApprovedSuitcase(visa.suitcase, visa.job);
  if (!validProgramBinding(visa.program, policy.program)) {
    throw new StationError('VISA', 'the Visa must name the approved program instance');
  }
  return visa;
}

export function localTravel(station) {
  const visit = station.visit();
  return {
    passport: visit?.passport ?? station.readEnvelope('passport.json', 'IDENTITY', 'home passport'),
    hops: station.authority()?.hops ?? visit?.hops ?? [],
  };
}

function verifyHandoff(passport, previous, hops, destination, permit, returningFrom) {
  const { holder } = requireCustody(passport, hops);
  if (!Array.isArray(hops) || hops.length <= previous.length ||
      (returningFrom ? hops.at(-2)?.payload.to !== returningFrom : hops.length !== previous.length + 1) ||
      recordDigest(hops.slice(0, previous.length)) !== recordDigest(previous) ||
      holder !== destination || hops.at(-1).payload.permit !== permit) {
    throw new StationError('CUSTODY', 'handoff does not extend the approved chain');
  }
}

export function exportPassport(station, { out }) {
  const filename = requireOutput(station, out);
  station.assertNotDeparted();
  const passport = station.loadPassport();
  const travel = localTravel(station);
  if (requireCustody(travel.passport, travel.hops).holder !== station.publicKeyB64) {
    throw new StationError('CUSTODY', 'this Station cannot prove current custody');
  }
  exportRecord(filename, travel.hops.length ? travel : travel.passport);
  return { agentId: passport.agentId, stationFingerprint: keyFingerprint(station.publicKey), passportFile: filename };
}

export function issueVisa(station, { passportFile, out, ...terms }) {
  const filename = requireOutput(station, out);
  const visa = reserveVisa(station, { ...terms, passportFile });
  exportRecord(filename, visa);
  return {
    stationFingerprint: keyFingerprint(station.publicKey),
    expiresAt: visa.payload.expiresAt,
    visaFile: filename,
  };
}

export function reserveVisa(station, {
  bundle, passportFile, pin, minutes = 30, returnOnExpiry = false, settlement = false, suitcase, program, backup, capability,
}) {
  const admission = station.admissionStatus();
  if (admission !== 'open') throw new StationError('ADMISSION', 'destination is ' + admission);
  bundle ??= readRecord(passportFile);
  const record = bundle?.passport ?? bundle;
  const hops = bundle?.hops ?? [];
  const { passport, holder, head } = requireCustody(record, hops);
  if (passport.recovery) checkProtectedVisit(passport, {
    senderPublicKey: holder, receiverPublicKey: station.publicKeyB64, returnOnExpiry, settlement,
  });
  if (suitcase !== passport.suitcase?.id) {
    throw new StationError('SUITCASE', 'explicitly approve the suitcase named in the Passport');
  }
  const senderKey = publicKeyFromWire(holder, 'ed25519');
  const senderFingerprint = requirePin(senderKey, pin);
  station.assertModel(passport);
  if (senderFingerprint === keyFingerprint(station.publicKey) || station.has('passport.json') ||
      station.has('arrival.json') || station.has('departure.json') || station.has('checkpoint.json') || station.has('standby.json')) {
    throw new StationError('VISA', 'use a separate Station for the visit');
  }
  const policy = requireApprovedRelease(passport);
  const rootHolder = holder === passport.issuerPublicKey || (policy.capability && holder === passport.recovery?.standby?.payload?.receiver);
  const version = passport.recovery ? (rootHolder ? 4 : 5) : 3;
  const ops = capability ? [requireCapability(capability.id).operation] : backup?.scope ? [backupOperation(backup.scope)] : policy.ops;
  if (!validBackupVisa({ job: passport.job, version, ops, returnOnExpiry, settlement, backup }) ||
      (backup && backup.passport !== recordDigest(record))) {
    throw new StationError('VISA', 'a backup Visa requires the negotiated mission and scope');
  }
  if (!checkCapabilityVisa({ job: passport.job, version, ops, returnOnExpiry, settlement, capability }) ||
      (capability && capability.passport !== recordDigest(record))) {
    throw new StationError('VISA', 'a capability Visa requires the negotiated mission and inputs');
  }
  if (returnOnExpiry && !passport.recovery && holder !== passport.issuerPublicKey) {
    throw new StationError('VISA', 'only the home Station can arrange a return on expiry');
  }
  if (settlement && (!returnOnExpiry || !station.model.weights)) {
    throw new StationError('VISA', 'model settlement requires a local model profile and an approved fallback return');
  }
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
    throw new StationError('CONFIG', 'visa duration must be between 1 and 60 minutes');
  }
  const folder = station.folderReal();
  if (!fs.statSync(folder).isDirectory()) throw new StationError('VISA', 'approve an existing folder');
  const binding = approveProgramBinding(folder, policy.program, program);

  let visa;
  if (station.has('offer.json')) {
    const offer = verifySignedRecord(station.readEnvelope('offer.json', 'VISA', 'offer'), station.publicKey);
    if (offer.type === 'closed-offer') {
      throw new StationError('VISA_CLOSED', 'this Station has closed its reserved Visa');
    }
    const terms = requireVisa(offer.visa, station.publicKey);
    if (offer.type !== 'offer' || offer.folder !== folder || recordDigest(offer.passport) !== recordDigest(record) ||
        recordDigest(offer.hops ?? []) !== recordDigest(hops) || Boolean(terms.returnOnExpiry) !== returnOnExpiry) {
      throw new StationError('VISA', 'the Station already reserved a different visit');
    }
    if (Boolean(terms.settlement) !== settlement || canonical(terms.program) !== canonical(binding) ||
        canonical(terms.backup) !== canonical(backup) || canonical(terms.capability) !== canonical(capability)) {
      throw new StationError('VISA', 'existing Visa has different settlement or program terms');
    }
    visa = offer.visa;
  } else {
    const pair = crypto.generateKeyPairSync('x25519');
    visa = station.sign({
      type: 'visa',
      version,
      offerId: crypto.randomUUID(),
      agentId: passport.agentId,
      homePublicKey: passport.issuerPublicKey,
      senderPublicKey: holder,
      head,
      controllerDigest: passport.controllerDigest,
      ...(passport.job === undefined ? {} : { job: passport.job }),
      ...(passport.suitcase ? { suitcase: passport.suitcase } : {}),
      ...(binding ? { program: binding } : {}),
      modelProfile: passport.modelProfile ?? FIXTURE_PROFILE,
      receiverPublicKey: station.publicKeyB64,
      receiverEncryptionKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      expiresAt: new Date(Date.now() + minutes * 60000).toISOString(),
      ops,
      shield: runtimeShield(),
      returnOnExpiry,
      ...(settlement ? { settlement: true } : {}),
      ...(backup ? { backup } : {}),
      ...(capability ? { capability } : {}),
    });
    writeAtomic(station.file('visit-key.pem'), pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), 0o600);
    writeAtomic(station.file('offer.json'), JSON.stringify(station.sign({
      type: 'offer', folder, passport: record, hops, visa,
    })), 0o600);
  }
  return visa;
}

export function depart(station, { visaFile, pin, out, settlement = false }) {
  const filename = requireOutput(station, out);
  const { sealed, ...departure } = prepareDeparture(station, {
    record: readRecord(visaFile), pin, settlement,
  });
  exportRecord(filename, sealed);
  return { ...departure, capsuleFile: filename };
}

export function departureDestination(record, pin) {
  const receiverKey = publicKeyFromWire(record?.payload?.receiverPublicKey, 'ed25519');
  const receiverFingerprint = requirePin(receiverKey, pin);
  const visa = requireVisa(record, receiverKey);
  return { receiverKey, receiverFingerprint, visa };
}

export function prepareDeparture(station, { record, pin, settlement = false, bridgeEndpoint, bridgeAlternates, recoveryView }) {
  const { receiverKey, receiverFingerprint, visa } = departureDestination(record, pin);
  if (Boolean(visa.settlement) !== settlement) {
    throw new StationError('VISA', 'the owner and destination must both approve a settlement trip');
  }
  const passport = station.loadPassport();
  if (Boolean(passport.recovery) !== (visa.version >= 4)) {
    throw new StationError('RECOVERY', 'the Visa does not match the Passport recovery policy');
  }
  if (passport.recovery) {
    checkProtectedVisit(passport, visa);
    if (!bridgeEndpoint) throw new StationError('RECOVERY', 'use a direct Bridge for a protected visit');
    const onward = station.publicKeyB64 !== passport.issuerPublicKey &&
      !(jobPolicy(passport.job).capability && station.visit()?.recovered);
    if ((visa.version === 5) !== onward) {
      throw new StationError('VISA', 'the protected Visa does not match the current visit');
    }
  }
  const travel = localTravel(station);
  const { holder, head } = requireCustody(travel.passport, travel.hops);
  if (holder !== station.publicKeyB64 || receiverFingerprint === keyFingerprint(station.publicKey) ||
      visa.agentId !== passport.agentId || visa.job !== passport.job ||
      canonical(visa.suitcase) !== canonical(passport.suitcase) ||
      visa.homePublicKey !== passport.issuerPublicKey || visa.controllerDigest !== passport.controllerDigest ||
      (visa.senderPublicKey ?? visa.homePublicKey) !== holder || (visa.version >= 2 && visa.head !== head) ||
      visa.modelProfile !== (passport.modelProfile ?? FIXTURE_PROFILE)) {
    throw new StationError('VISA', 'this visa does not authorize this agent and destination');
  }
  const visaId = recordDigest(record);
  if (readVisitClosure(station, receiverKey, {
    visaId, agentId: passport.agentId, senderPublicKey: holder, receiverPublicKey: visa.receiverPublicKey,
  })) {
    throw new StationError('VISA_CLOSED', 'the approved destination closed this Visa');
  }
  let sealed;
  const departure = station.departure();
  if (departure) {
    const saved = departure.payload;
    if (saved.visaId !== visaId || !saved.sealed || saved.returning) {
      throw new StationError('DEPARTED', 'this Station already issued another handoff');
    }
    sealed = saved.sealed;
  } else {
    if (passport.recovery && !recoveryView) throw new StationError('RECOVERY', 'verify Lighthouse authority before departure');
    station.executionGrant(passport);
    if (passport.recovery && travel.hops.length + recoveryView.depth + 2 > MAX_HOPS) {
      throw new StationError('CUSTODY', 'the custody chain needs room for all approved returns');
    }
    if (visa.version === 5 && Date.parse(visa.expiresAt) > Date.parse(station.visit()?.expiresAt ?? '')) {
      throw new StationError('VISA', 'an onward Visa must expire before its parent visit');
    }
    const checkpoint = checkpointForTravel(station, passport);
    if (visa.backup) checkBackupLeg(checkpoint, travel.passport, visa, visaId);
    if (visa.capability) checkCapabilityLeg(checkpoint, travel.passport, visa, visaId);
    if (visa.version === 1 && checkpoint.complete) throw new StationError('TRANSFER', 'the Visa only admits unfinished work');
    const controller = fs.readFileSync(station.controllerFile(passport.job));
    screenController(controller, passport);
    const suitcase = station.readSuitcase(passport);
    const hops = appendCustody(travel.passport, travel.hops, {
      to: visa.receiverPublicKey, permit: visaId, privateKey: station.privateKey,
    });
    const pair = visa.returnOnExpiry ? crypto.generateKeyPairSync('x25519') : undefined;
    const returnKey = pair?.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    sealed = sealCapsule({
      type: 'travel',
      visaId,
      passport: travel.passport,
      ...(visa.version >= 2 ? { hops } : {}),
      ...(returnKey ? { returnKey } : {}),
      checkpoint,
      controller: controller.toString('base64'),
      ...(suitcase ? { suitcase } : {}),
    }, publicKeyFromWire(visa.receiverEncryptionKey, 'x25519'), station.privateKey);
    // The signed capsule can only leave after the source has durably stopped.
    writeAtomic(station.file('departure.json'), JSON.stringify(station.sign({
      type: 'departure',
      visaId,
      receiverPublicKey: visa.receiverPublicKey,
      sealed,
      ...(bridgeEndpoint ? { bridgeEndpoint } : {}),
      ...(bridgeAlternates?.length ? { bridgeAlternates } : {}),
      ...(passport.recovery ? { lighthouseTrip: recoveryView, protectedVisa: record } : {}),
      ...(settlement ? { modelReceiverBox: visa.receiverEncryptionKey } : {}),
      ...(pair ? {
        returnPrivateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }),
        visitor: visa.receiverPublicKey,
        expiresAt: visa.expiresAt,
        trip: { hops, checkpoint, settlement },
      } : {}),
    })), 0o600);
  }
  return { agentId: passport.agentId, status: 'departed', receiverFingerprint, sealed };
}

export function checkpointForTravel(station, passport) {
  const checkpoint = station.requireCheckpoint(passport);
  return passport.job === 'log-guard'
    ? station.signCheckpoint({ ...checkpoint, alerts: readAlertLedger(station, passport) })
    : checkpoint;
}

export function verifyCheckpoint(checkpoint, passport, senderKey, { incomplete = false } = {}) {
  if (!checkpoint || typeof checkpoint !== 'object') {
    throw new StationError('CHECKPOINT', 'invalid transferred checkpoint');
  }
  const { integrity, ...body } = checkpoint;
  verifySignedRecord({ payload: body, signature: integrity }, senderKey);
  const target = jobPolicy(passport.job).target;
  if (body.version !== 1 || body.agentId !== passport.agentId || body.controllerDigest !== passport.controllerDigest ||
      typeof body.missionId !== 'string' || !UUID.test(body.missionId) || body.job !== passport.job ||
      typeof body.complete !== 'boolean' || (incomplete && body.complete) ||
      !Array.isArray(body.notes) || body.notes.length < 1 || body.notes.length > 20 ||
      !Number.isInteger(body.nextStep) || body.nextStep < 0 || body.nextStep > body.notes.length ||
      body.complete !== (body.nextStep === body.notes.length) ||
      !Array.isArray(body.steps) || body.steps.length !== body.nextStep) {
    throw new StationError('CHECKPOINT', 'checkpoint identity or progress is inconsistent');
  }
  verifySteps(body, target);
  if (body.backup !== undefined) {
    if (!jobPolicy(passport.job).backup) throw new StationError('CHECKPOINT', 'backup state requires the backup job');
    requireBackupState(body.backup);
  }
  if (body.capability !== undefined) {
    if (!jobPolicy(passport.job).capability) throw new StationError('CHECKPOINT', 'capability state requires the capability job');
    requireCapabilityState(body.capability);
    if (body.capability.platform) {
      const request = body.capability.mission.input;
      requireAgentLeg(body, passport, { ref: request.ref, request: recordDigest(request), operation: request.operation, project: request.project });
    } else if (passport.agentPackage) throw new StationError('CHECKPOINT', 'A portable Passport requires its portable checkpoint.');
  }
  if (body.alerts !== undefined && (body.job !== 'log-guard' || !validAlertHistory(body.alerts))) {
    throw new StationError('CHECKPOINT', 'invalid security alert history');
  }
  if (body.history !== undefined) {
    if (!Array.isArray(body.history)) throw new StationError('CHECKPOINT', 'invalid mission history');
    const missionIds = new Set([body.missionId]);
    for (const mission of body.history) {
      if (!mission || typeof mission.missionId !== 'string' || !UUID.test(mission.missionId) ||
          missionIds.has(mission.missionId) || !Array.isArray(mission.notes) ||
          !Array.isArray(mission.steps) || mission.notes.length !== mission.steps.length) {
        throw new StationError('CHECKPOINT', 'invalid completed mission in history');
      }
      missionIds.add(mission.missionId);
      verifySteps(mission, target);
    }
  }
  return body;
}

function verifySteps(mission, target) {
  if (mission.notes.length < 1 || mission.notes.length > 20 ||
      (target ? mission.notes.length !== 1 || mission.notes[0] !== target.path
        : mission.notes.some((name) => typeof name !== 'string' || !/^[^:/\\\0]{1,251}\.txt$/.test(name)))) {
    throw new StationError('CHECKPOINT', 'checkpoint contains an invalid fixture name');
  }
  for (const [index, step] of mission.steps.entries()) {
    if (!step || step.index !== index || step.note !== mission.notes[index] ||
        typeof step.section !== 'string' || step.section.length > 4096) {
      throw new StationError('CHECKPOINT', 'checkpoint contains an invalid completed step');
    }
  }
}

export function receivingOffer(station, { allowExpired = false } = {}) {
  const offer = verifySignedRecord(station.readEnvelope('offer.json', 'VISA', 'offer'), station.publicKey);
  if (offer.type === 'closed-offer' && !allowExpired) {
    throw new StationError('VISA_CLOSED', 'the destination closed this Visa');
  }
  const visa = requireVisa(offer.visa, station.publicKey, { allowExpired });
  if (!['offer', 'closed-offer'].includes(offer.type) ||
      station.folderReal() !== offer.folder || visa.receiverPublicKey !== station.publicKeyB64) {
    throw new StationError('VISA', 'the offer does not match this Station and folder');
  }
  const terms = {
    visaId: recordDigest(offer.visa),
    agentId: visa.agentId,
    senderPublicKey: visa.senderPublicKey ?? visa.homePublicKey,
    receiverPublicKey: visa.receiverPublicKey,
  };
  return { offer, visa, terms };
}

function openVisitCapsule(station, { offer, visa, terms }, sealed) {
  const senderKey = publicKeyFromWire(visa.senderPublicKey ?? visa.homePublicKey, 'ed25519');
  const receiverKey = crypto.createPrivateKey(fs.readFileSync(station.file('visit-key.pem')));
  const transfer = openCapsule(sealed, receiverKey, senderKey);
  const { passport } = requireCustody(transfer?.passport, transfer?.hops);
  if (transfer.type !== 'travel' || transfer.visaId !== terms.visaId ||
      recordDigest(transfer.passport) !== recordDigest(offer.passport) ||
      passport.agentId !== visa.agentId || passport.issuerPublicKey !== visa.homePublicKey || passport.job !== visa.job ||
      canonical(passport.suitcase) !== canonical(visa.suitcase) ||
      passport.controllerDigest !== visa.controllerDigest || typeof transfer.controller !== 'string') {
    throw new StationError('VISA', 'capsule does not match the approved visit');
  }
  if (visa.version >= 2) {
    verifyHandoff(transfer.passport, offer.hops, transfer.hops, station.publicKeyB64, terms.visaId);
  }
  if (visa.returnOnExpiry) publicKeyFromWire(transfer.returnKey, 'x25519');
  return { transfer, passport, senderKey };
}

function closeVisitOffer(station, { offer, terms }, reason) {
  if (station.visit() || station.has('passport.json')) {
    throw new StationError('VISA', 'a Station cannot close a Visa after the agent arrives');
  }
  if (offer.type === 'closed-offer') return offer.closure;
  const closure = station.sign({
    type: 'visit-closure', version: 1, ...terms, reason, closedAt: new Date().toISOString(),
  });
  // Replace the signed offer before replying. Every admission checks the offer type.
  writeAtomic(station.file('offer.json'), JSON.stringify(station.sign({
    ...offer, type: 'closed-offer', closure,
  })), 0o600);
  return closure;
}

export function closeVisa(station, { out } = {}) {
  const filename = out === undefined ? undefined : requireOutput(station, out);
  const inbound = receivingOffer(station, { allowExpired: true });
  const closure = closeVisitOffer(station, inbound, 'operator');
  if (filename) exportRecord(filename, closure);
  return {
    agentId: inbound.terms.agentId,
    visaId: inbound.terms.visaId,
    status: 'closed',
    ...(filename ? { closureFile: filename } : {}),
  };
}

export function resolveInboundVisit(station, capsule) {
  const inbound = receivingOffer(station, { allowExpired: true });
  const { offer, visa, terms: { agentId } } = inbound;
  const current = station.visit();
  if (current) {
    if (current.transferId !== recordDigest(capsule) ||
        recordDigest(current.passport) !== recordDigest(offer.passport)) {
      throw new StationError('VISA', 'a different visit already occupies this Station');
    }
    return { agentId, arrivalStatus: 'recorded' };
  }
  openVisitCapsule(station, inbound, capsule);
  if (offer.type === 'offer' && Date.parse(visa.expiresAt) > Date.now()) {
    return { agentId, arrivalStatus: 'pending' };
  }
  const closure = closeVisitOffer(station, inbound, 'expired');
  return { agentId, arrivalStatus: 'closed', closure };
}

export function arrive(station, { capsuleFile, capsule, protectedTransfer }) {
  station.assertNotDeparted();
  if (station.has('passport.json')) throw new StationError('VISA', 'a resident already occupies this Station');
  const inbound = receivingOffer(station);
  const { offer, visa, terms: { visaId: permit } } = inbound;
  if (visa.shield) checkShield(visa.shield);
  const admission = station.admissionStatus();
  if (admission !== 'open' && !visa.returnOnExpiry) {
    throw new StationError('ADMISSION', 'destination is ' + admission + ' and there is no approved return route');
  }
  let programUnavailable = false;
  try {
    confirmProgramBinding(offer.folder, jobPolicy(visa.job).program, visa.program);
  } catch (error) {
    if (error.code !== 'PROGRAM' || !visa.returnOnExpiry || !visa.program) throw error;
    programUnavailable = true;
  }
  const sealed = capsule ?? readRecord(capsuleFile);
  const { transfer, passport, senderKey } = openVisitCapsule(station, inbound, sealed);
  if (passport.recovery) {
    checkProtectedVisit(passport, visa);
    if (visa.version < 4 || protectedTransfer !== recordDigest(sealed)) {
      throw new StationError('RECOVERY', 'the receiving Bridge must verify this protected transfer');
    }
  }
  station.assertModel(passport);
  let bytes;
  let screening;
  try {
    if (transfer.controller.length > Math.ceil(MAX_CONTROLLER_BYTES / 3) * 4) {
      throw new StationError('IDENTITY', 'Airport denied an oversized controller');
    }
    bytes = Buffer.from(transfer.controller, 'base64');
    if (bytes.toString('base64') !== transfer.controller) {
      throw new StationError('IDENTITY', 'Airport denied an invalid controller encoding');
    }
    screening = screenController(bytes, passport);
    screenSuitcase(passport.suitcase, passport.job, transfer.suitcase);
  } catch (error) {
    if (error instanceof StationError) {
      try {
        fs.appendFileSync(station.file('denials.log'), JSON.stringify({
          time: new Date().toISOString(),
          agentId: passport.agentId,
          op: 'admit',
          code: error.code,
          reason: error.message,
        }) + '\n');
      } catch { /* denial still stands */ }
    }
    throw error;
  }
  const checkpoint = verifyCheckpoint(transfer.checkpoint, passport, senderKey, { incomplete: visa.version === 1 });
  if (visa.backup) checkBackupLeg(checkpoint, transfer.passport, visa, permit);
  if (visa.capability) checkCapabilityLeg(checkpoint, transfer.passport, visa, permit);
  const transferId = recordDigest(sealed);
  const current = station.visit();
  if (current) {
    if (current.transferId !== transferId) throw new StationError('VISA', 'a different visit is already active');
    return station.inspect();
  }

  writeAtomic(station.file('visiting-controller.mjs'), bytes, 0o600);
  if (transfer.suitcase) writeAtomic(station.file('suitcase.json'), JSON.stringify(transfer.suitcase), 0o600);
  station.writeCheckpoint(checkpoint);
  // Arrival is the final atomic activation record. Prior writes can be retried.
  writeAtomic(station.file('arrival.json'), JSON.stringify(station.sign({
    type: 'arrival',
    stationId: station.stationId,
    expiresAt: visa.expiresAt,
    passport: transfer.passport,
    homePublicKey: visa.homePublicKey,
    folder: offer.folder,
    ops: visa.ops,
    ...(visa.suitcase ? { suitcase: visa.suitcase } : {}),
    ...(visa.program ? { program: visa.program } : {}),
    ...(programUnavailable ? { programUnavailable: true } : {}),
    transferId,
    screening,
    ...(visa.version >= 2 ? { hops: transfer.hops } : {}),
    ...(visa.shield ? { shield: visa.shield } : {}),
    ...(visa.returnOnExpiry ? { returnKey: transfer.returnKey, permit } : {}),
    ...(visa.version >= 5 || (visa.capability && visa.senderPublicKey !== visa.homePublicKey)
      ? { returnPublicKey: visa.senderPublicKey } : {}),
    ...(visa.settlement ? { settlement: true } : {}),
    ...(visa.backup ? { backup: visa.backup } : {}),
    ...(visa.capability ? { capability: visa.capability } : {}),
  })), 0o600);
  return station.inspect();
}

export function returnReason(station, visit) {
  if (Date.parse(visit.expiresAt) <= Date.now()) return 'expired';
  const admission = station.admissionStatus();
  if (admission === 'open' && visit.backup) {
    const checkpoint = station.requireCheckpoint(station.loadPassport());
    if (backupResultFor(checkpoint, checkpoint.backup.pending.payload, visit.permit)) return 'backup-complete';
  }
  if (admission === 'open' && visit.capability) {
    const cp = station.requireCheckpoint(station.loadPassport());
    if (capabilityFindingFor(cp, cp.capability.pending.visa)) return 'capability-complete';
    if (visitPauseFor(cp.capability, cp.capability.pending.visa)) return 'planner-paused';
  }
  if (admission === 'open' && visit.program) {
    if (visit.programUnavailable) return 'unsafe';
    try {
      confirmProgramBinding(visit.folder, jobPolicy(visit.passport.payload.job).program, visit.program);
    } catch (error) {
      if (error.code !== 'PROGRAM') throw error;
      return 'unsafe';
    }
  }
  return admission === 'open' ? undefined : admission;
}

export function returnHome(station, { out }) {
  const filename = requireOutput(station, out);
  exportRecord(filename, prepareReturn(station));
  return { ...station.inspect(), capsuleFile: filename };
}

export function prepareReturn(station, { bridgeEndpoint, bridgeAlternates, recoveryView } = {}) {
  const visit = station.visit();
  if (!visit?.returnKey || !visit.permit || station.settlement()) {
    throw new StationError('VISA', 'no return is approved for this visitor');
  }
  const passport = station.loadPassport();
  if (passport.recovery && !bridgeEndpoint) {
    throw new StationError('RECOVERY', 'use a direct Bridge to return a protected visitor');
  }
  const departure = station.departure();
  let sealed;
  if (departure) {
    if (!departure.payload.returning || departure.payload.visaId !== visit.permit || !departure.payload.sealed) {
      throw new StationError('DEPARTED', 'this Station already issued another handoff');
    }
    sealed = departure.payload.sealed;
  } else {
    const reason = returnReason(station, visit);
    if (!reason) throw new StationError('VISA', 'return opens when the Visa expires or admission closes');
    if (passport.recovery && !recoveryView) throw new StationError('RECOVERY', 'verify Lighthouse authority before return');
    const receiverPublicKey = visit.returnPublicKey ?? visit.homePublicKey;
    const hops = appendCustody(visit.passport, localTravel(station).hops, {
      to: receiverPublicKey, permit: visit.permit, privateKey: station.privateKey,
    });
    sealed = sealCapsule({
      type: 'return',
      reason,
      permit: visit.permit,
      passport: visit.passport,
      hops,
      checkpoint: checkpointForTravel(station, passport),
    }, publicKeyFromWire(visit.returnKey, 'x25519'), station.privateKey);
    writeAtomic(station.file('departure.json'), JSON.stringify(station.sign({
      type: 'departure', returning: true, visaId: visit.permit, receiverPublicKey, sealed,
      ...(bridgeEndpoint ? { bridgeEndpoint } : {}),
      ...(bridgeAlternates?.length ? { bridgeAlternates } : {}),
      ...(passport.recovery ? { lighthouseTrip: recoveryView } : {}),
      ...(visit.capability ? { returnHops: hops } : {}),
    })), 0o600);
  }
  return sealed;
}

export function reenter(station, { capsuleFile, capsule, protectedTransfer }) {
  const sealed = capsule ?? readRecord(capsuleFile);
  const transferId = recordDigest(sealed);
  const departure = station.departure();
  if (!departure && station.authority()?.transferId === transferId) return station.inspect();
  const trip = departure?.payload;
  if (!trip?.returnPrivateKey) {
    throw new StationError('VISA', 'this Station has no trip awaiting return');
  }
  const visitor = publicKeyFromWire(trip.visitor, 'ed25519');
  const privateKey = crypto.createPrivateKey(trip.returnPrivateKey);
  const transfer = openCapsule(sealed, privateKey, visitor);
  const passport = station.loadPassport();
  if (passport.recovery && protectedTransfer !== transferId) {
    throw new StationError('RECOVERY', 'the home Bridge must verify the protected return');
  }
  const home = localTravel(station).passport;
  if (transfer?.type !== 'return' || transfer.permit !== trip.visaId ||
      recordDigest(transfer.passport) !== recordDigest(home)) {
    throw new StationError('VISA', 'return does not match the approved trip');
  }
  const before = trip.trip.checkpoint;
  const backupVisa = before.backup?.pending?.payload;
  const earlyBackupReturn = backupVisa && transfer.reason === 'backup-complete';
  const capabilityVisa = before.capability?.pending?.visa;
  const earlyCapabilityReturn = capabilityVisa && transfer.reason === 'capability-complete';
  const earlyPlannerReturn = capabilityVisa && transfer.reason === 'planner-paused';
  if (!earlyBackupReturn && !earlyCapabilityReturn && !earlyPlannerReturn &&
      !['occupied', 'unsafe'].includes(transfer.reason) && Date.parse(trip.expiresAt) > Date.now()) {
    throw new StationError('VISA', 'the approved return has not opened');
  }
  verifyHandoff(home, trip.trip.hops, transfer.hops, station.publicKeyB64, trip.visaId,
    passport.recovery ? trip.visitor : undefined);
  const checkpoint = verifyCheckpoint(transfer.checkpoint, passport, visitor);
  if (backupVisa) {
    const result = verifyBackupReturn(before, checkpoint, backupVisa, trip.visaId);
    if (earlyBackupReturn && !result) throw new StationError('BACKUP_RESULT', 'return requires the signed backup finding');
  }
  if (capabilityVisa) {
    const result = checkCapabilityReturn(before, checkpoint, trip.visaId);
    if (earlyCapabilityReturn && !result) throw new StationError('CAPABILITY', 'return requires the signed capability finding');
    if (earlyPlannerReturn && !visitPauseFor(checkpoint.capability, capabilityVisa)) {
      throw new StationError('CAPABILITY', 'early return requires the signed planner pause');
    }
  }
  const historyBefore = before.history ?? [];
  const historyAfter = checkpoint.history ?? [];
  const continued = historyAfter[historyBefore.length] ?? checkpoint;
  if (canonical(historyAfter.slice(0, historyBefore.length)) !== canonical(historyBefore) ||
      continued.missionId !== before.missionId || canonical(continued.notes) !== canonical(before.notes) ||
      continued.steps.length < before.steps.length ||
      canonical(continued.steps.slice(0, before.steps.length)) !== canonical(before.steps) ||
      !extendsAlertHistory(checkpoint.alerts ?? [], before.alerts ?? [])) {
    throw new StationError('CHECKPOINT', 'return would replace previous mission history');
  }
  station.writeCheckpoint(checkpoint);
  // Supersede exactly one departure. Replaying this return cannot restore a later trip.
  writeAtomic(station.file('authority.json'), JSON.stringify(station.sign({
    type: 'authority', consumesDeparture: recordDigest(departure), hops: transfer.hops, transferId,
    ...(backupVisa || capabilityVisa ? { returnedVisaId: trip.visaId } : {}),
  })), 0o600);
  return station.inspect();
}
