import { StationError } from './station.js';

export const MIN_LEASE_MS = 2000;
export const MAX_LEASE_MS = 120000;

export function createLedger(holder, standby, snapshot, leaseMs, now) {
  return {
    holder,
    standby,
    epoch: 1,
    revision: 0,
    leaseUntil: now + leaseMs,
    snapshot,
    ticket: null,
  };
}

export function advanceLedger(ledger, request, caller, leaseMs, now) {
  if (request.epoch !== ledger.epoch || request.revision !== ledger.revision) {
    throw new StationError('STALE', 'the Lighthouse has a newer checkpoint or authority epoch');
  }
  if (request.op === 'claim') {
    if (caller !== ledger.standby) throw new StationError('FENCED', 'this Station is outside the recovery policy');
    if (ledger.ticket?.kind === 'effect') {
      throw new StationError('UNCERTAIN', 'a file operation is unresolved at the previous Station');
    }
    if (ledger.leaseUntil > now) throw new StationError('ACTIVE', 'the current Station still holds its lease');
    return {
      ...ledger,
      holder: caller,
      standby: null,
      epoch: ledger.epoch + 1,
      leaseUntil: now + leaseMs,
      ticket: null,
      released: false,
    };
  }
  if (caller !== ledger.holder) throw new StationError('FENCED', 'this Station has lost execution authority');
  if (request.op === 'release') {
    if (ledger.ticket) throw new StationError('IN_FLIGHT', 'finish the current operation before leaving');
    if (!ledger.standby) throw new StationError('RECOVERY', 'no approved standby is available');
    return ledger.released ? ledger : { ...ledger, released: true, leaseUntil: now };
  }
  if (ledger.released) throw new StationError('FENCED', 'this Station already released execution authority');

  const renewed = { ...ledger, leaseUntil: now + leaseMs };
  if (request.op === 'pulse') return renewed;
  if (!/^[0-9a-f]{64}$/.test(request.id ?? '')) throw new StationError('LIGHTHOUSE', 'invalid operation ID');

  if (request.op === 'begin') {
    if (!['compute', 'effect'].includes(request.kind)) throw new StationError('LIGHTHOUSE', 'invalid operation kind');
    const ticket = ledger.ticket;
    if (ticket?.id === request.id && ticket.kind === request.kind) return renewed;
    if (ticket && (ticket.kind === 'effect' || ledger.leaseUntil > now)) {
      throw new StationError('IN_FLIGHT', 'the current operation must finish before a different one can begin');
    }
    return { ...renewed, ticket: { id: request.id, kind: request.kind } };
  }

  if (!ledger.ticket || ledger.ticket.id !== request.id) {
    throw new StationError('STALE', 'the Lighthouse no longer recognizes this operation');
  }
  if (request.op === 'commit') return {
    ...renewed, revision: ledger.revision + 1, snapshot: request.snapshot, ticket: null,
  };
  if (request.op === 'finish') return { ...renewed, ticket: null };
  throw new StationError('LIGHTHOUSE', 'unsupported ledger operation');
}
