import fs from 'node:fs';
import { openCapsule, sealCapsule, verifySignedRecord } from './bridge-crypto.js';
import { screenController, MAX_CONTROLLER_BYTES } from './airport.js';
import { jobPolicy } from './job-policy.js';
import { recordDigest } from './custody.js';
import { visitDepth } from './lighthouse-ledger.js';
import { authorityView, lighthouseRequest, MAX_LIGHTHOUSE_MESSAGE } from './lighthouse-wire.js';
import { checkStandby, readRecoveryKey, recoveryWire, verifyRecoveryPlan } from './recovery-policy.js';
import { screenSuitcase } from './suitcase.js';
import { publicKeyFromWire, StationError, writeAtomic } from './station.js';
import { exportRecord, requireOutput, verifyCheckpoint } from './travel.js';

const PENDING_RESULT = 'unsent-checkpoint.json';
const CHECKPOINT_BINDING = 'recovery-checkpoint-binding.json';

function signedPassport(station) {
  return station.visit()?.passport ?? station.readEnvelope('passport.json', 'IDENTITY', 'Passport');
}

export function sealCheckpoint(station, passport, cp, visitorBox) {
  const standby = verifyRecoveryPlan(passport);
  const controller = fs.readFileSync(station.controllerFile(passport.job));
  screenController(controller, passport);
  const suitcase = station.readSuitcase(passport);
  const body = {
    type: 'lifeboat',
    passport: recordDigest(signedPassport(station)),
    checkpoint: station.signCheckpoint(cp),
    controller: controller.toString('base64'),
    ...(suitcase ? { suitcase } : {}),
  };
  const writer = station.publicKeyB64;
  const seal = (recipient) => sealCapsule(body, publicKeyFromWire(recipient, 'x25519'), station.privateKey);
  return {
    writer,
    ...(writer !== standby.receiver ? { primary: seal(passport.recovery.primaryBox) } : {}),
    standby: seal(standby.box),
    ...(visitorBox ? { visitor: seal(visitorBox) } : {}),
  };
}

function readBackup(station, state) {
  const source = publicKeyFromWire(state.passport.payload.issuerPublicKey, 'ed25519');
  const passport = verifySignedRecord(state.passport, source);
  const standby = verifyRecoveryPlan(passport);
  if (!standby) throw new StationError('RECOVERY', 'the backup has no recovery policy');
  const primary = station.publicKeyB64 === passport.issuerPublicKey;
  const fallback = station.publicKeyB64 === standby.receiver;
  const visitor = state.trip?.receiverPublicKey === station.publicKeyB64 && state.trip.status === 'admitted';
  if (!primary && !fallback && !visitor) {
    throw new StationError('RECOVERY', 'the backup is addressed to a different Station');
  }
  const recipient = primary ? 'primary' : fallback ? 'standby' : 'visitor';
  const wire = primary ? passport.recovery.primaryBox : fallback ? standby.box : state.trip.receiverBox;
  const key = visitor ? readRecoveryKey(station, 'visit-key.pem') : readRecoveryKey(station);
  if (recoveryWire(key) !== wire) throw new StationError('RECOVERY', 'the backup key does not match its recipient');
  const writer = publicKeyFromWire(state.snapshot.writer, 'ed25519');
  const { type, controller, checkpoint, passport: digest, suitcase } = openCapsule(
    state.snapshot[recipient], key, writer,
  );
  if (type !== 'lifeboat' || digest !== recordDigest(state.passport) ||
      typeof controller !== 'string' || controller.length > Math.ceil(MAX_CONTROLLER_BYTES / 3) * 4) {
    throw new StationError('RECOVERY', 'the backup does not match the approved Passport');
  }
  const bytes = Buffer.from(controller, 'base64');
  if (bytes.toString('base64') !== controller) throw new StationError('RECOVERY', 'invalid backup controller encoding');
  screenController(bytes, passport);
  screenSuitcase(passport.suitcase, passport.job, suitcase);
  return {
    passport,
    checkpoint: verifyCheckpoint(checkpoint, passport, writer),
    checkpointProof: checkpoint,
    controller: bytes,
    suitcase,
  };
}

function contact(station, passport) {
  return async (op, data) => {
    try {
      return await lighthouseRequest(station, passport.recovery, passport.agentId, op, data);
    } catch (error) {
      if (error.code === 'FENCED' && !station.has('retired.json') && !station.departure()) {
        retire(station, passport);
      }
      throw error;
    }
  };
}

