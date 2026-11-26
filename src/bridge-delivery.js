import { once } from 'node:events';
import fs from 'node:fs';
import { isIP } from 'node:net';
import { keyFingerprint, verifySignedRecord } from './bridge-crypto.js';
import { connectBridge, createBridgeInboxServer } from './bridge-inbox-wire.js';
import { alternateBridgeOrigins } from './bridge-routes.js';
import { recordDigest, verifyCustody } from './custody.js';
import { endpointUrl } from './recovery-policy.js';
import {
  authorizeTravel, cancelProtectedVisit, confirmVisitAdmission, synchronizeTravel, verifyInboundTravel,
} from './recovery-travel.js';
import { openStation, publicKeyFromWire, StationError, writeAtomic } from './station.js';
import { withStationLock } from './station-lock.js';
import { readVisitClosure, rememberVisitClosure } from './visit-closure.js';
import {
  arrive, departureDestination, localTravel, prepareDeparture, prepareReturn, readRecord, reenter, requirePin,
  resolveInboundVisit, returnReason,
} from './travel.js';

const RECEIPT_FILE = 'bridge-delivery.json';

function requireAgent(receipt, agentId) {
  if (receipt.agentId !== agentId) {
    throw new StationError('TRUST', 'Bridge receipt names a different Passport');
  }
}

function recordDelivery(station, receiverKey, agentId, direction, receipt) {
  requireAgent(receipt, agentId);
  const delivered = {
    agentId,
    status: 'delivered',
    direction,
    receiverFingerprint: keyFingerprint(receiverKey),
    transferId: receipt.transferId,
    arrivalStatus: receipt.arrivalStatus,
  };
  writeAtomic(station.file(RECEIPT_FILE), JSON.stringify(station.sign({
    type: 'bridge-delivery', ...delivered,
  }), null, 2), 0o600);
  return delivered;
}

async function deliver(station, send, receiverKey, agentId, direction, capsule) {
  const receipt = await send({ direction, capsule });
  return recordDelivery(station, receiverKey, agentId, direction, receipt);
}

function recordedDelivery(station, agentId, direction, transferId, receiverKey) {
  if (!station.has(RECEIPT_FILE)) return;
  const record = station.readEnvelope(RECEIPT_FILE, 'TRANSFER', 'Bridge delivery receipt');
  if (!station.verifies(record) || record.payload.type !== 'bridge-delivery') {
    throw new StationError('TRANSFER', 'invalid signed Bridge delivery receipt');
  }
  const { type, ...delivery } = record.payload;
  if (delivery.transferId === transferId && delivery.direction === direction && delivery.agentId === agentId &&
      delivery.status === 'delivered' && (!receiverKey || delivery.receiverFingerprint === keyFingerprint(receiverKey))) {
    return delivery;
  }
}

export function inspectBridge(station) {
  const view = station.inspect();
  const departure = station.departure()?.payload;
  if (departure?.sealed) {
    const transferId = recordDigest(departure.sealed);
    const direction = departure.returning ? 'return' : 'visit';
    const receipt = recordedDelivery(station, view.agentId, direction, transferId);
    return {
      ...view, transferId, direction,
      handoffStatus: receipt ? 'delivered' : 'awaiting-receipt',
      ...(departure.bridgeEndpoint ? { bridgeEndpoint: departure.bridgeEndpoint } : {}),
      ...(departure.bridgeAlternates ? { bridgeAlternates: departure.bridgeAlternates } : {}),
      ...(receipt ? { receiverFingerprint: receipt.receiverFingerprint, arrivalStatus: receipt.arrivalStatus } : {}),
    };
  }
  const authority = station.authority();
  return authority?.closedVisaId
    ? { ...view, handoffStatus: 'reclaimed', transferId: authority.closedTransferId, visaId: authority.closedVisaId }
    : view;
}

