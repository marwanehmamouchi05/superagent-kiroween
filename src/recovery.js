import fs from 'node:fs';
import { openCapsule, sealCapsule, verifySignedRecord } from './bridge-crypto.js';
import { screenController, MAX_CONTROLLER_BYTES } from './airport.js';
import { jobPolicy } from './job-policy.js';
import { recordDigest } from './custody.js';
import { lighthouseRequest } from './lighthouse-wire.js';
import { checkStandby, readRecoveryKey, recoveryWire, verifyRecoveryPlan } from './recovery-policy.js';
import { screenSuitcase } from './suitcase.js';
import { publicKeyFromWire, StationError, writeAtomic } from './station.js';
import { verifyCheckpoint } from './travel.js';

function signedPassport(station) {
  return station.visit()?.passport ?? station.readEnvelope('passport.json', 'IDENTITY', 'Passport');
}

function sealCheckpoint(station, passport, cp) {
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
    ...(writer === passport.issuerPublicKey ? { primary: seal(passport.recovery.primaryBox) } : {}),
    standby: seal(standby.box),
  };
}

function readBackup(station, state) {
  const source = publicKeyFromWire(state.passport.payload.issuerPublicKey, 'ed25519');
  const passport = verifySignedRecord(state.passport, source);
  const standby = verifyRecoveryPlan(passport);
  if (!standby) throw new StationError('RECOVERY', 'the backup has no recovery policy');
  const primary = station.publicKeyB64 === passport.issuerPublicKey;
  const key = readRecoveryKey(station);
  if (recoveryWire(key) !== (primary ? passport.recovery.primaryBox : standby.box) ||
      (!primary && station.publicKeyB64 !== standby.receiver)) {
    throw new StationError('RECOVERY', 'the backup is addressed to a different Station');
  }
  const writer = publicKeyFromWire(state.snapshot.writer, 'ed25519');
  const { type, controller, checkpoint, passport: digest, suitcase } = openCapsule(
    primary ? state.snapshot.primary : state.snapshot.standby, key, writer,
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
    controller: bytes,
    suitcase,
  };
}

function contact(station, passport) {
  return async (op, data) => {
    try {
      return await lighthouseRequest(station, passport.recovery, passport.agentId, op, data);
    } catch (error) {
      if (error.code === 'FENCED' && !station.has('retired.json')) {
        retire(station, passport);
      }
      throw error;
    }
  };
}

function retire(station, passport) {
  writeAtomic(station.file('retired.json'), JSON.stringify(station.sign({
    type: 'retired', agentId: passport.agentId, at: new Date().toISOString(),
  })), 0o600);
}

export async function connectRecovery(station, passport, initial) {
  const call = contact(station, passport);
  let view;
  try {
    view = await call('observe');
  } catch (error) {
    if (error.code !== 'RECOVERY' || station.has('recovery-enrolled.json') ||
        station.publicKeyB64 !== passport.issuerPublicKey || initial.nextStep !== 0 || initial.history?.length) throw error;
    view = await call('enroll', {
      passport: signedPassport(station), snapshot: sealCheckpoint(station, passport, initial),
    });
  }
  if (view.holder !== station.publicKeyB64 || recordDigest(view.passport) !== recordDigest(signedPassport(station))) {
    throw new StationError('FENCED', 'the Lighthouse has different execution authority');
  }
  if (view.released) {
    retire(station, passport);
    throw new StationError('FENCED', 'this Station already released execution authority');
  }
  const checkpoint = readBackup(station, view).checkpoint;
  if (!station.has('recovery-enrolled.json')) {
    writeAtomic(station.file('recovery-enrolled.json'), JSON.stringify({ agentId: passport.agentId }), 0o600);
  }
  const local = station.writeCheckpoint(checkpoint);

  const action = (op, data) => call(op, { epoch: view.epoch, revision: view.revision, ...data });
  return {
    checkpoint: local,
    async work(cp, label, kind, perform, { checkpoint: checkpointWork = true } = {}) {
      const id = recordDigest([cp.missionId, cp.nextStep, label]);
      view = await action('begin', { id, kind });
      let result;
      try {
        station.recoveryWork = { id, kind };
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
      try {
        view = await action('commit', { id, snapshot: sealCheckpoint(station, passport, result) });
      } catch (error) {
        writeAtomic(station.file('unsent-checkpoint.json'), JSON.stringify(station.signCheckpoint(result)), 0o600);
        throw error;
      }
      return station.writeCheckpoint(result);
    },
  };
}

export async function pulseRecovery(station) {
  station.assertNotDeparted();
  const passport = station.loadPassport();
  if (!passport.recovery) throw new StationError('CONFIG', 'this Agent has no Lighthouse recovery policy');
  station.executionGrant(passport);
  const call = contact(station, passport);
  const view = await call('observe');
  await call('pulse', { epoch: view.epoch, revision: view.revision });
  return { agentId: passport.agentId, epoch: view.epoch, revision: view.revision, leaseMs: passport.recovery.leaseMs };
}

export async function releaseRecovery(station) {
  const passport = station.loadPassport();
  if (!passport.recovery) throw new StationError('CONFIG', 'this Agent has no Lighthouse recovery policy');
  const call = contact(station, passport);
  const view = await call('observe');
  await call('release', { epoch: view.epoch, revision: view.revision });
  retire(station, passport);
  return station.inspect();
}

export async function recover(station, { endpoint, pin, agentId }) {
  if (!station.has('standby.json') || station.has('passport.json') || station.has('departure.json')) {
    throw new StationError('RECOVERY', 'use the owner-approved standby Station');
  }
  const call = (op, data) => lighthouseRequest(station, { endpoint, pin }, agentId, op, data);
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
    expiresAt: new Date(8640000000000000).toISOString(),
  });
  writeAtomic(station.file('arrival.json'), JSON.stringify(arrival), 0o600);
  return station.inspect();
}
