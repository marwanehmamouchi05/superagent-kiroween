// Embedded application host for the SuperAgent SDK.
// Trusted synchronous reducers own native project data. Every command stores its
// data, receipt, event, and lineage entry together in one bounded, atomically
// written checkpoint under a cross-process lock. The Station validates signed
// callers and lineage externally; this module validates structure, local
// compatibility, and reducer scope.
import fs from 'node:fs';
import path from 'node:path';
import { recordDigest } from '../custody.js';
import { canonical, StationError, writeAtomic } from '../station.js';
import { withStationLock } from '../station-lock.js';
import { validateSchema, validateValue } from './schemas.js';

const SNAPSHOT_TYPE = 'superagent-app-checkpoint';
const SNAPSHOT_KEYS = ['type', 'version', 'app', 'project', 'revision', 'data', 'lineage', 'receipts', 'events'];
const RECEIPT_KEYS = ['key', 'command', 'actor', 'inputDigest', 'output'];
const EVENT_KEYS = ['revision', 'key', 'summary'];
const ACTOR_KEYS = ['agentId', 'missionId', 'packageDigest'];
const COMMAND_KEYS = ['mode', 'input', 'output', 'apply'];
const EXECUTE_KEYS = ['project', 'command', 'key', 'input', 'actor'];
const RESULT_KEYS = ['data', 'output', 'event'];
const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const VERSION = /^(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})$/;
const DIGEST = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SUMMARY_UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const RESERVED_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_JOURNAL = 32;
const MAX_SNAPSHOT_BYTES = 48 * 1024;
const MAX_SUMMARY = 200;
const LOCK_WAIT_MS = 10000;

