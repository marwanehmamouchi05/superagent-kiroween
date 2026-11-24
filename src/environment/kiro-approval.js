import { recordDigest } from '../custody.js';
import { keysAre } from '../backup-records.js';
import { isSlug, isDigest } from '../platform/contracts.js';
import { StationError } from '../station.js';

const TTL = 10 * 60 * 1000;
const BRIEF_MAX = 32 * 1024;
const REQUEST = ['id', 'model', 'brief', 'limit'];
const PAYLOAD = ['type', 'format', 'request', 'connection', 'bucket', 'issuedAt', 'expiresAt'];
const CONNECTION = ['type', 'format', 'auth', 'executable', 'executableDigest', 'models', 'defaultModel', 'checkedAt'];

const fail = (code, message) => { throw new StationError(code, message); };
const exact = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value) && keysAre(value, keys);
const ownSlug = (value) => isSlug(value) && !(value in Object.prototype);

function checkContext(connection, budget, now) {
  if (!exact(connection, CONNECTION) || connection.type !== 'kiro-connection' || connection.format !== 1
    || typeof connection.executable !== 'string' || !connection.executable || !isDigest(connection.executableDigest)
    || !Array.isArray(connection.models) || !connection.models.every((m) => typeof m === 'string' && m)
    || !connection.models.includes(connection.defaultModel) || !Number.isSafeInteger(connection.checkedAt)) {
    fail('KIRO_APPROVAL', 'Kiro connection is not a verified connection record');
  }
  if (connection.auth !== 'google') fail('KIRO_ACCOUNT', 'Kiro must be signed in with the Google profile');
  if (budget?.fresh !== true || !ownSlug(budget.bucket) || !Number.isSafeInteger(budget.headroom)) {
    fail('KIRO_USAGE_STALE', 'Kiro credit usage is not fresh');
  }
  if (!Number.isSafeInteger(now)) fail('KIRO_APPROVAL', 'Approval clock is invalid');
}

function checkRequest(request, connection, budget) {
  const guided = request !== null && typeof request === 'object' && Object.hasOwn(request, 'guidance');
  if (!exact(request, guided ? [...REQUEST, 'guidance'] : REQUEST)) fail('KIRO_APPROVAL', 'Kiro request has unapproved fields');
  const { id, model, brief, limit, guidance } = request;
  if (!ownSlug(id)) fail('KIRO_APPROVAL', 'Kiro request ID must be a slug');
  if (!connection.models.includes(model)) fail('KIRO_APPROVAL', 'Kiro model is not listed by the verified connection');
  if (typeof brief !== 'string' || !brief.trim() || Buffer.byteLength(brief, 'utf8') > BRIEF_MAX) {
    fail('KIRO_APPROVAL', 'Kiro brief must be nonempty and at most 32 KiB');
  }
  if (guided && (!exact(guidance, ['id', 'sha256']) || !ownSlug(guidance.id)
    || !isDigest(guidance.sha256) || guidance.sha256 !== guidance.sha256.toLowerCase())) {
    fail('KIRO_APPROVAL', 'Kiro guidance must be exactly {id, sha256}');
  }
  if (!Number.isSafeInteger(limit) || limit <= 0) fail('KIRO_APPROVAL', 'Kiro limit must be a positive integer');
  if (limit > budget.headroom) fail('KIRO_LIMIT', 'Kiro limit exceeds current credit headroom');
  return guided ? { id, model, brief, limit, guidance: { id: guidance.id, sha256: guidance.sha256 } } : { id, model, brief, limit };
}

export function makeKiroReviewApproval(identity, request, { connection, budget, now = Date.now() } = {}) {
  checkContext(connection, budget, now);
  return identity.sign({
    type: 'kiro-review-approval', format: 1,
    request: checkRequest(request, connection, budget),
    connection: recordDigest(connection), bucket: budget.bucket,
    issuedAt: now, expiresAt: now + TTL,
  });
}

export function resolveKiroReviewApproval(identity, signed, { connection, budget, now = Date.now() } = {}) {
  checkContext(connection, budget, now);
  if (!signed || !identity.verifies(signed)) fail('KIRO_APPROVAL', 'Kiro approval signature is invalid');
  const p = signed.payload;
  if (!exact(p, PAYLOAD) || p.type !== 'kiro-review-approval' || p.format !== 1
    || p.connection !== recordDigest(connection) || p.bucket !== budget.bucket) {
    fail('KIRO_APPROVAL', 'Kiro approval does not match the verified connection and bucket');
  }
  if (!Number.isSafeInteger(p.issuedAt) || p.expiresAt !== p.issuedAt + TTL || p.issuedAt > now || now >= p.expiresAt) {
    fail('KIRO_APPROVAL', 'Kiro approval is expired or not yet valid');
  }
  const request = checkRequest(p.request, connection, budget);
  return { ...request, executable: connection.executable, bucket: budget.bucket };
}
