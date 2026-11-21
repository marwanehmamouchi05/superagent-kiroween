// Log watch: a pure, defensive correlation check over synthetic audit JSON lines.
// This module has no imports and uses only language built-ins. It reads nothing but its
// two arguments, treats every line as data, and copies no raw values into its alerts.

const MAX_TEXTS = 2;
const MAX_TEXT_CHARS = 262144;
const MAX_FAILURES = 1000;
const MAX_WINDOW_MS = 86400000;
const MAX_APPROVED_TICKETS = 64;
const TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const AT_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/;
const TYPES = new Set([
  'auth_failed',
  'auth_succeeded',
  'privilege_granted',
  'integrity_changed',
  'service_restart',
  'info',
]);
const REQUIRED_KEYS = ['at', 'id', 'type'];
const OPTIONAL_KEYS = ['account', 'source', 'ticket'];
const ALLOWED_KEYS = new Set([...REQUIRED_KEYS, ...OPTIONAL_KEYS]);

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isToken(value) {
  return typeof value === 'string' && TOKEN_RE.test(value);
}

function checkPolicy(policy) {
  if (!isPlainObject(policy)) throw new TypeError('policy must be a plain object');
  const keys = Object.keys(policy).sort();
  const expected = ['approvedTickets', 'failures', 'version', 'windowMs'];
  if (keys.length !== expected.length || keys.some((key, i) => key !== expected[i])) {
    throw new TypeError('policy must contain exactly version, failures, windowMs, and approvedTickets');
  }
  if (policy.version !== 1) throw new RangeError('unsupported policy version');
  if (!Number.isInteger(policy.failures) || policy.failures < 1 || policy.failures > MAX_FAILURES) {
    throw new RangeError(`policy.failures must be an integer from 1 to ${MAX_FAILURES}`);
  }
  if (!Number.isInteger(policy.windowMs) || policy.windowMs < 1 || policy.windowMs > MAX_WINDOW_MS) {
    throw new RangeError(`policy.windowMs must be an integer from 1 to ${MAX_WINDOW_MS}`);
  }
  const tickets = policy.approvedTickets;
  if (!Array.isArray(tickets) || tickets.length > MAX_APPROVED_TICKETS || !tickets.every(isToken)) {
    throw new TypeError('policy.approvedTickets must be a short array of ticket tokens');
  }
  return { failures: policy.failures, windowMs: policy.windowMs, approved: new Set(tickets) };
}

function checkTexts(texts) {
  if (!Array.isArray(texts)) throw new TypeError('texts must be an array');
  if (texts.length > MAX_TEXTS) throw new RangeError(`texts holds at most ${MAX_TEXTS} entries`);
  for (const text of texts) {
    if (typeof text !== 'string') throw new TypeError('each text must be a string');
    if (text.length > MAX_TEXT_CHARS) throw new RangeError(`each text holds at most ${MAX_TEXT_CHARS} characters`);
  }
}

// UTC ISO time with an optional fraction; returns milliseconds or NaN.
function parseTime(at) {
  if (typeof at !== 'string') return Number.NaN;
  const match = AT_RE.exec(at);
  if (!match) return Number.NaN;
  const iso = `${match[1]}.${(match[2] ?? '').padEnd(3, '0')}Z`;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== iso) return Number.NaN;
  return ms;
}

// Returns a checked event or null. Only the documented fields are accepted.
function parseEvent(line) {
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isPlainObject(value)) return null;
  const keys = Object.keys(value);
  if (!keys.every((key) => ALLOWED_KEYS.has(key)) || !REQUIRED_KEYS.every((key) => keys.includes(key))) return null;
  if (!isToken(value.id) || !TYPES.has(value.type)) return null;
  for (const key of OPTIONAL_KEYS) {
    if (value[key] !== undefined && !isToken(value[key])) return null;
  }
  const time = parseTime(value.at);
  if (Number.isNaN(time)) return null;
  return {
    id: value.id,
    at: value.at,
    type: value.type,
    account: value.account,
    source: value.source,
    ticket: value.ticket,
    time,
  };
}

function alertFor(rule, severity, event) {
  return { id: `${rule}:${event.id}`, rule, eventId: event.id, eventAt: event.at, severity };
}

// Alerts come out in chronological event order. Rules:
//   auth-burst            first auth_failed that brings one account+source to the failure
//                         threshold inside the window (warning)
//   access-after-burst    first auth_succeeded for that pair within the window after the
//                         burst alert (high)
//   unapproved-privilege  privilege_granted without an approved ticket (high)
//   unexpected-integrity  integrity_changed without an approved ticket (warning)
export function evaluateLogs(texts, policy) {
  checkTexts(texts);
  const { failures, windowMs, approved } = checkPolicy(policy);

  let invalidLines = 0;
  const seen = new Set();
  const events = [];
  for (const text of texts) {
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (line === '') continue;
      const event = parseEvent(line);
      if (event === null) {
        invalidLines += 1;
        continue;
      }
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      events.push({ ...event, order: events.length });
    }
  }
  events.sort((a, b) => a.time - b.time || a.order - b.order);

  const pairs = new Map();
  const alerts = [];
  for (const event of events) {
    const paired = event.account !== undefined && event.source !== undefined;
    const key = paired ? `${event.account}|${event.source}` : null;

    if (event.type === 'auth_failed' && key !== null) {
      let state = pairs.get(key);
      if (state === undefined) {
        state = { times: [], alerted: false, burstAt: null };
        pairs.set(key, state);
      }
      state.times.push(event.time);
      while (state.times.length > 0 && event.time - state.times[0] > windowMs) state.times.shift();
      if (state.times.length < failures) {
        state.alerted = false;
      } else if (!state.alerted) {
        state.alerted = true;
        state.burstAt = event.time;
        alerts.push(alertFor('auth-burst', 'warning', event));
      }
    } else if (event.type === 'auth_succeeded' && key !== null) {
      const state = pairs.get(key);
      if (state !== undefined && state.burstAt !== null) {
        if (event.time - state.burstAt <= windowMs) alerts.push(alertFor('access-after-burst', 'high', event));
        state.burstAt = null;
      }
    } else if (event.type === 'privilege_granted') {
      if (event.ticket === undefined || !approved.has(event.ticket)) {
        alerts.push(alertFor('unapproved-privilege', 'high', event));
      }
    } else if (event.type === 'integrity_changed') {
      if (event.ticket === undefined || !approved.has(event.ticket)) {
        alerts.push(alertFor('unexpected-integrity', 'warning', event));
      }
    }
  }

  return { alerts, invalidLines };
}
