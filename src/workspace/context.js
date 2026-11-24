import { scoreEvidenceTerms } from './context-relevance.js';

// Workspace intent and context engine.
//
// Pure JSON-in/JSON-out functions with no I/O and no dependencies. Storage,
// authentication and HTTP mapping belong to the operator integration. The
// caller must derive `source` and the agent/mission IDs from its own
// authenticated context, never from an untrusted request body.

export class WorkspaceContextError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'WorkspaceContextError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const LIMITS = Object.freeze({
  idLength: 64,
  titleLength: 200,
  requestLength: 8000,
  fieldLength: 8000,
  listItems: 20,
  listItemLength: 500,
  textLength: 4000,
  refLength: 256,
  links: 16,
  entries: 10000,
  queryLength: 1000,
  queryTerms: 32,
  taskLength: 4000,
  minChars: 2,
  maxChars: 1_000_000,
  defaultMaxChars: 12000,
});

export const INTENT_MODES = Object.freeze(['test', 'research', 'build']);
export const ENTRY_KINDS = Object.freeze(['intent', 'decision', 'evidence', 'task', 'file', 'constraint', 'checkpoint']);
export const SOURCE_KINDS = Object.freeze(['owner', 'mission', 'repository', 'tool']);
export const SCOPE_KINDS = Object.freeze(['project', 'agent', 'mission']);
// Only the owner may create these kinds. Other sources record evidence, tasks,
// files and checkpoints, which can inform owner entries through links.
export const OWNER_ONLY_KINDS = Object.freeze(['intent', 'decision', 'constraint']);

export const WORKSPACE_CONTEXT_PROFILES = Object.freeze({
  lexical: 'workspace-lexical-v1',
  bm25: 'workspace-bm25-v1',
  semantic: 'workspace-minilm-v1',
});

const MODE_SOURCES = ['explicit', 'classified'];
const PROJECT_KEYS = ['format', 'id', 'title', 'revision', 'entries'];
const ENTRY_KEYS = ['id', 'kind', 'text', 'source', 'scope', 'links', 'supersedes', 'brief', 'support'];
const SUPPORT_LIMIT = 4;
const STORED_ENTRY_KEYS = [...ENTRY_KEYS, 'revision'];
const BRIEF_KEYS = ['request', 'objective', 'deliverable', 'mode', 'modeSource', 'acceptance', 'constraints', 'assumptions'];
const DRAFT_KEYS = ['request', 'objective', 'deliverable', 'mode', 'acceptance', 'constraints', 'assumptions'];
const ID_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,62}[A-Za-z0-9])?$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

// ---------------------------------------------------------------------------
// Validation helpers

function fail(code, message, details) {
  throw new WorkspaceContextError(code, message, details);
}

function isOmitted(value) {
  return value === undefined || value === null;
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function requireObject(value, label) {
  if (!isPlainObject(value)) fail('INVALID_INPUT', `${label} must be a plain object`);
  return value;
}

function rejectUnknownKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      fail('INVALID_INPUT', `${label} has unsupported field "${key}"; allowed fields: ${allowed.join(', ')}`);
    }
  }
}

function readOptions(options, allowed, label) {
  if (isOmitted(options)) return {};
  requireObject(options, label);
  rejectUnknownKeys(options, allowed, label);
  return options;
}

function checkId(value, label) {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    fail('INVALID_INPUT', `${label} must be 1-${LIMITS.idLength} letters, digits, ".", "_" or "-", starting and ending with a letter or digit`);
  }
  return value;
}

function checkLength(value, label, max) {
  if (value.length > max) fail('LIMIT_EXCEEDED', `${label} exceeds ${max} characters`, { limit: max, length: value.length });
}

// Returns the value trimmed. Used for fields the engine may normalize.
function checkTrimmed(value, label, max) {
  if (typeof value !== 'string') fail('INVALID_INPUT', `${label} must be a string`);
  const trimmed = value.trim();
  if (!trimmed) fail('INVALID_INPUT', `${label} must not be blank`);
  checkLength(trimmed, label, max);
  if (trimmed.includes('\u0000')) fail('INVALID_INPUT', `${label} must not contain NUL characters`);
  return trimmed;
}

// Returns the value unchanged. Used where exact wording is the provenance.
function checkExact(value, label, max) {
  if (typeof value !== 'string') fail('INVALID_INPUT', `${label} must be a string`);
  if (!value.trim()) fail('INVALID_INPUT', `${label} must not be blank`);
  checkLength(value, label, max);
  if (value.includes('\u0000')) fail('INVALID_INPUT', `${label} must not contain NUL characters`);
  return value;
}

