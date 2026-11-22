// Operator-defined SuperAgent missions: versioned definitions of approved
// capability steps with typed backward bindings, text templates, and equality
// conditions. This module only describes and resolves plans; it never evaluates
// or executes any operator text, and every launch value is re-checked against
// the registered capability schema before it leaves this boundary.
import { isRecord, keysAre } from './backup-records.js';
import {
  CATALOG,
  RESTORE,
  SEARCH,
  validateMission,
} from './capability-records.js';
import {
  validateCapabilityInput,
  validateCapabilityOutput,
} from './capability-registry.js';
import { StationError } from './station.js';

const NAME = /^[\x20-\x7e]{1,80}$/;
const ID_SLUG = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const KINDS = ['restore', 'catalog', 'search'];
const MAX_STEPS = 8;
const MAX_PARTS = 8;
const MAX_QUERY = 400;
const PLACEHOLDER_SLUG = 'placeholder';
const PLACEHOLDER_QUERY = 'placeholder';
const PLACEHOLDER_LIMIT = 1;

// The signed, bounded result each kind contributes, keyed by field type. These
// are the only fields later steps may bind and the only fields derivation
// returns. The table is deeply immutable so a definition cannot widen it.
function deepFreeze(value) {
  for (const inner of Object.values(value)) {
    if (inner && typeof inner === 'object') deepFreeze(inner);
  }
  return Object.freeze(value);
}

export const STEP_OUTPUTS = deepFreeze({
  restore: { backupId: 'string', checksum: 'string', older: 'boolean' },
  catalog: { backupCount: 'integer', newestBackupId: 'string' },
  search: { matchCount: 'integer', firstPath: 'string', partial: 'boolean' },
});

const CAPABILITY_FOR = Object.freeze({
  restore: RESTORE,
  catalog: CATALOG,
  search: SEARCH,
});

function fail(message) {
  throw new StationError('MISSION_PLAN', message);
}

// Reuse the registered capability validators, re-labelling any rejection as a
// mission-plan error with the same safe operator message.
function viaRegistry(run) {
  try {
    return run();
  } catch (error) {
    if (error instanceof StationError) throw new StationError('MISSION_PLAN', error.message);
    throw error;
  }
}

// A dense plain array of min to max elements: no holes, no extra own
// properties, matching the registry's list discipline.
function plainArray(value, min, max) {
  return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype &&
    value.length >= min && value.length <= max &&
    Reflect.ownKeys(value).length === value.length + 1;
}

function hasType(value, type) {
  if (type === 'string') return typeof value === 'string';
  if (type === 'integer') return Number.isSafeInteger(value);
  if (type === 'boolean') return typeof value === 'boolean';
  return false;
}

// ---------- definition validation ----------

// Classify a bound slot as a literal, a typed backward reference, or a search
// template, rejecting any object that is not exactly one of the allowed shapes.
function classify(value, allowTemplate) {
  if (isRecord(value)) {
    if (keysAre(value, ['from', 'field'])) return 'ref';
    if (keysAre(value, ['parts'])) {
      if (!allowTemplate) fail('Only a search query may use a template.');
      return 'template';
    }
    fail('A bound value must be a literal, a reference, or a template.');
  }
  return 'literal';
}

function isLiteral(value, allowTemplate) {
  return classify(value, allowTemplate) === 'literal';
}

// A reference must point to an already-declared step and name a produced field
// whose registered type equals the type this slot requires.
function requireRefType(ref, expected, priorSteps) {
  if (typeof ref.from !== 'string' || typeof ref.field !== 'string') {
    fail('A reference needs a from step id and a field name.');
  }
  const source = priorSteps.get(ref.from);
  if (!source) fail('A reference must point to an earlier step.');
  const type = STEP_OUTPUTS[source.kind][ref.field];
  if (type === undefined) fail('A reference must name a field the earlier step produces.');
  if (type !== expected) fail('A reference must match the required field type.');
}

function validateSlot(value, expected, allowTemplate, priorSteps) {
  const shape = classify(value, allowTemplate);
  if (shape === 'literal') return;
  if (shape === 'ref') {
    requireRefType(value, expected, priorSteps);
    return;
  }
  // template (search query only): at most eight non-empty literals / string refs
  if (!plainArray(value.parts, 1, MAX_PARTS)) {
    fail(`A template needs 1 to ${MAX_PARTS} parts.`);
  }
  let literalLength = 0;
  for (const part of value.parts) {
    if (typeof part === 'string') {
      if (part.length === 0) fail('Template text parts must be non-empty.');
      literalLength += part.length;
      continue;
    }
    if (classify(part, false) !== 'ref') fail('Template parts must be text or string references.');
    requireRefType(part, 'string', priorSteps);
  }
  // The literal text alone is a lower bound on the resolved query; reject it up
  // front when it already exceeds the registered query length limit.
  if (literalLength > MAX_QUERY) {
    fail(`A search template's literal text exceeds the ${MAX_QUERY}-character query limit.`);
  }
}