export function retire(station, passport) {
  writeAtomic(station.file('retired.json'), JSON.stringify(station.sign({
    type: 'retired', agentId: passport.agentId, at: new Date().toISOString(),
  })), 0o600);
}

async function sendSavedResult(station, passport) {
  if (!station.has(PENDING_RESULT)) return { agentId: passport.agentId, status: 'empty' };
  const filename = station.file(PENDING_RESULT);
  let saved;
  try {
    if (fs.statSync(filename).size > MAX_LIGHTHOUSE_MESSAGE) throw new Error('size');
    saved = JSON.parse(fs.readFileSync(filename, 'utf8'));
  } catch {
    throw new StationError('RECOVERY', 'the saved operation result is unreadable');
  }
  if (saved?.integrity) {
    verifyCheckpoint(saved, passport, station.publicKey);
    const file = station.file(`legacy-result-${recordDigest(saved)}.json`);
    if (!fs.existsSync(file)) writeAtomic(file, JSON.stringify(saved), 0o600, { exclusive: true });
    fs.unlinkSync(filename);
    return { agentId: passport.agentId, status: 'local-archive', file };
  }
  if (!station.verifies(saved) || saved.payload.type !== 'recovery-result' ||
      saved.payload.passport !== recordDigest(signedPassport(station))) {
    throw new StationError('RECOVERY', 'the saved operation result has an invalid signature or Passport');
  }
  const { authorization, snapshot } = saved.payload;
  const result = await lighthouseRequest(station, passport.recovery, passport.agentId, 'reconcile', { authorization, snapshot });
  if (!['committed', 'reported'].includes(result.status) || result.agentId !== passport.agentId ||
      result.operation !== authorization.payload.id || result.epoch !== authorization.payload.epoch) {
    throw new StationError('TRUST', 'the Lighthouse acknowledged a different result');
  }
  if (result.retired && !station.has('retired.json')) retire(station, passport);
  fs.unlinkSync(filename);
  return result;
}

export async function reconcileRecovery(station) {
  const passport = station.loadPassport();
  if (!passport.recovery) throw new StationError('CONFIG', 'this Agent has no Lighthouse recovery policy');
  const result = await sendSavedResult(station, passport);
  if (!station.has('retired.json')) {
    const view = await lighthouseRequest(station, passport.recovery, passport.agentId, 'observe', authorityView);
    if (recordDigest(view.passport) !== recordDigest(signedPassport(station))) {
      throw new StationError('TRUST', 'the Lighthouse returned a different Passport');
    }
    if (view.holder !== station.publicKeyB64 && view.holder === verifyRecoveryPlan(passport).receiver) {
      retire(station, passport);
    }
  }
  return { ...result, retired: station.has('retired.json') };
}

export async function readRecoveryFindings(station, { out } = {}) {
  const passport = station.loadPassport();
  if (!passport.recovery) throw new StationError('CONFIG', 'this Agent has no Lighthouse recovery policy');
  const result = await lighthouseRequest(station, passport.recovery, passport.agentId, 'findings');
  if (result.status === 'empty') return { agentId: passport.agentId, status: 'empty' };
  if (result.status !== 'reported' || recordDigest(result.passport) !== recordDigest(signedPassport(station))) {
    throw new StationError('TRUST', 'the findings belong to a different Passport');
  }
  const { checkpoint, checkpointProof } = readBackup(station, result);
  const file = out === undefined ? undefined : requireOutput(station, out);
  if (file) {
    const { workPlan, integrity, ...publicCheckpoint } = checkpointProof;
    exportRecord(file, station.sign({
      type: 'late-findings', passport: result.passport, authorization: result.authorization,
      ...(workPlan ? { checkpoint: publicCheckpoint, checkpointDigest: recordDigest(checkpointProof) }
        : { checkpoint: checkpointProof }),
    }));
  }
  return {
    agentId: passport.agentId, missionId: checkpoint.missionId, status: 'reported',
    epoch: result.authorization.payload.epoch, completedSteps: checkpoint.nextStep,
    ...(file ? { findingsFile: file } : {}),
  };
}