function checkList(value, label) {
  if (isOmitted(value)) return [];
  if (!Array.isArray(value)) fail('INVALID_INPUT', `${label} must be an array of strings`);
  if (value.length > LIMITS.listItems) {
    fail('LIMIT_EXCEEDED', `${label} has more than ${LIMITS.listItems} items`, { limit: LIMITS.listItems, length: value.length });
  }
  return value.map((item, index) => checkTrimmed(item, `${label}[${index}]`, LIMITS.listItemLength));
}

function checkInteger(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    fail('INVALID_INPUT', `${label} must be an integer from ${min} to ${max}`);
  }
  return value;
}

function checkMaxChars(value) {
  if (isOmitted(value)) return LIMITS.defaultMaxChars;
  return checkInteger(value, 'maxChars', LIMITS.minChars, LIMITS.maxChars);
}

function checkOptionalId(value, label) {
  return isOmitted(value) ? undefined : checkId(value, label);
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Request classification
//
// Classification reads only the owner's exact request, never the optional
// brief fields. A request is classified only when exactly one kind of signal
// appears. Anything mixed or silent needs an owner decision. Past-tense and
// noun forms ("fixed", "changes") are left out of the build list because they
// usually describe finished work in a test-only request.

const TEST_TERMS = [
  'test', 'tests', 'tested', 'testing', 'test suite', 'retest', 'rerun', 're-run',
  'verify', 'verifying', 'verification', 'validate', 'validating', 'validation', 'lint', 'linting',
];
const RESEARCH_TERMS = [
  'research', 'researching', 'investigate', 'investigating', 'investigation', 'analyze', 'analyse',
  'analyzing', 'analysing', 'analysis', 'compare', 'comparing', 'comparison', 'survey', 'explain',
  'explaining', 'explanation', 'summarize', 'summarise', 'summarizing', 'summarising', 'summary',
  'review', 'reviewing', 'study', 'explore', 'exploring', 'evaluate', 'evaluating', 'evaluation',
  'assess', 'assessing', 'assessment', 'diagnose', 'diagnosing', 'benchmark', 'benchmarking',
  'find out', 'look into',
];
const BUILD_TERMS = [
  'make any changes', 'make changes', 'make', 'making', 'build', 'building', 'implement', 'implementing',
  'add', 'adding', 'create', 'creating', 'write', 'writing', 'fix', 'fixing', 'change', 'changing',
  'modify', 'modifying', 'refactor', 'refactoring', 'update', 'updating', 'edit', 'editing',
  'patch', 'patching', 'delete', 'deleting', 'remove', 'removing', 'rename', 'renaming',
  'migrate', 'migrating', 'deploy', 'deploying', 'install', 'installing', 'upgrade', 'upgrading',
  'replace', 'replacing', 'rewrite', 'rewriting', 'generate', 'generating', 'scaffold',
  'configure', 'configuring', 'commit', 'committing', 'merge', 'merging', 'publish', 'ship',
  'develop', 'developing', 'repair', 'repairing', 'resolve', 'resolving', 'debug', 'debugging',
  'apply', 'applying', 'enable', 'disable', 'set up', 'bump', 'convert', 'converting',
];
// A build term directly negated ("do not change", "without modifying",
// "don't make any changes") is not a build signal. Up to two filler words may sit in
// between; anything else keeps the term, which errs toward asking the owner.
const NEGATORS = [
  'do not', "don't", 'dont', 'does not', "doesn't", 'must not', "mustn't", 'should not',
  "shouldn't", 'will not', "won't", 'never', 'without', 'avoid', 'not', 'no',
];
const FILLERS = ['any', 'anything', 'the', 'a', 'an', 'existing', 'other', 'further', 'more', 'code', 'source', 'file', 'files', 'new'];

const BEFORE = '(?<![\\p{L}\\p{N}])';
const AFTER = '(?![\\p{L}\\p{N}])';

function alternation(terms) {
  return [...terms]
    .sort((a, b) => b.length - a.length)
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'))
    .join('|');
}

function termPattern(terms) {
  return new RegExp(`${BEFORE}(?:${alternation(terms)})${AFTER}`, 'gu');
}

const TEST_PATTERN = termPattern(TEST_TERMS);
const RESEARCH_PATTERN = termPattern(RESEARCH_TERMS);
const BUILD_PATTERN = termPattern(BUILD_TERMS);
const NEGATED_BUILD_PATTERN = new RegExp(
  `${BEFORE}(?:${alternation(NEGATORS)})\\s+(?:(?:${alternation(FILLERS)})\\s+){0,2}(?:${alternation(BUILD_TERMS)})${AFTER}`,
  'gu',
);
const MAKE_SURE_PATTERN = new RegExp(`${BEFORE}(?:make|makes|making)\\s+sure${AFTER}`, 'gu');

function findTerms(pattern, text) {
  const found = new Set();
  for (const match of text.matchAll(pattern)) found.add(match[0].replace(/\s+/g, ' '));
  return [...found];
}

/**
 * Suggests a mode from the exact request text. Returns `{ mode, signals }`
 * where `mode` is null when the owner has to decide.
 */
export function classifyIntentRequest(request) {
  if (typeof request !== 'string') fail('INVALID_INPUT', 'request must be a string');
  const text = request
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(MAKE_SURE_PATTERN, ' ');
  const signals = {
    test: findTerms(TEST_PATTERN, text),
    research: findTerms(RESEARCH_PATTERN, text),
    build: findTerms(BUILD_PATTERN, text.replace(NEGATED_BUILD_PATTERN, ' ')),
  };
  const present = INTENT_MODES.filter((mode) => signals[mode].length > 0);
  return deepFreeze({ mode: present.length === 1 ? present[0] : null, signals });
}

// Returns a reason string when `mode` contradicts the request, otherwise null.
function modeConflict(mode, classification) {
  if (classification.mode && classification.mode !== mode) {
    return `the request reads as ${classification.mode}-only work`;
  }
  if (mode !== 'build' && classification.signals.build.length > 0) {
    return `the request asks for changes (${classification.signals.build.join(', ')})`;
  }
  return null;
}

function checkMode(value, label) {
  if (!INTENT_MODES.includes(value)) fail('INVALID_INPUT', `${label} must be one of ${INTENT_MODES.join(', ')}`);
  return value;
}

function assertCompatible(mode, classification) {
  const conflict = modeConflict(mode, classification);
  if (conflict) {
    fail('INCOMPATIBLE_MODE', `mode "${mode}" does not fit the request: ${conflict}`, {
      mode,
      suggested: classification.mode,
      signals: classification.signals,
    });
  }
}

function checkRequest(value, label) {
  return checkExact(value, label, LIMITS.requestLength);
}

// ---------------------------------------------------------------------------
// Projects and intent drafts

/** Creates an empty project at revision 0. */
export function createProject(input) {
  requireObject(input, 'project input');
  rejectUnknownKeys(input, ['id', 'title'], 'project input');
  return deepFreeze({
    format: 1,
    id: checkId(input.id, 'id'),
    title: checkTrimmed(input.title, 'title', LIMITS.titleLength),
    revision: 0,
    entries: [],
  });
}

/**
 * Drafts an intent brief. The request is kept byte-for-byte. Blank or
 * omitted objective/deliverable fall back to the trimmed request. Without an
 * explicit mode, an unclear request throws DECISION_REQUIRED so the owner can
 * choose. The brief is only a draft: approval records it as an intent entry.
 */
export function draftIntent(input) {
  requireObject(input, 'intent draft');
  rejectUnknownKeys(input, DRAFT_KEYS, 'intent draft');
  const request = checkRequest(input.request, 'request');
  const fallback = (value, label) => (
    isOmitted(value) || (typeof value === 'string' && !value.trim())
      ? checkTrimmed(request, `${label} (from request)`, LIMITS.fieldLength)
      : checkTrimmed(value, label, LIMITS.fieldLength)
  );
  const objective = fallback(input.objective, 'objective');
  const deliverable = fallback(input.deliverable, 'deliverable');
  const classification = classifyIntentRequest(request);

  let mode;
  let modeSource;
  if (isOmitted(input.mode) || (typeof input.mode === 'string' && !input.mode.trim())) {
    if (!classification.mode) {
      fail('DECISION_REQUIRED', 'The request does not clearly ask for only test, research or build work; the owner must choose a mode before approval.', {
        field: 'mode',
        options: INTENT_MODES.filter((option) => !modeConflict(option, classification)),
        signals: classification.signals,
      });
    }
    mode = classification.mode;
    modeSource = 'classified';
  } else {
    mode = checkMode(input.mode, 'mode');
    modeSource = 'explicit';
  }
  assertCompatible(mode, classification);

  return deepFreeze({
    request,
    objective,
    deliverable,
    mode,
    modeSource,
    acceptance: checkList(input.acceptance, 'acceptance'),
    constraints: checkList(input.constraints, 'constraints'),
    assumptions: checkList(input.assumptions, 'assumptions'),
  });
}

// Re-checks an approved brief. Every field is required here, and the mode is
// checked against the exact request again so a hand-edited brief cannot
// claim more authority than the owner's words support.
function normalizeBrief(raw, label) {
  requireObject(raw, label);
  rejectUnknownKeys(raw, BRIEF_KEYS, label);
  const request = checkRequest(raw.request, `${label}.request`);
  const mode = checkMode(raw.mode, `${label}.mode`);
  if (!MODE_SOURCES.includes(raw.modeSource)) {
    fail('INVALID_INPUT', `${label}.modeSource must be one of ${MODE_SOURCES.join(', ')}`);
  }
  const classification = classifyIntentRequest(request);
  if (raw.modeSource === 'classified' && classification.mode !== mode) {
    fail('INCOMPATIBLE_MODE', `${label}.mode "${mode}" was not classified from this request`, {
      mode,
      suggested: classification.mode,
      signals: classification.signals,
    });
  }
  assertCompatible(mode, classification);
  return {
    request,
    objective: checkTrimmed(raw.objective, `${label}.objective`, LIMITS.fieldLength),
    deliverable: checkTrimmed(raw.deliverable, `${label}.deliverable`, LIMITS.fieldLength),
    mode,
    modeSource: raw.modeSource,
    acceptance: checkList(raw.acceptance, `${label}.acceptance`),
    constraints: checkList(raw.constraints, `${label}.constraints`),
    assumptions: checkList(raw.assumptions, `${label}.assumptions`),
  };
}

// ---------------------------------------------------------------------------
// Entries

function normalizeSource(raw, label) {
  requireObject(raw, label);
  rejectUnknownKeys(raw, ['kind', 'ref'], label);
  if (!SOURCE_KINDS.includes(raw.kind)) fail('INVALID_INPUT', `${label}.kind must be one of ${SOURCE_KINDS.join(', ')}`);
  const ref = checkTrimmed(raw.ref, `${label}.ref`, LIMITS.refLength);
  if (CONTROL_CHARS.test(ref)) fail('INVALID_INPUT', `${label}.ref must not contain control characters`);
  return { kind: raw.kind, ref };
}

function normalizeScope(raw, projectId, label) {
  requireObject(raw, label);
  rejectUnknownKeys(raw, ['kind', 'id'], label);
  if (!SCOPE_KINDS.includes(raw.kind)) fail('INVALID_INPUT', `${label}.kind must be one of ${SCOPE_KINDS.join(', ')}`);
  if (raw.kind === 'project') {
    if (!isOmitted(raw.id) && raw.id !== projectId) {
      fail('SCOPE_MISMATCH', `${label}.id must be omitted or match project ${projectId}`);
    }
    return { kind: 'project' };
  }
  return { kind: raw.kind, id: checkId(raw.id, `${label}.id`) };
}

function sameScope(a, b) {
  return a.kind === b.kind && a.id === b.id;
}

// True when something in `reader` scope may refer to an entry in `target`
// scope. Project scope is shared; agent and mission scopes are private.
function scopeCovers(reader, target) {
  return target.kind === 'project' || sameScope(reader, target);
}

function describeScope(scope) {
  return scope.kind === 'project' ? 'project scope' : `${scope.kind} ${scope.id} scope`;
}

function normalizeLinks(raw, state, scope, label) {
  if (isOmitted(raw)) return [];
  if (!Array.isArray(raw)) fail('INVALID_INPUT', `${label} must be an array of entry IDs`);
  if (raw.length > LIMITS.links) {
    fail('LIMIT_EXCEEDED', `${label} has more than ${LIMITS.links} links`, { limit: LIMITS.links, length: raw.length });
  }
  const links = [];
  for (const [index, value] of raw.entries()) {
    const id = checkId(value, `${label}[${index}]`);
    if (links.includes(id)) fail('INVALID_INPUT', `${label} lists ${id} more than once`);
    const target = state.byId.get(id);
    if (!target) fail('DANGLING_LINK', `${label}[${index}] refers to missing entry ${id}`, { id });
    if (!scopeCovers(scope, target.scope)) {
      fail('SCOPE_MISMATCH', `an entry in ${describeScope(scope)} cannot link to ${id} in ${describeScope(target.scope)}; links never widen access`, { id });
    }
    links.push(id);
  }
  return links;
}

function checkSupportArray(raw, label, what) {
  if (!Array.isArray(raw) || raw.length === 0) fail('INVALID_INPUT', `${label} must be a non-empty array of ${what}`);
  if (raw.length > SUPPORT_LIMIT) {
    fail('LIMIT_EXCEEDED', `${label} has more than ${SUPPORT_LIMIT} ${what}`, { limit: SUPPORT_LIMIT, length: raw.length });
  }
  for (let index = 0; index < raw.length; index += 1) {
    if (!Object.hasOwn(raw, index)) fail('INVALID_INPUT', `${label}[${index}] is missing; sparse arrays are not allowed`);
  }
}

// Each alternative is validated as links, so scope and origin rules apply unchanged.
function normalizeSupport(raw, state, scope, label) {
  checkSupportArray(raw, label, 'alternatives');
  const seen = new Set();
  return raw.map((group, index) => {
    checkSupportArray(group, `${label}[${index}]`, 'entry IDs');
    const ids = normalizeLinks(group, state, scope, `${label}[${index}]`);
    const key = JSON.stringify([...ids].sort());
    if (seen.has(key)) fail('INVALID_INPUT', `${label}[${index}] repeats an earlier alternative`);
    seen.add(key);
    return ids;
  });
}

// Support may only cite earlier entries, so one pass in append order settles it.
// Maps each live entry ID to its first surviving alternative, or null without support.
function currentSupport(state) {
  const live = new Map();
  for (const entry of state.entries) {
    if (state.supersededBy.has(entry.id)) continue;
    if (!entry.support) {
      live.set(entry.id, null);
      continue;
    }
    const group = entry.support.find((ids) => ids.every((id) => live.has(id)));
    if (group) live.set(entry.id, group);
  }
  return live;
}

// A correction keeps the kind and scope of what it replaces, and only the
// owner can replace an owner entry. Nothing is inherited from the target.
function normalizeSupersedes(raw, candidate, state, label) {
  if (isOmitted(raw)) return undefined;
  const id = checkId(raw, label);
  const target = state.byId.get(id);
  if (!target) fail('DANGLING_LINK', `${label} refers to missing entry ${id}`, { id });
  const newer = state.supersededBy.get(id);
  if (newer) {
    fail('ALREADY_SUPERSEDED', `entry ${id} was already superseded by ${newer}; correct the current entry instead`, { id, supersededBy: newer });
  }
  if (!sameScope(target.scope, candidate.scope)) {
    fail('SCOPE_MISMATCH', `a correction must stay in ${describeScope(target.scope)}, the scope of ${id}`, { id });
  }
  if (target.source.kind === 'owner' && candidate.source.kind !== 'owner') {
    fail('SOURCE_NOT_AUTHORIZED', `only the owner can supersede owner entry ${id}; source "${candidate.source.kind}" cannot`, { id });
  }
  if (target.kind !== candidate.kind) {
    fail('KIND_MISMATCH', target.kind === 'intent'
      ? `${candidate.kind} may inform approved intent ${id} through links but cannot revise it; record a new owner intent`
      : `a ${candidate.kind} entry cannot supersede ${target.kind} entry ${id}`, { id });
  }
  return id;
}

// Validates one entry against the entries before it. New entries must not
// carry a revision; stored entries must carry the expected one.
function normalizeEntry(raw, state, revision, stored, label) {
  requireObject(raw, label);
  if (!stored && Object.hasOwn(raw, 'revision')) {
    fail('INVALID_INPUT', `${label}.revision is assigned by the engine and must not be supplied`);
  }
  rejectUnknownKeys(raw, stored ? STORED_ENTRY_KEYS : ENTRY_KEYS, label);
  if (stored && raw.revision !== revision) fail('INVALID_INPUT', `${label}.revision must be ${revision}`);
  const id = checkId(raw.id, `${label}.id`);
  if (state.byId.has(id)) fail('DUPLICATE_ENTRY', `entry ${id} already exists; history is append-only`, { id });
  if (!ENTRY_KINDS.includes(raw.kind)) fail('INVALID_INPUT', `${label}.kind must be one of ${ENTRY_KINDS.join(', ')}`);
  const kind = raw.kind;
  const text = checkExact(raw.text, `${label}.text`, LIMITS.textLength);
  const source = normalizeSource(raw.source, `${label}.source`);
  const scope = normalizeScope(raw.scope, state.id, `${label}.scope`);
  if (OWNER_ONLY_KINDS.includes(kind) && source.kind !== 'owner') {
    fail('SOURCE_NOT_AUTHORIZED', `${kind} entries can only come from the owner; source "${source.kind}" cannot create one`, { kind, source: source.kind });
  }
  const links = normalizeLinks(raw.links, state, scope, `${label}.links`);
  let support;
  if (Object.hasOwn(raw, 'support')) {
    if (kind !== 'evidence') fail('INVALID_INPUT', `${label}.support is only allowed on evidence entries`);
    support = normalizeSupport(raw.support, state, scope, `${label}.support`);
  }
  const supersedes = normalizeSupersedes(raw.supersedes, { kind, source, scope }, state, `${label}.supersedes`);
  let brief;
  if (kind === 'intent') {
    if (isOmitted(raw.brief)) fail('INVALID_INPUT', `${label}.brief is required for an intent entry`);
    brief = normalizeBrief(raw.brief, `${label}.brief`);
  } else if (!isOmitted(raw.brief)) {
    fail('INVALID_INPUT', `${label}.brief is only allowed on intent entries`);
  }

  const entry = { id, revision, kind, text, source, scope };
  if (links.length > 0) entry.links = links;
  if (supersedes) entry.supersedes = supersedes;
  if (brief) entry.brief = brief;
  if (support) entry.support = support;
  return entry;
}

function addEntry(state, entry) {
  state.entries.push(entry);
  state.byId.set(entry.id, entry);
  if (entry.supersedes) state.supersededBy.set(entry.supersedes, entry.id);
}

// Rebuilds a project from untrusted stored JSON, re-applying every write rule,
// so a hand-edited file cannot smuggle in links or corrections the engine
// would have refused. The result is a fresh copy; the input is never mutated.
function loadProject(raw) {
  try {
    requireObject(raw, 'project');
    rejectUnknownKeys(raw, PROJECT_KEYS, 'project');
    if (raw.format !== 1) fail('INVALID_INPUT', 'project.format must be 1');
    const state = {
      id: checkId(raw.id, 'project.id'),
      title: checkTrimmed(raw.title, 'project.title', LIMITS.titleLength),
      revision: checkInteger(raw.revision, 'project.revision', 0, LIMITS.entries),
      entries: [],
      byId: new Map(),
      supersededBy: new Map(),
    };
    if (!Array.isArray(raw.entries)) fail('INVALID_INPUT', 'project.entries must be an array');
    if (raw.entries.length !== state.revision) {
      fail('INVALID_INPUT', `project.revision ${state.revision} does not match ${raw.entries.length} recorded entries`);
    }
    raw.entries.forEach((entry, index) => {
      addEntry(state, normalizeEntry(entry, state, index + 1, true, `project.entries[${index}]`));
    });
    return state;
  } catch (error) {
    if (error instanceof WorkspaceContextError) {
      fail('INVALID_PROJECT', `stored project is invalid: ${error.message}`, { cause: error.code });
    }
    throw error;
  }
}

function snapshot(state) {
  return { format: 1, id: state.id, title: state.title, revision: state.revision, entries: state.entries };
}

/**
 * Appends one entry. `expectedRevision` must equal the project's revision, so
 * a writer holding an older copy gets REVISION_CONFLICT instead of
 * overwriting history. Returns a new frozen project and the stored entry.
 */
export function recordProjectEntry(project, change) {
  const state = loadProject(project);
  requireObject(change, 'record request');
  rejectUnknownKeys(change, ['expectedRevision', 'entry'], 'record request');
  if (isOmitted(change.expectedRevision)) fail('INVALID_INPUT', 'expectedRevision is required');
  const expected = checkInteger(change.expectedRevision, 'expectedRevision', 0, Number.MAX_SAFE_INTEGER);
  if (expected !== state.revision) {
    fail('REVISION_CONFLICT', `expected revision ${expected} but the project is at revision ${state.revision}`, {
      expectedRevision: expected,
      currentRevision: state.revision,
    });
  }
  if (state.entries.length >= LIMITS.entries) {
    fail('LIMIT_EXCEEDED', `project already holds ${LIMITS.entries} entries`, { limit: LIMITS.entries });
  }
  const entry = normalizeEntry(change.entry, state, state.revision + 1, false, 'entry');
  addEntry(state, entry);
  state.revision += 1;
  return deepFreeze({ project: snapshot(state), entry });
}

// ---------------------------------------------------------------------------
// Retrieval

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'into', 'is', 'it',
  'of', 'on', 'or', 'our', 'that', 'the', 'this', 'to', 'we', 'with',
]);

