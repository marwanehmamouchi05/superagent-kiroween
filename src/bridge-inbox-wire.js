// Direct Station-to-Station transport for already-sealed SuperAgent capsules.
// The client proves the Bridge identity, then deposits one capsule and keeps the
// signed acknowledgment. The server never opens capsules or starts work: it only
// validates the wire shape, hands the sealed capsule to `receive`, and signs an
// acknowledgment once `receive` has durably accepted or rejected it.
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { BridgeCryptoError, CAPSULE_VERSION, keyFingerprint, verifySignedRecord } from './bridge-crypto.js';
import { recordDigest } from './custody.js';
import { countTraffic } from './platform/traffic.js';
import { endpointUrl, FINGERPRINT } from './recovery-policy.js';
import { publicKeyFromWire, StationError } from './station.js';
import { WORK_ID } from './work-order-records.js';

const DIRECTIONS = new Set(['visit', 'return', 'resolve', 'model', 'work']);
const WORK_STATES = new Set(['queued', 'complete', 'closed', 'expired']);
const NONCE_RE = /^[0-9a-f]{64}$/;
const CODE_RE = /^[A-Z0-9_]{1,40}$/;

const IDENTITY_PATH = '/v1/bridge/identity';
const CAPSULE_PATH = '/v1/bridge/capsule';
const BACKUP_PATH = '/v1/bridge/backup';
const OPERATOR_PATH = '/v1/bridge/operator';

// Identity messages carry only a version and nonce; capsule deposits carry a
// sealed envelope up to the capsule crypto limit plus a little framing overhead.
const MAX_IDENTITY_BYTES = 4 * 1024;
const MAX_CAPSULE_BYTES = 2 * 1024 * 1024;
const MAX_REPLY_BYTES = 16 * 1024;
const MAX_BACKUP_BYTES = 64 * 1024;
const MAX_OPERATOR_BYTES = 768 * 1024;

// One finite budget per request that also covers reading the response body.
const FETCH_TIMEOUT_MS = 20000;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isCapsuleEnvelope(record) {
  if (!isPlainObject(record) || Object.keys(record).length !== 2 || typeof record.signature !== 'string') return false;
  const payload = record.payload;
  return isPlainObject(payload) && Object.keys(payload).length === 6 && payload.version === CAPSULE_VERSION &&
    ['ephemeralPublicKey', 'nonce', 'ciphertext', 'tag', 'recipient'].every((field) => typeof payload[field] === 'string');
}

function validWorkRoute(direction, workId, capsule) {
  if (direction !== 'work') return workId === undefined;
  return typeof workId === 'string' && WORK_ID.test(workId) && capsule.payload.ciphertext.length <= 8192;
}

function validWorkReceipt(record) {
  return WORK_STATES.has(record.arrivalStatus) && (record.arrivalStatus === 'complete'
    ? isCapsuleEnvelope(record.finding) && record.finding.payload.ciphertext.length <= 8192
    : record.finding === undefined);
}

// ---------- client ----------

function requireReceiverKey(key) {
  if (!key || typeof key !== 'object' || key.type !== 'public' || key.asymmetricKeyType !== 'ed25519') {
    throw new StationError('CONFIG', 'provide the verified Bridge Ed25519 public key');
  }
}

async function readBoundedBody(body, limit) {
  const parts = [];
  let length = 0;
  for await (const chunk of body) {
    length += chunk.length;
    if (length > limit) throw new StationError('BRIDGE', 'the Bridge response exceeds its size limit');
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts);
}

function bodyLimit(path) {
  if (path === IDENTITY_PATH) return MAX_IDENTITY_BYTES;
  if (path === OPERATOR_PATH) return MAX_OPERATOR_BYTES;
  return path === BACKUP_PATH ? MAX_BACKUP_BYTES : MAX_CAPSULE_BYTES;
}

async function bridgePost(origin, path, body, maxReply, timeoutMs = FETCH_TIMEOUT_MS) {
  const text = JSON.stringify(body);
  const maxRequest = bodyLimit(path);
  if (Buffer.byteLength(text) > maxRequest) {
    throw new StationError('TRANSFER', 'the capsule exceeds the Bridge size limit');
  }
  countTraffic('bridge', 'sent', Buffer.byteLength(text));
  let response;
  try {
    response = await fetch(new URL(path, origin), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: text,
    });
  } catch {
    throw new StationError('BRIDGE_OFFLINE', 'the Bridge is unavailable, so the transfer is paused');
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    const code = response.status >= 500 ? 'BRIDGE_OFFLINE' : 'BRIDGE';
    throw new StationError(code, 'the Bridge did not accept the request');
  }
  const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    await response.body.cancel().catch(() => {});
    throw new StationError('BRIDGE', 'the Bridge returned an unexpected content type');
  }
  let raw;
  try {
    raw = await readBoundedBody(response.body, maxReply);
    countTraffic('bridge', 'received', raw.length);
  } catch (error) {
    if (error instanceof StationError) throw error;
    throw new StationError('BRIDGE_OFFLINE', 'the Bridge response could not be read');
  }
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    throw new StationError('BRIDGE', 'the Bridge returned invalid JSON');
  }
}

