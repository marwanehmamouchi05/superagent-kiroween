import { keysAre, matches, BACKUP_ID, SHA256 } from './backup-records.js';
import { verifySignedRecord } from './bridge-crypto.js';
import { requireCapability, validateCapabilityInput, validateCapabilityOutput } from './capability-registry.js';
import { recordDigest } from './custody.js';
import { canonical, publicKeyFromWire, StationError } from './station.js';

export const CAPABILITY_JOB = 'capability-mission';
export const CATALOG = 'backup.catalog.v1';
export const RESTORE = 'backup.restore.sqlite.v1';
export const SEARCH = 'library.search.v1';
export const RUN_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const END_STATES = Object.freeze(['verified', 'completed', 'unverified', 'cancelled']);
const ATTEMPT_STATES = new Set(['offline', 'declined', 'returned', 'no-finding', 'reclaimed', 'superseded']);

function fail(message) {
  throw new StationError('CAPABILITY', message);
}

export function validateMission(kind, input) {
  if (kind === 'search') return validateCapabilityInput(SEARCH, input);
  if (kind !== 'restore' || !keysAre(input, ['project', 'probe', 'report'])) fail('Choose a restore or library search mission.');
  validateCapabilityInput(RESTORE, { ...input, backupId: 'validation', checksum: '0'.repeat(64) });
  return input;
}

export function checkCapabilityVisa(visa) {
  if (visa.job !== CAPABILITY_JOB) return visa.capability === undefined;
  const cap = visa.capability;
  if (visa.version < 3 || !visa.returnOnExpiry || visa.settlement ||
      !keysAre(cap, ['missionId', 'passport', 'id', 'input']) || !matches(RUN_ID, cap.missionId) ||
      !matches(SHA256, cap.passport)) return false;
  validateCapabilityInput(cap.id, cap.input);
  return canonical(visa.ops) === canonical([requireCapability(cap.id).operation]);
}

export function requireCapabilityState(state) {
  const fields = ['version', 'mission', 'pins', 'attempts', 'visas', 'findings', 'pending', 'stage', 'outcome'];
  if (!keysAre(state, fields) || state.version !== 1 || !keysAre(state.mission, ['kind', 'input']) ||
      !Array.isArray(state.pins) || state.pins.length > 12 || new Set(state.pins).size !== state.pins.length ||
      state.pins.some((pin) => !matches(SHA256, pin)) || !Array.isArray(state.attempts) || state.attempts.length > 64 ||
      state.attempts.some((entry) => !keysAre(entry, ['pin', 'target', 'status', 'code']) ||
        !matches(SHA256, entry.pin) || !matches(BACKUP_ID, entry.target) || !ATTEMPT_STATES.has(entry.status) ||
        typeof entry.code !== 'string' || !/^[A-Z0-9_-]{1,40}$/.test(entry.code)) ||
      !Array.isArray(state.visas) || state.visas.length > 15 || state.visas.some((visa) =>
        !keysAre(visa, ['payload', 'signature']) || visa.payload?.job !== CAPABILITY_JOB || !checkCapabilityVisa(visa.payload)) ||
      !Array.isArray(state.findings) || state.findings.length > 15 ||
      state.findings.some((result) => !keysAre(result, ['payload', 'signature']) || result.payload?.type !== 'capability-finding') ||
      (state.pending !== null && (!keysAre(state.pending, ['pin', 'target', 'visa']) ||
        !matches(SHA256, state.pending.pin) || !matches(BACKUP_ID, state.pending.target) ||
        canonical(state.pending.visa) !== canonical(state.visas.at(-1)))) ||
      (state.stage !== null && (!keysAre(state.stage, ['permit', 'committedAt']) || !matches(SHA256, state.stage.permit) ||
        !Number.isFinite(Date.parse(state.stage.committedAt)) || !state.pending || state.stage.permit !== recordDigest(state.pending.visa))) ||
      (state.outcome !== null && (!END_STATES.includes(state.outcome) || state.pending !== null))) {
    throw new StationError('CHECKPOINT', 'The capability mission checkpoint is malformed.');
  }
  validateMission(state.mission.kind, state.mission.input);
  return state;
}

export function checkCapabilityLeg(checkpoint, passport, visa, permit) {
  const state = requireCapabilityState(checkpoint.capability);
  if (checkpoint.complete || !state.pending || permit !== recordDigest(state.pending.visa) ||
      visa.capability.missionId !== checkpoint.missionId || visa.capability.passport !== recordDigest(passport)) {
    throw new StationError('VISA', 'The capability Visa belongs to a different mission or visit.');
  }
}

export function verifyCapabilityFinding(record, visa) {
  const expected = visa?.payload;
  const key = publicKeyFromWire(expected?.receiverPublicKey ?? record?.payload?.station, 'ed25519');
  const body = verifySignedRecord(record, key);
  if (!keysAre(body, ['type', 'version', 'agentId', 'terms', 'station', 'permit', 'completedAt', 'result']) ||
      body.type !== 'capability-finding' || body.version !== 1 || !matches(RUN_ID, body.agentId) ||
      typeof body.station !== 'string' || !matches(SHA256, body.permit) || !Number.isFinite(Date.parse(body.completedAt)) ||
      !keysAre(body.terms, ['missionId', 'passport', 'id', 'input']) ||
      !matches(SHA256, body.terms.passport) || !matches(RUN_ID, body.terms.missionId) ||
      (expected && (body.agentId !== expected.agentId || body.station !== expected.receiverPublicKey ||
        body.permit !== recordDigest(visa) || canonical(body.terms) !== canonical(expected.capability) ||
        Date.parse(body.completedAt) >= Date.parse(expected.expiresAt)))) {
    fail('The finding does not match its signed capability Visa.');
  }
  validateCapabilityInput(body.terms.id, body.terms.input);
  validateCapabilityOutput(body.terms.id, body.terms.input, body.result);
  return body;
}

export function capabilityFindingFor(checkpoint, visa) {
  const permit = recordDigest(visa);
  const finding = checkpoint.capability.findings.find((record) => record.payload.permit === permit);
  if (finding) verifyCapabilityFinding(finding, visa);
  return finding;
}

export function checkCapabilityReturn(before, after, permit) {
  const previous = requireCapabilityState(before.capability);
  const incoming = requireCapabilityState(after.capability);
  const visa = previous.pending?.visa;
  if (!visa || recordDigest(visa) !== permit || after.complete || incoming.outcome !== null ||
      ['mission', 'pins', 'attempts', 'visas', 'pending'].some((key) => canonical(previous[key]) !== canonical(incoming[key])) ||
      incoming.findings.length < previous.findings.length || incoming.findings.length > previous.findings.length + 1 ||
      canonical(incoming.findings.slice(0, previous.findings.length)) !== canonical(previous.findings)) {
    throw new StationError('CHECKPOINT', 'The capability return would change the approved itinerary.');
  }
  const finding = capabilityFindingFor(after, visa);
  if (incoming.findings.length > previous.findings.length && incoming.findings.at(-1) !== finding) {
    fail('The returned finding belongs to another visit.');
  }
  return finding;
}
