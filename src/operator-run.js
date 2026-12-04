import fs from 'node:fs';
import { keyFingerprint, verifySignedRecord } from './bridge-crypto.js';
import { departOverBridge, inspectBridge, resolveBridgeVisit, resendOverBridge } from './bridge-delivery.js';
import { isBridgeTransportFailure } from './bridge-inbox-wire.js';
import { CATALOG, CAPABILITY_JOB, END_STATES, RESTORE, SEARCH, capabilityFindingFor, planVisitLimit, requireCapabilityState, verifyCapabilityFinding } from './capability-records.js';
import { requireCapability } from './capability-registry.js';
import { recordDigest, verifyCustody } from './custody.js';
import { authorityView, lighthouseRequest } from './lighthouse-wire.js';
import { deriveMissionOutputs, resolveMissionStep, validateMissionDefinition } from './mission-definition.js';
import { planSummary, previewMissionPlan } from './mission-plans.js';
import { requestOperator, registerReturn } from './operator-peer.js';
import { openSlot, readSlot, saveSlot, slotIds, slotPath } from './operator-store.js';
import { buildRecoveryPlan } from './recovery-policy.js';
import { pulseRecovery, recover } from './recovery.js';
import { sealMissionRecord, verifyCheckpointDecisions, verifyMissionRecord } from './run-record.js';
import { canonical, publicKeyFromWire, StationError, writeAtomic } from './station.js';
import { withStationLock } from './station-lock.js';
import { localTravel, requireVisa } from './travel.js';
import { openWork } from './work-orders.js';
import { initialProgress } from './platform/contracts.js';
import { advancePortableRun } from './platform/execute.js';
import { publicProgress, sealPlatformRun } from './platform/records.js';
import { visitPauseFor } from './platform/visit-pause.js';
import { readBatchCancellation } from './workspace/batch-control.js';

const errorCode = (error) => typeof error.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(error.code) ? error.code : 'ERROR';
const retryable = new Set(['BUSY', 'LIGHTHOUSE_OFFLINE', 'STALE', 'ACTIVE', 'FENCED', 'IN_FLIGHT']);

function configuredPeer(profile, pin) {
  const peer = profile.peers.find((entry) => entry.pin === pin);
  if (!peer) throw new StationError('TRUST', 'Pair the requested Station before resuming this mission.');
  return peer;
}

function requireBatchRecovery(op, run) {
  const expected = run.workspace?.batch?.recoveryDigest;
  if (expected && recordDigest(op.config().recovery) !== expected) {
    throw new StationError('RECOVERY_CHANGED', 'Restore the approved recovery configuration, then retry this mission.');
  }
}

async function initialize(op, station, run) {
  requireBatchRecovery(op, run);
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
      endpoint: lighthouse.endpoint, alternates: lighthouse.alternates, authority: lighthouse.authority, pin: lighthouse.pin, standbyFile: planFile,
      standbyPin: standby.pin, leaseMs: run.recovery.leaseSeconds * 1000, job: CAPABILITY_JOB,
    });
  }
  const capabilityState = {
    version: run.kind === 'agent' ? 3 : run.plan ? 2 : 1, mission: { kind: run.kind, input: run.input }, pins: run.peers.filter(({ pin }) =>
      !run.recovery || ![run.recovery.standby, run.recovery.lighthouse].includes(pin)).map(({ pin }) => pin),
    attempts: [], visas: [], findings: [], pending: null, stage: null, outcome: null,
    ...(run.plan ? { plan: run.plan, decisions: [], retry: null } : {}),
    ...(run.kind === 'agent' ? { platform: initialProgress(run.input, run.createdAt) } : {}),
  };
  requireCapabilityState(capabilityState);
  requireBatchRecovery(op, run);
  await station.start({ job: CAPABILITY_JOB, agentId: run.agentId, missionId: run.id, recovery, capabilityState,
    ...(run.kind === 'agent' ? { agentPackage: run.input.ref } : {}) });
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
  const { pin, target, visa } = state.pending;
  const step = visa.payload.capability.plan?.step;
  const attempt = { pin, target, status, code, ...(step ? { step } : {}) };
  return { ...state, pending: null, stage: null, attempts: [...state.attempts, attempt] };
}

