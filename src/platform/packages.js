// Signed, content-addressed SuperAgent packages (version 1).
// The controller source travels as an inert string: nothing here parses,
// imports, or evaluates it. The sandbox owns execution.
import crypto from 'node:crypto';
import { keyFingerprint, verifySignedRecord } from '../bridge-crypto.js';
import { recordDigest } from '../custody.js';
import { canonical, publicKeyFromWire, StationError } from '../station.js';
import { validateSchema } from './schemas.js';

const PACKAGE_TYPE = 'superagent-package';
export const PLANNER_RUNTIME = 'quickjs-planner-v1';
const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const VERSION = /^(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})$/;
const DIGEST = /^[0-9a-f]{64}$/;
// Unicode control, format, surrogate, private-use, and unassigned code points plus line separators.
const UNPRINTABLE = /[\p{C}\p{Zl}\p{Zp}]/u;
const RESERVED_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_SOURCE_BYTES = 48 * 1024;
const MAX_MANIFEST_BYTES = 24 * 1024;
const MAX_PACKAGE_BYTES = 96 * 1024;
const MAX_TITLE = 80;
const MAX_ENTRIES = 8;
const SIGNATURE_BYTES = 64;

const RECORD_KEYS = ['payload', 'signature'];
const PAYLOAD_KEYS = ['type', 'version', 'manifest', 'source', 'sourceDigest', 'publisher'];
const MANIFEST_KEYS = [
  'id', 'version', 'title', 'role', 'runtime', 'checkpoint', 'operations', 'state',
  'hosts', 'commands', 'delegates', 'limits',
];
const HOST_KEYS = ['app', 'data', 'cpu', 'memoryMiB', 'gpu', 'model'];
const REF_KEYS = ['id', 'version', 'digest'];

