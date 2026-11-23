import { keysAre } from '../backup-records.js';
import { verifySignedRecord } from '../bridge-crypto.js';
import { capabilityFindingFor, requireCapabilityState, verifyCapabilityFinding } from '../capability-records.js';
import { recordDigest } from '../custody.js';
import { lighthouseRequest } from '../lighthouse-wire.js';
import { requestOperator } from '../operator-peer.js';
import { readSlot, saveSlot } from '../operator-store.js';
import { connectRecovery, pulseRecovery, reconcileEffectCheckpoint } from '../recovery.js';
import { publicKeyFromWire } from '../station.js';
import { localTravel, requireVisa } from '../travel.js';
import { applicationFor, plannerContext, plannerPauses, validateAction } from './actions.js';
import { AGENT_CAPABILITY, boundedJson, commandId, grantScope, isDigest, jsonBytes, platformError, projectOutput,
  projectedSchema, requireProgress, same, validateAgentScope } from './contracts.js';
import { chooseOffer, collectPlatformOffers, dispatchDelegation, prepareDelegation, verifyPlatformWork } from './peers.js';
import { PLANNER_RUNTIME } from './packages.js';
import { backupProject, projectMatches, restoreProject } from './project-recovery.js';
import { evaluateController } from './sandbox.js';
import { validateValue } from './schemas.js';
import { checkPackagePolicy, installedPackage, liveResources, ownerPin, requirePolicy, resourceMatch } from './store.js';
import { verifyVisitPause, visitPauseFor } from './visit-pause.js';

function at() {
  return new Date().toISOString();
}

const nativeProofLabel = 'operator-native-write';

function budget(request, progress, bytes = 0, { reconciliation = false } = {}) {
  if (!reconciliation && Date.now() >= Date.parse(progress.startedAt) + request.budget.seconds * 1000) {
    throw platformError('AGENT_BUDGET', 'The mission reached its deadline. Start a new run with an approved time budget.');
  }
  if (progress.transferBytes + bytes > request.budget.transferBytes) throw platformError('AGENT_BUDGET', 'The approved package and delegation transfer budget was exhausted.');
}

function envelopeFor(station, context, progress, scope, permit) {
  const { passport } = localTravel(station);
  const { checkpoint: cp } = context;
  return { version: 1, passport: recordDigest(passport), agentId: cp.agentId, missionId: cp.missionId,
    ref: scope.ref, station: station.publicKeyB64, request: scope.request, permit: recordDigest(permit), index: progress.turn };
}

export async function commitPlatform(context, state, progress, label, { kind = 'compute', outcome = state.outcome } = {}) {
  const cp = context.checkpoint;
  const complete = outcome !== null;
  return context.commit(cp, 'agent-' + label, () => {
    const next = { ...state, platform: requireProgress(progress, state.mission.input), outcome };
    requireCapabilityState(next);
    return { ...cp, capability: next, complete, nextStep: complete ? cp.notes.length : 0,
      steps: complete ? [{ index: 0, note: cp.notes[0], section: outcome }] : [] };
  }, { kind });
}

function localPermit(station, context, progress, scope) {
  return station.sign({ type: 'platform-local-grant', version: 1, agentId: context.checkpoint.agentId,
    missionId: context.checkpoint.missionId, passport: context.passportDigest, scope, station: station.publicKeyB64,
    issuedAt: at(), expiresAt: new Date(Date.parse(progress.startedAt) + context.checkpoint.capability.mission.input.budget.seconds * 1000).toISOString() });
}

function route(station, context, event, detail) {
  return station.sign({ type: 'platform-route', version: 1, passport: context.passportDigest, missionId: context.checkpoint.missionId,
    agentId: context.checkpoint.agentId, event, station: station.publicKeyB64, detail, at: at() });
}

function checkedTerms(scope, policy, request) {
  const current = grantScope(request, policy);
  if (scope.commands.some((name) => !current.commands.includes(name)) || scope.delegates.some((name) => !current.delegates.includes(name)) ||
      scope.model !== current.model || (scope.snapshots && !current.snapshots) ||
      (current.returns !== null && (scope.returns === null || scope.returns.some((field) => !current.returns.includes(field))))) {
    throw platformError('APPROVAL_REQUIRED', 'The owner changed this grant. Approve its exact scope or return the agent.');
  }
  return scope;
}

