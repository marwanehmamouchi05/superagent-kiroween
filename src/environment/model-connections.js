import path from 'node:path';
import { isSlug } from '../platform/contracts.js';
import { createModelProvider } from '../platform/model-provider.js';
import { StationError, writeAtomic } from '../station.js';
import { withStationLock } from '../station-lock.js';

const FILE = 'model-connections.json';
const ALLOWED = new Set(['id', 'provider', 'model', 'endpoint', 'weights', 'chatTemplate', 'jsonSchema',
  'instructions', 'keyEnvironment', 'cache']);

function fail(message) { throw new StationError('MODEL_CONNECTION', message); }

function profiles(op) {
  if (!op.identity.has(FILE)) return {};
  const record = op.identity.readEnvelope(FILE, 'MODEL_CONNECTION', 'model connections');
  if (!op.identity.verifies(record) || record.payload.version !== 1) fail('Restore the signed model settings.');
  return record.payload.profiles;
}

export function stationModelProvider(op, data) {
  if (!isSlug(data?.id) || data.id in Object.prototype) fail('Choose a distinct model profile ID.');
  return createModelProvider(data, { receiptDir: path.join(op.storage, 'model-receipts', data.id) });
}

export function savedModelProviders(op, supplied = []) {
  const selected = new Map(supplied.map((provider) => [provider.id, provider]));
  for (const entry of Object.values(profiles(op))) {
    try {
      const provider = stationModelProvider(op, entry.profile);
      if (selected.size < 8 && !selected.has(provider.id) && provider.digest === entry.digest) selected.set(provider.id, provider);
    } catch { /* A missing local credential leaves that profile disconnected. */ }
  }
  return [...selected.values()];
}

export function listModelConnections(op) {
  return Object.values(profiles(op)).map(({ profile, digest }) => {
    const local = profile.provider === 'llama';
    return { id: profile.id, model: profile.model, provider: profile.provider, digest,
      location: local ? profile.endpoint : profile.provider === 'openai' ? 'https://api.openai.com' : 'https://api.anthropic.com',
      billing: local ? 'local' : 'api', active: op.platform?.models.get(profile.id)?.digest === digest };
  });
}

export async function modelConnectionAction(op, action, data) {
  if (action === 'model-connections') return listModelConnections(op);
  if (action === 'model-test') {
    const saved = profiles(op);
    const entry = Object.hasOwn(saved, data.id) ? saved[data.id] : null;
    const provider = op.platform?.models.get(data.id) ?? (entry && stationModelProvider(op, entry.profile));
    if (!provider) fail('Connect an approved model before testing it.');
    if (!provider.testConnection) fail('Use the runtime’s connection check for this loaded model.');
    return { id: provider.id, digest: provider.digest, ...await provider.testConnection() };
  }
  return withStationLock(op.identity.file(FILE), () => {
    const saved = profiles(op);
    if (action === 'model-disconnect') {
      if (!isSlug(data.id) || data.id in Object.prototype) fail('Choose a connected profile.');
      const digest = saved[data.id]?.digest ?? op.platform?.models.get(data.id)?.digest;
      if (!digest || digest !== data.digest) fail('Refresh the exact model profile before disconnecting it.');
      delete saved[data.id];
      writeAtomic(op.identity.file(FILE), JSON.stringify(op.identity.sign({ version: 1, profiles: saved })), 0o600);
      if (op.platform?.models.get(data.id)?.digest === digest) op.platform.models.delete(data.id);
      return { id: data.id, removed: true };
    }
    if (action !== 'model-save' || !data || Object.keys(data).some((key) => !ALLOWED.has(key))) {
      fail('Save a model configuration using a Station credential reference.');
    }
    if (data.keyEnvironment !== undefined && data.keyEnvironment !== (data.provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY') &&
        !/^SUPERAGENT_MODEL_[A-Z0-9_]{1,47}$/.test(data.keyEnvironment)) {
      fail('Use the provider’s default credential variable or a dedicated SUPERAGENT_MODEL_ variable.');
    }
    const provider = stationModelProvider(op, data);
    const prior = saved[provider.id];
    if (prior && (prior.digest !== provider.digest || prior.profile.endpoint !== data.endpoint)) {
      fail('Use a new profile ID for a different model, location, weights, or instructions.');
    }
    if ((!prior && Object.keys(saved).length >= 8) || (op.platform?.models.size >= 8 && !op.platform.models.has(provider.id))) {
      fail('Disconnect an unused model profile before adding another.');
    }
    const running = op.platform?.models.get(provider.id);
    if (running && running.digest !== provider.digest) fail('A different model already uses this profile ID.');
    saved[provider.id] = { profile: structuredClone(data), digest: provider.digest };
    writeAtomic(op.identity.file(FILE), JSON.stringify(op.identity.sign({ version: 1, profiles: saved })), 0o600);
    op.platform?.models.set(provider.id, provider);
    return { id: provider.id, digest: provider.digest, saved: true };
  }, { waitMs: 1500 });
}
