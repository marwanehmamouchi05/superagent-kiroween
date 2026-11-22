// Durable embedded application host for the SuperAgent SDK.
// It accepts the same trusted configuration, synchronous reducers, actors, and
// operation keys as createApplicationHost and shares its validators. State is
// kept in a private Node.js SQLite database under stateDir: each command
// commits project data, its history entry, event, and indexed receipt in one
// transaction.
//
// A checkpoint is a compact reference into content-addressed history. Its head
// object names the latest commit and the data tree root; every commit names its
// parent, receipt, and event, so one head digest authenticates the history and
// the current data. Objects are canonical JSON records or raw data chunks of at
// most 48 KiB, addressed by the SHA-256 of their bytes. Data is split with
// content-defined chunking, so a small edit changes only a few objects.
//
// The SQLite receipt index is never trusted alone: loading a head walks the
// commit chain and checks every index row against its commit, and every
// receipt lookup or replay compares the row with the verified commit again.
//
// Imported v1 history keeps its receipts and events as commits whose data is
// null, because v1 snapshots hold only the latest data. The mapping is
// deterministic, so identical v1 content yields identical v2 heads.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { canonical, StationError } from '../station.js';
import { defineApplication, hasExactKeys, isActor, isPlainObject, isSummary, jsonClone, sameJson } from './application-host.js';
import { validateValue } from './schemas.js';

const CHECKPOINT_TYPE = 'superagent-app-checkpoint';
const HEAD_TYPE = 'superagent-app-head';
const COMMIT_TYPE = 'superagent-app-commit';
const TREE_TYPE = 'superagent-app-tree';
const FORMAT = 2;
const STORE_FORMAT = 'superagent-app-store-2';
const STORE_FILE = 'application-v2.sqlite';
const CHECKPOINT_KEYS = ['type', 'version', 'app', 'project', 'revision', 'head'];
const HEAD_KEYS = ['type', 'version', 'app', 'project', 'revision', 'commit', 'data'];
const COMMIT_KEYS = ['type', 'version', 'app', 'project', 'revision', 'parent', 'data', 'receipt', 'event'];
const TREE_KEYS = ['type', 'version', 'level', 'children'];
const RECEIPT_KEYS = ['key', 'command', 'actor', 'inputDigest', 'output'];
const EVENT_KEYS = ['revision', 'key', 'summary'];
const APP_KEYS = ['id', 'version'];
const DIGEST = /^[0-9a-f]{64}$/;
const V1_SNAPSHOT_BYTES = 48 * 1024;
const MAX_OBJECT = 48 * 1024;
const MAX_DATA = 8 * 1024 * 1024;
// Bytes of checkpoint material a single restore may hold in memory.
const MAX_TRANSFER = 64 * 1024 * 1024;
const RECENT = 32;
const FANOUT = 256;
const MAX_LEVEL = 4;
const CHUNK_MIN = 4 * 1024;
const CHUNK_MAX = 40 * 1024;
// 13 high bits of the gear hash: a cut about every 8 KiB past the minimum.
const CHUNK_MASK = 0xfff80000;
const BUSY_MS = 10000;
const SQLITE_BUSY = 5;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS objects (
  project TEXT NOT NULL, digest TEXT NOT NULL, bytes BLOB NOT NULL,
  PRIMARY KEY (project, digest));
CREATE TABLE IF NOT EXISTS revisions (
  project TEXT NOT NULL, revision INTEGER NOT NULL, commit_digest TEXT NOT NULL, head TEXT,
  op_key TEXT, command TEXT, actor TEXT, input_digest TEXT, output TEXT, summary TEXT,
  PRIMARY KEY (project, revision), UNIQUE (project, op_key));
CREATE TABLE IF NOT EXISTS heads (
  project TEXT PRIMARY KEY, revision INTEGER NOT NULL, head TEXT NOT NULL, data TEXT NOT NULL);
