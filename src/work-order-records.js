// Strict validators for native, read-only collaboration between Stations:
// signed work invitations, scoped work orders, and signed work findings.
// Every record and nested object must carry exactly the specified fields.
import { publicKeyFromWire, StationError } from './station.js';
import { verifySignedRecord } from './bridge-crypto.js';
import { endpointUrl } from './recovery-policy.js';

// Lowercase UUID syntax, matching the Station's own identifiers.
export const WORK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const DIGEST_RE = /^[0-9a-f]{64}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const PATH_UNSAFE_RE = /[\\:\u0000-\u001f\u007f]/;

// Alert rule severities mirror src/log-monitor.js.
const INCIDENT_SEVERITY = Object.freeze({
  'auth-burst': 'warning',
  'access-after-burst': 'high',
  'unapproved-privilege': 'high',
  'unexpected-integrity': 'warning',
});

const INVITATION_KEYS = [
  'type', 'version', 'id', 'worker', 'workerPassport', 'receiver', 'receiverBox',
  'requester', 'requesterPassport', 'requesterStation', 'job', 'endpoint', 'expiresAt',
];
const ORDER_KEYS = [
  'type', 'version', 'id', 'invitation', 'requester', 'worker', 'job', 'input',
  'replyBox', 'planId', 'missionId',
];
const FINDING_KEYS = [
  'type', 'version', 'id', 'request', 'worker', 'requester', 'job', 'planId',
  'completedAt', 'result',
];

function fail(message) {
  return new StationError('WORK_ORDER', message);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exactShape(value, keys, label) {
  if (!isPlainObject(value)) throw fail(`${label} must be an object`);
  const actual = Object.keys(value);
  if (actual.length !== keys.length || !keys.every((k) => Object.hasOwn(value, k))) {
    throw fail(`${label} has unexpected fields`);
  }
}

function requireUuid(value, label) {
  if (typeof value !== 'string' || !WORK_ID.test(value)) throw fail(`${label} must be a UUID`);
}

function requireDigest(value, label) {
  if (typeof value !== 'string' || !DIGEST_RE.test(value)) {
    throw fail(`${label} must be a lowercase SHA-256 digest`);
  }
}

// Accept only a real UTC timestamp that round-trips through toISOString.
function requireDate(value, label) {
  if (typeof value !== 'string' || value === '') throw fail(`${label} must be a UTC timestamp`);
  const date = new Date(value);
  const time = date.getTime();
  if (Number.isNaN(time) || date.toISOString() !== value) {
    throw fail(`${label} must be a real UTC timestamp`);
  }
  return time;
}

function requireWireKey(value, type, label) {
  try {
    publicKeyFromWire(value, type);
  } catch {
    throw fail(`${label} must be a valid ${type} key`);
  }
}

function requireCount(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw fail(`${label} must be a non-negative integer`);
  }
}

function requireBoolean(value, label) {
  if (typeof value !== 'boolean') throw fail(`${label} must be a boolean`);
}

function requireSafePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 260 || PATH_UNSAFE_RE.test(value)) {
    throw fail('a result path must be a safe relative forward-slash path');
  }
  for (const part of value.split('/')) {
    if (part === '' || part === '.' || part === '..') {
      throw fail('a result path must be a safe relative forward-slash path');
    }
  }
}

export function isWorkJob(job) {
  return job === 'librarian' || job === 'log-guard';
}

function validateLibrarianResult(result) {
  exactShape(result, ['matches', 'scannedFiles', 'skippedFiles', 'partial'], 'librarian result');
  if (!Array.isArray(result.matches) || result.matches.length > 5) {
    throw fail('librarian result matches must be at most five paths');
  }
  for (const match of result.matches) requireSafePath(match);
  requireCount(result.scannedFiles, 'scannedFiles');
  requireCount(result.skippedFiles, 'skippedFiles');
  requireBoolean(result.partial, 'partial');
}

function validateLogGuardResult(result) {
  exactShape(result, ['incidents', 'invalidLines', 'truncated'], 'log-guard result');
  if (!Array.isArray(result.incidents) || result.incidents.length > 20) {
    throw fail('log-guard result incidents must be at most twenty records');
  }
  for (const incident of result.incidents) {
    exactShape(incident, ['rule', 'severity', 'eventAt'], 'incident');
    if (typeof incident.rule !== 'string' || !Object.hasOwn(INCIDENT_SEVERITY, incident.rule)) {
      throw fail('incident rule is not recognized');
    }
    if (incident.severity !== INCIDENT_SEVERITY[incident.rule]) {
      throw fail('incident severity does not match its rule');
    }
    requireDate(incident.eventAt, 'incident eventAt');
  }
  requireCount(result.invalidLines, 'invalidLines');
  requireBoolean(result.truncated, 'truncated');
}