function previousSnapshot(station, passport, checkpoint) {
  if (!station.has(CHECKPOINT_BINDING)) return null;
  try {
    const binding = station.readEnvelope(CHECKPOINT_BINDING, 'RECOVERY', 'checkpoint binding');
    if (station.verifies(binding) && binding.payload.passport === passport &&
        binding.payload.checkpoint === recordDigest(checkpoint)) return binding.payload.snapshot;
  } catch { /* refresh the checkpoint from Lighthouse */ }
  return null;
}

function rememberSnapshot(station, view, checkpoint, passport) {
  const snapshot = view.snapshotDigest ?? recordDigest(view.snapshot);
  writeAtomic(station.file(CHECKPOINT_BINDING), JSON.stringify(station.sign({
    passport, snapshot, checkpoint: recordDigest(checkpoint),
  })), 0o600);
}

export async function connectRecovery(station, passport, initial) {
  await sendSavedResult(station, passport);
  const call = contact(station, passport);
  const passportDigest = recordDigest(signedPassport(station));
  const known = previousSnapshot(station, passportDigest, initial);
  const status = { ...authorityView, checkpointIfChanged: known };
  let view;
  try {
    view = await call('observe', status);
  } catch (error) {
    if (error.code !== 'RECOVERY' || station.has('recovery-enrolled.json') ||
        station.publicKeyB64 !== passport.issuerPublicKey || initial.nextStep !== 0 || initial.history?.length) throw error;
    view = await call('enroll', {
      ...status, passport: signedPassport(station), snapshot: sealCheckpoint(station, passport, initial),
    });
  }
  if (view.holder !== station.publicKeyB64 || recordDigest(view.passport) !== passportDigest) {
    if (view.holder === verifyRecoveryPlan(passport).receiver) retire(station, passport);
    throw new StationError('FENCED', 'the Lighthouse has different execution authority');
  }
  if (view.released) {
    retire(station, passport);
    throw new StationError('FENCED', 'this Station already released execution authority');
  }
  const visit = station.visit();
  if (visit && !visit.recovered && (view.trip?.status !== 'admitted' || view.trip.transferId !== visit.transferId)) {
    throw new StationError('FENCED', 'the Lighthouse has no matching active visit');
  }
  if (!view.snapshot && (!known || known !== view.snapshotDigest)) {
    throw new StationError('RECOVERY', 'the Lighthouse did not supply the changed checkpoint');
  }
  const local = view.snapshot ? station.writeCheckpoint(readBackup(station, view).checkpoint) : initial;
  if (!station.has('recovery-enrolled.json')) {
    writeAtomic(station.file('recovery-enrolled.json'), JSON.stringify({ agentId: passport.agentId }), 0o600);
  }
  if (view.snapshot) rememberSnapshot(station, view, local, passportDigest);

  const action = (op, data) => call(op, { ...authorityView, epoch: view.epoch, revision: view.revision, ...data });
  return {
    checkpoint: local,
    ticket: view.ticket,
    version: { epoch: view.epoch, revision: view.revision, depth: visitDepth(view.trip) },
    async work(cp, label, kind, perform, { checkpoint: checkpointWork = true } = {}) {
      const id = recordDigest([cp.missionId, cp.nextStep, label]);
      view = await action('begin', { id, kind });
      if (checkpointWork && !view.authorization) {
        throw new StationError('RECOVERY', 'upgrade the Lighthouse to support durable operation results');
      }
      let result;
      try {
        station.recoveryWork = { id, kind, authorization: view.authorization };
        result = await perform();
      } catch (error) {
        if (kind === 'compute') await action('finish', { id }).catch(() => {});
        throw error;
      } finally {
        station.recoveryWork = undefined;
      }
      if (!checkpointWork) {
        view = await action('finish', { id });
        return result;
      }
      const visitorBox = view.trip?.status === 'admitted' ? view.trip.receiverBox : undefined;
      let snapshot;
      try {
        snapshot = sealCheckpoint(station, passport, result, visitorBox);
      } catch (error) {
        writeAtomic(station.file(PENDING_RESULT), JSON.stringify(station.signCheckpoint(result)), 0o600);
        throw error;
      }
      writeAtomic(station.file(PENDING_RESULT), JSON.stringify(station.sign({
        type: 'recovery-result', passport: recordDigest(signedPassport(station)), authorization: view.authorization, snapshot,
      })), 0o600);
      view = await action('commit', { id, snapshot });
      const saved = station.writeCheckpoint(result);
      rememberSnapshot(station, view, saved, passportDigest);
      fs.unlinkSync(station.file(PENDING_RESULT));
      return saved;
    },
  };
}

