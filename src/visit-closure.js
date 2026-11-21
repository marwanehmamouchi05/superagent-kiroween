import { verifySignedRecord } from './bridge-crypto.js';
import { StationError, writeAtomic } from './station.js';

const VISA_ID = /^[a-f0-9]{64}$/;
const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const TERMS = ['visaId', 'agentId', 'senderPublicKey', 'receiverPublicKey'];

function closureFile(visaId) {
  if (typeof visaId !== 'string' || !VISA_ID.test(visaId)) {
    throw new StationError('VISA', 'invalid Visa ID for closure');
  }
  return 'closed-visit-' + visaId + '.json';
}

export function checkClosure(record, receiverKey, terms) {
  const payload = record?.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).length !== 8 || Object.keys(record).length !== 2 ||
      payload.type !== 'visit-closure' || payload.version !== 1 ||
      !TERMS.every((field) => typeof payload[field] === 'string' && payload[field] === terms[field]) ||
      !['expired', 'operator'].includes(payload.reason) ||
      typeof payload.closedAt !== 'string' || !UTC_INSTANT.test(payload.closedAt) ||
      typeof record.signature !== 'string' || record.signature.length !== 88) {
    throw new StationError('VISA', 'the closure does not match this visit');
  }
  const time = Date.parse(payload.closedAt);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== payload.closedAt) {
    throw new StationError('VISA', 'the closure has an invalid date');
  }
  verifySignedRecord(record, receiverKey);
  return record;
}

export function readVisitClosure(station, receiverKey, terms) {
  const name = closureFile(terms.visaId);
  if (!station.has(name)) return undefined;
  return checkClosure(station.readEnvelope(name, 'VISA', 'visit closure'), receiverKey, terms);
}

export function rememberVisitClosure(station, record, receiverKey, terms) {
  const name = closureFile(terms.visaId);
  checkClosure(record, receiverKey, terms);
  const previous = readVisitClosure(station, receiverKey, terms);
  if (previous) return previous;
  writeAtomic(station.file(name), JSON.stringify(record, null, 2), 0o600);
  return record;
}
