import { Buffer } from 'node:buffer';
import { keysAre } from '../backup-records.js';
import { recordDigest } from '../custody.js';
import { isDigest, isSlug, same } from '../platform/contracts.js';
import { isPackageRef, verifyAgentPackage } from '../platform/packages.js';
import { publicKeyFromWire, StationError } from '../station.js';
import { verifySignedRecord, keyFingerprint } from '../bridge-crypto.js';

export const SHARED_BUNDLE_TYPE = 'superagent-shared-bundle';
export const SHARED_BUNDLE_FORMAT = 1;
export const SHARED_BUNDLE_LIMITS = Object.freeze({
  bundleBytes: 1024 * 1024, definitionBytes: 4096, maxPackages: 8, text: 120,
});

const L = SHARED_BUNDLE_LIMITS;
const RECORD_KEYS = ['payload', 'signature'];
const PAYLOAD_KEYS = ['type', 'format', 'publisherKey', 'definition', 'packages'];
const DEFINITION_KEYS = ['id', 'version', 'title', 'author', 'license', 'kind', 'entry'];
const ENTRY_KEYS = ['ref', 'operation'];
const SEMVER = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const LICENSE = /^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/;
const PRINTABLE = /^[^\p{C}\p{Zl}\p{Zp}]+$/u;

const fail = (message) => { throw new StationError('SHARE_BUNDLE', message); };
const check = (ok, message) => { if (!ok) fail(message); };

// Enforce the byte bound and verify a plain JSON copy.
function bounded(value, maxBytes, label) {
  let text;
  try { text = JSON.stringify(value); } catch { fail(`${label} is not JSON-serializable`); }
  check(typeof text === 'string' && text.length <= maxBytes && Buffer.byteLength(text, 'utf8') <= maxBytes,
    `${label} must be JSON within ${maxBytes} bytes`);
  return JSON.parse(text);
}

function printable(v, label) {
  check(typeof v === 'string' && v.length > 0 && v.length <= L.text * 2 && [...v].length <= L.text
    && v === v.trim() && PRINTABLE.test(v), `${label} must be 1-${L.text} printable characters`);
}

function checkDefinition(d) {
  bounded(d, L.definitionBytes, 'definition');
  check(keysAre(d, DEFINITION_KEYS), 'Provide the bundle ID, version, title, author, license, kind and entry.');
  check(isSlug(d.id), 'Choose a lowercase bundle ID.');
  check(typeof d.version === 'string' && SEMVER.test(d.version), 'definition.version must be MAJOR.MINOR.PATCH');
  printable(d.title, 'definition.title');
  printable(d.author, 'definition.author');
  check(typeof d.license === 'string' && LICENSE.test(d.license), 'definition.license must be a compact license identifier');
  check(d.kind === 'agent' || d.kind === 'app', 'definition.kind must be agent or app');
  check(keysAre(d.entry, ENTRY_KEYS), 'Choose the entry package and approved operation.');
  check(isPackageRef(d.entry.ref), 'definition.entry.ref must be an exact package reference');
  check(isSlug(d.entry.operation), 'Choose a registered entry operation.');
}

// Cheap, closed-shape checks that run before any signature or package verification.
function checkShape(payload) {
  check(keysAre(payload, PAYLOAD_KEYS), 'Supply the signed bundle metadata and packages.');
  check(payload.type === SHARED_BUNDLE_TYPE && payload.format === SHARED_BUNDLE_FORMAT, 'unsupported type or format');
  check(typeof payload.publisherKey === 'string' && payload.publisherKey.length > 0 && payload.publisherKey.length <= 128,
    'publisherKey must be a wire public key');
  checkDefinition(payload.definition);
  check(Array.isArray(payload.packages) && payload.packages.length >= 1 && payload.packages.length <= L.maxPackages,
    `Choose one to ${L.maxPackages} verified packages.`);
  check(payload.definition.kind !== 'agent' || payload.packages.length === 1, 'A standalone SuperAgent bundle has one package.');
}

function link(definition, packages) {
  const ids = new Set();
  for (const p of packages) {
    const id = p?.manifest?.id;
    check(typeof id === 'string' && !ids.has(id), `package id ${JSON.stringify(id)} is missing or duplicated`);
    ids.add(id);
  }
  const target = packages.find((p) => same(p.ref, definition.entry.ref));
  check(target, 'definition.entry.ref does not match the id, version and digest of an included package');
  check(target.manifest.role === 'agent', 'Choose an agent package for the entry operation.');
  check(Object.hasOwn(target.manifest.operations, definition.entry.operation), 'The agent package does not define the entry operation.');
}

export function verifySharedBundle(record, publisherPin) {
  check(isDigest(publisherPin), 'Supply the independently verified publisher fingerprint.');
  const rec = bounded(record, L.bundleBytes, 'record');
  check(keysAre(rec, RECORD_KEYS) && typeof rec.signature === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(rec.signature) &&
    Buffer.from(rec.signature, 'base64').toString('base64') === rec.signature,
    'Supply a bundle with its Ed25519 signature.');
  const { payload } = rec;
  checkShape(payload);

  let key;
  try { key = publicKeyFromWire(payload.publisherKey, 'ed25519'); } catch { fail('The publisher key is invalid.'); }
  check(keyFingerprint(key) === publisherPin, 'The bundle publisher does not match the verified fingerprint.');
  let signed = false;
  try { signed = Boolean(verifySignedRecord(rec, key)); } catch { signed = false; }
  check(signed, 'publisher signature is invalid');

  const packages = payload.packages.map((p, i) => {
    try { return verifyAgentPackage(p); } catch (error) { return fail(`packages[${i}]: ${error?.message ?? 'invalid package'}`); }
  });
  link(payload.definition, packages);

  return Object.freeze({
    publisherPin,
    definition: Object.freeze({ ...payload.definition, entry: Object.freeze({ ...payload.definition.entry }) }),
    digest: recordDigest(rec),
    packages: Object.freeze(packages),
  });
}

export function signSharedBundle(identity, definition, packages) {
  check(identity && typeof identity.sign === 'function' && typeof identity.publicKeyB64 === 'string',
    'identity must provide publicKeyB64 and sign()');
  const payload = bounded({
    type: SHARED_BUNDLE_TYPE, format: SHARED_BUNDLE_FORMAT,
    publisherKey: identity.publicKeyB64, definition, packages,
  }, L.bundleBytes - 4096, 'payload');
  checkShape(payload);
  const record = identity.sign(payload);
  verifySharedBundle(record, keyFingerprint(publicKeyFromWire(identity.publicKeyB64, 'ed25519')));
  return record;
}