function verifyTurnBase(entry, request, permit, context) {
  if (!keysAre(entry, ['receipt', 'localGrant', 'work']) || !entry.receipt?.payload) throw platformError('CHECKPOINT', 'A signed agent turn is missing.');
  const key = publicKeyFromWire(entry.receipt.payload.station, 'ed25519');
  const body = verifySignedRecord(entry.receipt, key);
  if (!keysAre(body, ['type', 'version', 'passport', 'agentId', 'missionId', 'ref', 'station', 'request', 'permit', 'index', 'kind', 'name',
    'key', 'inputDigest', 'outputDigest', 'stateDigest', 'checkpoint', 'usage', 'completedAt']) ||
      body.type !== 'platform-turn' || body.version !== 1 || body.passport !== context.passport || body.agentId !== context.agentId ||
      body.missionId !== context.missionId || !same(body.ref, request.ref) || body.request !== (context.requestDigest ?? recordDigest(request)) ||
      body.permit !== recordDigest(permit) || !['command', 'delegate', 'infer', 'finish'].includes(body.kind) ||
      !isDigest(body.inputDigest) || !isDigest(body.outputDigest) || !isDigest(body.stateDigest) || !isDigest(body.key) ||
      !(body.checkpoint === null || isDigest(body.checkpoint)) || !Number.isFinite(Date.parse(body.completedAt)) ||
      !keysAre(body.usage, ['cpuMicros', 'wallMicros', 'modelCalls', 'inputTokens', 'outputTokens', 'paidInputTokens', 'paidOutputTokens', 'cache']) ||
      Object.entries(body.usage).some(([name, n]) => name === 'cache' ? !cacheUsage(n, body.usage.inputTokens) : !Number.isSafeInteger(n) || n < 0)) {
    throw platformError('RUN_RECORD', 'The signed turn does not match the mission or approved package.');
  }
  return body;
}

function cacheUsage(value, inputTokens) {
  if (value === null) return true;
  const counts = ['uncachedInputTokens', 'cacheReadInputTokens', 'cacheWriteInputTokens'];
  return keysAre(value, [...counts, 'firstTokenMicros']) && counts.every((name) => Number.isSafeInteger(value[name]) && value[name] >= 0) &&
    counts.reduce((sum, name) => sum + value[name], 0) === inputTokens &&
    (value.firstTokenMicros === null || (Number.isSafeInteger(value.firstTokenMicros) && value.firstTokenMicros >= 0));
}

export function verifyJournal(journal, request, passport, missionId, visas, { trust, allowedHops, localHolders, requestDigest } = {}) {
  const identity = { passport: recordDigest(passport), agentId: passport.payload.agentId, missionId };
  const records = new Map(visas.map((visa) => [recordDigest(visa), visa]));
  let finished = false;
  return journal.map((entry, index) => {
    const permit = entry.localGrant ?? records.get(entry.receipt?.payload?.permit);
    if (!permit) throw platformError('RUN_RECORD', 'A signed turn has no approved grant.');
    const body = verifyTurnBase(entry, request, permit, { ...identity, requestDigest });
    const stationKey = publicKeyFromWire(body.station, 'ed25519');
    if (trust) trust(stationKey);
    const scope = entry.localGrant ? verifySignedRecord(permit, stationKey).scope : requireVisa(permit, stationKey, { allowExpired: true }).capability.input;
    validateAgentScope(scope);
    const terms = permit.payload;
    if (entry.localGrant) {
      if (terms.type !== 'platform-local-grant' || terms.version !== 1 || terms.passport !== identity.passport ||
          terms.agentId !== identity.agentId || terms.missionId !== missionId || terms.station !== body.station || (localHolders && !localHolders.has(body.station))) {
        throw platformError('RUN_RECORD', 'The local grant belongs to another Passport or host.');
      }
    } else if (terms.receiverPublicKey !== body.station || terms.agentId !== identity.agentId || terms.capability.id !== AGENT_CAPABILITY ||
        terms.capability.passport !== identity.passport || terms.capability.missionId !== missionId || (allowedHops && !allowedHops.has(body.permit))) {
      throw platformError('RUN_RECORD', 'The Visa has no matching admission under this Passport.');
    }
    if (!same(scope.ref, request.ref) || scope.request !== body.request || scope.operation !== request.operation || scope.project !== request.project ||
        body.index !== index || body.key !== commandId(missionId, identity.passport, index, body.kind) ||
        !(Date.parse(body.completedAt) < Date.parse(terms.expiresAt)) || finished ||
        (body.kind === 'command' && !scope.commands.includes(body.name)) ||
        (body.kind === 'delegate' && !scope.delegates.includes(body.name)) || (body.kind === 'infer' && scope.model !== body.name)) {
      throw platformError('RUN_RECORD', 'The turn exceeds its approved scope or sequence.');
    }
    if (body.kind === 'delegate') {
      const order = entry.work?.order?.payload;
      const finding = verifyPlatformWork(entry.work, passport, { missionId, sender: order?.sender, alias: body.name,
        turn: index, ref: order?.ref, operation: order?.operation });
      if (trust) {
        trust(publicKeyFromWire(entry.work.workerPassport.payload.issuerPublicKey, 'ed25519'));
        trust(publicKeyFromWire(order.sender, 'ed25519'));
      }
      if (recordDigest(finding.output) !== body.outputDigest) throw platformError('RUN_RECORD', 'The turn output differs from its signed work finding.');
    } else if (entry.work !== null) throw platformError('RUN_RECORD', 'Only a delegation may attach a worker finding.');
    finished ||= body.kind === 'finish';
    return { body, scope };
  });
}