function verifyBridgeRecord(record, receiverKey) {
  try {
    return verifySignedRecord(record, receiverKey);
  } catch {
    throw new StationError('TRUST', 'the Bridge message failed verification');
  }
}

async function exchangeStation(path, endpoint, pin, { action, project, request }) {
  const origin = endpointUrl(endpoint, 'Bridge');
  const nonce = crypto.randomBytes(32).toString('hex');
  const record = await bridgePost(origin, path, {
    version: 1, nonce, recipientStation: pin, action, project, ...(request ? { request } : {}),
  }, bodyLimit(path), 4000);
  const key = publicKeyFromWire(record?.payload?.station, 'ed25519');
  if (keyFingerprint(key) !== pin) throw new StationError('TRUST', 'The backup reply came from a different Station.');
  const reply = verifyBridgeRecord(record, key);
  if (reply.type !== 'bridge-backup' || reply.version !== 1 || reply.nonce !== nonce || reply.action !== action ||
      reply.project !== project || !isPlainObject(reply.outcome)) {
    throw new StationError('TRUST', 'The backup reply does not match this request.');
  }
  return { key, station: reply.station, outcome: reply.outcome };
}

export function exchangeBackup(endpoint, pin, request) {
  return exchangeStation(BACKUP_PATH, endpoint, pin, request);
}

export function exchangeOperator(endpoint, pin, action, request) {
  return exchangeStation(OPERATOR_PATH, endpoint, pin, { action, project: 'operator', request });
}

export async function connectBridge(endpoint, receiverKey) {
  requireReceiverKey(receiverKey);
  const origin = endpointUrl(endpoint, 'Bridge');
  const recipientStation = keyFingerprint(receiverKey);

  const nonce = crypto.randomBytes(32).toString('hex');
  const greeting = await bridgePost(origin, IDENTITY_PATH, { version: 1, nonce, recipientStation }, MAX_IDENTITY_BYTES);
  const identity = verifyBridgeRecord(greeting, receiverKey);
  if (identity.type !== 'bridge-identity' || identity.version !== 1 || identity.nonce !== nonce) {
    throw new StationError('TRUST', 'the Bridge did not prove its identity');
  }

  return async function send({ direction, capsule, workId } = {}) {
    if (!DIRECTIONS.has(direction)) {
      throw new StationError('TRANSFER', 'choose a visit, return, resolution, model, or work transfer');
    }
    if (!isCapsuleEnvelope(capsule)) {
      throw new StationError('TRANSFER', 'provide a sealed capsule to deliver');
    }
    if (!validWorkRoute(direction, workId, capsule)) throw new StationError('TRANSFER', 'invalid Bridge work route');
    const transferId = recordDigest(capsule);
    const callNonce = crypto.randomBytes(32).toString('hex');
    const envelope = await bridgePost(
      origin,
      CAPSULE_PATH,
      { version: 1, nonce: callNonce, recipientStation, direction, capsule, ...(workId ? { workId } : {}) },
      MAX_REPLY_BYTES,
    );
    const payload = verifyBridgeRecord(envelope, receiverKey);
    if (
      payload.version !== 1 ||
      payload.nonce !== callNonce ||
      payload.direction !== direction ||
      payload.transferId !== transferId || payload.workId !== workId
    ) {
      throw new StationError('TRANSFER', 'the Bridge acknowledgment does not match this transfer');
    }
    if (payload.type === 'bridge-rejection') {
      const code = typeof payload.code === 'string' && CODE_RE.test(payload.code) ? payload.code : 'TRANSFER';
      const message = code === 'TRUST'
        ? 'The destination rejected the transfer under its trust policy. Check the peer pairing and owner approval.'
        : 'the Bridge rejected the transfer';
      throw Object.assign(new StationError(code, message), { signedRejection: envelope });
    }
    const receiptType = direction === 'resolve' ? 'bridge-resolution' : 'bridge-receipt';
    if (
      payload.type !== receiptType ||
      typeof payload.agentId !== 'string' ||
      typeof payload.arrivalStatus !== 'string' ||
      (direction === 'model' && (!Number.isSafeInteger(payload.offset) || payload.offset < 0)) ||
      (direction === 'work' && !validWorkReceipt(payload))
    ) {
      throw new StationError('TRANSFER', 'the Bridge returned an unexpected acknowledgment');
    }
    return payload;
  };
}

// ---------- server ----------

async function readRequestBody(req, limit) {
  const parts = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) {
      req.destroy();
      throw new StationError('BRIDGE', 'the request exceeds its size limit');
    }
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts);
}

function isJsonRequest(req) {
  const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  return type === 'application/json';
}

