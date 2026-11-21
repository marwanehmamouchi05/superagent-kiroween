import fs from 'node:fs';
import { keyFingerprint, verifySignedRecord } from './bridge-crypto.js';
import { departOverBridge, inspectBridge, resolveBridgeVisit, resendOverBridge } from './bridge-delivery.js';
import { CATALOG, CAPABILITY_JOB, END_STATES, RESTORE, SEARCH, capabilityFindingFor, requireCapabilityState, verifyCapabilityFinding } from './capability-records.js';
import { requireCapability } from './capability-registry.js';
import { recordDigest, verifyCustody } from './custody.js';
import { lighthouseRequest } from './lighthouse-wire.js';
import { requestOperator, registerReturn } from './operator-peer.js';
import { openSlot, readSlot, saveSlot, slotIds, slotPath } from './operator-store.js';
import { buildRecoveryPlan } from './recovery-policy.js';
import { pulseRecovery, recover } from './recovery.js';
import { canonical, publicKeyFromWire, StationError, writeAtomic } from './station.js';
import { withStationLock } from './station-lock.js';
import { localTravel, requireVisa } from './travel.js';
import { openWork } from './work-orders.js';

const errorCode = (error) => typeof error.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(error.code) ? error.code : 'ERROR';
const retryable = new Set(['BUSY', 'BRIDGE_OFFLINE', 'LIGHTHOUSE_OFFLINE', 'STALE', 'ACTIVE', 'FENCED', 'IN_FLIGHT']);

function configuredPeer(profile, pin) {
  const peer = profile.peers.find((entry) => entry.pin === pin);
  if (!peer) throw new StationError('TRUST', 'Pair the requested Station before resuming this mission.');
  return peer;
}

async function initialize(op, station, run) {
  let recovery;
  if (run.protected) {
    const profile = op.config();
    const standby = configuredPeer(profile, run.recovery.standby);
    const lighthouse = configuredPeer(profile, run.recovery.lighthouse);
    const planFile = station.file('operator-standby.json');
    if (!station.has('operator-standby.json')) {
      const { offer } = await requestOperator(op, standby, 'standby', { id: run.id, agentId: run.agentId, lighthouse: lighthouse.pin });
      writeAtomic(planFile, JSON.stringify(offer), 0o600);
    }
    recovery = buildRecoveryPlan(station, {
      endpoint: lighthouse.endpoint, pin: lighthouse.pin, standbyFile: planFile,
      standbyPin: standby.pin, leaseMs: run.recovery.leaseSeconds * 1000, job: CAPABILITY_JOB,
    });
  }
  const capabilityState = {
    version: 1, mission: { kind: run.kind, input: run.input }, pins: run.peers.filter(({ pin }) =>
      !run.recovery || ![run.recovery.standby, run.recovery.lighthouse].includes(pin)).map(({ pin }) => pin),
    attempts: [], visas: [], findings: [], pending: null, stage: null, outcome: null,
  };
  requireCapabilityState(capabilityState);
  await station.start({ job: CAPABILITY_JOB, agentId: run.agentId, missionId: run.id, recovery, capabilityState });
}

async function save(context, capability, label) {
  requireCapabilityState(capability);
  const cp = context.checkpoint;
  const complete = capability.outcome !== null;
  return context.commit(cp, `operator-${capability.attempts.length}-${label}`, () => ({
    ...cp, capability, complete, nextStep: complete ? cp.notes.length : 0,
    steps: complete ? [{ index: 0, note: cp.notes[0], section: capability.outcome }] : [],
  }));
}

function finishAttempt(state, status, code) {
  const { pin, target } = state.pending;
  return { ...state, pending: null, stage: null, attempts: [...state.attempts, { pin, target, status, code }] };
}

function runView(op, station, run, fallback) {
  if (!station.has('checkpoint.json')) return { id: run.id, agentId: run.agentId, state: 'queued', createdAt: run.createdAt };
  const cp = station.requireCheckpoint(station.loadPassport());
  const { passport, hops } = localTravel(station);
  const handoff = station.departure() && inspectBridge(station);
  const capability = cp.capability;
  return {
    id: cp.missionId, agentId: cp.agentId, createdAt: run.createdAt, passport, custody: hops,
    holder: handoff ? handoff.receiverFingerprint ?? null : op.pin,
    state: capability?.outcome ?? (handoff ? 'visiting' : 'routing'), authorityEpoch: station.visit()?.epoch ?? null,
    recovered: Boolean(fallback), ...(capability ? { ...capability } : {}),
  };
}