export function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function hasExactKeys(value, keys) {
  if (!isPlainObject(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function isName(value) {
  return typeof value === 'string' && SLUG.test(value) && !RESERVED_NAMES.has(value);
}

export function isActor(value) {
  return hasExactKeys(value, ACTOR_KEYS) && typeof value.agentId === 'string' && UUID.test(value.agentId) &&
    typeof value.missionId === 'string' && UUID.test(value.missionId) &&
    typeof value.packageDigest === 'string' && DIGEST.test(value.packageDigest);
}

export function isSummary(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_SUMMARY &&
    value.trim() !== '' && value.isWellFormed() && !SUMMARY_UNSAFE.test(value);
}

// Plain functions only: async and generator functions cannot be synchronous reducers.
function isSynchronousFunction(value) {
  return typeof value === 'function' && Object.prototype.toString.call(value) === '[object Function]';
}

function isThenable(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function') &&
    typeof value.then === 'function';
}

export function jsonClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function snapshotBytes(snapshot) {
  try {
    const text = JSON.stringify(snapshot);
    return typeof text === 'string' ? Buffer.byteLength(text, 'utf8') : Infinity;
  } catch {
    return Infinity;
  }
}

function configError(message) {
  return new StationError('APP_CONFIG', message);
}

function snapshotError(message) {
  return new StationError('APP_SNAPSHOT', message);
}

function commandError(message) {
  return new StationError('APP_COMMAND', message);
}

export function sameJson(a, b) {
  return canonical(a) === canonical(b);
}

// Internal, shared by this host and the durable host: validates the trusted
// configuration once and returns the request, reducer, and v1 snapshot
// validators both hosts apply. checkInitial(project, rootSnapshot) enforces the
// caller's own size bound on initial data. The SDK exports only the factories.
export function defineApplication({ id, version, stateDir, dataSchema, projects, commands } = {}, checkInitial) {
  if (typeof id !== 'string' || !SLUG.test(id)) throw configError('the application ID must be a lowercase slug');
  if (typeof version !== 'string' || !VERSION.test(version)) {
    throw configError('the application version must be numeric major.minor.patch');
  }
  validateSchema(dataSchema);
  const schema = jsonClone(dataSchema);
  const app = { id, version };

  if (!isPlainObject(commands)) throw configError('commands must map names to command definitions');
  const table = new Map();
  for (const name of Object.keys(commands)) {
    if (!isName(name)) throw configError('command names must be lowercase slugs');
    const spec = commands[name];
    if (!hasExactKeys(spec, COMMAND_KEYS)) {
      throw configError(`command ${name} must have exactly mode, input, output, and apply`);
    }
    if (spec.mode !== 'read' && spec.mode !== 'write') throw configError(`command ${name} mode must be read or write`);
    validateSchema(spec.input);
    validateSchema(spec.output);
    if (!isSynchronousFunction(spec.apply)) {
      throw configError(`command ${name} apply must be a synchronous function`);
    }
    table.set(name, Object.freeze({
      mode: spec.mode, input: jsonClone(spec.input), output: jsonClone(spec.output), apply: spec.apply,
    }));
  }

  if (!isPlainObject(projects) || Object.keys(projects).length === 0) {
    throw configError('projects must map at least one project ID to its initial data');
  }
  const initial = new Map();
  for (const project of Object.keys(projects)) {
    if (!isName(project)) throw configError('project IDs must be lowercase slugs');
    validateValue(schema, projects[project], `project ${project} initial data`);
    const snapshot = {
      type: SNAPSHOT_TYPE, version: 1, app: { ...app }, project, revision: 0,
      data: jsonClone(projects[project]), lineage: [], receipts: [], events: [],
    };
    checkInitial(project, snapshot);
    initial.set(project, Object.freeze({ snapshot, digest: recordDigest(snapshot) }));
  }

  if (typeof stateDir !== 'string' || stateDir === '' || stateDir.includes('\0')) {
    throw configError('provide the application state directory');
  }
  let dir;
  try {
    fs.mkdirSync(path.resolve(stateDir), { recursive: true, mode: 0o700 });
    dir = fs.realpathSync(path.resolve(stateDir));
    if (!fs.statSync(dir).isDirectory()) throw new Error('not a directory');
  } catch {
    throw configError('the application state directory cannot be created or resolved');
  }

  function requireProject(project) {
    if (typeof project !== 'string' || !initial.has(project)) {
      throw new StationError('APP_PROJECT', 'the application does not host this project');
    }
  }

  function checkSnapshot(snapshot, project) {
    if (!hasExactKeys(snapshot, SNAPSHOT_KEYS)) throw snapshotError('the snapshot has unexpected fields');
    if (snapshotBytes(snapshot) > MAX_SNAPSHOT_BYTES) throw snapshotError('the snapshot exceeds 48 KiB');
    if (snapshot.type !== SNAPSHOT_TYPE || snapshot.version !== 1) {
      throw snapshotError('the snapshot type or version is unsupported');
    }
    if (!hasExactKeys(snapshot.app, ['id', 'version']) || snapshot.app.id !== id || snapshot.app.version !== version) {
      throw snapshotError('the snapshot belongs to a different application or version');
    }
    if (snapshot.project !== project) throw snapshotError('the snapshot belongs to a different project');
    const { revision, lineage, receipts, events } = snapshot;
    if (!Number.isSafeInteger(revision) || revision < 0 || revision > MAX_JOURNAL) {
      throw snapshotError(`the snapshot revision must be an integer from 0 to ${MAX_JOURNAL}`);
    }
    try {
      validateValue(schema, snapshot.data, 'snapshot data');
    } catch (error) {
      throw snapshotError(error.message);
    }
    if (!Array.isArray(lineage) || lineage.length !== revision ||
        !lineage.every((digest) => typeof digest === 'string' && DIGEST.test(digest))) {
      throw snapshotError('the snapshot lineage must list one prior digest per revision');
    }
    if (!Array.isArray(receipts) || receipts.length !== revision) {
      throw snapshotError('the snapshot must hold one receipt per revision');
    }
    const keys = new Set();
    for (const receipt of receipts) {
      if (!hasExactKeys(receipt, RECEIPT_KEYS) || typeof receipt.key !== 'string' || !DIGEST.test(receipt.key) ||
          keys.has(receipt.key) || typeof receipt.command !== 'string' || !table.has(receipt.command) ||
          !isActor(receipt.actor) || typeof receipt.inputDigest !== 'string' || !DIGEST.test(receipt.inputDigest)) {
        throw snapshotError('the snapshot holds a malformed, duplicate, or unknown command receipt');
      }
      keys.add(receipt.key);
      try {
        validateValue(table.get(receipt.command).output, receipt.output, 'receipt output');
      } catch (error) {
        throw snapshotError(error.message);
      }
    }
    if (!Array.isArray(events) || events.length !== revision ||
        !events.every((event, index) => hasExactKeys(event, EVENT_KEYS) && event.revision === index + 1 &&
          event.key === receipts[index].key && isSummary(event.summary))) {
      throw snapshotError('the snapshot events must match its receipts in revision order');
    }
    // The root must be this host's own initial project data.
    const root = initial.get(project);
    if (revision === 0 ? recordDigest(snapshot) !== root.digest : lineage[0] !== root.digest) {
      throw snapshotError('the snapshot does not start from this host\'s initial project data');
    }
    return snapshot;
  }

  function runReducer(name, spec, data, input, actor) {
    let result;
    try {
      result = spec.apply({ data: jsonClone(data), input: jsonClone(input), actor: jsonClone(actor) });
    } catch (error) {
      if (error instanceof StationError) throw error;
      const failure = commandError(`the ${name} command failed`);
      failure.cause = error;
      throw failure;
    }
    if (isThenable(result)) {
      Promise.resolve(result).catch(() => {});
      throw commandError(`the ${name} command must return synchronously`);
    }
    if (!hasExactKeys(result, RESULT_KEYS)) throw commandError(`the ${name} command must return data, output, and event`);
    validateValue(schema, result.data, `${name} data`);
    validateValue(spec.output, result.output, `${name} output`);
    if (!isSummary(result.event)) {
      throw commandError(`the ${name} event must be a single-line summary of 1 to ${MAX_SUMMARY} characters`);
    }
    if (spec.mode === 'read' && !sameJson(result.data, data)) {
      throw commandError(`the read command ${name} changed project data`);
    }
    return { data: jsonClone(result.data), output: jsonClone(result.output), event: result.event };
  }

  // Validates an execute request and returns its detached input, actor, and input digest.
  function parseRequest(request) {
    if (!hasExactKeys(request, EXECUTE_KEYS)) {
      throw commandError('provide exactly project, command, key, input, and actor');
    }
    const { project, command, key } = request;
    requireProject(project);
    const spec = typeof command === 'string' ? table.get(command) : undefined;
    if (!spec) throw commandError('the application does not offer this command');
    if (typeof key !== 'string' || !DIGEST.test(key)) {
      throw commandError('the command key must be a lowercase 64-character SHA-256 operation ID');
    }
    if (!isActor(request.actor)) throw commandError('the actor must name an agent, mission, and package digest');
    validateValue(spec.input, request.input, `${command} input`);
    const input = jsonClone(request.input);
    const actor = jsonClone(request.actor);
    return { project, command, key, spec, input, actor, inputDigest: recordDigest(input) };
  }

  function describe() {
    return {
      id,
      version,
      projects: [...initial.keys()],
      commands: Object.fromEntries([...table].map(([name, spec]) => [name, {
        mode: spec.mode, input: jsonClone(spec.input), output: jsonClone(spec.output),
      }])),
    };
  }

  return Object.freeze({
    id, version, app, schema, table, initial, dir, requireProject, checkSnapshot, runReducer, parseRequest, describe,
  });
}

export function createApplicationHost(options = {}) {
  const { id, version, app, initial, dir, requireProject, checkSnapshot, runReducer, parseRequest, describe } =
    defineApplication(options, (project, snapshot) => {
      if (snapshotBytes(snapshot) > MAX_SNAPSHOT_BYTES) {
        throw new StationError('APP_LIMIT', `project ${project} initial data exceeds the 48 KiB snapshot bound`);
      }
    });

  // File names derive only from configured project slugs, never from caller paths.
  const fileFor = (project) => path.join(dir, `project-${project}.json`);
  const locked = (operation) => withStationLock(dir, operation, { waitMs: LOCK_WAIT_MS });

  function load(project) {
    const file = fileFor(project);
    let text;
    try {
      if (fs.statSync(file).size > MAX_SNAPSHOT_BYTES) throw new StationError('APP_STATE', 'stored application state is too large');
      text = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return jsonClone(initial.get(project).snapshot);
      if (error instanceof StationError) throw error;
      throw new StationError('APP_STATE', 'stored application state is unreadable');
    }
    let stored;
    try {
      stored = JSON.parse(text);
    } catch {
      throw new StationError('APP_STATE', 'stored application state is malformed');
    }
    try {
      return checkSnapshot(stored, project);
    } catch (error) {
      throw new StationError('APP_STATE', `stored application state is invalid: ${error.message}`);
    }
  }

  function store(snapshot) {
    writeAtomic(fileFor(snapshot.project), JSON.stringify(snapshot), 0o600);
  }

  async function execute(request) {
    const { project, command, key, spec, input, actor, inputDigest } = parseRequest(request);

    return locked(async () => {
      const current = load(project);
      const prior = current.receipts.find((receipt) => receipt.key === key);
      if (prior) {
        if (prior.command !== command || prior.inputDigest !== inputDigest || !sameJson(prior.actor, actor)) {
          throw new StationError('APP_CONFLICT', 'the operation ID was already used for a different command');
        }
        return { cached: true, output: jsonClone(prior.output), snapshot: current };
      }
      if (current.revision >= MAX_JOURNAL) {
        throw new StationError('APP_LIMIT', `the project journal is limited to ${MAX_JOURNAL} commands`);
      }
      const result = runReducer(command, spec, current.data, input, actor);
      const revision = current.revision + 1;
      const next = {
        type: SNAPSHOT_TYPE,
        version: 1,
        app: { ...app },
        project,
        revision,
        data: result.data,
        lineage: [...current.lineage, recordDigest(current)],
        receipts: [...current.receipts, { key, command, actor, inputDigest, output: result.output }],
        events: [...current.events, { revision, key, summary: result.event }],
      };
      if (snapshotBytes(next) > MAX_SNAPSHOT_BYTES) {
        throw new StationError('APP_LIMIT', 'the command would grow the project snapshot beyond 48 KiB');
      }
      store(next);
      return { cached: false, output: jsonClone(result.output), snapshot: jsonClone(next) };
    });
  }

  async function restore(project, snapshot) {
    requireProject(project);
    checkSnapshot(snapshot, project);
    // Validate the detached copy that will be stored, not only the caller's object.
    let detached;
    try {
      detached = jsonClone(snapshot);
    } catch {
      throw snapshotError('the snapshot is not plain JSON');
    }
    const incoming = checkSnapshot(detached, project);
    const incomingDigest = recordDigest(incoming);
    return locked(async () => {
      const local = load(project);
      const localDigest = recordDigest(local);
      if (incomingDigest === localDigest) return local;
      const base = local.revision;
      if (incoming.revision <= base) {
        const older = incoming.revision < base && local.lineage[incoming.revision] === incomingDigest;
        throw new StationError('APP_DIVERGED', older
          ? 'the snapshot is older than the local application state'
          : 'the snapshot diverges from the local application state');
      }
      if (incoming.lineage[base] !== localDigest ||
          !sameJson(incoming.lineage.slice(0, base), local.lineage) ||
          !sameJson(incoming.receipts.slice(0, base), local.receipts) ||
          !sameJson(incoming.events.slice(0, base), local.events)) {
        throw new StationError('APP_DIVERGED', 'the snapshot does not descend from the local application state');
      }
      store(incoming);
      return jsonClone(incoming);
    });
  }

  return Object.freeze({
    id,
    version,
    describe,
    snapshot(project) {
      requireProject(project);
      return load(project);
    },
    execute,
    restore,
  });
}
