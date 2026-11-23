import fs from 'node:fs';
import { openOperator } from '../operator-store.js';
import { isSlug } from '../platform/contracts.js';
import { withStationLock } from '../station-lock.js';
import { StationError, writeAtomic } from '../station.js';

const FILE = 'kiro-credit-budget.json';
const MAX_AGE_MS = 6 * 60 * 1000;
const MAX_AMOUNT = 100_000_000;

function fail(message, code = 'KIRO_BUDGET') {
  throw new StationError(code, message);
}

function amount(value, label, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum || value > MAX_AMOUNT) {
    fail(`Supply ${label} as a whole number of hundredths of a Kiro credit.`);
  }
  return value;
}

function timestamp(at) {
  if (!Number.isSafeInteger(at) || at < 0) fail('A current observation timestamp is required.');
  return at;
}

function measurementTime(event, now) {
  const at = timestamp(event.observedAt ?? now);
  if (at > now) fail('A Kiro usage reading cannot be from a future time.');
  return at;
}

function totals(ledger, now) {
  const confirmed = ledger.observed - ledger.starting;
  const running = ledger.reservations.filter((job) => job.phase === 'reserved');
  const outstanding = ledger.reservations.filter((job) => job.phase === 'reported');
  const reserved = running.reduce((sum, job) => sum + job.limit, 0);
  const unposted = outstanding.reduce((sum, job) => sum + Math.max(job.limit, job.used), 0);
  const committed = confirmed + reserved + unposted;
  const fresh = now >= ledger.observedAt && now - ledger.observedAt <= MAX_AGE_MS;
  return { confirmed, reserved, unposted, committed, headroom: Math.max(0, ledger.limit - committed), fresh };
}

function start(event, now) {
  const { bucket, used, limit } = event;
  if (!isSlug(bucket)) fail('Identify the approved Kiro credit bucket.');
  amount(used, 'observed credit usage');
  amount(limit, 'the approved additional budget', 1);
  return { format: 1, bucket, starting: used, observed: used, observedAt: measurementTime(event, now), limit, reservations: [] };
}

function reserve(ledger, event, now) {
  const { jobId, limit } = event;
  if (!isSlug(jobId)) fail('Supply a stable work order ID.');
  amount(limit, 'the reservation', 1);
  const old = ledger.reservations.find((job) => job.id === jobId);
  if (old) {
    if (old.limit !== limit) fail('This work order already reserves a different amount.');
    return ledger;
  }
  const { fresh, headroom } = totals(ledger, now);
  if (!fresh) fail('Refresh the approved Kiro account balance before starting work.', 'KIRO_USAGE_STALE');
  if (limit > headroom) fail('This work order exceeds the verified available credits.', 'KIRO_LIMIT');
  return { ...ledger, reservations: [...ledger.reservations, { id: jobId, limit, phase: 'reserved' }] };
}

function report(ledger, event) {
  const { jobId, used } = event;
  amount(used, 'session usage');
  const index = ledger.reservations.findIndex((job) => job.id === jobId);
  if (index < 0) fail('This work order has no credit reservation.');
  const previous = ledger.reservations[index];
  if (previous.phase === 'posted' && previous.used !== used) fail('The confirmed work order usage changed.');
  if (previous.used === used) return ledger;
  if (previous.used !== undefined && used < previous.used) fail('Reported session usage cannot decrease.');
  const reservations = [...ledger.reservations];
  reservations[index] = { ...previous, phase: 'reported', used };
  return { ...ledger, reservations };
}

function observe(ledger, event, now) {
  const { bucket, used, posted = [] } = event;
  amount(used, 'observed credit usage');
  const observedAt = measurementTime(event, now);
  if (bucket !== ledger.bucket || used < ledger.observed || observedAt < ledger.observedAt) {
    fail('Use a newer reading from the same Kiro credit bucket with monotonic usage.');
  }
  if (!Array.isArray(posted) || new Set(posted).size !== posted.length) {
    fail('Identify each independently reconciled work order once.');
  }
  const reported = new Map(ledger.reservations.map((job) => [job.id, job]));
  if (posted.some((id) => !reported.has(id) || reported.get(id).phase === 'reserved')) {
    fail('Reconcile only work orders with a recorded session usage.');
  }
  const confirmed = used - ledger.starting;
  const posting = new Set(posted);
  const reservations = ledger.reservations.map((job) =>
    posting.has(job.id) ? { ...job, phase: 'posted' } : job);
  const reportedTotal = reservations.reduce((sum, job) => sum + (job.phase === 'posted' ? job.used : 0), 0);
  if (reportedTotal > confirmed) fail('The account increase does not cover the work orders marked posted.');
  return { ...ledger, observed: used, observedAt, reservations };
}

export function transitionKiroBudget(ledger, event, now = Date.now()) {
  timestamp(now);
  if (!event || typeof event.type !== 'string') fail('Choose a Kiro budget action.');
  if (!ledger) {
    if (event.type !== 'start') fail('Record the approved opening balance first.');
    return start(event, now);
  }
  if (ledger.format !== 1) fail('The stored credit budget version is unsupported.');
  switch (event.type) {
    case 'reserve': return reserve(ledger, event, now);
    case 'report': return report(ledger, event);
    case 'observe': return observe(ledger, event, now);
    default: return fail('Choose an available Kiro budget action.');
  }
}

export function kiroBudgetStatus(ledger, now = Date.now()) {
  return ledger ? { ...structuredClone(ledger), ...totals(ledger, timestamp(now)) } : null;
}

export async function stationKiroBudget(root, event) {
  const op = openOperator(root);
  const file = op.identity.file(FILE);
  return withStationLock(file, () => {
    let ledger = null;
    if (fs.existsSync(file)) {
      const stored = op.identity.readEnvelope(FILE, 'KIRO_BUDGET', 'Kiro credit budget');
      if (!op.identity.verifies(stored) || stored.payload.format !== 1) {
        fail('The stored Kiro credit budget signature or version is invalid.');
      }
      ledger = stored.payload;
    }
    if (event) {
      const next = transitionKiroBudget(ledger, event);
      if (next !== ledger) writeAtomic(file, JSON.stringify(op.identity.sign(next)), 0o600);
      return { ...kiroBudgetStatus(next), applied: next !== ledger };
    }
    return kiroBudgetStatus(ledger);
  }, { waitMs: 1500 });
}
