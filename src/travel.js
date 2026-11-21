import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { keyFingerprint, openCapsule, sealCapsule, verifySignedRecord } from './bridge-crypto.js';
import { FIXTURE_PROFILE } from './model.js';
import {
  canonical,
  controllerBytesDigest,
  controllerDigest,
  DEFAULT_CONTROLLER,
  publicKeyFromWire,
  realResolve,
  StationError,
  writeAtomic,
} from './station.js';

const MAX_RECORD_BYTES = 2 * 1024 * 1024;
const MAX_CONTROLLER_BYTES = 64 * 1024;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const FILE_OPS = ['list', 'read', 'append'];

function readRecord(filename) {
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

function recordDigest(record) {
  return crypto.createHash('sha256').update(canonical(record)).digest('hex');
}

function requirePin(key, pin) {
  const actual = keyFingerprint(key);
  if (typeof pin !== 'string' || pin.toLowerCase() !== actual) {
    throw new StationError('TRUST', 'verify the Station fingerprint with its owner and pass it with --pin');
  }
  return actual;
}

function requireOutput(station, filename) {
  if (!filename) throw new StationError('CONFIG', 'specify an output file with --out');
  const outPath = realResolve(filename);
  const relative = path.relative(realResolve(station.dir), outPath);
  if (relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
    throw new StationError('CONFIG', 'export files must be outside the Station state directory');
  }
  return outPath;
}

function exportRecord(filename, record) {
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

function requirePassport(record, key) {
  const passport = verifySignedRecord(record, key);
  if (passport.type !== 'passport' || typeof passport.agentId !== 'string' || !UUID.test(passport.agentId) ||
      typeof passport.controllerDigest !== 'string' || !/^[a-f0-9]{64}$/.test(passport.controllerDigest)) {
    throw new StationError('IDENTITY', 'invalid passport payload');
  }
  return passport;
}

function requireVisa(record, receiverKey) {
  const visa = verifySignedRecord(record, receiverKey);
  const expires = Date.parse(visa.expiresAt);
  if (visa.type !== 'visa' || visa.version !== 1 || typeof visa.offerId !== 'string' || !UUID.test(visa.offerId) ||
      !Number.isFinite(expires) || expires <= Date.now() || canonical(visa.ops) !== canonical(FILE_OPS)) {
    throw new StationError('VISA', 'visa is invalid or expired');
  }
  return visa;
}

export function exportPassport(station, { out }) {
  const filename = requireOutput(station, out);
  const passport = station.loadPassport();
  const record = station.readEnvelope('passport.json', 'IDENTITY', 'home passport');
  exportRecord(filename, record);
  return { agentId: passport.agentId, stationFingerprint: keyFingerprint(station.publicKey), passportFile: filename };
}

export function issueVisa(station, { passportFile, pin, out, minutes = 30 }) {
  const filename = requireOutput(station, out);
  const record = readRecord(passportFile);
  const homeKey = publicKeyFromWire(record?.payload?.issuerPublicKey, 'ed25519');
  const homeFingerprint = requirePin(homeKey, pin);
  const passport = requirePassport(record, homeKey);
  station.assertModel(passport);
  if (homeFingerprint === keyFingerprint(station.publicKey) || station.has('passport.json') ||
      station.has('arrival.json') || station.has('departure.json') || station.has('checkpoint.json')) {
    throw new StationError('VISA', 'use a separate Station for the visit');
  }
  if (passport.controllerDigest !== controllerDigest(DEFAULT_CONTROLLER)) {
    throw new StationError('IDENTITY', 'controller is outside the approved release');
  }
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
    throw new StationError('CONFIG', 'visa duration must be between 1 and 60 minutes');
  }
  const folder = station.folderReal();
  if (!fs.statSync(folder).isDirectory()) throw new StationError('VISA', 'approve an existing folder');

  let visa;
  if (station.has('offer.json')) {
    const offer = verifySignedRecord(station.readEnvelope('offer.json', 'VISA', 'offer'), station.publicKey);
    requireVisa(offer.visa, station.publicKey);
    if (offer.type !== 'offer' || offer.folder !== folder || recordDigest(offer.passport) !== recordDigest(record)) {
      throw new StationError('VISA', 'the Station already reserved a different visit');
    }
    visa = offer.visa;
  } else {
    const pair = crypto.generateKeyPairSync('x25519');
    visa = station.sign({
      type: 'visa',
      version: 1,
      offerId: crypto.randomUUID(),
      agentId: passport.agentId,
      homePublicKey: passport.issuerPublicKey,
      controllerDigest: passport.controllerDigest,
      modelProfile: passport.modelProfile ?? FIXTURE_PROFILE,
      receiverPublicKey: station.publicKeyB64,
      receiverEncryptionKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      expiresAt: new Date(Date.now() + minutes * 60000).toISOString(),
      ops: FILE_OPS,
    });
    writeAtomic(station.file('visit-key.pem'), pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), 0o600);
    writeAtomic(station.file('offer.json'), JSON.stringify(station.sign({ type: 'offer', folder, passport: record, visa })), 0o600);
  }
  exportRecord(filename, visa);
  return {
    stationFingerprint: keyFingerprint(station.publicKey),
    expiresAt: visa.payload.expiresAt,
    visaFile: filename,
  };
}