export async function departOverBridge(station, { endpoint, bridgeAlternates, visaFile, visaRecord, pin, settlement, onPrepared }) {
  const record = visaRecord ?? readRecord(visaFile);
  const { receiverKey } = departureDestination(record, pin);
  const bridgeEndpoint = endpointUrl(endpoint, 'Bridge');
  const backups = alternateBridgeOrigins(bridgeAlternates, bridgeEndpoint);
  const send = await connectBridge(bridgeEndpoint, receiverKey, backups);
  const recoveryView = await synchronizeTravel(station);
  const departure = prepareDeparture(station, { record, pin, settlement, bridgeEndpoint, bridgeAlternates: backups, recoveryView });
  await onPrepared?.(station.departure().payload);
  await authorizeTravel(station);
  return deliver(station, send, receiverKey, departure.agentId, 'visit', departure.sealed);
}

export async function returnOverBridge(station, { endpoint, bridgeAlternates, pin }) {
  const visit = station.visit();
  if (!visit?.returnKey || !visit.permit || station.settlement()) {
    throw new StationError('VISA', 'no return is approved for this visitor');
  }
  if (!station.departure() && !returnReason(station, visit)) {
    throw new StationError('VISA', 'return opens when the Visa expires or admission closes');
  }
  const receiverKey = publicKeyFromWire(visit.returnPublicKey ?? visit.homePublicKey, 'ed25519');
  if (pin !== undefined) requirePin(receiverKey, pin);
  const agentId = station.loadPassport().agentId;
  const bridgeEndpoint = endpointUrl(endpoint, 'Bridge');
  const backups = alternateBridgeOrigins(bridgeAlternates, bridgeEndpoint);
  const send = await connectBridge(bridgeEndpoint, receiverKey, backups);
  const recoveryView = await synchronizeTravel(station, { returning: true });
  const capsule = prepareReturn(station, { bridgeEndpoint, bridgeAlternates: backups, recoveryView });
  await authorizeTravel(station);
  return deliver(station, send, receiverKey, agentId, 'return', capsule);
}

function savedRecipient(station, departure, visaFile) {
  if (departure.returning) {
    const visit = station.visit();
    if (visit?.permit !== departure.visaId) {
      throw new StationError('VISA', 'the saved departure has no matching return permission');
    }
    return publicKeyFromWire(visit.returnPublicKey ?? visit.homePublicKey, 'ed25519');
  }
  const saved = departure.receiverPublicKey ?? departure.visitor;
  if (saved) return publicKeyFromWire(saved, 'ed25519');
  // Older file-based departures did not store the recipient's signing key.
  if (!visaFile) throw new StationError('CONFIG', 'provide the original Visa for this departure with --visa');
  const record = readRecord(visaFile);
  if (recordDigest(record) !== departure.visaId) {
    throw new StationError('VISA', 'provide the exact Visa used to prepare this capsule');
  }
  const key = publicKeyFromWire(record.payload.receiverPublicKey, 'ed25519');
  verifySignedRecord(record, key);
  return key;
}

export async function resendOverBridge(station, { endpoint, bridgeAlternates, pin, visaFile }) {
  const departure = station.departure()?.payload;
  if (!departure?.sealed) {
    throw new StationError('DEPARTED', 'the Station has no prepared capsule to deliver');
  }
  const receiverKey = savedRecipient(station, departure, visaFile);
  if (pin !== undefined) requirePin(receiverKey, pin);
  const agentId = station.loadPassport().agentId;
  const direction = departure.returning ? 'return' : 'visit';
  const recorded = recordedDelivery(station, agentId, direction, recordDigest(departure.sealed), receiverKey);
  if (recorded) return recorded;
  const backups = bridgeAlternates ?? (endpoint === undefined ? departure.bridgeAlternates : undefined);
  const send = await connectBridge(endpoint ?? departure.bridgeEndpoint, receiverKey, backups);
  await authorizeTravel(station);
  return deliver(station, send, receiverKey, agentId, direction, departure.sealed);
}

