// Built-in versioned capabilities: exact IDs, one local operation each, and the
// registered input and output schemas the runtime enforces on every visit.
import { StationError } from './station.js';
import { AGENT_CAPABILITY, validateAgentFinding, validateAgentScope } from './platform/contracts.js';

export const CATALOG = 'backup.catalog.v1';
export const RESTORE = 'backup.restore.sqlite.v1';
export const SEARCH = 'library.search.v1';

const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const PRINTABLE = /^[\x20-\x7e]{1,96}$/;
const UNSAFE_PATH = /[\x00-\x1f\x7f:]/;
const MAX_BACKUPS = 12;
const MAX_COPY_PINS = 8;
const MAX_QUERY = 400;
const MAX_LIMIT = 5;
const MAX_PATH = 1024;
const REPORTS = ['checks', 'record'];
const CHECKS = ['checksum', 'integrity', 'probe'];
// Checks completed true for each failure status, in trial order.
const COMPLETED = new Map([['restored', 3], ['checksum-mismatch', 0], ['integrity-failed', 1], ['probe-failed', 2]]);

const isSlug = (value) => typeof value === 'string' && SLUG.test(value);
const isDigest = (value) => typeof value === 'string' && SHA256.test(value);

function dataProperties(value, keys) {
  return keys.every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor !== undefined && descriptor.enumerable && Object.hasOwn(descriptor, 'value');
  });
}

// A plain JSON object with exactly these keys, each an ordinary data property.
function jsonRecord(value, keys) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (proto === Object.prototype || proto === null) &&
    Reflect.ownKeys(value).length === keys.length && dataProperties(value, keys);
}

// A dense plain array of min to max data elements.
function jsonList(value, min, max) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < min || value.length > max) return false;
  const indexes = Array.from({ length: value.length }, (_, index) => String(index));
  return Reflect.ownKeys(value).length === value.length + 1 && dataProperties(value, indexes);
}

function isTimestamp(value) {
  if (typeof value !== 'string' || !ISO_UTC.test(value)) return false;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return false;
  const iso = new Date(time).toISOString();
  return iso === value || iso === value.replace(/Z$/, '.000Z');
}

function isSafePath(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_PATH && !UNSAFE_PATH.test(value) &&
    value.split(/[\\/]/).every((part) => part !== '' && part !== '.' && part !== '..');
}

function catalogInput(value) {
  return jsonRecord(value, ['project']) && isSlug(value.project);
}

function catalogOutput(_input, value) {
  if (!jsonRecord(value, ['backups']) || !jsonList(value.backups, 0, MAX_BACKUPS)) return false;
  const ids = new Set();
  const pins = new Set();
  for (const entry of value.backups) {
    if (!jsonRecord(entry, ['backupId', 'checksum', 'createdAt', 'copies']) || !isSlug(entry.backupId) ||
        ids.has(entry.backupId) || !isDigest(entry.checksum) || !isTimestamp(entry.createdAt) ||
        !jsonList(entry.copies, 1, MAX_COPY_PINS) || !entry.copies.every(isDigest) ||
        new Set(entry.copies).size !== entry.copies.length) return false;
    ids.add(entry.backupId);
    for (const pin of entry.copies) pins.add(pin);
  }
  return pins.size <= MAX_COPY_PINS;
}

function restoreInput(value) {
  return jsonRecord(value, ['project', 'backupId', 'checksum', 'probe', 'report']) &&
    isSlug(value.project) && isSlug(value.backupId) && isDigest(value.checksum) && REPORTS.includes(value.report) &&
    jsonRecord(value.probe, ['id', 'value']) && isSlug(value.probe.id) &&
    typeof value.probe.value === 'string' && PRINTABLE.test(value.probe.value);
}

