import fs from 'node:fs';
import path from 'node:path';
import { keysAre } from '../backup-records.js';
import { recordDigest } from '../custody.js';
import { editOperator, openOperator, queueRun } from '../operator-store.js';
import { isDigest, isSlug } from '../platform/contracts.js';
import { installedPackage, installPackage } from '../platform/store.js';
import { StationError, writeAtomic } from '../station.js';
import { withStationLock } from '../station-lock.js';
import { signSharedBundle, verifySharedBundle } from './share-bundle.js';

const FILE = 'shared-catalog.json';
const VERSION = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;
const fail = (message, code = 'SHARING') => { throw new StationError(code, message); };

function catalog(op) {
  if (!op.identity.has(FILE)) return { format: 1, trust: {}, entries: {} };
  const record = op.identity.readEnvelope(FILE, 'SHARING', 'private bundle catalog');
  if (!op.identity.verifies(record) || record.payload.format !== 1) fail('Restore the signed private bundle catalog.');
  return record.payload;
}

function save(op, state) {
  const text = JSON.stringify(op.identity.sign(state));
  if (Buffer.byteLength(text) > 512 * 1024) fail('The private catalog has reached its storage limit.');
  writeAtomic(op.identity.file(FILE), text, 0o600);
}

function publisher(value) {
  if (!isDigest(value)) fail('Supply the independently verified publisher fingerprint.', 'SHARING_TRUST');
  return value;
}

function releaseKey(pin, id, version) {
  if (!isSlug(id) || typeof version !== 'string' || !VERSION.test(version)) fail('Choose the bundle ID and exact version.');
  return recordDigest([publisher(pin), id, version]);
}

function checkTrust(state, op, pin, { publishing = false } = {}) {
  publisher(pin);
  const trust = state.trust[pin];
  if (trust?.revokedAt) fail('This publisher key has been revoked on the Station.', 'SHARING_TRUST');
  if (publishing && pin !== op.pin && !trust) fail('Approve this publisher for the private catalog first.', 'SHARING_TRUST');
}

function bundleFile(op, digest) {
  if (!isDigest(digest)) fail('Choose a verified bundle digest.');
  return path.join(op.storage, 'shared-bundles', digest + '.json');
}

function entryFor(state, { publisherPin, id, version }) {
  const entry = state.entries[releaseKey(publisherPin, id, version)];
  if (!entry) fail('Choose an exact bundle from the private catalog.');
  return entry;
}

function readBundle(op, state, key) {
  const entry = entryFor(state, key);
  checkTrust(state, op, entry.publisherPin);
  let record;
  try {
    const file = bundleFile(op, entry.digest);
    if (fs.statSync(file).size > 1024 * 1024) throw Error('size');
    record = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { fail('The catalog bundle is missing or damaged.'); }
  const verified = verifySharedBundle(record, entry.publisherPin);
  if (verified.digest !== entry.digest || verified.definition.id !== entry.id || verified.definition.version !== entry.version) {
    fail('The catalog bundle no longer matches its signed publication.');
  }
  return { record, verified, entry };
}

function inspect({ publisherPin, definition, digest, packages }) {
  return { protocol: 1, ...definition, publisherPin, digest,
    packages: packages.map(({ ref, publisherPin, manifest }) => ({ ref, publisherPin, manifest })) };
}

function register(op, state, record, verified, installed) {
  const info = inspect(verified);
  const key = releaseKey(info.publisherPin, info.id, info.version);
  const prior = state.entries[key];
  if (prior && prior.digest !== info.digest) fail('This publisher already registered different bytes for this exact version.', 'SHARING_VERSION');
  const file = bundleFile(op, info.digest);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (fs.existsSync(file)) {
    const contents = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (recordDigest(contents) !== info.digest) fail('Restore the original bundle before registering it.');
  } else writeAtomic(file, JSON.stringify(record), 0o600, { exclusive: true });
  const packages = info.packages.map(({ ref, publisherPin, manifest }) => ({ ref, publisherPin, hosts: manifest.hosts,
    operations: Object.keys(manifest.operations), commands: Object.keys(manifest.commands) }));
  const entry = { ...info, packages, publishedAt: prior?.publishedAt ?? new Date().toISOString(), installed: installed || prior?.installed === true };
  state.entries[key] = entry;
  return entry;
}

export async function sharingAction(root, action, data) {
  if (action === 'share-inspect') return inspect(verifySharedBundle(data.record, publisher(data.publisherPin)));
  const op = openOperator(root);
  if (action === 'share-build') {
    if (!keysAre(data, ['definition', 'packages']) || !Array.isArray(data.packages) || data.packages.length < 1 || data.packages.length > 8) {
      fail('Choose the exact installed packages and app entry operation.');
    }
    return signSharedBundle(op.identity, data.definition, data.packages.map((ref) => installedPackage(op, ref).record));
  }
  if (action === 'share-list') {
    const state = catalog(op);
    return { protocol: 1, publishers: Object.values(state.trust), entries: Object.values(state.entries).map((entry) => ({
      ...entry, revoked: Boolean(state.trust[entry.publisherPin]?.revokedAt),
    })) };
  }
  if (action === 'share-read') return readBundle(op, catalog(op), data).record;
  return withStationLock(op.identity.file(FILE), async () => {
    const state = catalog(op);
    if (action === 'share-launch') {
      const { entry, verified } = readBundle(op, state, data);
      if (!entry.installed || !isSlug(data.project)) fail('Install the exact bundle version and choose its approved local project first.');
      const { ref, operation } = verified.definition.entry;
      return editOperator(root, (station, config) => queueRun(station, config, { kind: 'agent', protected: data.protected === true,
        input: { ref, operation, project: data.project, input: data.input, initialState: data.initialState, budget: data.budget } }));
    }
    let result;
    if (action === 'share-trust' || action === 'share-revoke') {
      const pin = publisher(data.publisherPin);
      const previous = state.trust[pin];
      if (action === 'share-trust' && previous?.revokedAt) fail('Verify and approve the replacement publisher key.', 'SHARING_TRUST');
      result = { publisherPin: pin, trustedAt: previous?.trustedAt ?? new Date().toISOString(),
        ...(action === 'share-revoke' ? { revokedAt: previous?.revokedAt ?? new Date().toISOString() } : {}) };
      state.trust[pin] = result;
    } else if (['share-publish', 'share-install'].includes(action)) {
      const verified = verifySharedBundle(data.record, publisher(data.publisherPin));
      checkTrust(state, op, verified.publisherPin, { publishing: action === 'share-publish' });
      result = register(op, state, data.record, verified, action === 'share-install');
      if (action === 'share-install') for (const [index, item] of verified.packages.entries()) {
        installPackage(op, data.record.payload.packages[index], item.publisherPin);
      }
    } else fail('Choose a private bundle operation.');
    save(op, state);
    return result;
  }, { waitMs: 2000 });
}