async function invokeModel(op, action, scope, request, progress, key) {
  const provider = op.platform.models.get(scope.model);
  if (!provider || typeof provider.countTokens !== 'function') throw platformError('RESOURCE', 'Start the approved model executor with token accounting.');
  const already = progress.journal.reduce((usage, { receipt }) => {
    const turn = receipt.payload.usage;
    return { modelCalls: usage.modelCalls + turn.modelCalls, inputTokens: usage.inputTokens + turn.inputTokens,
      outputTokens: usage.outputTokens + turn.outputTokens };
  }, { modelCalls: 0, inputTokens: 0, outputTokens: 0 });
  const available = request.budget.outputTokens - already.outputTokens;
  if (already.modelCalls >= request.budget.modelCalls || already.inputTokens >= request.budget.inputTokens || available < 1) {
    throw platformError('AGENT_BUDGET', 'The approved model call or token budget was exhausted.');
  }
  const inputTokens = await provider.countTokens(action.prompt);
  if (!Number.isSafeInteger(inputTokens) || inputTokens < 0 || already.inputTokens + inputTokens > request.budget.inputTokens) {
    throw platformError('AGENT_BUDGET', 'The submitted prompt exceeds the remaining approved token budget.');
  }
  const result = await provider.invoke({ key, prompt: action.prompt, maxOutputTokens: available });
  if (!keysAre(result, ['output', 'inputTokens', 'outputTokens', 'paidInputTokens', 'paidOutputTokens', ...(result?.telemetry ? ['telemetry'] : [])]) ||
      !boundedJson(result.output) || !Number.isSafeInteger(result.inputTokens) || result.inputTokens < 0 ||
      already.inputTokens + result.inputTokens > request.budget.inputTokens || !Number.isSafeInteger(result.outputTokens) ||
      result.outputTokens < 0 || result.outputTokens > available || !Number.isSafeInteger(result.paidInputTokens) ||
      !Number.isSafeInteger(result.paidOutputTokens) || result.paidInputTokens < 0 || result.paidInputTokens > result.inputTokens ||
      result.paidOutputTokens < 0 || result.paidOutputTokens > result.outputTokens || !cacheUsage(result.telemetry ?? null, result.inputTokens)) {
    throw platformError('MODEL', 'The approved model returned an invalid usage receipt.');
  }
  return result;
}

