import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { keyFingerprint, openCapsule, sealCapsule, verifySignedRecord } from './bridge-crypto.js';
import { connectBridge } from './bridge-inbox-wire.js';
import { recordDigest } from './custody.js';
import { inspectModelHost, installModel } from './model-package.js';
import { summarizeWithRuntime } from './model-runtime.js';
import { jobPolicy } from './job-policy.js';
import { confirmProgramBinding } from './program-access.js';
import { publicKeyFromWire, StationError, writeAtomic } from './station.js';
import { exportRecord, readRecord, requireOutput } from './travel.js';

const DIGEST = /^[0-9a-f]{64}$/;
const CHUNK_BYTES = 512 * 1024;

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
    memoryMiB: offer.memoryMiB, expiresAt: offer.expiresAt,
    receiverBox: crypto.createPublicKey(visitKey(station)).export({ type: 'spki', format: 'der' }).toString('base64'),
  });
  const filename = requireOutput(station, out);
  // The approved inbox and expected data are fixed by the signed request.
  writeAtomic(station.file('model-request.json'), JSON.stringify(request), 0o600);
  exportRecord(filename, request);
  return { status: 'requested', ...capacity, requestFile: filename, inboxFile: path.join(inbox, weights + '.gguf') };
}

function visitKey(station) {
  return crypto.createPrivateKey(fs.readFileSync(station.file('visit-key.pem')));
}

function modelDispatch(station, { asset, offerFile, requestFile }) {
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
  const requestRecord = readRecord(requestFile);
  const request = verifySignedRecord(requestRecord, receiverKey);
  if (request.type !== 'model-request' || request.offer !== recordDigest(record) || request.permit !== trip.visaId ||
      request.agentId !== offer.agentId || request.missionId !== offer.missionId ||
      request.weights !== offer.weights || request.bytes !== offer.bytes || request.memoryMiB !== offer.memoryMiB) {
    deny('request does not authorize this model dispatch');
  }
  return { offer, request, requestId: recordDigest(requestRecord), receiverKey, trip, asset: path.resolve(asset) };
}

async function withModelSource({ asset, offer }, use) {
  const initial = await fsp.lstat(asset, { bigint: true });
  if (!initial.isFile() || initial.size !== BigInt(offer.bytes)) deny('source asset changed after it was offered');
  const source = await fsp.open(asset, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const verifySource = async () => {
      const current = await source.stat({ bigint: true });
      if (!current.isFile() || current.ino !== initial.ino || current.dev !== initial.dev ||
          current.size !== initial.size || current.mtimeNs !== initial.mtimeNs || current.ctimeNs !== initial.ctimeNs) {
        deny('source asset changed during model transfer');
      }
    };
    await verifySource();
    const digest = crypto.createHash('sha256');
    for await (const chunk of source.createReadStream({ start: 0, autoClose: false })) digest.update(chunk);
    await verifySource();
    if (digest.digest('hex') !== offer.weights) deny('source file does not match the approved model');
    return await use(source, verifySource);
  } finally {
    await source.close();
  }
}

export async function authorizeModelDispatch(station, options) {
  const transfer = modelDispatch(station, options);
  const { asset, offer } = transfer;
  return withModelSource(transfer, () => ({ status: 'approved', asset, digest: offer.weights, bytes: offer.bytes }));
}

export async function sendModel(station, { endpoint, ...options }) {
  const transfer = modelDispatch(station, options);
  const { offer, request, requestId, receiverKey, trip } = transfer;
  if (!request.receiverBox || request.expiresAt !== offer.expiresAt ||
      (trip.modelReceiverBox && request.receiverBox !== trip.modelReceiverBox)) {
    deny('the receiving Station must issue a matching Bridge model request');
  }
  const receiverBox = publicKeyFromWire(request.receiverBox, 'x25519');
  const send = await connectBridge(endpoint, receiverKey);
  return withModelSource(transfer, async (source, verifySource) => {
    async function deliver(data) {
      const capsule = sealCapsule({ type: 'model-data', requestId, ...data }, receiverBox, station.privateKey);
      const receipt = await send({ direction: 'model', capsule });
      if (receipt.agentId !== offer.agentId || receipt.offset > offer.bytes) deny('the model receipt does not match this request');
      return receipt.offset;
    }
    const resumedAt = await deliver({ action: 'probe' });
    let offset = resumedAt;
    const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
    while (offset < offer.bytes) {
      await verifySource();
      const { bytesRead } = await source.read(buffer, 0, Math.min(buffer.length, offer.bytes - offset), offset);
      if (!bytesRead) deny('the source file ended during transfer');
      await verifySource();
      const next = await deliver({ action: 'chunk', offset, data: buffer.subarray(0, bytesRead).toString('base64') });
      if (next !== offset + bytesRead) deny('the receiving Bridge acknowledged a different range');
      offset = next;
    }
    return { status: 'received', agentId: offer.agentId, digest: offer.weights, bytes: offset, resumedAt };
  });
}