export function verifyWorkInvitation(record, { now = Date.now(), allowExpired = false } = {}) {
  exactShape(record, ['payload', 'signature'], 'signed invitation');
  if (!isPlainObject(record) || !isPlainObject(record.payload)) {
    throw fail('work invitation must be a signed record');
  }
  let receiverKey;
  try {
    receiverKey = publicKeyFromWire(record.payload.receiver, 'ed25519');
  } catch {
    throw fail('work invitation receiver key is invalid');
  }
  let payload;
  try {
    payload = verifySignedRecord(record, receiverKey);
  } catch {
    throw fail('work invitation signature verification failed');
  }
  exactShape(payload, INVITATION_KEYS, 'work invitation');
  if (payload.type !== 'work-invitation' || payload.version !== 1) {
    throw fail('work invitation has an unsupported type or version');
  }
  requireUuid(payload.id, 'work invitation id');
  requireUuid(payload.worker, 'work invitation worker');
  requireUuid(payload.requester, 'work invitation requester');
  requireDigest(payload.workerPassport, 'worker passport');
  requireDigest(payload.requesterPassport, 'requester passport');
  requireWireKey(payload.requesterStation, 'ed25519', 'requester station');
  requireWireKey(payload.receiverBox, 'x25519', 'receiver box');
  if (!isWorkJob(payload.job)) throw fail('work invitation names an unsupported job');
  let endpoint;
  try {
    endpoint = endpointUrl(payload.endpoint, 'Bridge');
  } catch {
    throw fail('work invitation endpoint is invalid');
  }
  if (endpoint !== payload.endpoint) throw fail('work invitation endpoint is not normalized');
  if (payload.requester === payload.worker) {
    throw fail('work invitation requester and worker must differ');
  }
  if (payload.requesterStation === payload.receiver) {
    throw fail('work invitation requester station and receiver must differ');
  }
  const expiresAt = requireDate(payload.expiresAt, 'work invitation expiresAt');
  if (!allowExpired && expiresAt <= now) throw fail('work invitation has expired');
  return payload;
}

export function validateWorkInput(job, input) {
  if (!isWorkJob(job)) throw fail('unknown work job');
  if (job === 'librarian') {
    exactShape(input, ['query'], 'librarian input');
    const { query } = input;
    if (typeof query !== 'string' || query.length === 0 || query.length > 512 ||
        query.trim() === '' || CONTROL_RE.test(query)) {
      throw fail('query must be a non-blank string of at most 512 characters without control characters');
    }
  } else {
    exactShape(input, ['since', 'until'], 'log-guard input');
    const since = requireDate(input.since, 'log-guard since');
    const until = requireDate(input.until, 'log-guard until');
    if (since >= until) throw fail('log-guard since must be strictly before until');
  }
  return input;
}

export function validateWorkOrder(order, invitation, invitationDigest) {
  if (!isPlainObject(invitation)) throw fail('work order needs a verified invitation');
  requireDigest(invitationDigest, 'invitation digest');
  exactShape(order, ORDER_KEYS, 'work order');
  if (order.type !== 'work-order' || order.version !== 1) {
    throw fail('work order has an unsupported type or version');
  }
  requireUuid(order.id, 'work order id');
  if (order.id !== invitation.id || order.invitation !== invitationDigest) {
    throw fail('work order is not bound to the invitation digest');
  }
  if (!isWorkJob(order.job) || order.job !== invitation.job) {
    throw fail('work order job does not match the invitation');
  }
  requireUuid(order.requester, 'work order requester');
  requireUuid(order.worker, 'work order worker');
  if (order.requester !== invitation.requester) {
    throw fail('work order requester does not match the invitation');
  }
  if (order.worker !== invitation.worker) {
    throw fail('work order worker does not match the invitation');
  }
  validateWorkInput(order.job, order.input);
  requireWireKey(order.replyBox, 'x25519', 'reply box');
  requireUuid(order.planId, 'work order planId');
  requireUuid(order.missionId, 'work order missionId');
  return order;
}

export function verifyWorkFinding(record, key, expected) {
  if (!isPlainObject(expected)) throw fail('work finding needs expected bindings');
  exactShape(record, ['payload', 'signature'], 'signed finding');
  if (!isPlainObject(record) || !isPlainObject(record.payload)) {
    throw fail('work finding must be a signed record');
  }
  let payload;
  try {
    payload = verifySignedRecord(record, key);
  } catch {
    throw fail('work finding signature verification failed');
  }
  exactShape(payload, FINDING_KEYS, 'work finding');
  if (payload.type !== 'work-finding' || payload.version !== 1) {
    throw fail('work finding has an unsupported type or version');
  }
  requireUuid(payload.id, 'work finding id');
  requireDigest(payload.request, 'work finding request');
  requireUuid(payload.worker, 'work finding worker');
  requireUuid(payload.requester, 'work finding requester');
  requireUuid(payload.planId, 'work finding planId');
  if (!isWorkJob(payload.job)) throw fail('work finding names an unsupported job');
  requireDate(payload.completedAt, 'work finding completedAt');
  for (const field of ['id', 'request', 'worker', 'requester', 'job', 'planId']) {
    if (payload[field] !== expected[field]) {
      throw fail(`work finding ${field} does not match the expected value`);
    }
  }
  if (payload.job === 'librarian') validateLibrarianResult(payload.result);
  else validateLogGuardResult(payload.result);
  return payload;
}
