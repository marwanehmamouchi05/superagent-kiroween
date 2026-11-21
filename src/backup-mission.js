import { setTimeout as delay } from 'node:timers/promises';
import { keyFingerprint } from './bridge-crypto.js';
import { departOverBridge, inspectBridge, resolveBridgeVisit, resendOverBridge } from './bridge-delivery.js';
import { exchangeBackup } from './bridge-inbox-wire.js';
import { recordDigest } from './custody.js';
import { endpointUrl } from './recovery-policy.js';
import { openStation, publicKeyFromWire, StationError } from './station.js';
import { withStationLock } from './station-lock.js';
import { localTravel, readRecord, requireVisa } from './travel.js';
import { openWork } from './work-orders.js';
import {
  BACKUP_ID, BACKUP_JOB, MAX_BACKUP_STATIONS, SHA256, assertNarrowerScope, backupResultFor,
  keysAre, matches, requireBackupState, verifyBackupOffer, verifyBackupResult,
} from './backup-records.js';

function readPeers(file) {
  const peers = readRecord(file);
  if (!Array.isArray(peers) || peers.length < 1 || peers.length > MAX_BACKUP_STATIONS ||
      !peers.every((peer) => keysAre(peer, ['pin', 'endpoint']) && matches(SHA256, peer.pin)) ||
      new Set(peers.map(({ pin }) => pin)).size !== peers.length) {
    throw new StationError('BACKUP', 'Supply one to eight distinct trusted Station fingerprints and Bridge origins.');
  }
  return peers.map(({ pin, endpoint }) => ({ pin, endpoint: endpointUrl(endpoint, 'Bridge') }));
}

async function discover(peer, project) {
  const { key, station, outcome } = await exchangeBackup(peer.endpoint, peer.pin, { action: 'discover', project });
  if (outcome.status !== 'available') throw new StationError(outcome.code ?? 'BACKUP_OFFER', 'The Station has no available offer.');
  const offer = verifyBackupOffer(outcome.offer, key, { station, project });
  return { ...offer, ...peer, signed: outcome.offer, key };
}

function routeFailure(error) {
  const labels = {
    BRIDGE_OFFLINE: ['offline', 'The Station went offline before handoff.'],
    ADMISSION: ['declined', 'The Station declined the request under its admission policy.'],
    OCCUPIED: ['declined', 'The Station is occupied.'],
    BACKUP_POLICY: ['declined', 'The owner policy declined the requested action.'],
    VISA_CLOSED: ['declined', 'The Station closed its reserved Visa.'],
    BACKUP_OFFER: ['expired', 'The Station offer was invalid or expired.'],
    VISA: ['declined', 'The Station did not grant a valid Visa for this mission and scope.'],
  };
  const [status, why] = Object.hasOwn(labels, error.code) ? labels[error.code] : ['unavailable', 'The Station could not verify the proposed visit.'];
  return { status, why };
}

function routeEntry(candidate, status, why) {
  return {
    pin: candidate.pin, operation: candidate.operation, backupId: candidate.backupId ?? null,
    status, why,
  };
}

function summary(station, cp) {
  const result = cp.backup.results.find((entry) => entry.payload.matched === true);
  const { passport, hops } = localTravel(station);
  const home = keyFingerprint(station.publicKey);
  const handoff = station.departure() ? inspectBridge(station) : undefined;
  const holder = handoff ? handoff.receiverFingerprint ?? null : home;
  return {
    status: cp.complete ? result ? 'verified' : 'unverified' : 'paused',
    agentId: cp.agentId, missionId: cp.missionId, passport: recordDigest(passport), passportRecord: passport,
    home, station: holder, custody: hops, routes: cp.backup.routes,
    findings: cp.backup.results, visas: cp.backup.visas,
    ...(result ? { result } : {}),
  };
}

async function saveBackup(context, backup, label, complete = false) {
  requireBackupState(backup);
  const cp = context.checkpoint;
  const step = complete ? [{ index: 0, note: cp.notes[0], section: label }] : cp.steps;
  const next = await context.commit(cp, `backup-route-${backup.routes.length}-${label}`, () => ({
    ...cp, backup, steps: step, nextStep: step.length, complete,
  }));
  context.checkpoint = next;
  return next;
}

function checkpointOwner(station, project, trust) {
  const passport = station.loadPassport();
  if (passport.job !== BACKUP_JOB) throw new StationError('BACKUP', 'Use a Station reserved for this backup mission.');
  const cp = station.requireCheckpoint(passport);
  if (cp.backup && (cp.backup.project !== project || cp.backup.trust !== trust)) {
    throw new StationError('BACKUP', 'Resume with the original project and trusted Stations.');
  }
  if (cp.backup) requireBackupState(cp.backup);
  return cp;
}

