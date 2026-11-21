import fs from 'node:fs';
import path from 'node:path';
import { createBirthPermit, verifyBirthPermit } from './birth-permit.js';
import { recordDigest } from './custody.js';
import { openStation, StationError, writeAtomic } from './station.js';
import { exportRecord, readRecord, requireOutput } from './travel.js';

export function approveBirth(station, { approved, destination, job, out }) {
  if (!approved || station.visit()) {
    throw new StationError('BIRTH', 'the original owner must explicitly approve one child');
  }
  const passport = station.loadPassport();
  const checkpoint = station.requireCheckpoint(passport);
  const filename = requireOutput(station, out);
  const permit = createBirthPermit({
    passport, missionId: checkpoint.missionId, destination, job, privateKey: station.privateKey,
  });
  exportRecord(filename, permit);
  return { parentAgentId: passport.agentId, childAgentId: permit.payload.childAgentId, permit: filename };
}

export function registerBirth(station, { approved, permitFile }) {
  if (!approved || station.admissionStatus() !== 'open') {
    throw new StationError('BIRTH', 'the destination must explicitly allow one child and be open for admission');
  }
  const passport = station.loadPassport();
  station.executionGrant(passport);
  const checkpoint = station.requireCheckpoint(passport);
  const permitRecord = readRecord(permitFile);
  const permit = verifyBirthPermit(permitRecord, {
    passport, missionId: checkpoint.missionId, destinationKey: station.publicKey,
  });
  const children = station.file('children');
  fs.mkdirSync(children, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(children).isDirectory()) throw new StationError('BIRTH', 'invalid child registry directory');
  const stateDir = path.join(children, permit.childAgentId);
  if (fs.existsSync(stateDir) && !fs.lstatSync(stateDir).isDirectory()) {
    throw new StationError('BIRTH', 'invalid child state directory');
  }
  const child = openStation({ stateDir, folder: station.folder });
  const digest = recordDigest(permitRecord);
  const lineage = {
    parentAgentId: passport.agentId,
    parentMissionId: checkpoint.missionId,
    approvedBy: station.publicKeyB64,
    permit: digest,
  };
  if (child.has('passport.json')) {
    const existing = child.loadPassport();
    if (existing.agentId !== permit.childAgentId || existing.lineage?.permit !== digest) {
      throw new StationError('BIRTH', 'a different agent already occupies the child state directory');
    }
  } else {
    const birth = station.sign({
      type: 'birth', parentAgentId: passport.agentId, childAgentId: permit.childAgentId,
      childStation: child.publicKeyB64, permit: digest,
    });
    writeAtomic(child.file('birth.json'), JSON.stringify(birth), 0o600);
    child.createPassport(permit.job, { agentId: permit.childAgentId, lineage });
  }
  return { parentAgentId: passport.agentId, childAgentId: permit.childAgentId, stateDir, status: 'registered' };
}