function restoreOutput(input, value) {
  const withRecord = value !== null && typeof value === 'object' && Object.hasOwn(value, 'record');
  if (!jsonRecord(value, withRecord ? ['status', 'checks', 'record'] : ['status', 'checks']) ||
      !jsonRecord(value.checks, CHECKS) || !CHECKS.every((name) => typeof value.checks[name] === 'boolean')) return false;
  const failed = CHECKS.findIndex((name) => !value.checks[name]);
  const completed = failed === -1 ? CHECKS.length : failed;
  // A later check never passes after an earlier one failed or did not run.
  if (CHECKS.slice(completed).some((name) => value.checks[name])) return false;
  if (value.status === 'unavailable') {
    if (completed === CHECKS.length) return false;
  } else if (!COMPLETED.has(value.status) || COMPLETED.get(value.status) !== completed) {
    return false;
  }
  const wantsRecord = value.status === 'restored' && input.report === 'record';
  if (withRecord !== wantsRecord) return false;
  return !wantsRecord || (jsonRecord(value.record, ['id', 'value']) &&
    value.record.id === input.probe.id && value.record.value === input.probe.value);
}

function searchInput(value) {
  return jsonRecord(value, ['query', 'limit']) && typeof value.query === 'string' &&
    value.query.length >= 1 && value.query.length <= MAX_QUERY && value.query.trim() !== '' &&
    Number.isInteger(value.limit) && value.limit >= 1 && value.limit <= MAX_LIMIT;
}

function searchOutput(input, value) {
  if (!jsonRecord(value, ['matches', 'partial']) || typeof value.partial !== 'boolean' ||
      !jsonList(value.matches, 0, input.limit)) return false;
  const paths = new Set();
  for (const match of value.matches) {
    if (!jsonRecord(match, ['path', 'score']) || !isSafePath(match.path) || paths.has(match.path) ||
        !Number.isSafeInteger(match.score) || match.score < 0) return false;
    paths.add(match.path);
  }
  return true;
}

const SCHEMAS = new Map([
  [CATALOG, { label: 'catalog', input: catalogInput, output: catalogOutput }],
  [RESTORE, { label: 'restore', input: restoreInput, output: restoreOutput }],
  [SEARCH, { label: 'library search', input: searchInput, output: searchOutput }],
]);

export const CAPABILITIES = Object.freeze(Object.fromEntries(
  [...SCHEMAS.keys()].map((id) => [id, Object.freeze({ id, operation: id })]),
));

function passes(check, ...args) {
  try {
    return check(...args) === true;
  } catch {
    return false;
  }
}

export function requireCapability(id) {
  if (id === AGENT_CAPABILITY) return { id, operation: id };
  if (typeof id !== 'string' || !Object.hasOwn(CAPABILITIES, id)) {
    throw new StationError('CAPABILITY', 'The capability is not registered.');
  }
  return CAPABILITIES[id];
}

export function validateCapabilityInput(id, value) {
  if (id === AGENT_CAPABILITY) return validateAgentScope(value);
  const schema = SCHEMAS.get(requireCapability(id).id);
  if (!passes(schema.input, value)) {
    throw new StationError('CAPABILITY', `The ${schema.label} input does not match its registered schema.`);
  }
  return value;
}

export function validateCapabilityOutput(id, input, value) {
  if (id === AGENT_CAPABILITY) return validateAgentFinding(input, value);
  validateCapabilityInput(id, input);
  const schema = SCHEMAS.get(id);
  if (!passes(schema.output, input, value)) {
    throw new StationError('CAPABILITY', `The ${schema.label} result is outside its registered schema.`);
  }
  return value;
}

export function validateMission(kind, input) {
  if (kind === 'catalog') return validateCapabilityInput(CATALOG, input);
  if (kind === 'search') return validateCapabilityInput(SEARCH, input);
  if (kind !== 'restore' || !jsonRecord(input, ['project', 'probe', 'report'])) {
    throw new StationError('CAPABILITY', 'Choose a restore or library search mission.');
  }
  validateCapabilityInput(RESTORE, { ...input, backupId: 'validation', checksum: '0'.repeat(64) });
  return input;
}