async function negotiate(station, cp, offer, candidate, catalog) {
  const { pin, ...rest } = candidate;
  const scope = { ...rest, project: cp.backup.project };
  const live = Date.parse(offer.expiresAt) > Date.now() ? offer : await discover(offer, scope.project);
  const travel = localTravel(station);
  const passport = recordDigest(travel.passport);
  const request = station.sign({
    type: 'backup-visa-request', version: 1, missionId: cp.missionId, travel, offer: live.signed, scope,
    ...(scope.operation === 'verify' ? { catalog } : {}),
  });
  const { key, station: receiver, outcome } = await exchangeBackup(live.endpoint, pin, {
    action: 'negotiate', project: scope.project, request,
  });
  if (!['approved', 'narrowed'].includes(outcome.status)) {
    throw new StationError(outcome.code ?? 'VISA', 'The Station declined this backup Visa.');
  }
  const visa = requireVisa(outcome.visa, key);
  if (outcome.request !== recordDigest(request) || visa.agentId !== cp.agentId ||
      visa.job !== BACKUP_JOB || visa.backup?.passport !== passport || visa.backup.missionId !== cp.missionId ||
      visa.receiverPublicKey !== receiver || visa.senderPublicKey !== station.publicKeyB64 ||
      (outcome.status === 'narrowed') !== assertNarrowerScope(scope, visa.backup.scope)) {
    throw new StationError('VISA', 'The Visa does not match the requested route.');
  }
  return { record: outcome.visa, status: outcome.status };
}

function pendingCandidate(visa) {
  return {
    ...visa.backup.scope,
    pin: keyFingerprint(publicKeyFromWire(visa.receiverPublicKey, 'ed25519')),
  };
}

async function clearLeg(context, candidate, status, why, emit) {
  const { pending, ...backup } = context.checkpoint.backup;
  const entry = routeEntry(candidate, status, why);
  await saveBackup(context, { ...backup, routes: [...backup.routes, entry] }, status);
  emit('route', entry);
}

async function continueLeg(station, context, peers, emit) {
  const cp = context.checkpoint;
  const record = cp.backup.pending;
  const visa = record.payload;
  const permit = recordDigest(record);
  const candidate = pendingCandidate(visa);
  const authority = station.authority();
  if (authority?.returnedVisaId === permit) {
    const receipt = backupResultFor(cp, visa, permit);
    const why = receipt ? 'The agent returned with the signed finding.' : 'The visit ended before the action completed.';
    await clearLeg(context, candidate, 'returned', why, emit);
    emit('custody', { station: keyFingerprint(station.publicKey), from: candidate.pin });
    if (receipt) emit('finding', { station: candidate.pin, receipt });
    return;
  }
  if (authority?.closedVisaId === permit) {
    await clearLeg(context, candidate, 'reclaimed', 'The signed closure restored custody to the home Station.', emit);
    emit('custody', { station: keyFingerprint(station.publicKey) });
    return;
  }
  try {
    const peer = peers.get(candidate.pin);
    const receipt = await departOverBridge(station, { endpoint: peer.endpoint, visaRecord: record, pin: peer.pin });
    emit('custody', { station: candidate.pin, from: keyFingerprint(station.publicKey), arrival: receipt.arrivalStatus });
  } catch (error) {
    if (station.departure()) return emit('reconciling', { station: candidate.pin });
    const { status, why } = routeFailure(error);
    await clearLeg(context, candidate, status, why, emit);
  }
}

async function reconcile(station, cp, emit) {
  const { payload: visa } = cp.backup.pending;
  const { pin } = pendingCandidate(visa);
  try {
    let outcome = await resolveBridgeVisit(station, { pin });
    if (outcome.status === 'pending' && Date.parse(visa.expiresAt) > Date.now()) {
      outcome = await resendOverBridge(station, { pin });
    }
    if (outcome.status === 'delivered') emit('custody', { station: pin, arrival: outcome.arrivalStatus });
    else if (outcome.status !== 'reclaimed') emit('reconciling', { station: pin });
  } catch {
    emit('reconciling', { station: pin });
  }
}

function lastCatalog(state) {
  const record = state.results.find((entry) => entry.payload.scope.operation === 'catalog');
  return record && { record, body: verifyBackupResult(record) };
}

async function recordMissingOffers(context, peers, failures, catalog, emit) {
  if (!catalog) return;
  for (const { backupId, copies } of catalog.body.backups) {
    for (const pin of copies) {
      const state = context.checkpoint.backup;
      if (!peers.has(pin) || !failures.has(pin) || state.routes.some((route) => route.pin === pin && route.status !== 'selected')) continue;
      const { status, why } = failures.get(pin);
      const entry = routeEntry({ pin, operation: 'verify', backupId }, status, why);
      await saveBackup(context, { ...state, routes: [...state.routes, entry] }, status);
      emit('route', entry);
    }
  }
}

