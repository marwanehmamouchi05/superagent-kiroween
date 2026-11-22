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

function transfer(ledger, holder, trip, leaseMs, now, snapshot = ledger.snapshot) {
  if (ledger.ticket) throw new StationError('IN_FLIGHT', 'finish the current operation before travel');
  return { ...ledger, holder, trip, snapshot, epoch: ledger.epoch + 1, leaseUntil: now + leaseMs };
}

export function visitDepth(trip) {
  let depth = 0;
  for (let hop = trip; hop?.status === 'admitted'; hop = hop.parent) depth++;
  return depth;
}

function finishTrip(ledger, details, leaseMs, now, snapshot) {
  const { parent, ...trip } = ledger.trip;
  const lastTrip = { ...trip, ...details };
  return {
    ...transfer(ledger, trip.senderPublicKey, parent ?? lastTrip, leaseMs, now, snapshot),
    lastTrip,
    rollbackSnapshot: null,
  };
}

export function advanceLedger(ledger, request, caller, leaseMs, now) {
  if (request.epoch !== ledger.epoch || request.revision !== ledger.revision) {
    throw new StationError('STALE', 'the Lighthouse has a newer checkpoint or authority epoch');
  }
  if (request.op === 'claim') {
    if (caller !== ledger.standby) throw new StationError('FENCED', 'this Station is outside the recovery policy');
    if (ledger.leaseUntil > now) throw new StationError('ACTIVE', 'the current Station still holds its lease');
    if (ledger.ticket?.kind === 'effect') {
      throw new StationError('UNCERTAIN', 'a file operation is unresolved at the previous Station');
    }
    return {
      ...ledger,
      holder: caller,
      standby: null,
      epoch: ledger.epoch + 1,
      leaseUntil: now + leaseMs,
      ticket: null,
      released: false,
      rollbackSnapshot: null,
      superseded: { station: ledger.holder, epoch: ledger.epoch, revision: ledger.revision,
        ticket: ledger.ticket, ...(ledger.lastCommit ? { lastCommit: ledger.lastCommit } : {}) },
      ...(ledger.trip ? { trip: { ...ledger.trip, status: 'recovered' } } : {}),
    };
  }
  const trip = ledger.trip;
  if (request.op === 'visit-cancel') {
    if (trip?.status !== 'reserved' || caller !== trip.senderPublicKey || ledger.holder !== trip.receiverPublicKey) {
      throw new StationError('FENCED', 'this protected visit can no longer be cancelled');
    }
    return finishTrip(ledger, { status: 'cancelled' }, leaseMs, now, ledger.rollbackSnapshot ?? ledger.snapshot);
  }
  if (caller !== ledger.holder) throw new StationError('FENCED', 'this Station has lost execution authority');
  if (request.op === 'release') {
    if (ledger.ticket) throw new StationError('IN_FLIGHT', 'finish the current operation before leaving');
    if (!ledger.standby) throw new StationError('RECOVERY', 'no approved standby is available');
    return ledger.released ? ledger : { ...ledger, released: true, leaseUntil: now };
  }
  if (ledger.released) throw new StationError('FENCED', 'this Station already released execution authority');

  const renewed = { ...ledger, leaseUntil: now + leaseMs };
  if (request.op === 'visit-open') {
    if ((!ledger.standby && !request.recoveredCapabilityVisit) || trip?.status === 'reserved') {
      throw new StationError('RECOVERY', 'a new visit needs an unused recovery standby');
    }
    const parent = trip?.status === 'admitted' ? trip : undefined;
    return {
      ...transfer(ledger, request.trip.receiverPublicKey, {
        ...request.trip, ...(parent ? { parent } : {}),
      }, leaseMs, now, request.snapshot),
      rollbackSnapshot: parent ? ledger.snapshot : null,
    };
  }
  if (request.op === 'visit-arrive') {
    if (!['reserved', 'admitted'].includes(trip?.status) || trip.transferId !== request.transferId) {
      throw new StationError('FENCED', 'the Lighthouse has no matching visit to admit');
    }
    return trip.status === 'admitted' ? ledger : { ...renewed, rollbackSnapshot: null, trip: { ...trip, status: 'admitted' } };
  }
  if (trip?.status === 'reserved') throw new StationError('RECOVERY', 'the protected visit has not been admitted');
  if (request.op === 'visit-return') {
    if (trip?.status !== 'admitted' || request.visaId !== trip.visaId) {
      throw new StationError('FENCED', 'the Lighthouse has no matching visit to return');
    }
    return finishTrip(ledger, { status: 'returned', returnId: request.transferId }, leaseMs, now, request.snapshot);
  }
  if (['pulse', 'begin'].includes(request.op) && trip?.status === 'admitted' && Date.parse(trip.expiresAt) <= now) {
    throw new StationError('VISA', 'the protected visit has expired');
  }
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
    lastCommit: { id: request.id, writer: caller, epoch: ledger.epoch, revision: ledger.revision,
      digest: request.snapshotDigest },
  };
  if (request.op === 'finish') return { ...renewed, ticket: null };
  throw new StationError('LIGHTHOUSE', 'unsupported ledger operation');
}