async function step(op, station, context, state, pkg, policy, scope, permit, local, sender) {
  const cp = context.checkpoint;
  const request = state.mission.input;
  const progress = state.platform;
  const { manifest } = pkg;
  const planner = manifest.runtime === PLANNER_RUNTIME;
  const travel = localTravel(station);
  const host = applicationFor(op, manifest, request.project, scope);
  if (progress.turn) {
    const previous = verifyJournal(progress.journal, request, travel.passport, cp.missionId, state.visas).at(-1).body;
    if (previous.stateDigest !== recordDigest(progress.state) || previous.outputDigest !== recordDigest(progress.last?.output) ||
        (planner && (previous.kind !== progress.last?.type || previous.name !== progress.last?.name)) ||
        previous.checkpoint !== (progress.project ? recordDigest(progress.project) : null)) {
      throw platformError('CHECKPOINT', 'The resumed state or native project differs from the last signed turn.');
    }
  } else if (planner && (!same(request.initialState, {}) || !same(progress.state, {}))) {
    throw platformError('PLAN_DEFINITION', 'Start a new planner mission with an empty checkpoint.');
  }
  budget(request, progress);
  const nativeRetry = progress.pending?.action.type === 'command' && host?.receipt?.(request.project, progress.pending.key);
  const authority = planner ? recordDigest(permit) : null;
  const observationScope = planner ? recordDigest([authority, progress.retry?.id ?? null]) : null;
  if (planner && progress.pending && progress.pending.authority !== authority && !progress.pending.delegate && !nativeRetry) {
    const action = progress.pending.action;
    const mightHaveWritten = action.type === 'command' && manifest.commands[action.name]?.mode === 'write';
    if (mightHaveWritten && !context.passport.recovery) {
      throw platformError('PLAN_BLOCKED', 'The grant changed while a write was pending. Inspect the application receipt and restore the approved scope to reconcile it.');
    }
    // Lighthouse rejects this checkpoint while an effect ticket remains unresolved.
    return commitPlatform(context, state, { ...progress, pending: null }, 'replan-' + progress.turn + '-' + authority);
  }
  if (host && progress.project && !nativeRetry && !projectMatches(host, station, request.project, progress.project)) {
    if (!scope.snapshots) throw platformError('APPROVAL_REQUIRED', 'The receiving owner must approve restoring the saved application checkpoint.');
    await context.commit(cp, 'agent-adopt-' + recordDigest(progress.project), async () => {
      const bytes = await restoreProject(host, station, context, request.project, progress.project,
        (count) => budget(request, progress, count));
      return bytes ? { ...cp, capability: { ...state, platform: { ...progress, transferBytes: progress.transferBytes + bytes } } } : cp;
    }, { kind: 'effect' });
    return;
  }
  if (!progress.pending) {
    const turnsLeft = Math.min(manifest.limits.turns, request.budget.turns) - progress.turn;
    if (turnsLeft <= 0) throw platformError('AGENT_BUDGET', 'The agent exhausted its approved turn budget.');
    validateValue(manifest.state, progress.state, 'portable checkpoint');
    const unavailable = planner ? progress.routes.filter(({ payload }) => payload.event === 'delegate-unavailable' &&
      payload.detail.observationScope === observationScope).map(({ payload }) => payload.detail.alias) : [];
    const planningScope = unavailable.length ? { ...scope, delegates: scope.delegates.filter((alias) => !unavailable.includes(alias)) } : scope;
    const measured = await evaluateController(pkg.source, { operation: request.operation, input: request.input, state: progress.state,
      last: progress.last, turn: progress.turn, host: { app: manifest.hosts.app, project: request.project },
      ...plannerContext(manifest, planningScope, observationScope, turnsLeft, Boolean(context.passport.recovery)) }, manifest.limits.scriptMs);
    const action = validateAction(measured.action, manifest, request.operation, planningScope);
    if (action.type === 'pause') {
      const reason = action.reason === 'scope' && unavailable.length ? 'worker-unavailable' : action.reason;
      if (local) throw platformError('PLAN_BLOCKED', plannerPauses.get(reason));
      const peer = op.config().peers.find(({ pin }) => pin === sender);
      const advertised = peer && await requestOperator(op, peer, 'platform-features').catch(() => null);
      if (!advertised?.features?.includes('signed-planner-pause-v1')) {
        saveSlot(station, 'operator-legacy-pause', { permit: authority, reason, turn: progress.turn });
        return;
      }
      const paused = route(station, context, 'planner-paused', { permit: authority, turn: progress.turn, reason });
      verifyVisitPause(paused.payload, permit, progress.turn);
      return commitPlatform(context, state, { ...progress, routes: [...progress.routes, paused] }, 'pause-' + authority);
    }
    const key = commandId(cp.missionId, context.passportDigest, progress.turn, action.type);
    const pending = { ...measured, action, key, delegate: null, ...(planner ? { authority } : {}) };
    const label = 'prepare-' + progress.turn + (planner ? '-' + recordDigest([authority, action]) : '');
    return commitPlatform(context, state, { ...progress, pending }, label);
  }
  const { action, key, cpuMicros, wallMicros, delegate } = progress.pending;
  validateAction(action, manifest, request.operation, scope);
  if (key !== commandId(cp.missionId, context.passportDigest, progress.turn, action.type)) throw platformError('CHECKPOINT', 'The saved operation does not match its mission turn.');
  if (action.type === 'delegate' && !delegate) {
    const prepared = await prepareDelegation(op, station, context, request, action, manifest.delegates[action.name], state.pins,
      { allowMissing: planner });
    if (!prepared) {
      const origin = route(station, context, 'delegate-unavailable', { alias: action.name, observationScope,
        reason: 'No live worker approved for this delegation. Search the remaining actions.' });
      return commitPlatform(context, state, { ...progress, pending: null, routes: [...progress.routes, origin] },
        'worker-unavailable-' + progress.routes.length);
    }
    const bytes = jsonBytes(prepared.data);
    budget(request, progress, bytes + 8192);
    return commitPlatform(context, state, { ...progress, transferBytes: progress.transferBytes + bytes,
      pending: { ...progress.pending, delegate: prepared } }, 'order-' + progress.turn);
  }
  const kind = action.type === 'infer' || (action.type === 'command' && manifest.commands[action.name].mode === 'write') ? 'effect' : 'compute';
  if (kind === 'effect' && action.type === 'command' && context.passport.recovery && !scope.snapshots) {
    throw platformError('APPROVAL_REQUIRED', 'Protected native writes require owner-approved encrypted project checkpoints.');
  }
  return context.commit(cp, 'agent-execute-' + key, async () => {
    const usage = { cpuMicros, wallMicros, modelCalls: 0, inputTokens: 0, outputTokens: 0, paidInputTokens: 0, paidOutputTokens: 0, cache: null };
    let work = null;
    let snapshot = progress.project;
    let output;
    let extraBytes = 0;
    let completedAt;
    const name = action.name ?? (action.type === 'infer' ? scope.model : request.operation);
    const started = performance.now();
    if (action.type === 'command') {
      if (!host) throw platformError('APPLICATION', 'Start the approved native application before this command.');
      const actor = { agentId: cp.agentId, missionId: cp.missionId, packageDigest: request.ref.digest };
      const result = await host.execute({ project: request.project, command: action.name, key, input: action.input, actor });
      output = validateValue(manifest.commands[action.name].output, result.output, 'native command result');
      if (scope.snapshots) {
        snapshot = result.snapshot;
        if (!local && kind === 'effect' && context.passport.recovery && typeof host.receipt === 'function') {
          const localReceipt = host.receipt(request.project, key);
          const authorization = station.recoveryWork?.authorization;
          const previous = station.has(nativeProofLabel + '.json') && readSlot(station, nativeProofLabel);
          if (localReceipt && authorization) {
            if (previous?.key === key) {
              if (previous.receipt !== recordDigest(localReceipt) || previous.permit !== recordDigest(permit)) {
                throw platformError('UNCERTAIN', 'The stored native write proof does not match its receipt and original Visa.');
              }
              snapshot = previous.snapshot;
              completedAt = previous.completedAt;
            } else {
              completedAt = at();
              saveSlot(station, nativeProofLabel, { key, permit: recordDigest(permit), receipt: recordDigest(localReceipt),
                snapshot, completedAt, authorization });
            }
          }
        }
        extraBytes = await backupProject(host, station, context, request.project, snapshot, progress.project,
          (bytes) => budget(request, progress, bytes));
      }
    } else if (action.type === 'delegate') {
      work = await dispatchDelegation(op, station, context, delegate);
      const contract = manifest.delegates[action.name];
      const finding = verifyPlatformWork(work, travel.passport, { missionId: cp.missionId, sender: delegate.data.order.payload.sender,
        alias: action.name, turn: progress.turn, ref: contract.ref, operation: contract.operation, output: contract.output });
      output = finding.output;
      extraBytes = jsonBytes(work.finding);
      usage.cpuMicros += finding.usage.cpuMicros;
    } else if (action.type === 'infer') {
      const measured = await invokeModel(op, action, scope, request, progress, key);
      const { output: answer, telemetry, ...tokens } = measured;
      output = answer;
      Object.assign(usage, tokens, { modelCalls: 1, cache: telemetry ?? null });
    } else {
      output = projectOutput(manifest.operations[request.operation].output, action.output, scope.returns);
    }
    budget(request, progress, extraBytes);
    usage.wallMicros += Math.round((performance.now() - started) * 1000);
    const receipt = station.sign({ type: 'platform-turn', ...envelopeFor(station, context, progress, scope, permit),
      kind: action.type, name, key, inputDigest: recordDigest(action.input ?? action.prompt ?? null),
      outputDigest: recordDigest(output), stateDigest: recordDigest(action.state), checkpoint: snapshot ? recordDigest(snapshot) : null,
      usage, completedAt: completedAt ?? at() });
    const routes = work ? [...progress.routes, route(station, context, 'delegate', { target: delegate.target,
      reason: 'The approved resident worker has the declared operation and project', order: work.order.payload.id })] : progress.routes;
    const next = { ...progress, pending: null, turn: progress.turn + 1, state: action.state, project: snapshot, routes,
      last: { type: action.type, name, output }, transferBytes: progress.transferBytes + extraBytes,
      journal: [...progress.journal, { receipt, localGrant: local ? permit : null, work }],
      result: action.type === 'finish' ? { output, schema: projectedSchema(manifest.operations[request.operation].output, scope.returns) } : null };
    verifyJournal(next.journal, request, travel.passport, cp.missionId, state.visas);
    requireProgress(next, request);
    return { ...cp, capability: { ...state, platform: next } };
  }, { kind });
}

