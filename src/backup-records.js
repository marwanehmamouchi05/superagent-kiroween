import { verifySignedRecord } from './bridge-crypto.js';
import { recordDigest } from './custody.js';
import { canonical, publicKeyFromWire, StationError } from './station.js';

export const BACKUP_JOB = 'backup-finder';
export const MAX_BACKUP_STATIONS = 8;
export const MAX_BACKUPS = 12;
export const OFFER_TTL_MS = 120000;
export const BACKUP_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const SHA256 = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const REPORTS = ['match-only', 'match-and-digest'];
const ROUTE_STATES = ['selected', 'offline', 'declined', 'reclaimed', 'returned', 'expired', 'unavailable'];

export function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function matches(pattern, value) {
  return typeof value === 'string' && pattern.test(value);
}

export function keysAre(value, keys) {
  return isRecord(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export function validBackupList(backups) {
  return Array.isArray(backups) && backups.length <= MAX_BACKUPS &&
    new Set(backups.map((entry) => entry?.backupId)).size === backups.length &&
    backups.every((entry) => keysAre(entry, ['backupId', 'expected', 'copies']) &&
      matches(BACKUP_ID, entry.backupId) && matches(SHA256, entry.expected) &&
      Array.isArray(entry.copies) && entry.copies.length > 0 && entry.copies.length <= MAX_BACKUP_STATIONS &&
      new Set(entry.copies).size === entry.copies.length && entry.copies.every((pin) => matches(SHA256, pin)));
}

export function backupOperation(scope) {
  return scope.operation === 'catalog' ? 'backup-catalog' : 'backup-verify';
}

export function validBackupScope(scope) {
  if (!matches(BACKUP_ID, scope?.project)) return false;
  if (scope.operation === 'catalog') return keysAre(scope, ['operation', 'project']);
  return keysAre(scope, ['operation', 'project', 'backupId', 'expected', 'report']) &&
    scope.operation === 'verify' && matches(BACKUP_ID, scope.backupId) &&
    matches(SHA256, scope.expected) && REPORTS.includes(scope.report);
}

export function validBackupVisa(visa) {
  if (!isRecord(visa)) return false;
  if (visa.job !== BACKUP_JOB) return visa.backup === undefined;
  const terms = visa.backup;
  return visa.version >= 3 && visa.returnOnExpiry && !visa.settlement &&
    keysAre(terms, ['missionId', 'passport', 'scope']) && matches(UUID, terms.missionId) &&
    matches(SHA256, terms.passport) && validBackupScope(terms.scope) &&
    Array.isArray(visa.ops) && visa.ops.length === 1 && visa.ops[0] === backupOperation(terms.scope);
}

export function verifyBackupOffer(record, key, { station, project, now = Date.now() }) {
  const body = verifySignedRecord(record, key);
  const expires = Date.parse(body.expiresAt);
  const base = ['type', 'version', 'station', 'project', 'operation', 'expiresAt'];
  const catalog = body.operation === 'catalog' && keysAre(body, base);
  const archive = body.operation === 'verify' && keysAre(body, [...base, 'backupIds']) &&
    Array.isArray(body.backupIds) && body.backupIds.length > 0 && body.backupIds.length <= MAX_BACKUPS &&
    new Set(body.backupIds).size === body.backupIds.length && body.backupIds.every((id) => matches(BACKUP_ID, id));
  if ((!catalog && !archive) || body.type !== 'backup-offer' || body.version !== 1 ||
      body.station !== station || body.project !== project || !matches(BACKUP_ID, project) ||
      !(expires > now && expires <= now + OFFER_TTL_MS)) {
    throw new StationError('BACKUP_OFFER', 'The Station offer is invalid or expired.');
  }
  return body;
}

export function assertNarrowerScope(requested, scope) {
  if (!validBackupScope(requested) || !validBackupScope(scope) ||
      canonical({ ...scope, ...(scope.operation === 'verify' ? { report: requested.report } : {}) }) !== canonical(requested) ||
      (requested.report === 'match-only' && scope.report !== 'match-only')) {
    throw new StationError('VISA', 'The offered Visa changes the requested backup action.');
  }
  return scope.report !== requested.report;
}

function validResult(body) {
  const base = ['type', 'version', 'agentId', 'missionId', 'passport', 'station', 'permit', 'completedAt', 'scope'];
  if (body?.type !== 'backup-result' || body.version !== 1 || !matches(UUID, body.agentId) ||
      !matches(UUID, body.missionId) || !matches(SHA256, body.passport) || !matches(SHA256, body.permit) ||
      typeof body.station !== 'string' || !Number.isFinite(Date.parse(body.completedAt)) || !validBackupScope(body.scope)) return false;
  if (body.scope.operation === 'catalog') return keysAre(body, [...base, 'backups']) && validBackupList(body.backups);
  if (body.matched === null) return keysAre(body, [...base, 'matched']);
  const withDigest = body.scope.report === 'match-and-digest';
  return typeof body.matched === 'boolean' && keysAre(body, [...base, 'matched', ...(withDigest ? ['observed'] : [])]) &&
    (!withDigest || (matches(SHA256, body.observed) && body.matched === (body.observed === body.scope.expected)));
}

export function verifyBackupResult(record, { agentId, missionId, passport, station, permit, scope, expiresAt } = {}) {
  const key = publicKeyFromWire(station ?? record?.payload?.station, 'ed25519');
  const body = verifySignedRecord(record, key);
  if (!validResult(body) || (agentId !== undefined && body.agentId !== agentId) ||
      (missionId !== undefined && body.missionId !== missionId) || (passport !== undefined && body.passport !== passport) ||
      (station !== undefined && body.station !== station) || (permit !== undefined && body.permit !== permit) ||
      (scope !== undefined && canonical(body.scope) !== canonical(scope)) ||
      (expiresAt !== undefined && !(Date.parse(body.completedAt) < Date.parse(expiresAt)))) {
    throw new StationError('BACKUP_RESULT', 'The signed result does not match the approved backup action.');
  }
  return body;
}

export function requireBackupState(state) {
  const required = ['version', 'project', 'trust', 'routes', 'results', 'visas'];
  if ((!keysAre(state, required) && !keysAre(state, [...required, 'pending'])) ||
      state.version !== 1 || !matches(BACKUP_ID, state.project) || !matches(SHA256, state.trust) ||
      !Array.isArray(state.routes) || state.routes.length > MAX_BACKUP_STATIONS * 4 ||
      !state.routes.every((route) => keysAre(route, ['pin', 'operation', 'backupId', 'status', 'why']) &&
        matches(SHA256, route.pin) && ['catalog', 'verify'].includes(route.operation) &&
        (route.operation === 'catalog' ? route.backupId === null : matches(BACKUP_ID, route.backupId)) &&
        ROUTE_STATES.includes(route.status) && typeof route.why === 'string' && route.why.length <= 120) ||
      !Array.isArray(state.results) || state.results.length > MAX_BACKUP_STATIONS ||
      state.results.some((result) => !keysAre(result, ['payload', 'signature']) || !validResult(result.payload)) ||
      !Array.isArray(state.visas) || state.visas.length > MAX_BACKUP_STATIONS ||
      state.visas.some((entry) => !keysAre(entry, ['record', 'decision']) ||
        !['approved', 'narrowed'].includes(entry.decision) || !keysAre(entry.record, ['payload', 'signature']) ||
        !validBackupVisa(entry.record.payload) || entry.record.payload.job !== BACKUP_JOB) ||
      (state.pending !== undefined && canonical(state.pending) !== canonical(state.visas.at(-1)?.record))) {
    throw new StationError('CHECKPOINT', 'The backup route checkpoint is invalid.');
  }
  return state;
}

export function checkBackupLeg(checkpoint, passportRecord, visa, permit) {
  const state = requireBackupState(checkpoint.backup);
  if (checkpoint.complete || !state.pending || recordDigest(state.pending) !== permit ||
      checkpoint.missionId !== visa.backup.missionId || recordDigest(passportRecord) !== visa.backup.passport ||
      state.project !== visa.backup.scope.project) {
    throw new StationError('VISA', 'The backup Visa is bound to a different mission or route.');
  }
}

export function backupResultFor(checkpoint, visa, permit) {
  const record = checkpoint.backup?.results.find((result) => result.payload.permit === permit);
  if (!record) return;
  verifyBackupResult(record, {
    agentId: visa.agentId, missionId: visa.backup.missionId, passport: visa.backup.passport,
    station: visa.receiverPublicKey, permit, scope: visa.backup.scope, expiresAt: visa.expiresAt,
  });
  return record;
}

export function verifyBackupReturn(before, after, visa, permit) {
  const old = requireBackupState(before.backup);
  const next = requireBackupState(after.backup);
  if (after.complete || canonical(next.pending) !== canonical(old.pending) || next.project !== old.project ||
      next.trust !== old.trust || canonical(next.routes) !== canonical(old.routes) ||
      canonical(next.visas) !== canonical(old.visas) ||
      next.results.length < old.results.length || next.results.length > old.results.length + 1 ||
      canonical(next.results.slice(0, old.results.length)) !== canonical(old.results)) {
    throw new StationError('CHECKPOINT', 'The return changed the saved backup itinerary.');
  }
  const receipt = backupResultFor(after, visa, permit);
  if (next.results.length > old.results.length && next.results.at(-1) !== receipt) {
    throw new StationError('BACKUP_RESULT', 'The return finding belongs to a different Visa.');
  }
  return receipt;
}