async function advance(station, cp, routing, emit) {
  if (station.departure()) {
    await reconcile(station, cp, emit);
    return;
  }
  const context = await openWork(station);
  const state = context.checkpoint.backup;
  if (context.checkpoint.complete) return summary(station, context.checkpoint);
  if (state.pending) {
    await continueLeg(station, context, routing.peers, emit);
    return;
  }
  if (state.results.some((entry) => entry.payload.matched === true)) {
    return summary(station, await saveBackup(context, state, 'Verified backup', true));
  }

  const catalog = lastCatalog(state);
  await recordMissingOffers(context, routing.peers, routing.failures, catalog, emit);
  const current = context.checkpoint.backup;
  const controller = await station.loadController(context.passport);
  const candidate = controller.nextStation({
    offers: routing.offers,
    catalog: catalog?.body,
    attempted: current.routes.filter(({ status }) => status !== 'selected').map(({ pin }) => pin),
  });
  if (!candidate) return summary(station, await saveBackup(context, current, 'No verified backup', true));

  const entry = routeEntry(candidate, 'selected', catalog ? 'The catalog lists this copy and the Station offers verification.'
    : 'The trusted Station offers a backup catalog for this project.');
  if (current.routes.at(-1)?.pin !== entry.pin || current.routes.at(-1)?.status !== 'selected') {
    await saveBackup(context, { ...current, routes: [...current.routes, entry] }, 'selected');
  }
  emit('route', entry);
  let approval;
  try {
    approval = await negotiate(station, context.checkpoint, routing.offers.find((offer) => offer.pin === candidate.pin),
      candidate, catalog?.record);
  } catch (error) {
    const { status, why } = routeFailure(error);
    await clearLeg(context, candidate, status, why, emit);
    return;
  }
  const backup = context.checkpoint.backup;
  await saveBackup(context, {
    ...backup, pending: approval.record, visas: [...backup.visas, { record: approval.record, decision: approval.status }],
  }, 'visa');
  const visa = approval.record.payload;
  emit('visa', { station: candidate.pin, decision: approval.status, scope: visa.backup.scope, expiresAt: visa.expiresAt });
  await continueLeg(station, context, routing.peers, emit);
}

export async function findVerifiedBackup(options, { project, trusted, seconds = 45, onDiscovery, notify = () => {} }) {
  if (!matches(BACKUP_ID, project) || !Number.isInteger(seconds) || seconds < 1 || seconds > 300) {
    throw new StationError('BACKUP', 'Choose a project ID and a run time of 1 to 300 seconds.');
  }
  const roster = readPeers(trusted);
  const trust = recordDigest(roster);
  const lock = (action) => withStationLock(options.stateDir, () => action(openStation(options)));
  const initial = await lock(async (station) => {
    if (!station.has('passport.json')) await station.start({ job: BACKUP_JOB });
    let cp = checkpointOwner(station, project, trust);
    if (!cp.backup) {
      const context = await openWork(station);
      cp = await saveBackup(context, { version: 1, project, trust, routes: [], results: [], visas: [] }, 'begin');
    }
    return summary(station, cp);
  });
  const { agentId, missionId, passport } = initial;
  let lastCustody;
  const emit = (type, details) => {
    if (type === 'custody' || type === 'reconciling') {
      const next = type + details.station;
      if (lastCustody === next) return;
      lastCustody = next;
    }
    notify({ type, agentId, missionId, passport, ...details });
  };
  emit('mission', { project, station: initial.station, routes: initial.routes });
  if (initial.status !== 'paused') return initial;
  const offers = [];
  const failures = new Map();
  const discoveries = await Promise.all(roster.map(async (peer) => {
    try {
      return { peer, offer: await discover(peer, project) };
    } catch (error) {
      return { peer, failure: routeFailure(error) };
    }
  }));
  for (const { peer, offer, failure } of discoveries) {
    if (offer) offers.push(offer);
    else failures.set(peer.pin, failure);
  }
  emit('discovered', {
    offers: offers.map(({ pin, operation, backupIds, expiresAt }) => ({ pin, operation, backupIds, expiresAt })),
    unavailable: discoveries.filter(({ failure }) => failure).map(({ peer, failure }) => ({ pin: peer.pin, ...failure })),
  });
  await onDiscovery?.();
  const routing = { offers, failures, peers: new Map(roster.map((peer) => [peer.pin, peer])) };
  const deadline = Date.now() + seconds * 1000;
  do {
    try {
      const done = await lock((station) => advance(station, checkpointOwner(station, project, trust), routing, emit));
      if (done) return done;
    } catch (error) {
      if (error.code !== 'BUSY') throw error;
    }
    await delay(150);
  } while (Date.now() < deadline);
  return lock((station) => summary(station, checkpointOwner(station, project, trust)));
}