export function createBridgeInboxServer({ tls, sign, receive, stations } = {}) {
  if (stations === undefined && (typeof sign !== 'function' || typeof receive !== 'function')) {
    throw new StationError('CONFIG', 'the Bridge inbox requires sign and receive handlers');
  }
  const defaultStation = stations === undefined ? { sign, receive }
    : stations.size === 1 ? stations.values().next().value : undefined;

  const handler = async (req, res) => {
    const unsigned = (status, error) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ error }));
    };
    try {
      const identity = req.url === IDENTITY_PATH;
      const backup = req.url === BACKUP_PATH;
      const operator = req.url === OPERATOR_PATH;
      if (req.method !== 'POST' || (!identity && !backup && !operator && req.url !== CAPSULE_PATH)) {
        return unsigned(404, 'unknown route');
      }
      if (!isJsonRequest(req)) return unsigned(415, 'send application/json');

      let raw;
      try {
        raw = await readRequestBody(req, bodyLimit(req.url));
      } catch {
        return unsigned(413, 'the request is too large or could not be read');
      }

      let message;
      try {
        message = JSON.parse(raw.toString('utf8'));
      } catch {
        return unsigned(400, 'invalid JSON');
      }

      if (!isPlainObject(message) || message.version !== 1 ||
          typeof message.nonce !== 'string' || !NONCE_RE.test(message.nonce)) {
        return unsigned(400, 'invalid request');
      }
      const { recipientStation } = message;
      if (recipientStation !== undefined &&
          (typeof recipientStation !== 'string' || !FINGERPRINT.test(recipientStation))) {
        return unsigned(400, 'invalid Station fingerprint');
      }
      const station = stations && recipientStation !== undefined ? stations.get(recipientStation) : defaultStation;
      if (!station) return unsigned(404, 'unknown Station');
      const signed = (payload) => {
        const body = JSON.stringify(station.sign(payload));
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(body);
      };

      if (identity) {
        return signed({ type: 'bridge-identity', version: 1, nonce: message.nonce });
      }
      if (backup || operator) {
        const handler = backup ? station.backup : station.operator;
        const actions = backup ? ['discover', 'negotiate'] : ['discover', 'negotiate', 'standby', 'status', 'cancel-visit', 'cancel-run', 'retry-run',
          'platform-discover', 'platform-package', 'platform-work', 'platform-work-status', 'platform-features'];
        if (!handler || !actions.includes(message.action) ||
            typeof message.project !== 'string' || message.project.length > 64) {
          return unsigned(404, 'backup capability unavailable');
        }
        let outcome;
        try {
          outcome = await handler(message);
        } catch (error) {
          const code = error instanceof StationError || error instanceof BridgeCryptoError ? error.code : 'TRANSFER';
          outcome = { status: 'declined', code };
        }
        return signed({
          type: 'bridge-backup', version: 1, nonce: message.nonce, action: message.action,
          project: message.project, station: station.publicKey, outcome,
        });
      }

      const { direction, capsule, nonce, workId } = message;
      if (!DIRECTIONS.has(direction) || !isCapsuleEnvelope(capsule) || !validWorkRoute(direction, workId, capsule)) {
        return unsigned(400, 'invalid request');
      }

      // A valid, bounded deposit earns a signed acknowledgment. `receive` owns
      // capsule authenticity and idempotence and throws to reject.
      const transferId = recordDigest(capsule);
      const binding = { version: 1, nonce, direction, transferId, ...(workId ? { workId } : {}) };
      const reject = (code) => signed({ type: 'bridge-rejection', ...binding, code });

      let outcome;
      try {
        outcome = await station.receive({ direction, capsule, ...(workId ? { workId } : {}) });
      } catch (error) {
        const code = error instanceof StationError || error instanceof BridgeCryptoError ? error.code : 'TRANSFER';
        return reject(code);
      }
      if (!isPlainObject(outcome) || typeof outcome.agentId !== 'string' || typeof outcome.arrivalStatus !== 'string') {
        return reject('TRANSFER');
      }
      if (direction === 'model' && (!Number.isSafeInteger(outcome.offset) || outcome.offset < 0)) return reject('TRANSFER');
      if (direction === 'work' && !validWorkReceipt(outcome)) return reject('TRANSFER');
      return signed({
        type: direction === 'resolve' ? 'bridge-resolution' : 'bridge-receipt',
        ...binding,
        agentId: outcome.agentId,
        arrivalStatus: outcome.arrivalStatus,
        ...(direction === 'resolve' && outcome.closure ? { closure: outcome.closure } : {}),
        ...(direction === 'model' ? { offset: outcome.offset } : {}),
        ...(direction === 'work' && outcome.finding ? { finding: outcome.finding } : {}),
      });
    } catch {
      if (!res.headersSent) unsigned(500, 'the Bridge could not handle the request');
    }
  };

  const options = {
    requestTimeout: 15000, headersTimeout: 10000, keepAliveTimeout: 2000, connectionsCheckingInterval: 1000,
  };
  const server = tls
    ? https.createServer({ ...options, ...tls }, handler)
    : http.createServer(options, handler);
  server.maxConnections = 16;
  return server;
}
