// Signed, encrypted capsule envelopes for Station-to-Station transfer.
// Ed25519 sender signature over an X25519 + HKDF-SHA256 + AES-256-GCM sealed payload.
import crypto from 'node:crypto';
import { canonical } from './station.js';

export const CAPSULE_VERSION = 1;
export const MAX_PLAINTEXT_BYTES = 1024 * 1024;

const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KDF_LABEL = 'superagent-capsule-v1';
// Base64 length bound for the ciphertext field, checked before any decoding.
const MAX_CIPHERTEXT_B64 = Math.ceil(MAX_PLAINTEXT_BYTES / 3) * 4 + 4;

export class BridgeCryptoError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BridgeCryptoError';
    this.code = code;
  }
}

function requireKey(key, type, algorithm, label) {
  if (
    !key ||
    typeof key !== 'object' ||
    key.type !== type ||
    key.asymmetricKeyType !== algorithm
  ) {
    throw new BridgeCryptoError('BAD_KEY', `${label} must be an ${algorithm} ${type} KeyObject`);
  }
}

function spkiDer(publicKey) {
  return publicKey.export({ type: 'spki', format: 'der' });
}

export function keyFingerprint(publicKey) {
  return crypto.createHash('sha256').update(spkiDer(publicKey)).digest('hex');
}

function isEnvelope(record) {
  return (
    record !== null &&
    typeof record === 'object' &&
    record.payload !== null &&
    typeof record.payload === 'object' &&
    !Array.isArray(record.payload) &&
    typeof record.signature === 'string'
  );
}

// Verify a {payload, signature} Ed25519 envelope; return the payload or throw.
export function verifySignedRecord(record, trustedPublicKey) {
  requireKey(trustedPublicKey, 'public', 'ed25519', 'trustedPublicKey');
  if (!isEnvelope(record)) {
    throw new BridgeCryptoError('MALFORMED', 'record is not a signed envelope');
  }
  let ok = false;
  try {
    ok = crypto.verify(
      null,
      Buffer.from(canonical(record.payload)),
      trustedPublicKey,
      Buffer.from(record.signature, 'base64'),
    );
  } catch {
    ok = false;
  }
  if (!ok) throw new BridgeCryptoError('BAD_SIGNATURE', 'signature verification failed');
  return record.payload;
}

function deriveKey(sharedSecret, ephemeralDer, recipient) {
  const info = Buffer.concat([
    Buffer.from(KDF_LABEL),
    Buffer.from(recipient, 'hex'),
    ephemeralDer,
  ]);
  return Buffer.from(crypto.hkdfSync('sha256', sharedSecret, Buffer.alloc(32), info, 32));
}

// Header fields bound as GCM additional data, so the cipher also authenticates them.
function aad(version, ephemeralPublicKey, recipient) {
  return Buffer.from(canonical({ version, ephemeralPublicKey, recipient }));
}

export function sealCapsule(payload, receiverPublicKey, senderPrivateKey) {
  requireKey(receiverPublicKey, 'public', 'x25519', 'receiverPublicKey');
  requireKey(senderPrivateKey, 'private', 'ed25519', 'senderPrivateKey');

  const json = JSON.stringify(payload);
  if (typeof json !== 'string') {
    throw new BridgeCryptoError('BAD_PAYLOAD', 'payload is not JSON serializable');
  }
  const plaintext = Buffer.from(json, 'utf8');
  if (plaintext.length > MAX_PLAINTEXT_BYTES) {
    throw new BridgeCryptoError('TOO_LARGE', 'payload exceeds the size limit');
  }

  const ephemeral = crypto.generateKeyPairSync('x25519');
  const ephemeralDer = spkiDer(ephemeral.publicKey);
  const recipient = keyFingerprint(receiverPublicKey);
  const key = deriveKey(
    crypto.diffieHellman({ privateKey: ephemeral.privateKey, publicKey: receiverPublicKey }),
    ephemeralDer,
    recipient,
  );

  const nonce = crypto.randomBytes(NONCE_BYTES);
  const ephemeralB64 = ephemeralDer.toString('base64');
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad(CAPSULE_VERSION, ephemeralB64, recipient));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  const signedPayload = {
    version: CAPSULE_VERSION,
    ephemeralPublicKey: ephemeralB64,
    nonce: nonce.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    tag: tag.toString('base64'),
    recipient,
  };
  const signature = crypto.sign(null, Buffer.from(canonical(signedPayload)), senderPrivateKey);
  return { payload: signedPayload, signature: signature.toString('base64') };
}

export function openCapsule(record, receiverPrivateKey, trustedSenderPublicKey) {
  requireKey(receiverPrivateKey, 'private', 'x25519', 'receiverPrivateKey');
  if (
    isEnvelope(record) &&
    typeof record.payload.ciphertext === 'string' &&
    record.payload.ciphertext.length > MAX_CIPHERTEXT_B64
  ) {
    throw new BridgeCryptoError('TOO_LARGE', 'capsule exceeds the size limit');
  }

  // Pinned sender first: nothing is decoded or decrypted before this passes.
  const p = verifySignedRecord(record, trustedSenderPublicKey);

  if (p.version !== CAPSULE_VERSION) {
    throw new BridgeCryptoError('BAD_VERSION', 'unsupported capsule version');
  }
  const ownFingerprint = keyFingerprint(crypto.createPublicKey(receiverPrivateKey));
  if (p.recipient !== ownFingerprint) {
    throw new BridgeCryptoError('WRONG_RECIPIENT', 'capsule is not addressed to this receiver');
  }
  if (
    typeof p.ephemeralPublicKey !== 'string' ||
    typeof p.nonce !== 'string' ||
    typeof p.ciphertext !== 'string' ||
    typeof p.tag !== 'string'
  ) {
    throw new BridgeCryptoError('MALFORMED', 'capsule fields are malformed');
  }

  const nonce = Buffer.from(p.nonce, 'base64');
  const tag = Buffer.from(p.tag, 'base64');
  const ciphertext = Buffer.from(p.ciphertext, 'base64');
  if (nonce.length !== NONCE_BYTES || tag.length !== TAG_BYTES || ciphertext.length > MAX_PLAINTEXT_BYTES) {
    throw new BridgeCryptoError('MALFORMED', 'capsule fields are malformed');
  }

  let plaintext;
  try {
    const ephemeralDer = Buffer.from(p.ephemeralPublicKey, 'base64');
    const ephemeralPublic = crypto.createPublicKey({ key: ephemeralDer, type: 'spki', format: 'der' });
    requireKey(ephemeralPublic, 'public', 'x25519', 'ephemeralPublicKey');
    const key = deriveKey(
      crypto.diffieHellman({ privateKey: receiverPrivateKey, publicKey: ephemeralPublic }),
      ephemeralDer,
      p.recipient,
    );
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
    decipher.setAAD(aad(p.version, p.ephemeralPublicKey, p.recipient));
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new BridgeCryptoError('DECRYPT_FAILED', 'capsule could not be decrypted');
  }

  try {
    return JSON.parse(plaintext.toString('utf8'));
  } catch {
    throw new BridgeCryptoError('MALFORMED', 'capsule payload is not valid JSON');
  }
}
