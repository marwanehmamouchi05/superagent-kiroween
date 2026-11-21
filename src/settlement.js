import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { keyFingerprint, verifySignedRecord } from './bridge-crypto.js';
import { recordDigest } from './custody.js';
import { inspectModelHost, installModel } from './model-package.js';
import { jobPolicy } from './job-policy.js';
import { confirmProgramBinding } from './program-access.js';
import { publicKeyFromWire, StationError, writeAtomic } from './station.js';
import { exportRecord, readRecord, requireOutput } from './travel.js';

const DIGEST = /^[0-9a-f]{64}$/;

function deny(message) {
  throw new StationError('SETTLEMENT', message);
}

function localWeights(station) {
  if (!station.model.weights) deny('configure the approved local model first');
  return station.model.weights;
}

function modelDirectory(station, name) {
  const directory = station.file(name);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(directory).isDirectory()) deny('model directory must be a regular directory');
  return directory;
}

function visitForSettlement(station) {
  const passport = station.loadPassport();
  const visit = station.visit();
  if (!visit?.settlement || station.settlement()) deny('this visit has no pending settlement approval');
  station.executionGrant(passport);
  return { passport, visit, checkpoint: station.requireCheckpoint(passport) };
}

function validateOffer(record, key, { passport, checkpoint, weights, receiver }) {
  const offer = verifySignedRecord(record, key);
  if (offer.type !== 'model-offer' || offer.agentId !== passport.agentId ||
      offer.missionId !== checkpoint.missionId || offer.receiver !== receiver ||
      offer.modelProfile !== passport.modelProfile || offer.weights !== weights ||
      !Number.isSafeInteger(offer.bytes) || offer.bytes < 4 || offer.bytes > Number.MAX_SAFE_INTEGER / 2 ||
      !Number.isSafeInteger(offer.memoryMiB) || offer.memoryMiB < 1 ||
      !Number.isFinite(Date.parse(offer.expiresAt)) || Date.parse(offer.expiresAt) <= Date.now()) {
    deny('model offer does not match the mission, destination and approved weights');
  }
  return offer;
}

export function offerModel(station, { asset, pin, out, memoryMiB }) {
  station.assertNotDeparted();
  const passport = station.loadPassport();
  const checkpoint = station.requireCheckpoint(passport);
  if (station.visit() || passport.issuerPublicKey !== station.publicKeyB64) {
    deny('the home owner must approve the model transfer');
  }
  if (!DIGEST.test(pin ?? '') || !Number.isSafeInteger(memoryMiB) || memoryMiB < 1 || !asset) {
    deny('specify the verified destination fingerprint, local model asset and RAM requirement');
  }
  const file = fs.lstatSync(asset);
  if (!file.isFile() || file.size < 4) deny('model asset must be a regular local file');
  const record = station.sign({
    type: 'model-offer', agentId: passport.agentId, missionId: checkpoint.missionId,
    receiver: pin, modelProfile: passport.modelProfile, weights: localWeights(station),
    bytes: file.size, memoryMiB, expiresAt: new Date(Date.now() + 60 * 60000).toISOString(),
  });
  const filename = requireOutput(station, out);
  exportRecord(filename, record);
  return { agentId: passport.agentId, modelOffer: filename, bytes: file.size };
}

export function requestModel(station, { offerFile, out }) {
  const { passport, visit, checkpoint } = visitForSettlement(station);
  const record = readRecord(offerFile);
  const weights = localWeights(station);
  const offer = validateOffer(record, publicKeyFromWire(visit.homePublicKey, 'ed25519'), {
    passport, checkpoint, weights, receiver: keyFingerprint(station.publicKey),
  });
  const directory = modelDirectory(station, 'models');
  // Reserve room for both the incoming file and the atomic installation.
  const capacity = inspectModelHost({ directory, bytes: offer.bytes * 2, memoryMiB: offer.memoryMiB });
  if (!capacity.compatible) return { status: 'incompatible', ...capacity };
  const inbox = modelDirectory(station, 'model-inbox');
  const request = station.sign({
    type: 'model-request', offer: recordDigest(record), permit: visit.permit,
    agentId: passport.agentId, missionId: checkpoint.missionId, weights, bytes: offer.bytes,
    memoryMiB: offer.memoryMiB,
  });
  const filename = requireOutput(station, out);
  // The approved inbox and expected data are fixed by the signed request.
  writeAtomic(station.file('model-request.json'), JSON.stringify(request), 0o600);
  exportRecord(filename, request);
  return { status: 'requested', ...capacity, requestFile: filename, inboxFile: path.join(inbox, weights + '.gguf') };
}