export async function reconcileEffectCheckpoint(station, passport, checkpoint, authorization) {
  const proof = authorization?.payload;
  if (proof?.kind !== 'effect' || proof.writer !== station.publicKeyB64 ||
      proof.passport !== recordDigest(signedPassport(station))) {
    throw new StationError('RECOVERY', 'Supply the original Lighthouse authorization for the committed write.');
  }
  const snapshot = sealCheckpoint(station, passport, checkpoint, proof.visitorBox);
  writeAtomic(station.file(PENDING_RESULT), JSON.stringify(station.sign({
    type: 'recovery-result', passport: proof.passport, authorization, snapshot,
  })), 0o600);
  const result = await sendSavedResult(station, passport);
  if (result.status !== 'committed' || result.retired) throw new StationError('FENCED', 'The recovered write is not current.');
  const saved = station.writeCheckpoint(checkpoint);
  rememberSnapshot(station, { snapshot }, saved, proof.passport);
  return saved;
}

export async function pulseRecovery(station) {
  station.assertNotDeparted();
  const passport = station.loadPassport();
  if (!passport.recovery) throw new StationError('CONFIG', 'this Agent has no Lighthouse recovery policy');
  station.executionGrant(passport);
  const call = contact(station, passport);
  const view = await call('observe', authorityView);
  await call('pulse', { ...authorityView, epoch: view.epoch, revision: view.revision });
  return { agentId: passport.agentId, epoch: view.epoch, revision: view.revision, leaseMs: passport.recovery.leaseMs };
}

export async function releaseRecovery(station) {
  station.assertNotDeparted();
  const passport = station.loadPassport();
  if (!passport.recovery) throw new StationError('CONFIG', 'this Agent has no Lighthouse recovery policy');
  const call = contact(station, passport);
  const view = await call('observe', authorityView);
  await call('release', { ...authorityView, epoch: view.epoch, revision: view.revision });
  retire(station, passport);
  return station.inspect();
}

export async function recover(station, { endpoint, pin, alternates, authority, agentId }) {
  if (!station.has('standby.json') || station.has('passport.json') || station.has('departure.json')) {
    throw new StationError('RECOVERY', 'use the owner-approved standby Station');
  }
  const call = (op, data) => lighthouseRequest(station, { endpoint, pin, alternates, authority }, agentId, op, data);
  let view = await call('observe');
  const backup = readBackup(station, view);
  if (backup.passport.recovery.pin !== pin || backup.passport.agentId !== agentId) {
    throw new StationError('TRUST', 'the standby is contacting a different recovery authority');
  }
  const folder = checkStandby(station, backup.passport);
  if (view.holder !== station.publicKeyB64) {
    view = await call('claim', { epoch: view.epoch, revision: view.revision });
  }
  if (view.holder !== station.publicKeyB64) throw new StationError('FENCED', 'the standby has not acquired authority');
  if (station.visit()?.recovered) return station.inspect();
  writeAtomic(station.file('visiting-controller.mjs'), backup.controller, 0o600);
  if (backup.suitcase) writeAtomic(station.file('suitcase.json'), JSON.stringify(backup.suitcase), 0o600);
  station.writeCheckpoint(backup.checkpoint);
  const policy = jobPolicy(backup.passport.job);
  station.ensureGrant('residence-grant.json', 'residence', backup.passport, 'RESIDENCE', {});
  station.ensureGrant('governor-grant.json', 'governor', backup.passport, 'GOVERNOR', {
    folder, ops: policy.ops,
    ...(backup.passport.suitcase ? { suitcase: backup.passport.suitcase } : {}),
  });
  const arrival = station.sign({
    type: 'arrival',
    stationId: station.stationId,
    passport: view.passport,
    homePublicKey: backup.passport.issuerPublicKey,
    folder,
    ops: policy.ops,
    recovered: true,
    epoch: view.epoch,
    ...(backup.passport.job === 'capability-mission' ? { hops: view.custodyHops } : {}),
    expiresAt: new Date(8640000000000000).toISOString(),
  });
  writeAtomic(station.file('arrival.json'), JSON.stringify(arrival), 0o600);
  return station.inspect();
}