function phases(state) {
  const { definition } = state.plan.payload;
  const completed = new Map(state.decisions.map((decision) => [decision.id, decision]));
  return definition.steps.map(({ id, kind, when }, index) => {
    const saved = completed.get(id);
    const next = state.outcome === 'unverified' ? 'blocked' : state.outcome === 'cancelled' ? 'cancelled' : 'running';
    return { id, kind, when: when ?? null, ...(saved ?? { state: index === state.decisions.length ? next : 'pending' }) };
  });
}

function runView(op, station, run, fallback) {
  if (!station.has('checkpoint.json')) return { id: run.id, agentId: run.agentId, state: 'queued', createdAt: run.createdAt };
  const cp = station.requireCheckpoint(station.loadPassport());
  const { passport, hops } = localTravel(station);
  const handoff = station.departure() && inspectBridge(station);
  const capability = cp.capability;
  const view = capability?.platform ? {
    ...capability, platform: publicProgress(capability.platform),
    mission: { kind: 'agent', input: { ref: capability.mission.input.ref, operation: capability.mission.input.operation, project: capability.mission.input.project } },
  } : capability;
  return {
    id: cp.missionId, agentId: cp.agentId, createdAt: run.createdAt, passport, custody: hops,
    holder: handoff ? handoff.receiverFingerprint ?? null : op.pin,
    state: capability?.outcome ?? (handoff ? 'visiting' : 'routing'), authorityEpoch: station.visit()?.epoch ?? null,
    recovered: Boolean(fallback), ...(view ? { ...view } : {}),
    ...(capability?.plan ? { planVersion: planSummary(capability.plan), steps: phases(capability) } : {}),
  };
}