export async function reconcilePortableWrite(op, station, meta) {
  const passport = station.loadPassport();
  if (!passport.recovery || !station.has(nativeProofLabel + '.json')) return;
  station.assertNotDeparted();
  const managed = await connectRecovery(station, passport, station.requireCheckpoint(passport));
  const cp = managed.checkpoint;
  const state = cp.capability;
  const progress = state.platform;
  const pending = progress.pending;
  const saved = readSlot(station, nativeProofLabel);
  if (saved.key !== pending?.key || pending.action.type !== 'command') return;
  const visaRecord = state.pending.visa;
  const visa = requireVisa(visaRecord, station.publicKey, { allowExpired: true });
  const travel = localTravel(station);
  const passportDigest = recordDigest(travel.passport);
  const expectedTicket = recordDigest([cp.missionId, cp.nextStep, 'agent-execute-' + pending.key]);
  const auth = saved.authorization?.payload;
  const request = state.mission.input;
  if (managed.ticket?.id !== expectedTicket || managed.ticket.kind !== 'effect' ||
      auth?.id !== expectedTicket || auth.kind !== 'effect' || auth.writer !== station.publicKeyB64 ||
      auth.passport !== passportDigest || auth.epoch !== managed.version.epoch || auth.revision !== managed.version.revision ||
      visa.capability.missionId !== cp.missionId || visa.capability.passport !== passportDigest ||
      saved.permit !== recordDigest(visaRecord) ||
      !(Date.parse(saved.completedAt) >= Date.parse(progress.startedAt) && Date.parse(saved.completedAt) < Date.parse(visa.expiresAt)) ||
      pending.key !== commandId(cp.missionId, passportDigest, progress.turn, 'command')) {
    throw platformError('UNCERTAIN', 'The committed native write has no matching proof under the original Visa and Lighthouse ticket.');
  }
  const policy = requirePolicy(op, op.config(), request, meta.owner, meta.sender);
  const { manifest } = checkPackagePolicy(installedPackage(op, request.ref), policy);
  const scope = checkedTerms(visa.capability.input, policy, request);
  const action = validateAction(pending.action, manifest, request.operation, scope);
  const spec = manifest.commands[action.name];
  if (!scope.snapshots || spec.mode !== 'write') throw platformError('APPROVAL_REQUIRED', 'Restore the approved write and checkpoint scope to proceed.');
  const host = applicationFor(op, manifest, request.project, scope);
  const native = host?.receipt?.(request.project, pending.key);
  const actor = { agentId: cp.agentId, missionId: cp.missionId, packageDigest: request.ref.digest };
  const inputDigest = recordDigest(action.input);
  if (!native || native.key !== pending.key || native.command !== action.name || native.inputDigest !== inputDigest ||
      !same(native.actor, actor) || saved.receipt !== recordDigest(native)) {
    throw platformError('UNCERTAIN', 'Bring the matching durable application receipt back online before recovery can continue.');
  }
  const output = validateValue(spec.output, native.output, 'recovered native command result');
  const context = { passport, passportDigest, checkpoint: cp };
  const extraBytes = await backupProject(host, station, context, request.project, saved.snapshot, progress.project,
    (count) => budget(request, progress, count, { reconciliation: true }), { recoveryOperation: saved.authorization });
  const receipt = station.sign({
    type: 'platform-turn', ...envelopeFor(station, context, progress, scope, visaRecord),
    kind: 'command', name: action.name, key: pending.key, inputDigest,
    outputDigest: recordDigest(output), stateDigest: recordDigest(action.state), checkpoint: recordDigest(saved.snapshot),
    usage: { cpuMicros: pending.cpuMicros, wallMicros: pending.wallMicros, modelCalls: 0, inputTokens: 0,
      outputTokens: 0, paidInputTokens: 0, paidOutputTokens: 0, cache: null },
    completedAt: saved.completedAt,
  });
  const next = { ...progress, pending: null, turn: progress.turn + 1, state: action.state, project: saved.snapshot,
    last: { type: 'command', name: action.name, output }, transferBytes: progress.transferBytes + extraBytes,
    journal: [...progress.journal, { receipt, localGrant: null, work: null }] };
  verifyJournal(next.journal, request, travel.passport, cp.missionId, state.visas);
  requireProgress(next, request);
  await reconcileEffectCheckpoint(station, passport, { ...cp, capability: { ...state, platform: next } }, saved.authorization);
}