function validateStepInput(step, priorSteps) {
  const input = step.input;
  if (step.kind === 'restore') {
    if (!keysAre(input, ['project', 'probe', 'report'])) {
      fail('A restore step needs a project, probe, and report.');
    }
    validateSlot(input.project, 'string', false, priorSteps);
    // Probe and report stay literal; the registry enforces their exact shapes.
    const project = isLiteral(input.project, false) ? input.project : PLACEHOLDER_SLUG;
    viaRegistry(() => validateMission('restore', { ...input, project }));
    return;
  }
  if (step.kind === 'catalog') {
    if (!keysAre(input, ['project'])) fail('A catalog step needs a project.');
    validateSlot(input.project, 'string', false, priorSteps);
    const project = isLiteral(input.project, false) ? input.project : PLACEHOLDER_SLUG;
    viaRegistry(() => validateCapabilityInput(CATALOG, { project }));
    return;
  }
  // search
  if (!keysAre(input, ['query', 'limit'])) fail('A search step needs a query and a limit.');
  validateSlot(input.query, 'string', true, priorSteps);
  validateSlot(input.limit, 'integer', false, priorSteps);
  const query = isLiteral(input.query, true) ? input.query : PLACEHOLDER_QUERY;
  const limit = isLiteral(input.limit, false) ? input.limit : PLACEHOLDER_LIMIT;
  viaRegistry(() => validateCapabilityInput(SEARCH, { query, limit }));
}

function validateCondition(when, priorSteps) {
  if (!keysAre(when, ['from', 'field', 'equals'])) {
    fail('A condition needs from, field, and equals.');
  }
  if (typeof when.from !== 'string' || typeof when.field !== 'string') {
    fail('A condition needs a from step id and a field name.');
  }
  const source = priorSteps.get(when.from);
  if (!source) fail('A condition must read an earlier step.');
  const type = STEP_OUTPUTS[source.kind][when.field];
  if (type === undefined) fail('A condition must name a field the earlier step produces.');
  if (!hasType(when.equals, type)) fail('A condition value must be the same type as its field.');
}

export function validateMissionDefinition(definition) {
  if (!keysAre(definition, ['version', 'name', 'steps']) || definition.version !== 1) {
    fail('A mission definition needs version 1, a name, and steps.');
  }
  if (typeof definition.name !== 'string' || !NAME.test(definition.name)) {
    fail('The mission name must be 1 to 80 printable characters.');
  }
  if (!plainArray(definition.steps, 1, MAX_STEPS)) {
    fail(`A mission needs 1 to ${MAX_STEPS} steps.`);
  }
  const priorSteps = new Map();
  for (const step of definition.steps) {
    const hasWhen = isRecord(step) && Object.hasOwn(step, 'when');
    const shape = hasWhen ? ['id', 'kind', 'input', 'when'] : ['id', 'kind', 'input'];
    if (!keysAre(step, shape)) {
      fail('Each step needs an id, kind, input, and an optional condition.');
    }
    if (typeof step.id !== 'string' || !ID_SLUG.test(step.id)) {
      fail('Each step id must be a lowercase slug of up to 40 characters.');
    }
    if (priorSteps.has(step.id)) fail('Step ids must be distinct.');
    if (!KINDS.includes(step.kind)) fail('Each step must use a supported capability.');
    // Validate the condition before the inputs: it gates whether they are used.
    if (hasWhen) validateCondition(step.when, priorSteps);
    validateStepInput(step, priorSteps);
    priorSteps.set(step.id, { kind: step.kind });
  }
  return definition;
}

// ---------- step resolution ----------

class Blocked {
  constructor(reason) {
    this.reason = reason;
  }
}

function findDecision(decisions, id) {
  if (!Array.isArray(decisions)) return undefined;
  return decisions.find((entry) => isRecord(entry) && entry.id === id);
}

// Read a produced field from a prior step: it must be complete, expose the
// field, and carry the registered type. Anything else blocks the current step.
function readField(decisions, stepsById, fromId, field) {
  const source = stepsById.get(fromId);
  const decision = findDecision(decisions, fromId);
  if (!decision || decision.state !== 'complete') {
    throw new Blocked(`Step "${fromId}" has not completed, so "${field}" is not available yet.`);
  }
  const type = source ? STEP_OUTPUTS[source.kind][field] : undefined;
  const outputs = decision.outputs;
  if (type === undefined || !isRecord(outputs) || !Object.hasOwn(outputs, field) || !hasType(outputs[field], type)) {
    throw new Blocked(`Step "${fromId}" did not produce a usable "${field}" value.`);
  }
  return outputs[field];
}

function resolveSlot(value, allowTemplate, decisions, stepsById) {
  const shape = classify(value, allowTemplate);
  if (shape === 'literal') return value;
  if (shape === 'ref') return readField(decisions, stepsById, value.from, value.field);
  // template: join literal text and resolved string references in order
  let text = '';
  for (const part of value.parts) {
    text += typeof part === 'string' ? part : readField(decisions, stepsById, part.from, part.field);
  }
  return text;
}

