import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { keysAre, matches, SHA256 } from './backup-records.js';
import { verifySignedRecord } from './bridge-crypto.js';
import { recordDigest } from './custody.js';
import { validateMissionDefinition, STEP_OUTPUTS } from './mission-definition.js';
import { canonical, publicKeyFromWire, StationError, writeAtomic } from './station.js';
import { readRecord } from './travel.js';

const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const STEP = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const REVISION_FILE = /^([1-9][0-9]{0,8})\.json$/;
const KINDS = Object.freeze({
  catalog: ['backup.catalog.v1'], restore: ['backup.catalog.v1', 'backup.restore.sqlite.v1'], search: ['library.search.v1'],
});

function fail(message) {
  throw new StationError('MISSION_PLAN', message);
}

export function verifyMissionPlan(record, owner) {
  const key = publicKeyFromWire(owner ?? record?.payload?.owner, 'ed25519');
  const plan = verifySignedRecord(record, key);
  if (!keysAre(plan, ['type', 'version', 'id', 'revision', 'owner', 'previous', 'definition', 'savedAt']) ||
      plan.type !== 'operator-mission-plan' || plan.version !== 1 || !matches(ID, plan.id) ||
      !Number.isInteger(plan.revision) || plan.revision < 1 || plan.revision > 999999999 ||
      typeof plan.owner !== 'string' || (owner && plan.owner !== owner) ||
      (plan.revision === 1 ? plan.previous !== null : !matches(SHA256, plan.previous)) ||
      !Number.isFinite(Date.parse(plan.savedAt))) {
    fail('The approved plan revision is invalid.');
  }
  validateMissionDefinition(plan.definition);
  return plan;
}

function planDirectory(op, id) {
  if (!matches(ID, id)) fail('Choose a saved mission plan ID.');
  return path.join(op.storage, 'plans', id);
}

function revisions(folder) {
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const match = entry.isFile() && REVISION_FILE.exec(entry.name);
    return match ? [Number(match[1])] : [];
  }).sort((a, b) => a - b);
}

export function readMissionPlan(op, id, revision) {
  const folder = planDirectory(op, id);
  const version = revision ?? revisions(folder).at(-1);
  if (!Number.isInteger(version) || version < 1 || version > 999999999) fail('Choose an available plan revision.');
  const record = readRecord(path.join(folder, version + '.json'));
  const plan = verifyMissionPlan(record, op.identity.publicKeyB64);
  if (plan.id !== id || plan.revision !== version) fail('The plan record does not match its revision.');
  if (version > 1) {
    const previous = readRecord(path.join(folder, version - 1 + '.json'));
    const before = verifyMissionPlan(previous, op.identity.publicKeyB64);
    if (before.id !== id || before.revision !== version - 1 || recordDigest(previous) !== plan.previous) {
      fail('The plan revision does not follow the previous approval.');
    }
  }
  return record;
}

export function publishMissionPlan(op, { id, revision, definition }) {
  validateMissionDefinition(definition);
  const planId = id ?? crypto.randomUUID();
  const folder = planDirectory(op, planId);
  const before = id ? readMissionPlan(op, id) : undefined;
  if (before && revision !== before.payload.revision) fail('This draft is based on an older revision. Open the latest saved plan.');
  const next = (before?.payload.revision ?? 0) + 1;
  const record = op.identity.sign({
    type: 'operator-mission-plan', version: 1, id: planId, revision: next, owner: op.identity.publicKeyB64,
    previous: before ? recordDigest(before) : null, definition, savedAt: new Date().toISOString(),
  });
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeAtomic(path.join(folder, next + '.json'), JSON.stringify(record), 0o600, { exclusive: true });
  return planSummary(record);
}

export function planSummary(record) {
  const { id, revision, definition, savedAt } = record.payload;
  return { id, revision, digest: recordDigest(record), definition, savedAt };
}

export function listMissionPlans(op) {
  const folder = path.join(op.storage, 'plans');
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder, { withFileTypes: true }).filter((entry) =>
    entry.isDirectory() && matches(ID, entry.name) && revisions(path.join(folder, entry.name)).length > 0)
    .map(({ name }) => planSummary(readMissionPlan(op, name))).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export function validPlanBinding(value) {
  return keysAre(value, ['digest', 'step']) && matches(SHA256, value.digest) && matches(STEP, value.step);
}

export function requestedCapability(step, terms) {
  if (!step || step.state !== 'ready' || !KINDS[step.mission.kind].includes(terms.id)) return false;
  const { kind, input } = step.mission;
  if (terms.id === 'backup.catalog.v1') return canonical(terms.input) === canonical({ project: input.project });
  if (kind !== 'restore') return canonical(terms.input) === canonical(input);
  const { backupId, checksum, ...granted } = terms.input;
  return canonical(granted) === canonical(input) ||
    (input.report === 'record' && canonical(granted) === canonical({ ...input, report: 'checks' }));
}

export function previewMissionPlan(definition, peers, offersByProject) {
  validateMissionDefinition(definition);
  return { name: definition.name, steps: definition.steps.map(({ id, kind, input, when }) => {
    const offers = offersByProject.get(typeof input.project === 'string' ? input.project : null);
    const actions = KINDS[kind].map((capability) => ({
      capability,
      stations: peers.filter(({ pin }) => offers.some((offer) => offer.pin === pin && offer.capabilities.includes(capability)))
        .map(({ label, pin }) => ({ label, pin })),
    }));
    return { id, kind, input, when: when ?? null, outputs: STEP_OUTPUTS[kind], actions };
  }) };
}