`;

// Deterministic gear table shared by every host, so equal data chunks equally.
const GEAR = Uint32Array.from({ length: 256 }, (_, byte) =>
  crypto.createHash('sha256').update(`superagent-app-chunk-${byte}`).digest().readUInt32BE(0));
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const isDigest = (value) => typeof value === 'string' && DIGEST.test(value);
const digestOf = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const encode = (record) => Buffer.from(canonical(record), 'utf8');

function fail(code, message, cause) {
  const error = new StationError(code, message);
  if (cause !== undefined) error.cause = cause;
  return error;
}
const snapshotError = (message) => fail('APP_SNAPSHOT', message);
const objectError = (message) => fail('APP_OBJECT', message);

function entry(record) {
  const bytes = encode(record);
  return { digest: digestOf(bytes), bytes, record };
}

function boundedEntry(record) {
  const result = entry(record);
  if (result.bytes.length > MAX_OBJECT) {
    throw fail('APP_LIMIT', 'the command receipt exceeds the 48 KiB history object bound');
  }
  return result;
}

function chunk(bytes) {
  const chunks = [];
  let start = 0;
  while (start < bytes.length) {
    const end = Math.min(bytes.length, start + CHUNK_MAX);
    let cut = end;
    let hash = 0;
    for (let index = start; index < end; index += 1) {
      hash = ((hash << 1) + GEAR[bytes[index]]) >>> 0;
      if (index + 1 - start >= CHUNK_MIN && (hash & CHUNK_MASK) === 0) {
        cut = index + 1;
        break;
      }
    }
    chunks.push(bytes.subarray(start, cut));
    start = cut;
  }
  return chunks;
}

// Canonical data text -> content-addressed chunks and tree nodes.
function buildTree(text) {
  const objects = new Map();
  let digests = chunk(Buffer.from(text, 'utf8')).map((bytes) => {
    const digest = digestOf(bytes);
    objects.set(digest, bytes);
    return digest;
  });
  let level = 0;
  do {
    level += 1;
    const next = [];
    for (let index = 0; index < digests.length; index += FANOUT) {
      const node = entry({ type: TREE_TYPE, version: FORMAT, level, children: digests.slice(index, index + FANOUT) });
      objects.set(node.digest, node.bytes);
      next.push(node.digest);
    }
    digests = next;
  } while (digests.length > 1);
  return { root: digests[0], objects };
}

// Strict decoding: exact fields and byte-for-byte canonical JSON.
function parseRecord(bytes, keys, label) {
  try {
    const record = JSON.parse(decoder.decode(bytes));
    if (hasExactKeys(record, keys) && encode(record).equals(bytes)) return record;
  } catch {
    // Reported below.
  }
  throw snapshotError(`the ${label} object is not a canonical ${label} record`);
}

function parseTree(bytes, level) {
  const node = parseRecord(bytes, TREE_KEYS, 'tree');
  if (node.type !== TREE_TYPE || node.version !== FORMAT || !Number.isSafeInteger(node.level) ||
      node.level < 1 || node.level > MAX_LEVEL || (level !== null && node.level !== level) ||
      !Array.isArray(node.children) || node.children.length < 1 || node.children.length > FANOUT ||
      !node.children.every(isDigest)) {
    throw snapshotError('the data tree is malformed');
  }
  return node;
}

// Creates a new store file owner-only on POSIX; SQLite gives its WAL and shared
// memory files the same mode. An existing file is left unchanged.
function createPrivate(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'wx', 0o600);
  } catch (error) {
    if (error?.code === 'EEXIST') return;
    throw error;
  }
  fs.closeSync(fd);
}

function openStore(file, appId) {
  let db;
  try {
    createPrivate(file);
    db = new DatabaseSync(file);
    db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = FULL');
    db.exec(SCHEMA);
    db.prepare('INSERT OR IGNORE INTO meta (name, value) VALUES (?, ?), (?, ?)').run('format', STORE_FORMAT, 'app', appId);
    const meta = new Map(db.prepare('SELECT name, value FROM meta').all().map((row) => [row.name, row.value]));
    if (meta.get('format') !== STORE_FORMAT || meta.get('app') !== appId) {
      throw fail('APP_STATE', 'the durable application store belongs to a different format or application');
    }
    const sql = {
      headRef: db.prepare('SELECT revision, head FROM heads WHERE project = ?'),
      headRow: db.prepare('SELECT revision, head, data FROM heads WHERE project = ?'),
      putHead: db.prepare(`INSERT INTO heads (project, revision, head, data) VALUES (?, ?, ?, ?)
        ON CONFLICT (project) DO UPDATE SET revision = excluded.revision, head = excluded.head, data = excluded.data`),
      object: db.prepare('SELECT bytes FROM objects WHERE project = ? AND digest = ?'),
      hasObject: db.prepare('SELECT 1 AS found FROM objects WHERE project = ? AND digest = ?'),
      putObject: db.prepare('INSERT OR IGNORE INTO objects (project, digest, bytes) VALUES (?, ?, ?)'),
      revision: db.prepare('SELECT * FROM revisions WHERE project = ? AND revision = ?'),
      operation: db.prepare('SELECT revision FROM revisions WHERE project = ? AND op_key = ?'),
      putRevision: db.prepare(`INSERT INTO revisions
        (project, revision, commit_digest, head, op_key, command, actor, input_digest, output, summary)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    };
    return { db, sql };
  } catch (error) {
    try { db?.close(); } catch { /* already failed */ }
    if (error instanceof StationError) throw error;
    throw fail('APP_STATE', 'the durable application store cannot be opened', error);
  }
}