export async function authorizeModelDispatch(station, { asset, offerFile, requestFile }) {
  const trip = station.departure()?.payload;
  if (!trip?.visitor || !trip.trip?.settlement || !asset || Date.parse(trip.expiresAt) <= Date.now()) {
    deny('an active settlement trip must request the approved model');
  }
  const passport = station.loadPassport();
  const receiverKey = publicKeyFromWire(trip.visitor, 'ed25519');
  const record = readRecord(offerFile);
  const offer = validateOffer(record, station.publicKey, {
    passport, checkpoint: trip.trip.checkpoint, weights: localWeights(station), receiver: keyFingerprint(receiverKey),
  });
  const request = verifySignedRecord(readRecord(requestFile), receiverKey);
  if (request.type !== 'model-request' || request.offer !== recordDigest(record) || request.permit !== trip.visaId ||
      request.agentId !== offer.agentId || request.missionId !== offer.missionId ||
      request.weights !== offer.weights || request.bytes !== offer.bytes || request.memoryMiB !== offer.memoryMiB) {
    deny('request does not authorize this model dispatch');
  }
  const file = fs.lstatSync(asset);
  if (!file.isFile() || file.size !== offer.bytes) deny('source asset changed after it was offered');
  const digest = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(asset)) digest.update(chunk);
  if (digest.digest('hex') !== offer.weights) deny('source file does not match the approved model');
  return { status: 'approved', asset: path.resolve(asset), digest: offer.weights, bytes: offer.bytes };
}

export async function importRequestedModel(station) {
  const { passport, visit, checkpoint } = visitForSettlement(station);
  const record = station.readEnvelope('model-request.json', 'SETTLEMENT', 'model request');
  const request = record.payload;
  if (!station.verifies(record) || request.type !== 'model-request' ||
      request.agentId !== passport.agentId || request.missionId !== checkpoint.missionId ||
      request.permit !== visit.permit || request.weights !== localWeights(station)) {
    deny('the active visit has no verified model request');
  }
  const directory = modelDirectory(station, 'models');
  if (!inspectModelHost({ directory, bytes: request.bytes, memoryMiB: request.memoryMiB }).compatible) {
    deny('the Station no longer has enough space or memory for the model');
  }
  const model = await installModel({
    source: path.join(modelDirectory(station, 'model-inbox'), request.weights + '.gguf'),
    directory,
    bytes: request.bytes,
    digest: request.weights,
  });
  station.executionGrant(passport);
  writeAtomic(station.file('model-import.json'), JSON.stringify(station.sign({
    type: 'model-import', request: recordDigest(record), model, agentId: passport.agentId,
  })), 0o600);
  return { status: 'verified', ...model };
}

export async function naturalize(station, { approved }) {
  if (!approved) deny('the destination owner must explicitly grant Residence and Citizenship');
  station.assertNotDeparted();
  if (station.settlement()) return station.inspect();
  const { passport, visit, checkpoint } = visitForSettlement(station);
  const record = station.readEnvelope('model-import.json', 'SETTLEMENT', 'model import');
  const request = station.readEnvelope('model-request.json', 'SETTLEMENT', 'model request');
  if (!station.verifies(record) || !station.verifies(request) || record.payload.type !== 'model-import' ||
      record.payload.agentId !== passport.agentId || record.payload.request !== recordDigest(request) ||
      record.payload.model?.digest !== localWeights(station)) {
    deny('settlement requires the verified model for this agent');
  }
  const installed = record.payload.model;
  await installModel({
    source: installed.file, directory: modelDirectory(station, 'models'),
    bytes: installed.bytes, digest: installed.digest,
  });
  await station.model.summarize('Synthetic local readiness check. A Station is ready.');
  station.executionGrant(passport);
  const folder = station.folderReal();
  if (folder !== visit.folder) deny('the residence folder differs from the approved visit');
  confirmProgramBinding(folder, jobPolicy(passport.job).program, visit.program);
  station.ensureGrant('residence-grant.json', 'residence', passport, 'RESIDENCE', {});
  station.ensureGrant('governor-grant.json', 'governor', passport, 'GOVERNOR', {
    folder, ops: visit.ops,
    ...(passport.suitcase ? { suitcase: passport.suitcase } : {}),
    ...(visit.program ? { program: visit.program } : {}),
  });
  writeAtomic(station.file('citizenship.json'), JSON.stringify(station.sign({
    type: 'citizenship', agentId: passport.agentId, missionId: checkpoint.missionId,
    stationId: station.stationId, issuer: station.publicKeyB64,
    originalIssuer: passport.issuerPublicKey, modelProfile: station.model.profile,
    weights: installed.digest, grantedAt: new Date().toISOString(),
  })), 0o600);
  return station.inspect();
}