function tokens(text) {
  return text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function queryTerms(query) {
  const terms = new Set();
  for (const token of tokens(query)) {
    if (token.length < 2 || STOPWORDS.has(token)) continue;
    terms.add(token);
    if (terms.size >= LIMITS.queryTerms) break;
  }
  return [...terms];
}

function evidenceTokens(entry) {
  const parts = [entry.text];
  if (entry.brief) parts.push(entry.brief.request, entry.brief.objective, entry.brief.deliverable);
  return tokens(parts.join('\n'));
}

function matchTerms(entry, terms) {
  if (terms.length === 0) return [];
  const words = new Set(evidenceTokens(entry));
  return terms.filter((term) => words.has(term));
}

function readContextProfile(profile) {
  if (profile === undefined) return WORKSPACE_CONTEXT_PROFILES.lexical;
  if (!Object.values(WORKSPACE_CONTEXT_PROFILES).includes(profile)) {
    fail('INVALID_INPUT', 'choose a supported workspace context profile');
  }
  return profile;
}

function readCaller(options) {
  return {
    agentId: checkOptionalId(options.agentId, 'agentId'),
    missionId: checkOptionalId(options.missionId, 'missionId'),
  };
}

// The caller's agent and mission IDs are the only way into private scopes.
function canRead(caller, scope) {
  if (scope.kind === 'project') return true;
  if (scope.kind === 'agent') return caller.agentId === scope.id;
  return caller.missionId === scope.id;
}

// Missing and out-of-scope intents give the same answer, so a caller cannot
// probe for entries it is not allowed to see.
function resolveIntent(state, caller, intentId) {
  const id = checkId(intentId, 'intentId');
  const entry = state.byId.get(id);
  if (!entry || entry.kind !== 'intent' || !canRead(caller, entry.scope)) {
    fail('NOT_FOUND', `approved intent ${id} is not available to this caller`, { intentId: id });
  }
  return entry;
}

function readQuery(value) {
  if (isOmitted(value)) return '';
  if (typeof value !== 'string') fail('INVALID_INPUT', 'query must be a string');
  checkLength(value, 'query', LIMITS.queryLength);
  return value;
}

// Builds the returned view of an entry. Trust comes only from the entry's own
// source; links and corrections never lend it. Links the caller cannot read
// are dropped as a second guard behind the write-time scope rule.
function present(entry, state, caller, rationale) {
  const view = {
    id: entry.id,
    revision: entry.revision,
    kind: entry.kind,
    text: entry.text,
    source: { ...entry.source },
    scope: { ...entry.scope },
  };
  if (entry.links) {
    const links = entry.links.filter((id) => canRead(caller, state.byId.get(id).scope));
    if (links.length > 0) view.links = links;
  }
  if (entry.supersedes) view.supersedes = entry.supersedes;
  if (entry.support) view.support = entry.support.map((ids) => [...ids]);
  if (entry.brief) {
    const { acceptance, constraints, assumptions } = entry.brief;
    view.brief = { ...entry.brief, acceptance: [...acceptance], constraints: [...constraints], assumptions: [...assumptions] };
  }
  view.trust = entry.source.kind === 'owner' ? 'owner' : 'untrusted';
  const newer = state.supersededBy.get(entry.id);
  view.status = newer ? 'superseded' : 'current';
  if (newer) view.supersededBy = newer;
  view.rationale = rationale;
  return view;
}

function pinnedRationale(entry) {
  return `pinned approved intent (revision ${entry.revision})`;
}

function isAnchor(entry) {
  return entry.kind === 'intent' || entry.kind === 'decision' || entry.kind === 'constraint';
}

// Ranks readable entries and packs them greedily into `maxChars`, measured as
// JSON.stringify(entries).length of the returned array. Order: intents, then
// owner decisions and constraints, then everything else by query matches and
// links to those anchors, newest first on ties. With a pinned intent, no other
// intent is a candidate, so a pinned run never sees its own later correction.
function selectContext(state, caller, { query, pinned, excludeId, maxChars, profile, semanticRanker }) {
  const terms = queryTerms(query);
  const support = currentSupport(state);
  const candidates = state.entries.filter((entry) => {
    if (entry.id === excludeId || !canRead(caller, entry.scope)) return false;
    if (entry.kind === 'intent' && pinned) return entry.id === pinned.id;
    return support.has(entry.id);
  });

  const options = { terms, pinned, maxChars, profile, support };
  if (profile === WORKSPACE_CONTEXT_PROFILES.semantic) {
    if (!semanticRanker) fail('PROFILE_UNAVAILABLE', 'configure an approved local semantic encoder or choose lexical context');
    return Promise.resolve(semanticRanker.rank({ query, documents: candidates.map(({ text }) => text) }))
      .then((similarities) => renderContext(state, caller, candidates, { ...options, similarities }));
  }
  return renderContext(state, caller, candidates, options);
}

function renderContext(state, caller, candidates, { terms, pinned, maxChars, profile, similarities, support }) {
  const anchors = new Set(pinned ? [pinned.id] : []);
  for (const entry of candidates) if (isAnchor(entry)) anchors.add(entry.id);
  const relations = new Map();
  const relate = (id, reason) => {
    if (!relations.has(id)) relations.set(id, []);
    relations.get(id).push(reason);
  };
  for (const id of anchors) {
    const anchor = state.byId.get(id);
    for (const target of anchor.links ?? []) relate(target, `linked from ${anchor.kind} ${anchor.id}`);
  }
  for (const entry of candidates) {
    for (const target of entry.links ?? []) {
      if (anchors.has(target)) relate(entry.id, `cites ${state.byId.get(target).kind} ${target}`);
    }
  }

  // Score only visible, current candidates. Hidden or superseded material
  // cannot affect the document frequencies or length normalization.
  const scores = profile === WORKSPACE_CONTEXT_PROFILES.bm25 && terms.length > 0
    ? scoreEvidenceTerms(candidates.map(evidenceTokens), terms)
    : null;
  const ranked = candidates.map((entry, index) => {
    const reasons = [];
    let tier = 2;
    let score = similarities ? similarities[index] * 10 : 0;
    if (entry.kind === 'intent') {
      tier = 0;
      reasons.push(pinned ? pinnedRationale(entry) : 'current approved intent');
    } else if (entry.kind === 'decision' || entry.kind === 'constraint') {
      tier = 1;
      reasons.push(`current owner ${entry.kind}`);
    }
    const relevance = scores?.[index];
    const hits = relevance?.matchedTerms ?? matchTerms(entry, terms);
    if (hits.length > 0) {
      if (!similarities) score += 10 * (relevance?.score ?? hits.length);
      reasons.push(`matches query terms: ${hits.join(', ')}`);
    }
    if (similarities?.[index] > 0) reasons.push('ranked by the approved local semantic profile');
    const related = relations.get(entry.id);
    if (related) {
      score += 5;
      reasons.push(...related);
    }
    if (reasons.length === 0) reasons.push(`recent ${entry.kind} from ${entry.source.kind}`);
    const premises = support.get(entry.id);
    if (premises) reasons.push(`supported by ${premises.join(', ')}`);
    return { entry, tier, score, rationale: reasons.join('; ') };
  });
  ranked.sort((a, b) => a.tier - b.tier || b.score - a.score || b.entry.revision - a.entry.revision);

  const entries = [];
  const omitted = [];
  let characters = 2; // "[]"
  for (const { entry, rationale } of ranked) {
    const view = present(entry, state, caller, rationale);
    const size = JSON.stringify(view).length;
    const cost = size + (entries.length > 0 ? 1 : 0); // comma separator
    if (characters + cost <= maxChars) {
      entries.push(view);
      characters += cost;
    } else {
      omitted.push({ id: entry.id, kind: entry.kind, revision: entry.revision, reason: 'budget', characters: size });
    }
  }
  return { entries, omitted, characters, estimatedTokens: Math.ceil(characters / 4),
    ...(profile === WORKSPACE_CONTEXT_PROFILES.lexical ? {} : { profile }) };
}

/**
 * Returns bounded context for one caller. Project scope is always readable;
 * agent and mission scopes need the matching `agentId` / `missionId`. With
 * `intentId`, that exact intent revision is returned even if it was later
 * superseded (a pinned run); otherwise current entries are used. `query`
 * only ranks entries and never widens what the caller can read.
 */
export function retrieveProjectContext(project, options = {}, { semanticRanker } = {}) {
  const state = loadProject(project);
  const opts = readOptions(options, ['query', 'agentId', 'missionId', 'intentId', 'maxChars', 'profile'], 'retrieval options');
  const query = readQuery(opts.query);
  const caller = readCaller(opts);
  const maxChars = checkMaxChars(opts.maxChars);
  const pinned = isOmitted(opts.intentId) ? null : resolveIntent(state, caller, opts.intentId);
  const selected = selectContext(state, caller, { query, pinned, excludeId: undefined, maxChars,
    profile: readContextProfile(opts.profile), semanticRanker });
  const finish = (result) => deepFreeze({ revision: state.revision, ...result });
  return selected instanceof Promise ? selected.then(finish) : finish(selected);
}

/**
 * Prepares a handoff for one task. The pinned (`intentId`) or single current
 * intent is mandatory and is never truncated: if `task` plus the intent do not
 * fit in `maxChars`, this throws INSUFFICIENT_BUDGET. The remaining budget
 * holds ranked context. `maxChars` bounds JSON.stringify of `task`, `intent`
 * and `context.entries` together; IDs, counters and `omitted` are extra.
 */
export function prepareProjectHandoff(project, options = {}, { semanticRanker } = {}) {
  const state = loadProject(project);
  const opts = readOptions(options, ['task', 'agentId', 'missionId', 'intentId', 'maxChars', 'profile'], 'handoff options');
  const task = checkTrimmed(opts.task, 'task', LIMITS.taskLength);
  const caller = readCaller(opts);
  const maxChars = checkMaxChars(opts.maxChars);

  let intent;
  let rationale;
  if (!isOmitted(opts.intentId)) {
    intent = resolveIntent(state, caller, opts.intentId);
    rationale = pinnedRationale(intent);
  } else {
    const current = state.entries.filter((entry) => (
      entry.kind === 'intent' && !state.supersededBy.has(entry.id) && canRead(caller, entry.scope)
    ));
    if (current.length === 0) {
      fail('INTENT_REQUIRED', 'no approved intent is available to this caller; approve an intent before handing off work');
    }
    if (current.length > 1) {
      fail('DECISION_REQUIRED', 'several current intents are available; choose the intent for this handoff', {
        field: 'intentId',
        options: current.map((entry) => entry.id),
      });
    }
    intent = current[0];
    rationale = 'current approved intent';
  }

  const intentView = present(intent, state, caller, rationale);
  const fixed = JSON.stringify(task).length + JSON.stringify(intentView).length;
  const required = fixed + 2;
  if (required > maxChars) {
    fail('INSUFFICIENT_BUDGET', `the handoff needs at least ${required} characters for the task and mandatory intent ${intent.id}, but maxChars is ${maxChars}`, {
      required,
      maxChars,
      intentId: intent.id,
    });
  }
  const selected = selectContext(state, caller, { query: task, pinned: intent, excludeId: intent.id,
    maxChars: maxChars - fixed, profile: readContextProfile(opts.profile), semanticRanker });
  const finish = (context) => deepFreeze({
    projectId: state.id,
    revision: state.revision,
    task,
    intent: intentView,
    context: { revision: state.revision, ...context },
  });
  return selected instanceof Promise ? selected.then(finish) : finish(selected);
}