async function acquireOffers(op, peers) {
  const responses = await Promise.all(peers.map(async (peer) => {
    try {
      const { key, station, offer } = await requestOperator(op, peer, 'discover');
      const body = verifySignedRecord(offer, key);
      if (body.type !== 'capability-offer' || body.requester !== op.pin || body.station !== station ||
          !Array.isArray(body.capabilities) || body.capabilities.length > 3 || !(Date.parse(body.expiresAt) > Date.now())) {
        throw new StationError('TRUST', 'The Station returned an invalid capability offer.');
      }
      body.capabilities.forEach(requireCapability);
      return { pin: peer.pin, capabilities: body.capabilities, offer };
    } catch {
      return null;
    }
  }));
  return responses.filter(Boolean);
}

function verifyRecoveredStatus(run) {
  verifyCustody(run.passport, run.custody);
  if (!END_STATES.includes(run.state)) return;
  let restored = false;
  for (const receipt of run.findings ?? []) {
    const record = run.visas?.find((item) => recordDigest(item) === receipt.payload.permit);
    const key = publicKeyFromWire(record?.payload?.receiverPublicKey, 'ed25519');
    requireVisa(record, key, { allowExpired: true });
    const finding = verifyCapabilityFinding(receipt, record);
    if (finding.agentId !== run.agentId || finding.terms.passport !== recordDigest(run.passport) || finding.terms.missionId !== run.id) {
      throw new StationError('TRUST', 'The standby finding belongs to another mission.');
    }
    restored ||= finding.terms.id === RESTORE && finding.result.status === 'restored';
  }
  if (run.state === 'verified' && !restored) throw new StationError('TRUST', 'The standby report is missing a signed restore result.');
}

function findLatest(state, id) {
  const record = state.findings.find((item) => item.payload.terms.id === id);
  if (!record) return undefined;
  const visa = state.visas.find((entry) => recordDigest(entry) === record.payload.permit);
  if (!visa) throw new StationError('CHECKPOINT', 'The signed finding has no saved Visa.');
  return { record, visa, result: verifyCapabilityFinding(record, visa).result };
}

async function reserve(op, station, context, peer, candidate, offer, catalog) {
  const cp = context.checkpoint;
  const travel = localTravel(station);
  const authority = context.passport.recovery && await lighthouseRequest(
    station, context.passport.recovery, cp.agentId, 'work-identity',
  );
  const { key, station: receiver, visa } = await requestOperator(op, peer, 'negotiate', {
    travel, missionId: cp.missionId, capability: candidate.capability, input: candidate.input, offer,
    ...(authority ? { authority } : {}),
    ...(candidate.capability === RESTORE ? { catalog: catalog.record, catalogVisa: catalog.visa } : {}),
  });
  const terms = requireVisa(visa, key);
  const granted = terms.capability;
  const expected = { id: candidate.capability, missionId: cp.missionId, passport: recordDigest(travel.passport), input: candidate.input };
  const narrow = candidate.capability === RESTORE && candidate.input.report === 'record' && granted?.input?.report === 'checks'
    ? { ...expected, input: { ...expected.input, report: 'checks' } } : expected;
  if (terms.agentId !== cp.agentId || terms.senderPublicKey !== station.publicKeyB64 ||
      terms.receiverPublicKey !== receiver || canonical(granted) !== canonical(narrow)) {
    throw new StationError('VISA', 'The returned Visa changes this mission or action.');
  }
  return visa;
}