function storageError(error) {
  if (error?.code !== 'ERR_SQLITE_ERROR') return error;
  const busy = (error.errcode & 0xff) === SQLITE_BUSY;
  return fail(busy ? 'APP_BUSY' : 'APP_STORAGE', busy
    ? 'the durable application store is busy'
    : 'the durable application store failed', error);
}

export function createDurableApplicationHost(options = {}) {
  const def = defineApplication(options, (project, snapshot) => {
    if (Buffer.byteLength(canonical(snapshot.data), 'utf8') > MAX_DATA) {
      throw fail('APP_LIMIT', `project ${project} initial data exceeds the 8 MiB data bound`);
    }
  });
  const { id, version, schema, table } = def;
  const { db, sql } = openStore(path.join(def.dir, STORE_FILE), id);
  const cache = new Map();
  const ready = new Set();
  const roots = new Map();
  let closed = false;
  let active = false;
  let dirty = false;

  function open() {
    if (closed) throw fail('APP_CLOSED', 'the application host is closed');
  }

  function transaction(mode, work) {
    open();
    if (active) {
      if (mode === 'DEFERRED') return work();
      throw fail('APP_BUSY', 'the application host is already committing a change');
    }
    try {
      db.exec(`BEGIN ${mode}`);
    } catch (error) {
      throw storageError(error);
    }
    active = true;
    dirty = false;
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* the transaction already ended */ }
      // Drop state cached from an abandoned change.
      if (dirty) cache.clear();
      throw storageError(error);
    } finally {
      active = false;
    }
  }
  const read = (work) => transaction('DEFERRED', work);
  const write = (work) => transaction('IMMEDIATE', work);

  const sameApp = (value) => hasExactKeys(value, APP_KEYS) && value.id === id && value.version === version;

  function checkpointOf(project, state) {
    return { type: CHECKPOINT_TYPE, version: FORMAT, app: { id, version }, project, revision: state.revision, head: state.head };
  }

  function headEntry(project, revision, commit, data) {
    return entry({ type: HEAD_TYPE, version: FORMAT, app: { id, version }, project, revision, commit, data });
  }

  function checkCheckpoint(checkpoint, project) {
    if (!hasExactKeys(checkpoint, CHECKPOINT_KEYS)) throw snapshotError('the checkpoint has unexpected fields');
    const { type, version: format, app, project: owner, revision, head } = checkpoint;
    if (type !== CHECKPOINT_TYPE || format !== FORMAT) throw snapshotError('the checkpoint type or version is unsupported');
    if (!sameApp(app)) throw snapshotError('the checkpoint belongs to a different application or version');
    if (owner !== project) throw snapshotError('the checkpoint belongs to a different project');
    if (!Number.isSafeInteger(revision) || revision < 0 || !isDigest(head)) {
      throw snapshotError('the checkpoint revision or head is malformed');
    }
    return { revision, head };
  }

  function checkReceipt(receipt) {
    if (!hasExactKeys(receipt, RECEIPT_KEYS) || !isDigest(receipt.key) || typeof receipt.command !== 'string' ||
        !table.has(receipt.command) || !isActor(receipt.actor) || !isDigest(receipt.inputDigest)) {
      throw snapshotError('the history holds a malformed or unknown command receipt');
    }
    try {
      validateValue(table.get(receipt.command).output, receipt.output, 'receipt output');
    } catch (error) {
      throw snapshotError(error.message);
    }
  }

  function parseHead(bytes, project) {
    const head = parseRecord(bytes, HEAD_KEYS, 'head');
    if (head.type !== HEAD_TYPE || head.version !== FORMAT || !sameApp(head.app) || head.project !== project ||
        !Number.isSafeInteger(head.revision) || head.revision < 0 || !isDigest(head.commit) || !isDigest(head.data)) {
      throw snapshotError('the head object is malformed or belongs to a different application or project');
    }
    return head;
  }

  function parseCommit(bytes, project, revision) {
    const commit = parseRecord(bytes, COMMIT_KEYS, 'commit');
    if (commit.type !== COMMIT_TYPE || commit.version !== FORMAT || !sameApp(commit.app) ||
        commit.project !== project || commit.revision !== revision ||
        (commit.data !== null && !isDigest(commit.data))) {
      throw snapshotError(`the commit for revision ${revision} is malformed or out of order`);
    }
    if (revision === 0) {
      if (commit.parent !== null || commit.receipt !== null || commit.event !== null) {
        throw snapshotError('the root commit is malformed');
      }
      return commit;
    }
    if (!isDigest(commit.parent)) throw snapshotError(`the commit for revision ${revision} has no parent`);
    checkReceipt(commit.receipt);
    const { event } = commit;
    if (!hasExactKeys(event, EVENT_KEYS) || event.revision !== revision || event.key !== commit.receipt.key ||
        !isSummary(event.summary)) {
      throw snapshotError(`the event for revision ${revision} does not match its receipt`);
    }
    return commit;
  }

  function localObject(project, digest) {
    const row = sql.object.get(project, digest);
    if (!row) return null;
    const bytes = Buffer.from(row.bytes);
    if (bytes.length > MAX_OBJECT || digestOf(bytes) !== digest) {
      throw fail('APP_STATE', 'a stored object does not match its digest');
    }
    return bytes;
  }

  function requireLocal(project, digest) {
    const bytes = localObject(project, digest);
    if (!bytes) throw objectError('a required object is not available on this host');
    return bytes;
  }

  function rootMaterial(project) {
    let root = roots.get(project);
    if (!root) {
      const text = canonical(def.initial.get(project).snapshot.data);
      const tree = buildTree(text);
      const commit = entry({ type: COMMIT_TYPE, version: FORMAT, app: { id, version }, project, revision: 0,
        parent: null, data: tree.root, receipt: null, event: null });
      root = Object.freeze({ commit, head: headEntry(project, 0, commit.digest, tree.root), tree, text });
      roots.set(project, root);
    }
    return root;
  }

  // Deterministic v1 -> v2 mapping: commits 1..n carry the v1 receipts and events.
  function legacyMaterial(project, snapshot) {
    const root = rootMaterial(project);
    const commits = [];
    let parent = root.commit.digest;
    snapshot.receipts.forEach((receipt, index) => {
      const revision = index + 1;
      const commit = boundedEntry({ type: COMMIT_TYPE, version: FORMAT, app: { id, version }, project, revision,
        parent, data: null, receipt, event: snapshot.events[index] });
      commits.push(commit);
      parent = commit.digest;
    });
    const text = canonical(snapshot.data);
    const tree = buildTree(text);
    return { revision: snapshot.revision, head: headEntry(project, snapshot.revision, parent, tree.root), commits,
      objects: tree.objects, text, data: jsonClone(snapshot.data), dataRoot: tree.root };
  }

  // Inside a write transaction. Commits are ascending, follow prior (the verified
  // current state, or null for the root), and end at material.revision.
  function writeMaterial(project, material, prior) {
    const chain = prior ? [...prior.chain] : [];
    const keys = new Map(prior?.keys);
    for (const { digest, record } of material.commits) {
      chain[record.revision] = digest;
      if (record.receipt === null) continue;
      const { key } = record.receipt;
      if (keys.has(key) || sql.operation.get(project, key)) {
        throw snapshotError('the checkpoint history reuses an operation ID held by this host');
      }
      keys.set(key, record.revision);
    }
    const put = (digest, bytes) => sql.putObject.run(project, digest, bytes);
    put(material.head.digest, material.head.bytes);
    for (const { digest, bytes } of material.commits) put(digest, bytes);
    for (const [digest, bytes] of material.objects) put(digest, bytes);
    for (const { digest, record } of material.commits) {
      const { receipt } = record;
      sql.putRevision.run(project, record.revision, digest,
        record.revision === material.revision ? material.head.digest : null,
        receipt?.key ?? null, receipt?.command ?? null, receipt ? canonical(receipt.actor) : null,
        receipt?.inputDigest ?? null, receipt ? canonical(receipt.output) : null, record.event?.summary ?? null);
    }
    sql.putHead.run(project, material.revision, material.head.digest, material.text);
    const state = { revision: material.revision, head: material.head.digest, commit: material.commits.at(-1).digest,
      dataRoot: material.dataRoot, data: material.data, chain, keys };
    dirty = true;
    cache.set(project, state);
    return state;
  }

  function readLegacyFile(project) {
    const file = path.join(def.dir, `project-${project}.json`);
    let text;
    try {
      if (fs.statSync(file).size > V1_SNAPSHOT_BYTES) throw fail('APP_STATE', 'the v1 application state is too large');
      text = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      if (error instanceof StationError) throw error;
      throw fail('APP_STATE', 'the v1 application state is unreadable', error);
    }
    try {
      return def.checkSnapshot(JSON.parse(text), project);
    } catch (error) {
      throw fail('APP_STATE', `the v1 application state is invalid: ${error.message}`);
    }
  }

  // Creates the root, importing a prior v1 project file once. The v1 file is only read.
  function ensureProject(project) {
    def.requireProject(project);
    if (ready.has(project)) return;
    if (!sql.headRef.get(project)) {
      write(() => {
        if (sql.headRef.get(project)) return;
        const root = rootMaterial(project);
        const legacy = readLegacyFile(project);
        const rooted = writeMaterial(project, { revision: 0, head: root.head, commits: [root.commit],
          objects: root.tree.objects, text: root.text, data: jsonClone(def.initial.get(project).snapshot.data),
          dataRoot: root.tree.root }, null);
        if (legacy && legacy.revision > 0) writeMaterial(project, legacyMaterial(project, legacy), rooted);
      });
    }
    ready.add(project);
  }

  function loadStored(project, row, base) {
    try {
      if (!Number.isSafeInteger(row.revision) || row.revision < 0 || !isDigest(row.head) ||
          typeof row.data !== 'string' || Buffer.byteLength(row.data, 'utf8') > MAX_DATA) {
        throw new Error('the head row is malformed');
      }
      const head = parseHead(requireLocal(project, row.head), project);
      const index = sql.revision.get(project, row.revision);
      if (head.revision !== row.revision || index?.commit_digest !== head.commit || index.head !== row.head) {
        throw new Error('the head does not match the history index');
      }
      const commit = parseCommit(requireLocal(project, head.commit), project, row.revision);
      const data = JSON.parse(row.data);
      validateValue(schema, data, 'stored data');
      if (canonical(data) !== row.data) throw new Error('the project data is not canonical JSON');
      if (buildTree(row.data).root !== head.data || (commit.data !== null && commit.data !== head.data)) {
        throw new Error('the project data does not match its head');
      }
      const { chain, keys } = verifyChain(project, row.revision, head.commit, base);
      return { revision: row.revision, head: row.head, commit: head.commit, dataRoot: head.data, data, chain, keys };
    } catch (error) {
      throw fail('APP_STATE', `stored application state is invalid: ${error.message}`);
    }
  }

  // The index row holds exactly the commit's receipt and event (rows are compared
  // semantically, so key order in stored JSON does not matter).
  function rowMatches(row, digest, commit) {
    if (!row || row.commit_digest !== digest || row.revision !== commit.revision) return false;
    const { receipt, event } = commit;
    if (receipt === null) {
      return row.op_key === null && row.command === null && row.actor === null && row.input_digest === null &&
        row.output === null && row.summary === null;
    }
    const sameText = (text, value) => {
      try {
        return typeof text === 'string' && canonical(JSON.parse(text)) === canonical(value);
      } catch {
        return false;
      }
    };
    return row.op_key === receipt.key && row.command === receipt.command && row.input_digest === receipt.inputDigest &&
      sameText(row.actor, receipt.actor) && sameText(row.output, receipt.output) && row.summary === event.summary;
  }

  // Walks the immutable commits from the head to the root, checking every index
  // row against its commit. Reuses a verified prefix from base when the chain
  // still passes through base's commit at base's revision.
  function verifyChain(project, revision, top, base) {
    const walked = [];
    let digest = top;
    let reused = false;
    for (let at = revision; at >= 0; at -= 1) {
      if (base && at === base.revision && base.chain[at] === digest) {
        reused = true;
        break;
      }
      const commit = parseCommit(requireLocal(project, digest), project, at);
      if (!rowMatches(sql.revision.get(project, at), digest, commit)) {
        throw new Error(`the history index for revision ${at} does not match its commit`);
      }
      walked.push({ at, digest, key: commit.receipt?.key });
      digest = commit.parent;
    }
    if (!reused && digest !== null) throw new Error('the history does not end at a root commit');
    const chain = reused ? base.chain.slice(0, base.revision + 1) : [];
    const keys = reused ? new Map(base.keys) : new Map();
    for (const { at, digest: entry, key } of walked.reverse()) {
      chain[at] = entry;
      if (key === undefined) continue;
      if (keys.has(key)) throw new Error('the history reuses an operation ID');
      keys.set(key, at);
    }
    if (chain[0] !== rootMaterial(project).commit.digest) {
      throw new Error('the history does not start from this host\'s initial project data');
    }
    return { chain, keys };
  }

  // The receipt and event at a revision, taken from the verified commit after
  // checking that the index row still matches it.
  function operationAt(project, state, revision) {
    const digest = state.chain[revision];
    try {
      const commit = parseCommit(requireLocal(project, digest), project, revision);
      if (commit.receipt === null || !rowMatches(sql.revision.get(project, revision), digest, commit)) {
        throw new Error('the index row does not match its commit');
      }
      const { key, command, actor, inputDigest, output } = commit.receipt;
      return { receipt: { key, command, actor, inputDigest, output }, event: { ...commit.event } };
    } catch (error) {
      throw fail('APP_STATE', `a stored receipt is invalid: ${error.message}`);
    }
  }

  // A verified receipt for an operation key, or null. An index entry for a key
  // the verified history does not hold means the index was altered.
  function operationFor(project, state, key) {
    const revision = state.keys.get(key);
    if (revision === undefined) {
      if (sql.operation.get(project, key)) throw fail('APP_STATE', 'the receipt index does not match the history');
      return null;
    }
    const operation = operationAt(project, state, revision);
    if (operation.receipt.key !== key) throw fail('APP_STATE', 'the receipt index does not match the history');
    return operation;
  }

  // The verified current head; validated once per head and then cached.
  function headState(project) {
    const ref = sql.headRef.get(project);
    if (!ref) throw fail('APP_STATE', 'the project has no stored application state');
    const cached = cache.get(project);
    if (cached && cached.head === ref.head && cached.revision === ref.revision) return cached;
    const state = loadStored(project, sql.headRow.get(project), cached);
    cache.set(project, state);
    return state;
  }

  // Refuses any checkpoint that is not a strict descendant. A lower revision is
  // always refused as older; restored and imported intermediate revisions keep
  // no head, so lineage is reported only when it can be checked. commit is the
  // incoming commit digest at that revision when it is already known.
  function refuseStale(project, local, revision, head, commit = null) {
    if (revision > local.revision) return;
    if (revision === local.revision) {
      throw fail('APP_DIVERGED', 'the checkpoint diverges from the local application state at the same revision');
    }
    const indexed = sql.revision.get(project, revision)?.head ?? null;
    const onLineage = indexed === head || (commit !== null && local.chain[revision] === commit);
    const diverged = !onLineage && (commit !== null || indexed !== null);
    const older = `the checkpoint is older than the local application state (revision ${revision}, local revision ${local.revision})`;
    throw fail('APP_DIVERGED', diverged
      ? `${older} and diverges from its history`
      : `${older}; restore revision ${local.revision} or later`);
  }

  function knownCheckpoint(project, state, checkpoint) {
    const { revision, head } = checkCheckpoint(checkpoint, project);
    const row = revision <= state.revision ? sql.revision.get(project, revision) : undefined;
    if (!row || row.head !== head) throw snapshotError('the checkpoint is not known to this host');
    const record = parseHead(requireLocal(project, head), project);
    if (record.revision !== revision || record.commit !== state.chain[revision]) {
      throw fail('APP_STATE', 'the stored head does not match the verified history');
    }
    return { revision, head, record };
  }

  // Digests of a locally held tree; missing nodes are skipped.
  function localTree(project, root) {
    const seen = new Set();
    const visit = (digest, level) => {
      if (seen.has(digest)) return;
      const bytes = localObject(project, digest);
      if (!bytes) return;
      const node = parseTree(bytes, level);
      seen.add(digest);
      for (const child of node.children) {
        if (node.level === 1) seen.add(child);
        else visit(child, node.level - 1);
      }
    };
    visit(root, null);
    return seen;
  }

  function listTree(project, root, shared, found) {
    const visit = (digest, level) => {
      if (shared.has(digest) || found.has(digest)) return;
      const node = parseTree(requireLocal(project, digest), level);
      found.add(digest);
      for (const child of node.children) {
        if (node.level > 1) {
          visit(child, node.level - 1);
        } else if (!shared.has(child) && !found.has(child)) {
          if (!sql.hasObject.get(project, child)) throw objectError('a required object is not available on this host');
          found.add(child);
        }
      }
    };
    visit(root, null);
  }

  function fetcher(project, fetchObject) {
    let held = 0;
    return async (digest) => {
      open();
      let bytes = localObject(project, digest);
      if (!bytes) {
        if (fetchObject === undefined) throw objectError('an object is missing and no fetchObject was provided');
        let value;
        try {
          value = await fetchObject(digest);
        } catch (error) {
          throw fail('APP_OBJECT', 'an object could not be fetched', error);
        }
        if (!(value instanceof Uint8Array)) throw objectError('fetchObject must return a Buffer');
        if (value.byteLength > MAX_OBJECT) throw objectError('a fetched object exceeds 48 KiB');
        bytes = Buffer.from(value);
        if (digestOf(bytes) !== digest) throw objectError('a fetched object does not match its digest');
      }
      held += bytes.length;
      if (held > MAX_TRANSFER) throw fail('APP_LIMIT', 'the checkpoint material exceeds the 64 MiB restore bound');
      return bytes;
    };
  }

  async function fetchTree(root, obtain) {
    const leaves = [];
    let size = 0;
    const visit = async (digest, level) => {
      const node = parseTree(await obtain(digest), level);
      for (const child of node.children) {
        if (node.level > 1) {
          await visit(child, node.level - 1);
          continue;
        }
        const bytes = await obtain(child);
        size += bytes.length;
        if (size > MAX_DATA) throw fail('APP_LIMIT', 'the checkpoint data exceeds 8 MiB');
        leaves.push(bytes);
      }
    };
    await visit(root, null);
    const joined = Buffer.concat(leaves);
    let data;
    try {
      data = JSON.parse(decoder.decode(joined));
    } catch {
      throw snapshotError('the checkpoint data is not UTF-8 JSON');
    }
    try {
      validateValue(schema, data, 'checkpoint data');
    } catch (error) {
      throw snapshotError(error.message);
    }
    const text = canonical(data);
    if (!Buffer.from(text, 'utf8').equals(joined)) throw snapshotError('the checkpoint data is not canonical JSON');
    const tree = buildTree(text);
    if (tree.root !== root) throw snapshotError('the checkpoint data tree is not in canonical form');
    return { text, data, objects: tree.objects };
  }

  async function execute(request) {
    open();
    const { project, command, key, spec, input, actor, inputDigest } = def.parseRequest(request);
    ensureProject(project);
    return write(() => {
      const state = headState(project);
      const prior = operationFor(project, state, key);
      if (prior) {
        const { receipt } = prior;
        if (receipt.command !== command || receipt.inputDigest !== inputDigest || !sameJson(receipt.actor, actor)) {
          throw fail('APP_CONFLICT', 'the operation ID was already used for a different command');
        }
        return { cached: true, output: receipt.output, snapshot: checkpointOf(project, state) };
      }
      const result = def.runReducer(command, spec, state.data, input, actor);
      const text = canonical(result.data);
      if (Buffer.byteLength(text, 'utf8') > MAX_DATA) {
        throw fail('APP_LIMIT', 'the command would grow the project data beyond 8 MiB');
      }
      const tree = buildTree(text);
      const revision = state.revision + 1;
      const commit = boundedEntry({ type: COMMIT_TYPE, version: FORMAT, app: { id, version }, project, revision,
        parent: state.commit, data: tree.root, receipt: { key, command, actor, inputDigest, output: result.output },
        event: { revision, key, summary: result.event } });
      const next = writeMaterial(project, { revision, head: headEntry(project, revision, commit.digest, tree.root),
        commits: [commit], objects: tree.objects, text, data: result.data, dataRoot: tree.root }, state);
      return { cached: false, output: jsonClone(result.output), snapshot: checkpointOf(project, next) };
    });
  }

  function restoreLegacy(project, snapshot) {
    def.checkSnapshot(snapshot, project);
    let detached;
    try {
      detached = jsonClone(snapshot);
    } catch {
      throw snapshotError('the snapshot is not plain JSON');
    }
    const material = legacyMaterial(project, def.checkSnapshot(detached, project));
    return write(() => {
      const local = headState(project);
      if (material.head.digest === local.head) return checkpointOf(project, local);
      // Every mapped commit is known here, so lineage is checked even for lower revisions.
      const commitAt = (revision) => (revision === 0
        ? rootMaterial(project).commit.digest
        : material.commits[revision - 1].digest);
      refuseStale(project, local, material.revision, material.head.digest, commitAt(material.revision));
      if (commitAt(local.revision) !== local.commit) {
        throw fail('APP_DIVERGED', 'the snapshot does not descend from the local application state');
      }
      return checkpointOf(project, writeMaterial(project,
        { ...material, commits: material.commits.slice(local.revision) }, local));
    });
  }

  async function restore(project, checkpoint, fetchObject) {
    open();
    ensureProject(project);
    if (fetchObject === undefined && isPlainObject(checkpoint) && checkpoint.version === 1) {
      return restoreLegacy(project, checkpoint);
    }
    if (fetchObject !== undefined && typeof fetchObject !== 'function') {
      throw snapshotError('fetchObject must be a function');
    }
    const target = checkCheckpoint(checkpoint, project);
    const local = read(() => headState(project));
    if (target.head === local.head) {
      if (target.revision !== local.revision) throw snapshotError('the checkpoint revision does not match its head');
      return checkpointOf(project, local);
    }
    refuseStale(project, local, target.revision, target.head);

    // Fetch and validate all material before touching the current head.
    const obtain = fetcher(project, fetchObject);
    const headBytes = await obtain(target.head);
    const head = parseHead(headBytes, project);
    if (head.revision !== target.revision) throw snapshotError('the head object does not match the checkpoint revision');
    const commits = [];
    const keys = new Set();
    let digest = head.commit;
    for (let revision = target.revision; revision > local.revision; revision -= 1) {
      const bytes = await obtain(digest);
      const record = parseCommit(bytes, project, revision);
      if (keys.has(record.receipt.key)) throw snapshotError('the checkpoint history reuses an operation ID');
      keys.add(record.receipt.key);
      commits.push({ digest, bytes, record });
      digest = record.parent;
    }
    if (digest !== local.commit) {
      throw fail('APP_DIVERGED', 'the checkpoint does not descend from the local application state');
    }
    commits.reverse();
    const top = commits.at(-1).record;
    if (top.data !== null && top.data !== head.data) throw snapshotError('the head data does not match its commit');
    const tree = await fetchTree(head.data, obtain);

    return write(() => {
      const now = headState(project);
      if (now.head === target.head) return checkpointOf(project, now);
      if (now.head !== local.head) throw fail('APP_BUSY', 'the project changed during restore; retry');
      return checkpointOf(project, writeMaterial(project, { revision: target.revision,
        head: { digest: target.head, bytes: headBytes, record: head }, commits, objects: tree.objects,
        text: tree.text, data: tree.data, dataRoot: head.data }, now));
    });
  }

  return Object.freeze({
    id,
    version,
    describe: def.describe,
    snapshot(project) {
      open();
      ensureProject(project);
      return read(() => {
        const state = headState(project);
        const operations = [];
        for (let revision = Math.max(1, state.revision - RECENT + 1); revision <= state.revision; revision += 1) {
          operations.push(operationAt(project, state, revision));
        }
        return { data: jsonClone(state.data), revision: state.revision,
          receipts: operations.map((operation) => operation.receipt),
          events: operations.map((operation) => operation.event) };
      });
    },
    checkpoint(project) {
      open();
      ensureProject(project);
      return read(() => checkpointOf(project, headState(project)));
    },
    receipt(project, key) {
      open();
      ensureProject(project);
      if (!isDigest(key)) throw fail('APP_COMMAND', 'the command key must be a lowercase 64-character SHA-256 operation ID');
      return read(() => operationFor(project, headState(project), key)?.receipt ?? null);
    },
    objectsSince(project, target, base = null) {
      open();
      ensureProject(project);
      return read(() => {
        const state = headState(project);
        const to = knownCheckpoint(project, state, target);
        const from = base === null ? null : knownCheckpoint(project, state, base);
        if (from && from.revision > to.revision) throw fail('APP_DIVERGED', 'the base checkpoint is newer than the target');
        const found = new Set([to.head]);
        let digest = to.record.commit;
        for (let revision = to.revision; revision > (from ? from.revision : 0); revision -= 1) {
          found.add(digest);
          digest = parseCommit(requireLocal(project, digest), project, revision).parent;
        }
        if (from && digest !== from.record.commit) {
          throw fail('APP_DIVERGED', 'the base checkpoint is not an ancestor of the target');
        }
        listTree(project, to.record.data, from ? localTree(project, from.record.data) : new Set(), found);
        return [...found];
      });
    },
    readObject(project, digest) {
      open();
      ensureProject(project);
      if (!isDigest(digest)) throw objectError('the object digest must be a lowercase SHA-256 digest');
      return requireLocal(project, digest);
    },
    execute,
    restore,
    close() {
      if (closed) return;
      closed = true;
      cache.clear();
      db.close();
    },
  });
}