async function reclaimVisit(station, { departure, receiverKey, terms, closure, transferId }) {
  const { passport, hops } = localTravel(station);
  if (station.has('retired.json') || verifyCustody(passport, hops).holder !== station.publicKeyB64) {
    throw new StationError('CUSTODY', 'this Station cannot restore the original custody');
  }
  const checkpoint = station.requireCheckpoint(station.loadPassport());
  const proof = rememberVisitClosure(station, closure, receiverKey, terms);
  await cancelProtectedVisit(station, departure.payload, proof, transferId);
  // Keep the checkpoint in place. The closure is saved before consuming this exact departure.
  writeAtomic(station.file('authority.json'), JSON.stringify(station.sign({
    ...station.authority(),
    type: 'authority',
    consumesDeparture: recordDigest(departure),
    hops,
    closedVisaId: terms.visaId,
    closedTransferId: transferId,
    closureDigest: recordDigest(proof),
  })), 0o600);
  return {
    agentId: terms.agentId, missionId: checkpoint.missionId,
    visaId: terms.visaId, transferId, status: 'reclaimed',
  };
}

export async function resolveBridgeVisit(station, { endpoint, bridgeAlternates, pin, visaFile, closureFile }) {
  if ((endpoint !== undefined || bridgeAlternates !== undefined) && closureFile !== undefined) {
    throw new StationError('CONFIG', 'choose a Bridge origin or a signed closure file');
  }
  const departure = station.departure();
  if (!departure) {
    const authority = station.authority();
    if (authority?.closedVisaId) {
      const { agentId, missionId } = station.inspect();
      return {
        agentId, missionId, visaId: authority.closedVisaId,
        transferId: authority.closedTransferId, status: 'reclaimed',
      };
    }
  }
  const saved = departure?.payload;
  if (!saved?.sealed || saved.returning) {
    throw new StationError('TRANSFER', 'this Station has no outbound visit to resolve');
  }
  const receiverKey = savedRecipient(station, saved, visaFile);
  if (pin !== undefined) requirePin(receiverKey, pin);
  const agentId = station.loadPassport().agentId;
  const transferId = recordDigest(saved.sealed);
  const terms = {
    visaId: saved.visaId, agentId, senderPublicKey: station.publicKeyB64,
    receiverPublicKey: receiverKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
  const delivered = recordedDelivery(station, agentId, 'visit', transferId, receiverKey);
  if (delivered) return delivered;

  const closure = closureFile === undefined
    ? readVisitClosure(station, receiverKey, terms)
    : readRecord(closureFile);
  if (closure !== undefined) {
    return reclaimVisit(station, { departure, receiverKey, terms, closure, transferId });
  }
  const origin = endpoint ?? saved.bridgeEndpoint;
  if (origin === undefined) {
    throw new StationError('CONFIG', 'provide the receiving Bridge origin or a signed closure file');
  }
  const backups = bridgeAlternates ?? (endpoint === undefined ? saved.bridgeAlternates : undefined);
  const send = await connectBridge(origin, receiverKey, backups);
  const response = await send({ direction: 'resolve', capsule: saved.sealed });
  requireAgent(response, agentId);
  if (response.arrivalStatus === 'recorded') return recordDelivery(station, receiverKey, agentId, 'visit', response);
  if (response.arrivalStatus === 'pending') return { agentId, transferId, status: 'pending' };
  if (response.arrivalStatus !== 'closed' || !response.closure) {
    throw new StationError('TRANSFER', 'the Bridge did not return a valid visit outcome');
  }
  return reclaimVisit(station, { departure, receiverKey, terms, closure: response.closure, transferId });
}

export async function receiveAtStation(station, { direction, capsule, workId }) {
  if (direction === 'resolve') return resolveInboundVisit(station, capsule);
  if (direction === 'work') {
    const { receiveWorkOrder } = await import('./work-orders.js');
    return receiveWorkOrder(station, { workId, capsule });
  }
  if (direction === 'model') {
    const { receiveModelChunk } = await import('./settlement.js');
    return receiveModelChunk(station, capsule);
  }
  const transferId = recordDigest(capsule);
  if (direction === 'visit') {
    const visit = station.visit();
    if (visit?.transferId === transferId) {
      // The signed arrival is proof of the earlier delivery even after its Visa expires.
      await confirmVisitAdmission(station, transferId);
      return { agentId: visit.passport.payload.agentId, arrivalStatus: 'recorded' };
    }
    const protectedTransfer = await verifyInboundTravel(station, direction, transferId);
    const accepted = arrive(station, { capsule, protectedTransfer });
    await confirmVisitAdmission(station, transferId);
    const paused = accepted.status === 'paused' || accepted.status === 'expired';
    return { agentId: accepted.agentId, arrivalStatus: paused ? 'paused' : 'admitted' };
  }
  if (direction !== 'return') throw new StationError('TRANSFER', 'unsupported capsule direction');
  if (station.authority()?.transferId === transferId) {
    return { agentId: station.loadPassport().agentId, arrivalStatus: 'recorded' };
  }
  const protectedTransfer = await verifyInboundTravel(station, direction, transferId);
  const restored = reenter(station, { capsule, protectedTransfer });
  return { agentId: restored.agentId, arrivalStatus: 'restored' };
}

export async function listenForBridge(stationOptions, { host = '127.0.0.1', port = 23119, cert, key, backupPolicy } = {}) {
  if (!isIP(host) || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new StationError('CONFIG', 'provide a bind IP and a port from 0 to 65535 for the Bridge');
  }
  if (Boolean(cert) !== Boolean(key) || (!cert && !['127.0.0.1', '::1'].includes(host))) {
    throw new StationError('CONFIG', 'provide a TLS certificate and key for a non-loopback Bridge');
  }
  const tls = cert ? { cert: fs.readFileSync(cert), key: fs.readFileSync(key) } : undefined;
  if (backupPolicy && Array.isArray(stationOptions)) {
    throw new StationError('CONFIG', 'Give the backup policy to its individual Station listener.');
  }
  const backup = backupPolicy && await import('./backup-station.js');
  const policy = backup && backup.readBackupPolicy(backupPolicy);
  const inboxes = new Map();
  let runBackup;
  for (const options of Array.isArray(stationOptions) ? stationOptions : [stationOptions]) {
    const listener = await withStationLock(options.stateDir, () => openStation(options));
    const fingerprint = keyFingerprint(listener.publicKey);
    if (inboxes.has(fingerprint)) {
      throw new StationError('CONFIG', 'each Bridge inbox requires a distinct Station key');
    }
    const withCurrent = (operation) => withStationLock(options.stateDir, () => {
      const current = openStation(options);
      if (current.publicKeyB64 !== listener.publicKeyB64) {
        throw new StationError('TRUST', 'the Station identity changed since the Bridge started');
      }
      return operation(current);
    });
    inboxes.set(fingerprint, {
      publicKey: listener.publicKeyB64,
      sign: (payload) => listener.sign(payload),
      receive: (request) => withCurrent((current) => receiveAtStation(current, request)),
      ...(policy ? { backup: (request) => withCurrent((current) => backup.answerBackupRequest(current, policy, request)) } : {}),
    });
    if (policy) runBackup = () => listener.has('arrival.json') && withCurrent((current) => backup.advanceBackupVisit(current, policy));
  }
  const server = createBridgeInboxServer({ tls, stations: inboxes });
  server.listen(port, host);
  await once(server, 'listening');
  const closed = once(server, 'close');
  const close = () => server.close();
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  let inFlight = false;
  let worker;
  let lastError;
  if (runBackup) {
    worker = setInterval(async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        if (await runBackup()) clearInterval(worker);
        lastError = undefined;
      } catch (error) {
        if (error.code !== 'BUSY' && error.code !== lastError) {
          lastError = error.code ?? 'BACKUP';
          process.stderr.write(`Backup visit waiting [${lastError}]\n`);
        }
      } finally {
        inFlight = false;
      }
    }, 200);
  }
  try {
    const address = isIP(host) === 6 ? '[' + host + ']' : host;
    const origin = (tls ? 'https://' : 'http://') + address + ':' + server.address().port;
    process.stdout.write('Bridge listening on ' + origin + '\n');
    for (const fingerprint of inboxes.keys()) process.stdout.write('Station fingerprint: ' + fingerprint + '\n');
    await closed;
  } finally {
    clearInterval(worker);
    process.off('SIGINT', close);
    process.off('SIGTERM', close);
  }
}