export async function advancePortableVisit(op, station, context, visaRecord, meta) {
  const cp = context.checkpoint;
  const state = cp.capability;
  const request = state.mission.input;
  const progress = state.platform;
  const visa = requireVisa(visaRecord, station.publicKey);
  const policy = requirePolicy(op, op.config(), request, meta.owner, meta.sender);
  const pkg = checkPackagePolicy(installedPackage(op, request.ref), policy);
  const scope = checkedTerms(visa.capability.input, policy, request);
  if (progress.result) {
    if (capabilityFindingFor(cp, visaRecord)) return;
    const permit = recordDigest(visaRecord);
    const result = station.sign({ type: 'capability-finding', version: 1, agentId: cp.agentId, terms: visa.capability,
      station: station.publicKeyB64, permit, completedAt: at(), result: { output: progress.result.output, journal: recordDigest(progress.journal) } });
    verifyCapabilityFinding(result, visaRecord);
    await context.commit(cp, 'agent-visit-finding', () => ({ ...cp, capability: { ...state, findings: [...state.findings, result] } }));
    return;
  }
  if (policy.holdAfter && progress.turn >= policy.holdAfter && !station.has('operator-release.json')) {
    if (!station.has('operator-stage.json')) saveSlot(station, 'operator-stage', { agentId: cp.agentId, missionId: cp.missionId,
      permit: recordDigest(visaRecord), turn: progress.turn, committedAt: progress.journal.at(-1).receipt.payload.completedAt });
    if (context.passport.recovery) await pulseRecovery(station);
    return;
  }
  if (station.has('operator-legacy-pause.json')) {
    const paused = readSlot(station, 'operator-legacy-pause');
    if (paused.permit === recordDigest(visaRecord) && paused.turn === progress.turn) return;
  }
  await step(op, station, context, state, pkg, policy, scope, visaRecord, false, meta.sender);
}

