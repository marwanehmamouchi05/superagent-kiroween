import { once } from 'node:events';
import fs from 'node:fs';
import { isIP } from 'node:net';
import { keyFingerprint, verifySignedRecord } from './bridge-crypto.js';
import { connectBridge, createBridgeInboxServer } from './bridge-inbox-wire.js';
import { recordDigest } from './custody.js';
import { openStation, publicKeyFromWire, StationError, writeAtomic } from './station.js';
import { withStationLock } from './station-lock.js';
import {
  arrive, departureDestination, prepareDeparture, prepareReturn, readRecord, reenter, requirePin, returnReason,
} from './travel.js';

const RECEIPT_FILE = 'bridge-delivery.json';

async function deliver(station, send, receiverKey, agentId, direction, capsule) {
  const receipt = await send({ direction, capsule });
  if (receipt.agentId !== agentId) {
    throw new StationError('TRUST', 'Bridge receipt names a different Passport');
  }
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

function recordedDelivery(station, agentId, direction, capsule, receiverKey) {
  if (!station.has(RECEIPT_FILE)) return;
  const record = station.readEnvelope(RECEIPT_FILE, 'TRANSFER', 'Bridge delivery receipt');
  if (!station.verifies(record) || record.payload.type !== 'bridge-delivery') {
    throw new StationError('TRANSFER', 'invalid signed Bridge delivery receipt');
  }
  const { type, ...delivery } = record.payload;
  if (delivery.transferId === recordDigest(capsule) && delivery.direction === direction &&
      delivery.agentId === agentId && delivery.receiverFingerprint === keyFingerprint(receiverKey) &&
      delivery.status === 'delivered') return delivery;
}

export async function departOverBridge(station, { endpoint, visaFile, pin, settlement }) {
  const record = readRecord(visaFile);
  const { receiverKey } = departureDestination(record, pin);
  const send = await connectBridge(endpoint, receiverKey);
  const departure = prepareDeparture(station, { record, pin, settlement });
  return deliver(station, send, receiverKey, departure.agentId, 'visit', departure.sealed);
}

export async function returnOverBridge(station, { endpoint, pin }) {
  const visit = station.visit();
  if (!visit?.returnKey || !visit.permit || station.settlement()) {
    throw new StationError('VISA', 'no return is approved for this visitor');
  }
  if (!station.departure() && !returnReason(station, visit)) {
    throw new StationError('VISA', 'return opens when the Visa expires or admission closes');
  }
  const receiverKey = publicKeyFromWire(visit.homePublicKey, 'ed25519');
  if (pin !== undefined) requirePin(receiverKey, pin);
  const agentId = station.loadPassport().agentId;
  const send = await connectBridge(endpoint, receiverKey);
  return deliver(station, send, receiverKey, agentId, 'return', prepareReturn(station));
}

function savedRecipient(station, departure, visaFile) {
  if (departure.returning) {
    const visit = station.visit();
    if (visit?.permit !== departure.visaId) {
      throw new StationError('VISA', 'the saved departure has no matching return permission');
    }
    return publicKeyFromWire(visit.homePublicKey, 'ed25519');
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

export async function resendOverBridge(station, { endpoint, pin, visaFile }) {
  const departure = station.departure()?.payload;
  if (!departure?.sealed) {
    throw new StationError('DEPARTED', 'the Station has no prepared capsule to deliver');
  }
  const receiverKey = savedRecipient(station, departure, visaFile);
  if (pin !== undefined) requirePin(receiverKey, pin);
  const agentId = station.loadPassport().agentId;
  const direction = departure.returning ? 'return' : 'visit';
  const recorded = recordedDelivery(station, agentId, direction, departure.sealed, receiverKey);
  if (recorded) return recorded;
  const send = await connectBridge(endpoint, receiverKey);
  return deliver(station, send, receiverKey, agentId, direction, departure.sealed);
}

function receiveAtStation(station, { direction, capsule }) {
  const transferId = recordDigest(capsule);
  if (direction === 'visit') {
    const visit = station.visit();
    if (visit?.transferId === transferId) {
      // The signed arrival is proof of the earlier delivery even after its Visa expires.
      return { agentId: visit.passport.payload.agentId, arrivalStatus: 'recorded' };
    }
    const accepted = arrive(station, { capsule });
    const paused = accepted.status === 'paused' || accepted.status === 'expired';
    return { agentId: accepted.agentId, arrivalStatus: paused ? 'paused' : 'admitted' };
  }
  if (direction !== 'return') throw new StationError('TRANSFER', 'unsupported capsule direction');
  if (station.authority()?.transferId === transferId) {
    return { agentId: station.loadPassport().agentId, arrivalStatus: 'recorded' };
  }
  const restored = reenter(station, { capsule });
  return { agentId: restored.agentId, arrivalStatus: 'restored' };
}

export async function listenForBridge(stationOptions, { host = '127.0.0.1', port = 23119, cert, key } = {}) {
  if (!isIP(host) || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new StationError('CONFIG', 'provide a bind IP and a port from 0 to 65535 for the Bridge');
  }
  if (Boolean(cert) !== Boolean(key) || (!cert && !['127.0.0.1', '::1'].includes(host))) {
    throw new StationError('CONFIG', 'provide a TLS certificate and key for a non-loopback Bridge');
  }
  const tls = cert ? { cert: fs.readFileSync(cert), key: fs.readFileSync(key) } : undefined;
  const listener = await withStationLock(stationOptions.stateDir, () => openStation(stationOptions));
  const server = createBridgeInboxServer({
    tls,
    sign: (payload) => listener.sign(payload),
    receive: (request) => withStationLock(stationOptions.stateDir, () => {
      const current = openStation(stationOptions);
      if (current.publicKeyB64 !== listener.publicKeyB64) {
        throw new StationError('TRUST', 'the Station identity changed since the Bridge started');
      }
      return receiveAtStation(current, request);
    }),
  });
  server.listen(port, host);
  await once(server, 'listening');
  const closed = once(server, 'close');
  const close = () => server.close();
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  try {
    const address = isIP(host) === 6 ? '[' + host + ']' : host;
    const origin = (tls ? 'https://' : 'http://') + address + ':' + server.address().port;
    process.stdout.write('Bridge listening on ' + origin + '\n');
    process.stdout.write('Station fingerprint: ' + keyFingerprint(listener.publicKey) + '\n');
    await closed;
  } finally {
    process.off('SIGINT', close);
    process.off('SIGTERM', close);
  }
}
