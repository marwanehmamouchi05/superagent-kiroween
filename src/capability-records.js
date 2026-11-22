import { keysAre, matches, BACKUP_ID, SHA256 } from './backup-records.js';
import { verifySignedRecord } from './bridge-crypto.js';
import { requireCapability, validateCapabilityInput, validateCapabilityOutput, validateMission } from './capability-registry.js';
import { MAX_HOPS, recordDigest } from './custody.js';
import { resolveMissionStep } from './mission-definition.js';
import { requestedCapability, validPlanBinding, verifyMissionPlan } from './mission-plans.js';
import { AGENT_CAPABILITY, requireAgentLeg, requireProgress, validateAgentRequest } from './platform/contracts.js';
import { canonical, publicKeyFromWire, StationError } from './station.js';

export const CAPABILITY_JOB = 'capability-mission';
export { CATALOG, RESTORE, SEARCH, validateMission } from './capability-registry.js';
export const RUN_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const END_STATES = Object.freeze(['verified', 'completed', 'unverified', 'cancelled']);
export const planVisitLimit = () => MAX_HOPS / 2;
const ATTEMPT_STATES = new Set(['offline', 'declined', 'returned', 'no-finding', 'reclaimed', 'superseded']);

function fail(message) {
  throw new StationError('CAPABILITY', message);
}

function validTerms(cap) {
  const fields = ['missionId', 'passport', 'id', 'input'];
  return (keysAre(cap, fields) || (keysAre(cap, [...fields, 'plan']) && validPlanBinding(cap.plan))) &&
    matches(RUN_ID, cap.missionId) && matches(SHA256, cap.passport);
}

export function checkCapabilityVisa(visa) {
  if (visa.job !== CAPABILITY_JOB) return visa.capability === undefined;
  const cap = visa.capability;
  if (visa.version < 3 || !visa.returnOnExpiry || visa.settlement ||
      !validTerms(cap)) return false;
  validateCapabilityInput(cap.id, cap.input);
  return canonical(visa.ops) === canonical([requireCapability(cap.id).operation]);
}

export function requireCapabilityState(state) {
  const fields = ['version', 'mission', 'pins', 'attempts', 'visas', 'findings', 'pending', 'stage', 'outcome'];
  const planned = state?.version === 2;
  const portable = state?.version === 3;
  const maxVisits = planned ? planVisitLimit() : 15;
  if (!(planned ? keysAre(state, [...fields, 'plan', 'decisions', 'retry'])
    : portable ? keysAre(state, [...fields, 'platform']) : state?.version === 1 && keysAre(state, fields)) ||
      !keysAre(state.mission, ['kind', 'input']) ||
      !Array.isArray(state.pins) || state.pins.length > 12 || new Set(state.pins).size !== state.pins.length ||
      state.pins.some((pin) => !matches(SHA256, pin)) || !Array.isArray(state.attempts) || state.attempts.length > 64 ||
      state.attempts.some((entry) => !keysAre(entry, ['pin', 'target', 'status', 'code', ...(planned ? ['step'] : [])]) ||
        !matches(SHA256, entry.pin) || !matches(BACKUP_ID, entry.target) || !ATTEMPT_STATES.has(entry.status) ||
        typeof entry.code !== 'string' || !/^[A-Z0-9_-]{1,40}$/.test(entry.code)) ||
      !Array.isArray(state.visas) || state.visas.length > maxVisits || state.visas.some((visa) =>
        !keysAre(visa, ['payload', 'signature']) || visa.payload?.job !== CAPABILITY_JOB || !checkCapabilityVisa(visa.payload)) ||
      !Array.isArray(state.findings) || state.findings.length > maxVisits ||
      state.findings.some((result) => !keysAre(result, ['payload', 'signature']) || result.payload?.type !== 'capability-finding') ||
      (state.pending !== null && (!keysAre(state.pending, ['pin', 'target', 'visa']) ||
        !matches(SHA256, state.pending.pin) || !matches(BACKUP_ID, state.pending.target) ||
        canonical(state.pending.visa) !== canonical(state.visas.at(-1)))) ||
      (state.stage !== null && (!keysAre(state.stage, ['permit', 'committedAt']) || !matches(SHA256, state.stage.permit) ||
        !Number.isFinite(Date.parse(state.stage.committedAt)) || !state.pending || state.stage.permit !== recordDigest(state.pending.visa))) ||
      (state.outcome !== null && (!END_STATES.includes(state.outcome) || state.pending !== null))) {
    throw new StationError('CHECKPOINT', 'The capability mission checkpoint is malformed.');
  }
  if (planned) {
    const { definition } = verifyMissionPlan(state.plan);
    const digest = recordDigest(state.plan);
    const steps = new Set(definition.steps.map(({ id }) => id));
    if (state.mission.kind !== 'plan' || !keysAre(state.mission.input, []) ||
        !Array.isArray(state.decisions) || state.decisions.length > definition.steps.length ||
        (state.retry !== null && (!keysAre(state.retry, ['id', 'step', 'offset']) || !matches(RUN_ID, state.retry.id) ||
          !steps.has(state.retry.step) || !Number.isInteger(state.retry.offset) || state.retry.offset < 0 || state.retry.offset > state.attempts.length)) ||
        state.attempts.some(({ step }) => !steps.has(step)) ||
        state.visas.some(({ payload: { capability } }) => capability.plan?.digest !== digest || !steps.has(capability.plan.step))) {
      fail('The checkpoint no longer matches the approved plan revision.');
    }
    if (state.decisions.some((decision, index) => {
      if (decision?.id !== definition.steps[index].id) return true;
      if (decision.state === 'skipped') return !keysAre(decision, ['id', 'state', 'outputs']) || !keysAre(decision.outputs, []);
      return decision.state !== 'complete' ||
        !keysAre(decision, ['id', 'state', 'outputs', 'finding', 'catalog']) ||
        !matches(SHA256, decision.finding) || (decision.catalog !== null && !matches(SHA256, decision.catalog)) ||
        decision.outputs === null || typeof decision.outputs !== 'object' || Array.isArray(decision.outputs);
    })) fail('The saved step decisions are invalid.');
  } else if (portable) {
    if (state.mission.kind !== 'agent' || state.visas.some(({ payload }) => payload.capability.id !== AGENT_CAPABILITY)) {
      fail('A portable checkpoint requires its approved agent operation.');
    }
    validateAgentRequest(state.mission.input);
    requireProgress(state.platform, state.mission.input);
  } else {
    validateMission(state.mission.kind, state.mission.input);
    if (state.visas.some(({ payload }) => payload.capability.plan)) fail('A planned Visa requires a pinned mission definition.');
  }
  return state;
}