function resolveInput(step, decisions, stepsById) {
  if (step.kind === 'restore') {
    return {
      project: resolveSlot(step.input.project, false, decisions, stepsById),
      probe: step.input.probe,
      report: step.input.report,
    };
  }
  if (step.kind === 'catalog') {
    return { project: resolveSlot(step.input.project, false, decisions, stepsById) };
  }
  return {
    query: resolveSlot(step.input.query, true, decisions, stepsById),
    limit: resolveSlot(step.input.limit, false, decisions, stepsById),
  };
}

function checkResolved(kind, input) {
  if (kind === 'restore') return validateMission('restore', input);
  if (kind === 'catalog') return validateCapabilityInput(CATALOG, input);
  return validateCapabilityInput(SEARCH, input);
}

export function resolveMissionStep(definition, index, decisions) {
  validateMissionDefinition(definition);
  if (!Number.isInteger(index) || index < 0 || index >= definition.steps.length) {
    fail('The step index is outside the mission.');
  }
  const step = definition.steps[index];
  const stepsById = new Map(
    definition.steps.slice(0, index).map((prior) => [prior.id, { kind: prior.kind }]),
  );
  try {
    if (step.when) {
      const observed = readField(decisions, stepsById, step.when.from, step.when.field);
      if (observed !== step.when.equals) {
        return { id: step.id, state: 'skipped', reason: 'The step condition was not met.' };
      }
    }
    const input = resolveInput(step, decisions, stepsById);
    try {
      checkResolved(step.kind, input);
    } catch (error) {
      if (error instanceof StationError) {
        throw new Blocked('A resolved input value is outside its capability schema.');
      }
      throw error;
    }
    return { id: step.id, state: 'ready', mission: { kind: step.kind, input } };
  } catch (error) {
    if (error instanceof Blocked) return { id: step.id, state: 'blocked', reason: error.reason };
    throw error;
  }
}

// ---------- output derivation ----------

// Only approved signed metadata reaches this boundary; the runtime verifies the
// envelope signatures before calling in. We still re-check each payload against
// its registered schema so a derived output can only contain approved fields.
function requireFinding(finding, kind) {
  if (!isRecord(finding) || !isRecord(finding.terms) || !Object.hasOwn(finding, 'result') ||
      finding.terms.id !== CAPABILITY_FOR[kind] || !Object.hasOwn(finding.terms, 'input')) {
    fail('The finding does not match the expected capability step.');
  }
  viaRegistry(() => validateCapabilityOutput(finding.terms.id, finding.terms.input, finding.result));
  return finding;
}

function maxCreatedAt(backups) {
  return backups.reduce((max, entry) => Math.max(max, Date.parse(entry.createdAt)), -Infinity);
}

function newestBackup(backups) {
  let newest;
  let newestTime = -Infinity;
  for (const entry of backups) {
    const time = Date.parse(entry.createdAt);
    if (time > newestTime) {
      newestTime = time;
      newest = entry;
    }
  }
  return newest;
}

function deriveRestore(finding, catalog) {
  // The matching signed catalog is required to decide the older-copy question.
  if (!isRecord(catalog)) fail('A restore step needs its matching signed catalog.');
  viaRegistry(() => validateCapabilityOutput(CATALOG, { project: PLACEHOLDER_SLUG }, catalog));
  const result = finding.result;
  if (result.status !== 'restored') fail('The restore did not complete successfully.');
  const { backupId, checksum } = finding.terms.input;
  const entry = catalog.backups.find((item) => item.backupId === backupId && item.checksum === checksum);
  if (!entry) fail('The restored backup is not present in the signed catalog.');
  // Older is decided from creation time: strictly before the newest copy. A
  // mirror of the same backup at the same timestamp keeps the same decision.
  const older = Date.parse(entry.createdAt) < maxCreatedAt(catalog.backups);
  return Object.freeze({ backupId, checksum, older });
}

function deriveCatalog(finding) {
  const backups = finding.result.backups;
  const output = { backupCount: backups.length };
  // The newest id is absent on an empty catalog.
  const newest = newestBackup(backups);
  if (newest) output.newestBackupId = newest.backupId;
  return Object.freeze(output);
}

function deriveSearch(finding) {
  const result = finding.result;
  const output = { matchCount: result.matches.length, partial: result.partial };
  // The first path is absent when the search returned no results.
  if (result.matches.length > 0) output.firstPath = result.matches[0].path;
  return Object.freeze(output);
}

export function deriveMissionOutputs(kind, sources) {
  if (!Object.hasOwn(CAPABILITY_FOR, kind)) fail('Unknown mission step kind.');
  if (!isRecord(sources)) fail('Mission outputs need a verified finding.');
  const finding = requireFinding(sources.finding, kind);
  if (kind === 'restore') return deriveRestore(finding, sources.catalog);
  if (kind === 'catalog') return deriveCatalog(finding);
  return deriveSearch(finding);
}