async function advanceRouting(op, station, run, kind) {
  const profile = op.config();
  const passport = station.loadPassport();
  const cp = station.requireCheckpoint(passport);
  if (cp.complete) return;
  const departure = station.departure()?.payload;
  const cancelled = station.has('operator-cancel.json');
  if (departure) {
    if (passport.recovery && kind === 'runs') {
      const view = await lighthouseRequest(station, passport.recovery, passport.agentId, 'observe');
      const standbyKey = passport.recovery.standby.payload.receiver;
      if (view.custodyHops?.some(({ payload }) => payload.type === 'custody-recovery' && payload.to === standbyKey)) {
        const standby = configuredPeer(profile, run.recovery.standby);
        if (cancelled) await requestOperator(op, standby, 'cancel-run', { id: run.id }).catch(() => {});
        const { run: recovered } = await requestOperator(op, standby, 'status', { id: run.id });
        if (recovered?.id === cp.missionId && recovered.agentId === cp.agentId &&
            recordDigest(recovered.passport) === recordDigest(localTravel(station).passport)) {
          verifyRecoveredStatus(recovered);
          saveSlot(station, 'status', { ...recovered, authorityEpoch: view.epoch, recovered: true });
        }
        return;
      }
    }
    registerReturn(op, kind, run.id, departure);
    if (cancelled) {
      const pending = cp.capability.pending;
      const peer = configuredPeer(profile, pending.pin);
      await requestOperator(op, peer, 'cancel-visit', { visa: pending.visa }).catch(() => {});
    }
    const result = await resolveBridgeVisit(station, {});
    if (result.status === 'pending' && !cancelled) await resendOverBridge(station, {});
    return;
  }

  const context = await openWork(station);
  const state = requireCapabilityState(context.checkpoint.capability);
  let held = state.pending;
  if (held) {
    const visa = held.visa;
    const permit = recordDigest(visa);
    const localAuthority = station.authority();
    if (visa.payload.senderPublicKey !== station.publicKeyB64 && kind === 'standbys') {
      return save(context, finishAttempt(state, 'superseded', 'RECOVERED'), 'takeover');
    }
    if (localAuthority?.returnedVisaId === permit || localAuthority?.closedVisaId === permit) {
      const finding = capabilityFindingFor(context.checkpoint, visa);
      const status = localAuthority.returnedVisaId === permit ? finding ? 'returned' : 'no-finding' : 'reclaimed';
      return save(context, finishAttempt(state, status, finding ? 'FINDING' : 'CLOSED'), status);
    }
    if (cancelled) return save(context, { ...finishAttempt(state, 'declined', 'CANCELLED'), outcome: 'cancelled' }, 'cancelled');
    try {
      const peer = configuredPeer(profile, held.pin);
      await departOverBridge(station, {
        endpoint: peer.endpoint, pin: peer.pin, visaRecord: visa,
        onPrepared: (record) => registerReturn(op, kind, run.id, record),
      });
    } catch (error) {
      if (station.departure() || retryable.has(error.code) && error.code !== 'BRIDGE_OFFLINE') throw error;
      const status = error.code === 'BRIDGE_OFFLINE' ? 'offline' : 'declined';
      return save(context, finishAttempt(state, status, errorCode(error)), status);
    }
    return;
  }
  if (cancelled) return save(context, { ...state, outcome: 'cancelled' }, 'cancelled');
  if (state.mission.kind === 'search' && findLatest(state, SEARCH)) return save(context, { ...state, outcome: 'completed' }, 'complete');
  if (state.findings.some((entry) => entry.payload.terms.id === RESTORE && entry.payload.result.status === 'restored')) {
    return save(context, { ...state, outcome: 'verified' }, 'verified');
  }
  const peers = profile.peers.filter(({ pin }) => state.pins.includes(pin));
  const offers = await acquireOffers(op, peers);
  const catalog = findLatest(state, CATALOG);
  const controller = await station.loadController(passport);
  const candidate = controller.nextCapability({ offers, mission: state.mission, catalog: catalog?.result, attempts: state.attempts });
  if (!candidate || state.attempts.length >= 64 || state.visas.length >= 15) {
    if (!state.findings.length && !offers.length) throw new StationError('PEERS_UNAVAILABLE', 'Check the paired Bridge listeners, then retry.');
    if (!candidate && catalog?.result.backups.some((backup) => backup.copies.some((pin) =>
      state.pins.includes(pin) && !offers.some((offer) => offer.pin === pin) &&
      !state.attempts.some((attempt) => attempt.pin === pin && attempt.target === backup.backupId)))) {
      throw new StationError('REPLICA_UNAVAILABLE', 'An untried archive is offline. Restore its Bridge connection and retry this mission.');
    }
    return save(context, { ...state, outcome: 'unverified' }, 'exhausted');
  }
  try {
    const peer = peers.find(({ pin }) => pin === candidate.pin);
    const visa = await reserve(op, station, context, peer, candidate, offers.find(({ pin }) => pin === peer.pin).offer, catalog);
    held = { pin: candidate.pin, target: candidate.target, visa };
  } catch (error) {
    const failure = { pin: candidate.pin, target: candidate.target, status: error.code === 'BRIDGE_OFFLINE' ? 'offline' : 'declined', code: errorCode(error) };
    return save(context, { ...state, attempts: [...state.attempts, failure] }, 'declined');
  }
  return save(context, { ...state, pending: held, visas: [...state.visas, held.visa] }, 'approved');
}