export function checkCapabilityLeg(checkpoint, passport, visa, permit) {
  const state = requireCapabilityState(checkpoint.capability);
  if (checkpoint.complete || !state.pending || permit !== recordDigest(state.pending.visa) ||
      visa.capability.missionId !== checkpoint.missionId || visa.capability.passport !== recordDigest(passport)) {
    throw new StationError('VISA', 'The capability Visa belongs to a different mission or visit.');
  }
  if (state.plan) {
    const plan = verifyMissionPlan(state.plan, passport.payload.issuerPublicKey);
    const step = resolveMissionStep(plan.definition, state.decisions.length, state.decisions);
    if (visa.capability.plan?.step !== step.id || visa.capability.plan.digest !== recordDigest(state.plan) ||
        !requestedCapability(step, visa.capability)) throw new StationError('VISA', 'The Visa does not match the active plan step.');
  }
  if (state.platform) requireAgentLeg(checkpoint, passport.payload, visa.capability.input);
  else if (visa.capability.id === AGENT_CAPABILITY || passport.payload.agentPackage) fail('An agent package requires a portable checkpoint.');
}

export function verifyCapabilityFinding(record, visa) {
  const expected = visa?.payload;
  const key = publicKeyFromWire(expected?.receiverPublicKey ?? record?.payload?.station, 'ed25519');
  const body = verifySignedRecord(record, key);
  if (!keysAre(body, ['type', 'version', 'agentId', 'terms', 'station', 'permit', 'completedAt', 'result']) ||
      body.type !== 'capability-finding' || body.version !== 1 || !matches(RUN_ID, body.agentId) ||
      typeof body.station !== 'string' || !matches(SHA256, body.permit) || !Number.isFinite(Date.parse(body.completedAt)) ||
      !validTerms(body.terms) ||
      (expected && (body.agentId !== expected.agentId || body.station !== expected.receiverPublicKey ||
        body.permit !== recordDigest(visa) || canonical(body.terms) !== canonical(expected.capability) ||
        Date.parse(body.completedAt) >= Date.parse(expected.expiresAt)))) {
    fail('The finding does not match its signed capability Visa.');
  }
  validateCapabilityInput(body.terms.id, body.terms.input);
  validateCapabilityOutput(body.terms.id, body.terms.input, body.result);
  return body;
}

export function capabilityFindingFor(checkpoint, visa) {
  const permit = recordDigest(visa);
  const finding = checkpoint.capability.findings.find((record) => record.payload.permit === permit);
  if (finding) verifyCapabilityFinding(finding, visa);
  return finding;
}

export function checkCapabilityReturn(before, after, permit) {
  const previous = requireCapabilityState(before.capability);
  const incoming = requireCapabilityState(after.capability);
  const visa = previous.pending?.visa;
  if (!visa || recordDigest(visa) !== permit || after.complete || incoming.outcome !== null ||
      ['version', 'mission', 'pins', 'attempts', 'visas', 'pending', 'plan', 'decisions', 'retry']
        .some((key) => canonical(previous[key]) !== canonical(incoming[key])) ||
      incoming.findings.length < previous.findings.length || incoming.findings.length > previous.findings.length + 1 ||
      canonical(incoming.findings.slice(0, previous.findings.length)) !== canonical(previous.findings)) {
    throw new StationError('CHECKPOINT', 'The capability return would change the approved itinerary.');
  }
  const finding = capabilityFindingFor(after, visa);
  if (previous.platform && (incoming.platform.turn < previous.platform.turn ||
      canonical(incoming.platform.journal.slice(0, previous.platform.turn)) !== canonical(previous.platform.journal) ||
      canonical(incoming.platform.routes.slice(0, previous.platform.routes.length)) !== canonical(previous.platform.routes) ||
      incoming.platform.packageBytes < previous.platform.packageBytes || incoming.platform.transferBytes < previous.platform.transferBytes)) {
    fail('The returned agent cannot replace its committed work.');
  }
  if (incoming.findings.length > previous.findings.length && incoming.findings.at(-1) !== finding) {
    fail('The returned finding belongs to another visit.');
  }
  return finding;
}