function activeModelRequest(station, { passport, visit, checkpoint }) {
  const record = station.readEnvelope('model-request.json', 'SETTLEMENT', 'model request');
  const request = record.payload;
  if (!station.verifies(record) || request.type !== 'model-request' ||
      request.agentId !== passport.agentId || request.missionId !== checkpoint.missionId ||
      request.permit !== visit.permit || request.weights !== localWeights(station) ||
      !Number.isSafeInteger(request.bytes) || request.bytes < 4 || request.bytes > Number.MAX_SAFE_INTEGER / 2 ||
      !Number.isSafeInteger(request.memoryMiB) || request.memoryMiB < 1) {
    deny('the active visit has no verified model request');
  }
  return record;
}

function partialFile(station, record) {
  return path.join(modelDirectory(station, 'model-inbox'), `${recordDigest(record)}.part`);
}

function installedRequest(station, record) {
  if (!station.has('model-import.json')) return undefined;
  const saved = station.readEnvelope('model-import.json', 'SETTLEMENT', 'model import');
  if (!station.verifies(saved) || saved.payload.type !== 'model-import') deny('the saved model import is invalid');
  if (saved.payload.request !== recordDigest(record)) return undefined;
  const { model } = saved.payload;
  if (model?.digest !== record.payload.weights || model.bytes !== record.payload.bytes || typeof model.file !== 'string') {
    deny('the installed model differs from the request');
  }
  const stat = fs.lstatSync(model.file, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size === model.bytes ? model : undefined;
}

function transferredBytes(file, maximum) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return 0;
  if (!stat.isFile() || stat.size > maximum) deny('the Bridge model file does not match the approved request');
  return stat.size;
}

export function receiveModelChunk(station, capsule) {
  const context = visitForSettlement(station);
  const record = activeModelRequest(station, context);
  const request = record.payload;
  if (!request.receiverBox || !Number.isFinite(Date.parse(request.expiresAt)) || Date.parse(request.expiresAt) <= Date.now()) {
    deny('the active model request does not allow Bridge uploads');
  }
  const source = publicKeyFromWire(context.visit.homePublicKey, 'ed25519');
  const data = openCapsule(capsule, visitKey(station), source);
  if (data.type !== 'model-data' || data.requestId !== recordDigest(record) || !['probe', 'chunk'].includes(data.action)) {
    deny('the model transfer is for a different signed request');
  }
  const installed = installedRequest(station, record);
  if (installed) return { agentId: request.agentId, arrivalStatus: 'verified', offset: request.bytes };
  const file = partialFile(station, record);
  let offset = transferredBytes(file, request.bytes);
  if (data.action === 'probe' && offset < request.bytes && !inspectModelHost({
    directory: modelDirectory(station, 'models'), bytes: request.bytes * 2 - offset, memoryMiB: request.memoryMiB,
  }).compatible) deny('the Station no longer has enough space or memory for the model');
  if (data.action === 'chunk') {
    if (data.offset !== offset || typeof data.data !== 'string' || data.data.length > Math.ceil(CHUNK_BYTES / 3) * 4) {
      deny('the chunk does not start at the requested file offset');
    }
    const bytes = Buffer.from(data.data, 'base64');
    if (!bytes.length || bytes.length > CHUNK_BYTES || offset + bytes.length > request.bytes ||
        bytes.toString('base64') !== data.data) deny('the model chunk exceeds the approved file range');
    const flags = fs.constants.O_CREAT | fs.constants.O_APPEND | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0);
    const fd = fs.openSync(file, flags, 0o600);
    try {
      const opened = fs.fstatSync(fd);
      if (!opened.isFile() || opened.size !== offset) deny('the partial model file changed');
      let written = 0;
      while (written < bytes.length) {
        const count = fs.writeSync(fd, bytes, written, bytes.length - written);
        if (!count) deny('the model chunk could not be saved');
        written += count;
      }
      fs.fsyncSync(fd);
      offset += written;
    } finally {
      fs.closeSync(fd);
    }
  }
  return { agentId: request.agentId, arrivalStatus: offset === request.bytes ? 'received' : 'partial', offset };
}

export async function importRequestedModel(station) {
  const context = visitForSettlement(station);
  const { passport } = context;
  const record = activeModelRequest(station, context);
  const request = record.payload;
  const directory = modelDirectory(station, 'models');
  const installed = installedRequest(station, record);
  if (!installed && !inspectModelHost({ directory, bytes: request.bytes, memoryMiB: request.memoryMiB }).compatible) {
    deny('the Station no longer has enough space or memory for the model');
  }
  const manual = path.join(modelDirectory(station, 'model-inbox'), request.weights + '.gguf');
  const partial = partialFile(station, record);
  const source = fs.existsSync(manual) ? manual : fs.existsSync(partial) ? partial : installed?.file;
  if (!source) deny('the Bridge has no model file for this request');
  const model = await installModel({
    source,
    directory,
    bytes: request.bytes,
    digest: request.weights,
  });
  station.executionGrant(passport);
  writeAtomic(station.file('model-import.json'), JSON.stringify(station.sign({
    type: 'model-import', request: recordDigest(record), model, agentId: passport.agentId,
  })), 0o600);
  if (fs.existsSync(partial)) fs.unlinkSync(partial);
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
  await summarizeWithRuntime(station, passport, 'Synthetic local readiness check. A Station is ready.');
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