async function acquireOffers(op, peers, project) {
  const responses = await Promise.all(peers.map(async (peer) => {
    try {
      const { key, station, offer } = await requestOperator(op, peer, 'discover', project ? { project } : {});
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

export async function previewOperatorPlan(op, definition, protectedRun) {
  validateMissionDefinition(definition);
  const { peers: configured, recovery } = op.config();
  if (protectedRun && !recovery) throw new StationError('RECOVERY', 'Authorize a standby and Lighthouse before using protection.');
  const peers = protectedRun ? configured.filter(({ pin }) => ![recovery.standby, recovery.lighthouse].includes(pin)) : configured;
  const projects = [...new Set(definition.steps.map(({ input }) => typeof input.project === 'string' ? input.project : null))];
  const offers = new Map();
  for (const project of projects) offers.set(project, await acquireOffers(op, peers, project));
  return previewMissionPlan(definition, peers, offers);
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

function findLatest(state, id, step, predicate = () => true) {
  const record = state.findings.find((item) => item.payload.terms.id === id && item.payload.terms.plan?.step === step && predicate(item));
  if (!record) return undefined;
  const visa = state.visas.find((entry) => recordDigest(entry) === record.payload.permit);
  if (!visa) throw new StationError('CHECKPOINT', 'The signed finding has no saved Visa.');
  const body = verifyCapabilityFinding(record, visa);
  return { record, visa, body, result: body.result };
}

async function reserve(op, station, context, peer, candidate, offer, catalog, plan, retryId) {
  const cp = context.checkpoint;
  const travel = localTravel(station);
  const authority = context.passport.recovery && await lighthouseRequest(
    station, context.passport.recovery, cp.agentId, 'work-identity',
  );
  const { key, station: receiver, visa } = await requestOperator(op, peer, 'negotiate', {
    travel, missionId: cp.missionId, capability: candidate.capability, input: candidate.input, offer,
    ...(authority ? { authority } : {}),
    ...(candidate.capability === RESTORE ? { catalog: catalog.record, catalogVisa: catalog.visa } : {}),
    ...(plan ? { plan } : {}), ...(retryId ? { retryId } : {}),
  });
  const terms = requireVisa(visa, key);
  const granted = terms.capability;
  const expected = { id: candidate.capability, missionId: cp.missionId, passport: recordDigest(travel.passport), input: candidate.input,
    ...(plan ? { plan } : {}) };
  const narrow = candidate.capability === RESTORE && candidate.input.report === 'record' && granted?.input?.report === 'checks'
    ? { ...expected, input: { ...expected.input, report: 'checks' } } : expected;
  if (terms.agentId !== cp.agentId || terms.senderPublicKey !== station.publicKeyB64 ||
      terms.receiverPublicKey !== receiver || canonical(granted) !== canonical(narrow)) {
    throw new StationError('VISA', 'The returned Visa changes this mission or action.');
  }
  return visa;
}

function settleStep(context, state, step, result, catalog) {
  if (!step.id) return save(context, { ...state, outcome: step.mission.kind === 'restore' ? 'verified' : 'completed' }, 'complete');
  const decision = {
    id: step.id, state: 'complete', finding: result.body.permit, catalog: step.mission.kind === 'restore' ? catalog.body.permit : null,
    outputs: deriveMissionOutputs(step.mission.kind, { finding: result.body, catalog: catalog?.result }),
  };
  return save(context, { ...state, decisions: [...state.decisions, decision] }, 'step-' + step.id);
}

async function advanceRouting(op, station, run, kind) {
  const profile = op.config();
  const passport = station.loadPassport();
  const cp = station.requireCheckpoint(passport);
  const departure = station.departure()?.payload;
  const cancelled = station.has('operator-cancel.json');
  if (passport.recovery && kind === 'runs' && (departure || cp.capability?.platform)) {
    const view = await lighthouseRequest(station, passport.recovery, passport.agentId, 'observe', authorityView);
    if (cp.capability?.platform && departure && view.holder !== station.publicKeyB64 &&
        view.ticket?.kind === 'effect' && view.leaseUntil <= Date.now()) {
      throw new StationError('UNCERTAIN', 'The previous Station has an unresolved write. Reconnect it to reconcile the saved operation before takeover or return.');
    }
    const standbyKey = passport.recovery.standby.payload.receiver;
    if (view.custodyHops?.some(({ payload }) => payload.type === 'custody-recovery' && payload.to === standbyKey)) {
      const standby = configuredPeer(profile, run.recovery.standby);
      if (cancelled) await requestOperator(op, standby, 'cancel-run', { id: run.id }).catch(() => {});
      const retry = station.has('operator-retry.json') && readSlot(station, 'operator-retry');
      const sent = station.has('operator-retry-forwarded.json') && readSlot(station, 'operator-retry-forwarded');
      if (!cancelled && retry && retry.id !== sent?.id) {
        await requestOperator(op, standby, 'retry-run', { id: run.id, retryId: retry.id });
        saveSlot(station, 'operator-retry-forwarded', retry);
      }
      const { run: recovered } = await requestOperator(op, standby, 'status', { id: run.id });
      if (recovered?.id === cp.missionId && recovered.agentId === cp.agentId &&
          recordDigest(recovered.passport) === recordDigest(localTravel(station).passport)) {
        verifyRecoveredStatus(recovered);
        if ((cp.capability?.plan || cp.capability?.platform) && END_STATES.includes(recovered.state)) {
          verifyMissionRecord(recovered.runRecord, {
            stations: [...new Set([op.pin, ...run.peers.map(({ pin }) => pin)])],
            lighthouses: [passport.recovery.pin],
          });
        }
        saveSlot(station, 'status', { ...recovered, authorityEpoch: view.epoch, recovered: true });
      }
      return;
    }
  }
  if (cp.complete) return;
  if (departure) {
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
      const paused = status === 'no-finding' && visitPauseFor(state, visa);
      return save(context, finishAttempt(state, status, paused ? 'PLAN_BLOCKED' : finding ? 'FINDING' : 'CLOSED'), status);
    }
    if (cancelled) return save(context, { ...finishAttempt(state, 'declined', 'CANCELLED'), outcome: 'cancelled' }, 'cancelled');
    try {
      const peer = configuredPeer(profile, held.pin);
      await departOverBridge(station, {
        endpoint: peer.endpoint, pin: peer.pin, visaRecord: visa, bridgeAlternates: peer.bridgeAlternates,
        onPrepared: (record) => registerReturn(op, kind, run.id, record),
      });
    } catch (error) {
      if (station.departure() || retryable.has(error.code)) throw error;
      const status = isBridgeTransportFailure(error) ? 'offline' : 'declined';
      return save(context, finishAttempt(state, status, errorCode(error)), status);
    }
    return;
  }
  if (cancelled) return save(context, { ...state, outcome: 'cancelled' }, 'cancelled');
  if (state.platform) return advancePortableRun(op, station, context, state, run.destination ?? run.workspace?.batch?.station);
  const definition = state.plan && verifyCheckpointDecisions(state, localTravel(station).passport, cp.missionId);
  if (definition && state.decisions.length === definition.steps.length) return save(context, { ...state, outcome: 'completed' }, 'complete-plan');
  const step = definition ? resolveMissionStep(definition, state.decisions.length, state.decisions) : { state: 'ready', mission: state.mission };
  if (step.state === 'skipped') {
    const decision = { id: step.id, state: 'skipped', outputs: {} };
    return save(context, { ...state, decisions: [...state.decisions, decision] }, 'skip-' + step.id);
  }
  if (step.state === 'blocked') throw new StationError('MISSION_BLOCKED', step.reason + ' Edit the inputs or condition and launch a new revision.');
  const retry = state.plan && station.has('operator-retry.json') && readSlot(station, 'operator-retry');
  if (retry && retry.id !== state.retry?.id) {
    return save(context, { ...state, retry: { id: retry.id, step: step.id, offset: state.attempts.length } }, 'retry-' + retry.id);
  }
  const catalog = findLatest(state, CATALOG, step.id);
  const { kind: action, input } = step.mission;
  const result = action === 'catalog' ? catalog : action === 'search' ? findLatest(state, SEARCH, step.id)
    : findLatest(state, RESTORE, step.id, (entry) => entry.payload.result.status === 'restored');
  if (result) return settleStep(context, state, step, result, catalog);
  const peers = profile.peers.filter(({ pin }) => state.pins.includes(pin));
  const offers = await acquireOffers(op, peers, input.project);
  const attempts = state.attempts.filter((entry, index) => entry.step === step.id &&
    !(state.retry && state.retry.step === step.id && index < state.retry.offset && ['declined', 'offline', 'reclaimed', 'no-finding'].includes(entry.status)));
  const controller = await station.loadController(passport);
  const candidate = controller.nextCapability({ offers, mission: step.mission, catalog: catalog?.result, attempts });
  const maxVisits = state.plan ? planVisitLimit() : 15;
  if (!candidate || state.attempts.length >= 64 || state.visas.length >= maxVisits) {
    if (state.plan && state.attempts.length < 64 && state.visas.length < maxVisits) {
      const needed = action === 'search' ? SEARCH : catalog ? RESTORE : CATALOG;
      if (!offers.some(({ capabilities }) => capabilities.includes(needed)) ||
          attempts.some(({ status }) => ['declined', 'offline'].includes(status))) {
        throw new StationError('APPROVAL_REQUIRED', 'Check the paired Station and approve ' + needed + ' for this input, then retry this step.');
      }
    }
    if (!state.findings.length && !offers.length) throw new StationError('PEERS_UNAVAILABLE', 'Check the paired Bridge listeners, then retry.');
    if (!candidate && catalog?.result.backups.some((backup) => backup.copies.some((pin) =>
      state.pins.includes(pin) && !offers.some((offer) => offer.pin === pin) &&
      !attempts.some((attempt) => attempt.pin === pin && attempt.target === backup.backupId)))) {
      throw new StationError('REPLICA_UNAVAILABLE', 'An untried archive is offline. Restore its Bridge connection and retry this mission.');
    }
    return save(context, { ...state, outcome: 'unverified' }, 'exhausted');
  }
  try {
    const peer = peers.find(({ pin }) => pin === candidate.pin);
    const binding = step.id ? { digest: recordDigest(state.plan), step: step.id } : undefined;
    const retryId = state.retry?.step === step.id ? state.retry?.id : undefined;
    const visa = await reserve(op, station, context, peer, candidate, offers.find(({ pin }) => pin === peer.pin).offer, catalog, binding, retryId);
    held = { pin: candidate.pin, target: candidate.target, visa };
  } catch (error) {
    const failure = { pin: candidate.pin, target: candidate.target,
      status: isBridgeTransportFailure(error) ? 'offline' : 'declined', code: errorCode(error), ...(step.id ? { step: step.id } : {}) };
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
    if (saved && END_STATES.includes(saved.state)) return true;
    try {
      if (run.workspace?.batch && !station.has('operator-cancel.json')) {
        const cancellation = readBatchCancellation(op, run.workspace.batch.id);
        if (cancellation) {
          saveSlot(station, 'operator-cancel', { requestedAt: cancellation.cancelledAt });
          if (station.has('operator-error.json')) fs.unlinkSync(station.file('operator-error.json'));
        }
      }
      if (station.has('operator-error.json') && !(standby && !station.visit()?.recovered &&
          readSlot(station, 'operator-error').code === 'UNCERTAIN')) return;
      if (!station.has('operator-cancel.json') && station.has('operator-wait.json')) {
        const waiting = readSlot(station, 'operator-wait');
        if (waiting.code === 'WAITING_STATION' && Date.parse(waiting.retryAt) > Date.now()) return;
      }
      if (standby && !station.visit()?.recovered) {
        await recover(station, { ...run.lighthouse, agentId: run.agentId });
        if (station.has('operator-error.json')) fs.unlinkSync(station.file('operator-error.json'));
      } else if (!standby && !station.has('checkpoint.json')) {
        if (station.has('operator-cancel.json')) {
          saveSlot(station, 'status', { id, agentId: run.agentId, state: 'cancelled', createdAt: run.createdAt });
          return true;
        }
        await initialize(op, station, run);
      }
      await advanceRouting(op, station, run, kind);
      if (station.has('operator-wait.json')) fs.unlinkSync(station.file('operator-wait.json'));
      const current = station.has('status.json') && readSlot(station, 'status');
      if (!standby && current?.recovered) return;
      const view = runView(op, station, run, standby);
      if ((view.plan || view.platform) && END_STATES.includes(view.state)) {
        const cp = station.requireCheckpoint(station.loadPassport());
        view.runRecord = station.has('operator-run-record.json') ? readSlot(station, 'operator-run-record') :
          view.platform ? await sealPlatformRun(station, cp) : await sealMissionRecord(station, cp);
        if (!station.has('operator-run-record.json')) saveSlot(station, 'operator-run-record', view.runRecord);
        view.authorityEpoch = view.runRecord.payload.authority?.payload.epoch ?? view.authorityEpoch;
      }
      saveSlot(station, 'status', view);
      return END_STATES.includes(view.state);
    } catch (error) {
      if (error.code === 'WAITING_STATION') {
        saveSlot(station, 'operator-wait', { code: error.code, message: error.message, at: new Date().toISOString(),
          retryAt: new Date(Date.now() + 1500).toISOString() });
        return;
      }
      const effectWaiting = error.code === 'UNCERTAIN' && !standby && station.departure();
      if (error.code === 'LIGHTHOUSE_OFFLINE' || effectWaiting) {
        const wait = station.has('operator-wait.json') && readSlot(station, 'operator-wait');
        if (wait?.code !== error.code) {
          const message = effectWaiting ? error.message : 'Waiting for a reachable Lighthouse with current authority.';
          saveSlot(station, 'operator-wait', { code: error.code, message, at: new Date().toISOString() });
        }
      }
      if (effectWaiting || isBridgeTransportFailure(error) || retryable.has(error.code) ||
          (standby && !station.visit() && error.code === 'RECOVERY')) return;
      saveSlot(station, 'operator-error', { code: errorCode(error), message: error.message, at: new Date().toISOString() });
    }
  });
}

export function operatorHistory(op, onlyId, { tolerateDamage = false } = {}) {
  const runs = [];
  for (const kind of ['runs', 'standbys']) {
    for (const id of onlyId ? [onlyId] : slotIds(op, kind)) {
      if (!fs.existsSync(slotPath(op, kind, id))) continue;
      try {
        const station = openSlot(op, kind, id, op.config().folder);
        if (!station.has('run.json')) continue;
        const run = readSlot(station, 'run');
        const status = station.has('status.json') ? readSlot(station, 'status') : {
          id, agentId: run.agentId, state: kind === 'standbys' ? 'standby-approved' : 'queued', createdAt: run.createdAt,
          ...(run.plan ? { planVersion: planSummary(run.plan) } : {}),
          ...(run.kind === 'agent' ? { mission: { kind: 'agent', input: { ref: run.input.ref, operation: run.input.operation, project: run.input.project } } } : {}),
        };
        runs.push({ ...runStatus(station, status), slot: kind, ...(run.destination ? { destination: run.destination } : {}),
          ...(run.workspace?.batch ? { batch: run.workspace.batch }
            : run.workspace?.skill || run.workspace?.creator ? { workspace: run.workspace } : run.workspace
            ? { workspace: { dotId: run.workspace.dotId, dot: run.workspace.dot, revision: run.workspace.revision,
              ...(run.workspace.intent ? { intentId: run.workspace.intent.id, intentRevision: run.workspace.intent.revision } : {}) } }
            : {}),
        });
      } catch (error) {
        if (!tolerateDamage) throw error;
        runs.push({ id, slot: kind, state: 'paused', damaged: true, createdAt: '',
          error: { code: 'RUN_RECORD', message: 'Inspect and restore the signed state for this run.' } });
      }
    }
  }
  return runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function runStatus(station, status) {
  const error = station.has('operator-error.json') ? readSlot(station, 'operator-error') : null;
  const waiting = station.has('operator-wait.json') && !END_STATES.includes(status.state) ? readSlot(station, 'operator-wait') : null;
  const cancellation = (status.cancellation || station.has('operator-cancel.json')) && !END_STATES.includes(status.state);
  return { ...status, cancellation, ...(waiting && !error ? { state: waiting.code === 'WAITING_STATION' ? 'waiting-station' : 'waiting-authority', error: waiting } : {}),
    ...(error ? { state: 'paused', error,
    ...(status.steps ? { steps: status.steps.map((step) => step.state === 'running' ? { ...step, state: 'blocked' } : step) } : {}),
  } : {}) };
}

export function readOperatorRunRecord(op, id) {
  if (!id) throw new StationError('CONFIG', 'Supply the settled mission ID.');
  const run = operatorHistory(op, id).find((entry) => entry.runRecord);
  if (!run) throw new StationError('RUN_RECORD', 'Choose a settled mission builder run with a signed record.');
  return run.runRecord;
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