export function depart(station, { visaFile, pin, out }) {
  const filename = requireOutput(station, out);
  const record = readRecord(visaFile);
  const receiverKey = publicKeyFromWire(record?.payload?.receiverPublicKey, 'ed25519');
  const receiverFingerprint = requirePin(receiverKey, pin);
  const visa = requireVisa(record, receiverKey);
  const passport = station.loadPassport();
  if (station.visit() || receiverFingerprint === keyFingerprint(station.publicKey) || visa.agentId !== passport.agentId ||
      visa.homePublicKey !== passport.issuerPublicKey || visa.controllerDigest !== passport.controllerDigest ||
      visa.modelProfile !== (passport.modelProfile ?? FIXTURE_PROFILE)) {
    throw new StationError('VISA', 'this visa does not authorize this agent and destination');
  }
  const visaId = recordDigest(record);
  let sealed;
  if (station.has('departure.json')) {
    const saved = verifySignedRecord(station.readEnvelope('departure.json', 'DEPARTED', 'departure'), station.publicKey);
    if (saved.type !== 'departure' || saved.visaId !== visaId || !saved.sealed) {
      throw new StationError('DEPARTED', 'this Station already issued another handoff');
    }
    sealed = saved.sealed;
  } else {
    station.executionGrant(passport);
    const checkpoint = station.requireCheckpoint(passport);
    if (checkpoint.complete) throw new StationError('TRANSFER', 'the demonstration moves an unfinished mission');
    const controller = fs.readFileSync(station.controllerFile());
    if (controller.length > MAX_CONTROLLER_BYTES || controllerBytesDigest(controller) !== passport.controllerDigest) {
      throw new StationError('IDENTITY', 'controller package does not match the passport');
    }
    sealed = sealCapsule({
      type: 'travel',
      visaId,
      passport: station.readEnvelope('passport.json', 'IDENTITY', 'home passport'),
      checkpoint,
      controller: controller.toString('base64'),
    }, publicKeyFromWire(visa.receiverEncryptionKey, 'x25519'), station.privateKey);
    // The signed capsule can only leave after the source has durably stopped.
    writeAtomic(station.file('departure.json'), JSON.stringify(station.sign({ type: 'departure', visaId, sealed })), 0o600);
  }
  exportRecord(filename, sealed);
  return { agentId: passport.agentId, status: 'departed', receiverFingerprint, capsuleFile: filename };
}

function verifyCheckpoint(checkpoint, passport, homeKey) {
  if (!checkpoint || typeof checkpoint !== 'object') {
    throw new StationError('CHECKPOINT', 'invalid transferred checkpoint');
  }
  const { integrity, ...body } = checkpoint;
  verifySignedRecord({ payload: body, signature: integrity }, homeKey);
  if (body.version !== 1 || body.agentId !== passport.agentId || body.controllerDigest !== passport.controllerDigest ||
      typeof body.missionId !== 'string' || !UUID.test(body.missionId) || body.complete !== false ||
      !Array.isArray(body.notes) || body.notes.length < 1 || body.notes.length > 20 ||
      !Number.isInteger(body.nextStep) || body.nextStep < 0 || body.nextStep >= body.notes.length ||
      !Array.isArray(body.steps) || body.steps.length !== body.nextStep) {
    throw new StationError('CHECKPOINT', 'checkpoint identity or progress is inconsistent');
  }
  for (const name of body.notes) {
    if (typeof name !== 'string' || !/^[^:/\\\0]{1,251}\.txt$/.test(name)) {
      throw new StationError('CHECKPOINT', 'checkpoint contains an invalid fixture name');
    }
  }
  for (const [index, step] of body.steps.entries()) {
    if (!step || step.index !== index || step.note !== body.notes[index] ||
        typeof step.section !== 'string' || step.section.length > 4096) {
      throw new StationError('CHECKPOINT', 'checkpoint contains an invalid completed step');
    }
  }
  return body;
}

export function arrive(station, { capsuleFile }) {
  station.assertNotDeparted();
  if (station.has('passport.json')) throw new StationError('VISA', 'a resident already occupies this Station');
  const offer = verifySignedRecord(station.readEnvelope('offer.json', 'VISA', 'offer'), station.publicKey);
  const visa = requireVisa(offer.visa, station.publicKey);
  if (offer.type !== 'offer' || station.folderReal() !== offer.folder || visa.receiverPublicKey !== station.publicKeyB64) {
    throw new StationError('VISA', 'the offer does not match this Station and folder');
  }
  const homeKey = publicKeyFromWire(visa.homePublicKey, 'ed25519');
  const receiverKey = crypto.createPrivateKey(fs.readFileSync(station.file('visit-key.pem')));
  const sealed = readRecord(capsuleFile);
  const transfer = openCapsule(sealed, receiverKey, homeKey);
  const passport = requirePassport(transfer?.passport, homeKey);
  station.assertModel(passport);
  if (transfer.type !== 'travel' || transfer.visaId !== recordDigest(offer.visa) ||
      recordDigest(transfer.passport) !== recordDigest(offer.passport) ||
      passport.agentId !== visa.agentId || passport.issuerPublicKey !== visa.homePublicKey ||
      passport.controllerDigest !== visa.controllerDigest || typeof transfer.controller !== 'string') {
    throw new StationError('VISA', 'capsule does not match the approved visit');
  }
  const bytes = Buffer.from(transfer.controller, 'base64');
  if (bytes.length > MAX_CONTROLLER_BYTES || bytes.toString('base64') !== transfer.controller ||
      controllerBytesDigest(bytes) !== passport.controllerDigest ||
      passport.controllerDigest !== controllerDigest(DEFAULT_CONTROLLER)) {
    throw new StationError('IDENTITY', 'capsule controller is outside the approved release');
  }
  const checkpoint = verifyCheckpoint(transfer.checkpoint, passport, homeKey);
  const transferId = recordDigest(sealed);
  const current = station.visit();
  if (current) {
    if (current.transferId !== transferId) throw new StationError('VISA', 'a different visit is already active');
    return station.inspect();
  }

  writeAtomic(station.file('visiting-controller.mjs'), bytes, 0o600);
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
    transferId,
  })), 0o600);
  return station.inspect();
}