function fail(message) {
  return new StationError('PACKAGE', message);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value, keys) {
  if (!isPlainObject(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function requireShape(value, keys, label) {
  if (!hasExactKeys(value, keys)) throw fail(`${label} must have exactly the fields ${keys.join(', ')}`);
}

function isSlug(value) {
  return typeof value === 'string' && SLUG.test(value);
}

// Mapping keys and scope names additionally exclude prototype-related words.
function isName(value) {
  return isSlug(value) && !RESERVED_NAMES.has(value);
}

function isVersion(value) {
  return typeof value === 'string' && VERSION.test(value);
}

function isInteger(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function jsonBytes(value, label) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    throw fail(`${label} is not serializable JSON`);
  }
  if (typeof text !== 'string') throw fail(`${label} is not serializable JSON`);
  return Buffer.byteLength(text, 'utf8');
}

function jsonClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function requireSchema(schema, label) {
  try {
    validateSchema(schema);
  } catch (error) {
    if (error instanceof StationError && error.code === 'SCHEMA') {
      throw new StationError('SCHEMA', `${label}: ${error.message}`);
    }
    throw error;
  }
}

function mapping(value, label, min) {
  if (!isPlainObject(value)) throw fail(`${label} must be an object`);
  const names = Object.keys(value);
  if (names.length < min || names.length > MAX_ENTRIES) {
    throw fail(`${label} must name ${min} to ${MAX_ENTRIES} entries`);
  }
  if (!names.every(isName)) throw fail(`${label} names must be lowercase slugs`);
  return names.map((name) => [name, value[name]]);
}

function requireTitle(title) {
  if (typeof title !== 'string' || !title.isWellFormed() || UNPRINTABLE.test(title) || title.trim() === '') {
    throw fail('title must be printable text');
  }
  const length = [...title].length;
  if (length < 1 || length > MAX_TITLE) throw fail(`title must be 1 to ${MAX_TITLE} characters`);
}

function requireHosts(hosts) {
  requireShape(hosts, HOST_KEYS, 'hosts');
  if (hosts.app !== null) {
    requireShape(hosts.app, ['id', 'version'], 'hosts.app');
    if (!isSlug(hosts.app.id) || !isVersion(hosts.app.version)) {
      throw fail('hosts.app must name an application slug and numeric version');
    }
  }
  if (!Array.isArray(hosts.data) || hosts.data.length > MAX_ENTRIES ||
      new Set(hosts.data).size !== hosts.data.length || !hosts.data.every(isName)) {
    throw fail(`hosts.data must list up to ${MAX_ENTRIES} unique data scope slugs`);
  }
  if (!isInteger(hosts.cpu, 1, 128)) throw fail('hosts.cpu must be an integer from 1 to 128');
  if (!isInteger(hosts.memoryMiB, 16, 262144)) throw fail('hosts.memoryMiB must be an integer from 16 to 262144');
  if (typeof hosts.gpu !== 'boolean') throw fail('hosts.gpu must be a boolean');
  if (hosts.model !== null && !isSlug(hosts.model)) throw fail('hosts.model must be null or a model ID slug');
}

function requireSource(source) {
  if (typeof source !== 'string' || source.length === 0 || source.length > MAX_SOURCE_BYTES) {
    throw fail('source must be one non-empty JavaScript string of at most 48 KiB');
  }
  if (source.includes('\0')) throw fail('source must not contain NUL characters');
  if (!source.isWellFormed()) throw fail('source must be well-formed Unicode text');
  if (Buffer.byteLength(source, 'utf8') > MAX_SOURCE_BYTES) {
    throw fail('source must be one non-empty JavaScript string of at most 48 KiB');
  }
}

function sourceDigest(source) {
  return crypto.createHash('sha256').update(Buffer.from(source, 'utf8')).digest('hex');
}

function canonicalSignature(signature) {
  if (typeof signature !== 'string' || signature.length > 128) return false;
  const bytes = Buffer.from(signature, 'base64');
  return bytes.length === SIGNATURE_BYTES && bytes.toString('base64') === signature;
}

export function isPackageRef(value) {
  return hasExactKeys(value, REF_KEYS) && isSlug(value.id) && isVersion(value.version) &&
    typeof value.digest === 'string' && DIGEST.test(value.digest);
}

export function validatePackageManifest(manifest) {
  if (!isPlainObject(manifest)) throw fail('the package manifest must be an object');
  if (jsonBytes(manifest, 'the package manifest') > MAX_MANIFEST_BYTES) {
    throw fail('the package manifest exceeds 24 KiB');
  }
  requireShape(manifest, MANIFEST_KEYS, 'the package manifest');
  if (!isSlug(manifest.id)) throw fail('id must be a lowercase slug of at most 64 characters');
  if (!isVersion(manifest.version)) throw fail('version must be numeric major.minor.patch');
  requireTitle(manifest.title);
  if (manifest.role !== 'agent' && manifest.role !== 'worker') throw fail('role must be agent or worker');
  if (manifest.runtime !== 'quickjs-v1' && !(manifest.runtime === PLANNER_RUNTIME && manifest.role === 'agent')) {
    throw fail('choose quickjs-v1 or the agent-only quickjs-planner-v1 runtime');
  }
  if (manifest.checkpoint !== 1) throw fail('checkpoint must be 1');

  for (const [name, operation] of mapping(manifest.operations, 'operations', 1)) {
    requireShape(operation, ['input', 'output'], `operation ${name}`);
    requireSchema(operation.input, `operation ${name} input`);
    requireSchema(operation.output, `operation ${name} output`);
  }
  requireSchema(manifest.state, 'state');
  requireHosts(manifest.hosts);
  if (manifest.runtime === PLANNER_RUNTIME && manifest.hosts.model !== null) throw fail('planner missions require no model');

  const commands = mapping(manifest.commands, 'commands', 0);
  for (const [name, command] of commands) {
    requireShape(command, ['mode', 'input', 'output'], `command ${name}`);
    if (command.mode !== 'read' && command.mode !== 'write') throw fail(`command ${name} mode must be read or write`);
    requireSchema(command.input, `command ${name} input`);
    requireSchema(command.output, `command ${name} output`);
  }
  const delegates = mapping(manifest.delegates, 'delegates', 0);
  for (const [alias, delegate] of delegates) {
    requireShape(delegate, ['ref', 'operation', 'input', 'output'], `delegate ${alias}`);
    if (!isPackageRef(delegate.ref)) throw fail(`delegate ${alias} needs an exact package reference`);
    if (!isName(delegate.operation)) throw fail(`delegate ${alias} operation must be a lowercase slug`);
    requireSchema(delegate.input, `delegate ${alias} input`);
    requireSchema(delegate.output, `delegate ${alias} output`);
  }

  requireShape(manifest.limits, ['turns', 'scriptMs'], 'limits');
  if (!isInteger(manifest.limits.turns, 1, 24)) throw fail('limits.turns must be an integer from 1 to 24');
  if (!isInteger(manifest.limits.scriptMs, 10, 250)) throw fail('limits.scriptMs must be an integer from 10 to 250');

  if (manifest.role === 'worker') {
    if (commands.some(([, command]) => command.mode !== 'read')) throw fail('a worker package may use read commands only');
    if (delegates.length > 0) throw fail('a worker package cannot delegate');
  }
  return manifest;
}

export function signAgentPackage({ manifest, source, privateKey } = {}) {
  if (!(privateKey instanceof crypto.KeyObject) || privateKey.type !== 'private' ||
      privateKey.asymmetricKeyType !== 'ed25519') {
    throw fail('sign the package with an Ed25519 private KeyObject');
  }
  validatePackageManifest(manifest);
  requireSource(source);
  const payload = {
    type: PACKAGE_TYPE,
    version: 1,
    manifest: jsonClone(manifest),
    source,
    sourceDigest: sourceDigest(source),
    publisher: crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).toString('base64'),
  };
  const signature = crypto.sign(null, Buffer.from(canonical(payload), 'utf8'), privateKey).toString('base64');
  const record = { payload, signature };
  // Apply the receiver's checks, including the serialized size bound, before release.
  verifyAgentPackage(record);
  return record;
}

export function verifyAgentPackage(record, expectedPublisherPin) {
  if (expectedPublisherPin !== undefined &&
      (typeof expectedPublisherPin !== 'string' || !DIGEST.test(expectedPublisherPin))) {
    throw fail('the expected publisher pin must be a lowercase SHA-256 fingerprint');
  }
  if (!isPlainObject(record)) throw fail('the package must be a signed record');
  if (jsonBytes(record, 'the package') > MAX_PACKAGE_BYTES) throw fail('the serialized package exceeds 96 KiB');
  requireShape(record, RECORD_KEYS, 'the signed package');
  if (!canonicalSignature(record.signature)) throw fail('the package signature encoding is invalid');
  const payload = record.payload;
  requireShape(payload, PAYLOAD_KEYS, 'the package payload');
  if (payload.type !== PACKAGE_TYPE || payload.version !== 1) throw fail('the package type or version is unsupported');

  let publisherKey;
  try {
    publisherKey = publicKeyFromWire(payload.publisher, 'ed25519');
  } catch {
    throw fail('the package publisher key is invalid');
  }
  const publisherPin = keyFingerprint(publisherKey);
  if (expectedPublisherPin !== undefined && publisherPin !== expectedPublisherPin) {
    throw fail('the package publisher differs from the approved publisher');
  }
  try {
    verifySignedRecord(record, publisherKey);
  } catch {
    throw fail('the package signature verification failed');
  }

  requireSource(payload.source);
  if (typeof payload.sourceDigest !== 'string' || payload.sourceDigest !== sourceDigest(payload.source)) {
    throw fail('the package source digest does not match its source');
  }
  validatePackageManifest(payload.manifest);
  return {
    manifest: jsonClone(payload.manifest),
    source: payload.source,
    ref: { id: payload.manifest.id, version: payload.manifest.version, digest: recordDigest(record) },
    publisherPin,
  };
}