export async function advanceOperatorRun(op, kind, id) {
  return withStationLock(slotPath(op, kind, id), async () => {
    const stub = openSlot(op, kind, id, op.config().folder);
    if (!stub.has('run.json')) return;
    const run = readSlot(stub, 'run');
    const station = openSlot(op, kind, id, run.folder);
    const standby = kind === 'standbys';
    const saved = station.has('status.json') && readSlot(station, 'status');
    if (saved && END_STATES.includes(saved.state)) return;
    if (station.has('operator-error.json')) return;
    try {
      if (standby && !station.visit()?.recovered) {
        await recover(station, { endpoint: run.lighthouse.endpoint, pin: run.lighthouse.pin, agentId: run.agentId });
      } else if (!standby && !station.has('checkpoint.json')) {
        if (station.has('operator-cancel.json')) {
          saveSlot(station, 'status', { id, agentId: run.agentId, state: 'cancelled', createdAt: run.createdAt });
          return;
        }
        await initialize(op, station, run);
      }
      await advanceRouting(op, station, run, kind);
      const current = station.has('status.json') && readSlot(station, 'status');
      if (!standby && current?.recovered) return;
      saveSlot(station, 'status', runView(op, station, run, standby));
    } catch (error) {
      if (retryable.has(error.code) || (standby && !station.visit() && error.code === 'RECOVERY')) return;
      saveSlot(station, 'operator-error', { code: errorCode(error), message: error.message, at: new Date().toISOString() });
    }
  });
}

export function operatorHistory(op, onlyId) {
  const runs = [];
  for (const kind of ['runs', 'standbys']) {
    for (const id of onlyId ? [onlyId] : slotIds(op, kind)) {
      if (!fs.existsSync(slotPath(op, kind, id))) continue;
      const station = openSlot(op, kind, id, op.config().folder);
      if (!station.has('run.json')) continue;
      const run = readSlot(station, 'run');
      const status = station.has('status.json') ? readSlot(station, 'status') : {
        id, agentId: run.agentId, state: kind === 'standbys' ? 'standby-approved' : 'queued', createdAt: run.createdAt,
      };
      const error = station.has('operator-error.json') ? readSlot(station, 'operator-error') : null;
      const cancellation = station.has('operator-cancel.json') && !END_STATES.includes(status.state);
      runs.push({ ...status, slot: kind, cancellation, ...(error ? { state: 'paused', error } : {}) });
    }
  }
  return runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function operatorVisits(op) {
  return slotIds(op, 'visits').flatMap((id) => {
    const slot = openSlot(op, 'visits', id, op.config().folder);
    if (!slot.has('operator-visit.json')) return [];
    const meta = readSlot(slot, 'operator-visit');
    const stage = slot.has('operator-stage.json') ? readSlot(slot, 'operator-stage') : null;
    const retirement = slot.has('retired.json') ? slot.readEnvelope('retired.json', 'FENCED', 'Station retirement') : null;
    const fenced = retirement && slot.verifies(retirement) && retirement.payload.type === 'retired' &&
      retirement.payload.agentId === (stage?.agentId ?? slot.visit()?.passport.payload.agentId);
    const error = fenced ? { code: 'FENCED', at: retirement.payload.at }
      : slot.has('operator-error.json') ? readSlot(slot, 'operator-error') : null;
    return [{ id, capability: meta.capability, stage, error, ...(fenced ? { retirement } : {}), state: fenced ? 'fenced'
      : slot.has('operator-finished.json') ? 'returned' : stage ? 'checkpointed' : 'reserved' }];
  });
}