export async function advancePortableRun(op, station, context, state, placement) {
  const cp = context.checkpoint;
  const progress = state.platform;
  const request = state.mission.input;
  if (progress.result) return commitPlatform(context, state, progress, 'completed', { outcome: 'completed' });
  const retry = station.has('operator-retry.json') && readSlot(station, 'operator-retry');
  if (retry && retry.id !== progress.retry?.id) {
    return commitPlatform(context, state, { ...progress, retry: { id: retry.id, offset: state.attempts.length } }, 'retry-' + retry.id);
  }
  if (state.attempts.length > (progress.retry?.offset ?? 0) && state.attempts.at(-1)?.code === 'PLAN_BLOCKED') {
    const pause = visitPauseFor(state, state.visas.at(-1));
    if (!pause) throw platformError('CHECKPOINT', 'The blocked visit is missing its signed pause.');
    throw platformError('PLAN_BLOCKED', 'The agent returned with its checkpoint. ' + plannerPauses.get(pause.reason));
  }
  budget(request, progress);
  const pkg = installedPackage(op, request.ref);
  const owner = ownerPin(context.passport);
  const profile = op.config();
  const query = { ref: request.ref, project: request.project, operation: request.operation, owner, role: 'agent' };
  let policy;
  let resources;
  if (!placement || placement === op.pin) {
    try { policy = requirePolicy(op, profile, request, owner, op.pin); } catch (error) {
      if (error.code !== 'APPROVAL_REQUIRED') throw error;
    }
    if (policy) resources = await liveResources(op);
  }
  if (policy && resourceMatch(pkg.manifest.hosts, resources, request.project)) {
    checkPackagePolicy(pkg, policy);
    const scope = grantScope(request, policy);
    const existing = progress.grant;
    if (!existing || !station.verifies(existing) || existing.payload.station !== station.publicKeyB64 || !same(scope, existing.payload.scope)) {
      const grant = localPermit(station, context, progress, scope);
      return commitPlatform(context, state, { ...progress, grant, routes: [...progress.routes, route(station, context, 'stay', {
        target: op.pin, reason: 'Compatible approved application and package already available', cached: true, resources,
      })] }, 'local-grant-' + progress.routes.length);
    }
    return step(op, station, context, state, pkg, policy, scope, existing, true);
  }
  if (placement === op.pin && policy && resources.capacity === 0 &&
      resourceMatch(pkg.manifest.hosts, { ...resources, capacity: 1 }, request.project)) {
    throw platformError('WAITING_STATION', 'Waiting for capacity at the batch’s approved Station.');
  }
  const tried = new Set(state.attempts.slice(progress.retry?.offset ?? 0).map(({ pin }) => pin));
  const peers = profile.peers.filter(({ pin }) => (!placement || placement === pin) && state.pins.includes(pin) && !tried.has(pin));
  const offers = await collectPlatformOffers(op, peers, query);
  const selected = chooseOffer(offers, pkg.manifest.hosts, request.project);
  if (placement && !selected && offers.some(({ declined, resources: offered }) =>
    ['BRIDGE_OFFLINE', 'BUSY', 'RESOURCE_BUSY'].includes(declined) || (offered?.capacity === 0 &&
      resourceMatch(pkg.manifest.hosts, { ...offered, capacity: 1 }, request.project)))) {
    throw platformError('WAITING_STATION', 'Waiting for the batch’s approved Station to become reachable with capacity.');
  }
  if (!selected || state.visas.length >= 12) throw platformError('APPROVAL_REQUIRED', placement
    ? 'Restore access to the batch’s selected Station and approve this operation there, then retry the same mission.'
    : 'Pair a compatible Station with the project and approve this package operation, then retry.');
  const peer = selected.peer;
  const travel = localTravel(station);
  let packageBytes = 0;
  try {
    if (!selected.cached) {
      packageBytes = jsonBytes(pkg.record);
      budget(request, progress, packageBytes);
      await requestOperator(op, peer, 'platform-package', { travel, record: pkg.record, operation: request.operation, project: request.project });
    }
    const scope = grantScope(request, { commands: Object.keys(pkg.manifest.commands), delegates: Object.keys(pkg.manifest.delegates),
      model: pkg.manifest.hosts.model, snapshots: true, returns: null });
    const authority = context.passport.recovery && await lighthouseRequest(station, context.passport.recovery, cp.agentId, 'work-identity');
    const { key, visa } = await requestOperator(op, peer, 'negotiate', { travel, capability: AGENT_CAPABILITY, input: scope,
      missionId: cp.missionId, offer: selected.offer, ...(authority ? { authority } : {}), ...(progress.retry ? { retryId: progress.retry.id } : {}) });
    const terms = requireVisa(visa, key);
    const allowed = terms.capability?.input;
    checkedTerms(allowed, scope, request);
    if (terms.capability.id !== AGENT_CAPABILITY || terms.agentId !== cp.agentId || terms.senderPublicKey !== station.publicKeyB64 ||
        terms.capability.missionId !== cp.missionId || terms.capability.passport !== context.passportDigest ||
        allowed.request !== scope.request || !same(allowed.ref, scope.ref) || allowed.project !== scope.project || allowed.operation !== scope.operation) {
      throw platformError('VISA', 'The signed Visa changed this agent operation.');
    }
    const next = { ...state, visas: [...state.visas, visa], pending: { pin: peer.pin, target: request.operation, visa } };
    return commitPlatform(context, next, { ...progress, packageBytes: progress.packageBytes + packageBytes,
      transferBytes: progress.transferBytes + packageBytes, routes: [...progress.routes, route(station, context, 'move', {
        target: peer.pin, reason: selected.cached ? 'Reused installed package at compatible approved host' : 'Installed approved package at compatible host',
        cached: selected.cached, resources: selected.resources,
      })] }, 'reserved-' + state.attempts.length);
  } catch (error) {
    if (['AGENT_BUDGET', 'FENCED', 'LIGHTHOUSE_OFFLINE', 'BUSY'].includes(error.code)) throw error;
    const code = typeof error.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(error.code) ? error.code : 'RESOURCE';
    const next = { ...state, attempts: [...state.attempts, { pin: peer.pin, target: request.operation, status: code === 'BRIDGE_OFFLINE' ? 'offline' : 'declined', code }] };
    return commitPlatform(context, next, { ...progress, transferBytes: progress.transferBytes + packageBytes,
      packageBytes: progress.packageBytes + packageBytes, routes: [...progress.routes, route(station, context, 'declined', { target: peer.pin, code })] }, 'alternate-' + state.attempts.length);
  }
}
