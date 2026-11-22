import { recordDigest } from './custody.js';
import { authorityView, lighthouseRequest } from './lighthouse-wire.js';
import { connectRecovery, retire, sealCheckpoint } from './recovery.js';
import { StationError, writeAtomic } from './station.js';
import { checkpointForTravel, localTravel, receivingOffer } from './travel.js';

function callLighthouse(station, record) {
  const { recovery, agentId } = record.payload;
  const call = (op, data) => lighthouseRequest(station, recovery, agentId, op, { ...authorityView, ...data });
  return {
    call,
    async observe() {
      const view = await call('observe');
      if (recordDigest(view.passport) !== recordDigest(record)) {
        throw new StationError('TRUST', 'Lighthouse recovery belongs to a different Passport');
      }
      return view;
    },
  };
}

export async function synchronizeTravel(station, { returning = false } = {}) {
  const passport = station.loadPassport();
  if (!passport.recovery || station.departure()) return undefined;
  if (returning) station.assertNotDeparted();
  else station.executionGrant(passport);
  const managed = await connectRecovery(station, passport, station.requireCheckpoint(passport));
  return managed.version;
}

export async function authorizeTravel(station) {
  const { passport: record, hops } = localTravel(station);
  const passport = record.payload;
  if (!passport.recovery) return;
  const departure = station.departure()?.payload;
  if (!departure?.lighthouseTrip || !departure.sealed) {
    throw new StationError('RECOVERY', 'the protected departure has no saved Lighthouse authority');
  }
  const { call, observe } = callLighthouse(station, record);
  const view = await observe();
  const transferId = recordDigest(departure.sealed);
  const { trip } = view;
  const lastTrip = view.lastTrip ?? trip;
  if (departure.returning && lastTrip?.status === 'returned' && lastTrip.returnId === transferId &&
      view.holder === departure.receiverPublicKey) return;
  if (!departure.returning && ['reserved', 'admitted'].includes(trip?.status) && trip.transferId === transferId &&
      view.holder === departure.receiverPublicKey) return;
  const { epoch, revision } = departure.lighthouseTrip;
  if (view.holder !== station.publicKeyB64 || view.epoch !== epoch || view.revision !== revision) {
    if (view.superseded && !station.has('retired.json')) retire(station, passport);
    throw new StationError('FENCED', 'the prepared departure no longer holds execution authority');
  }
  const checkpoint = checkpointForTravel(station, passport);
  const visa = departure.protectedVisa;
  const visitorBox = departure.returning ? trip?.parent?.receiverBox : visa?.payload.receiverEncryptionKey;
  const snapshot = sealCheckpoint(station, passport, checkpoint, visitorBox);
  await call(departure.returning ? 'visit-return' : 'visit-open', {
    epoch, revision, transferId, snapshot, ...(visa ? { visa, hops } : { visaId: departure.visaId }),
    ...(departure.returnHops ? { hops: departure.returnHops } : {}),
  });
}

export async function verifyInboundTravel(station, direction, transferId) {
  const record = direction === 'visit' ? receivingOffer(station).offer.passport : localTravel(station).passport;
  if (!record.payload.recovery) return undefined;
  const { observe } = callLighthouse(station, record);
  const view = await observe();
  const trip = view.trip;
  const lastTrip = view.lastTrip ?? trip;
  const match = direction === 'visit'
    ? ['reserved', 'admitted'].includes(trip?.status) && trip.transferId === transferId
    : lastTrip?.status === 'returned' && lastTrip.returnId === transferId;
  if (!match || view.holder !== station.publicKeyB64) {
    throw new StationError('FENCED', 'the Lighthouse does not authorize this Bridge arrival');
  }
  return transferId;
}

export async function confirmVisitAdmission(station, transferId) {
  const visit = station.visit();
  if (!visit?.passport.payload.recovery) return;
  const filename = 'lighthouse-admission.json';
  if (station.has(filename)) {
    const saved = station.readEnvelope(filename, 'RECOVERY', 'Lighthouse admission');
    if (!station.verifies(saved) || saved.payload.type !== 'lighthouse-admission' || saved.payload.transferId !== transferId) {
      throw new StationError('TRUST', 'the protected visit has a different saved admission');
    }
    return;
  }
  const { call, observe } = callLighthouse(station, visit.passport);
  const view = await observe();
  if (view.holder !== station.publicKeyB64 || view.trip?.transferId !== transferId || visit.transferId !== transferId) {
    throw new StationError('FENCED', 'the Lighthouse has no matching visit to admit');
  }
  const { epoch, revision } = view;
  await call('visit-arrive', {
    epoch, revision, transferId,
    ...(visit.capability ? { hops: visit.hops } : {}),
  });
  writeAtomic(station.file(filename), JSON.stringify(station.sign({ type: 'lighthouse-admission', transferId, epoch })), 0o600);
}

export async function cancelProtectedVisit(station, departure, closure, transferId) {
  const { passport } = localTravel(station);
  if (!passport.payload.recovery) return;
  const { call, observe } = callLighthouse(station, passport);
  const view = await observe();
  const lastTrip = view.lastTrip ?? view.trip;
  if (view.holder === station.publicKeyB64 && (view.epoch === departure.lighthouseTrip?.epoch ||
      (lastTrip?.status === 'cancelled' && lastTrip.transferId === transferId))) return;
  await call('visit-cancel', { epoch: view.epoch, revision: view.revision, transferId, closure });
}
