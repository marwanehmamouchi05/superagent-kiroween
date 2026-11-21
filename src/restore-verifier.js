// Local SQLite restore trial: copy one owner-mapped backup into fresh private
// staging on the archive, verify its digest, open it read-only, and check it.
import { createHash, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { requireCapability, validateCapabilityInput, validateCapabilityOutput } from './capability-registry.js';
import { StationError } from './station.js';

const RESTORE = requireCapability('backup.restore.sqlite.v1').id;
const MAX_BYTES = 128n * 1024n * 1024n;
const CHUNK_BYTES = 64 * 1024;
const TRIAL_PREFIX = 'restore-trial-';
const COPY_NAME = 'backup.sqlite';
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
// The Visa binds the project and backup ID before the owner maps them to a file,
// so the trial validates its terms and result under a fixed local scope.
const LOCAL_SCOPE = 'local-trial';
const CORRUPT_CODES = new Set([11, 26]); // SQLITE_CORRUPT, SQLITE_NOTADB
const fail = (message) => new StationError('BACKUP_FILE', message);

function checkVisa(deadline) {
  if (!(Date.now() < deadline)) throw new StationError('VISA', 'Permission has expired or is invalid.');
}

function segmentsOf(relativeFile) {
  if (typeof relativeFile !== 'string' || !relativeFile || relativeFile.includes('\0') ||
      relativeFile.includes(':') || path.posix.isAbsolute(relativeFile) || path.win32.isAbsolute(relativeFile)) {
    throw fail('Backup file path is not approved.');
  }
  const parts = relativeFile.split(/[\\/]/);
  if (parts.some((part) => !part || part === '.' || part === '..')) throw fail('Backup file path is not approved.');
  return parts;
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

async function approvedPlaces(folder, staging) {
  if (typeof folder !== 'string' || !path.isAbsolute(folder) || folder.includes('\0') ||
      typeof staging !== 'string' || !path.isAbsolute(staging) || staging.includes('\0')) {
    throw fail('Restore folders are not approved.');
  }
  try {
    const root = await realpath(folder);
    const entry = await lstat(staging);
    const trialRoot = await realpath(staging);
    if (!(await lstat(root)).isDirectory() || entry.isSymbolicLink() || !entry.isDirectory() ||
        path.relative(trialRoot, path.resolve(staging)) !== '' || !isInside(root, trialRoot)) {
      throw fail('Restore staging is not approved.');
    }
    return { root, trialRoot };
  } catch (error) {
    if (error instanceof StationError) throw error;
    throw fail('Restore folders are not accessible.');
  }
}

async function writeAll(handle, chunk) {
  let offset = 0;
  while (offset < chunk.length) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset, null);
    if (bytesWritten < 1) throw new Error('short write');
    offset += bytesWritten;
  }
}

// Streams the approved file into an exclusive private copy while hashing it.
// Any failure here means the backup could not be trialed.
async function stageCopy(root, trialRoot, parts, deadline) {
  const buffer = Buffer.alloc(CHUNK_BYTES);
  let source;
  let target;
  try {
    let current = root;
    let entry;
    for (const [index, part] of parts.entries()) {
      current = path.join(current, part);
      entry = await lstat(current, { bigint: true });
      const last = index === parts.length - 1;
      if (entry.isSymbolicLink() || (last ? !entry.isFile() : !entry.isDirectory())) throw new Error('not approved');
    }
    if (entry.size > MAX_BYTES || entry.nlink !== 1n) throw new Error('not approved');
    const resolved = await realpath(current);
    if (!isInside(root, resolved) || isInside(trialRoot, resolved)) throw new Error('not approved');

    checkVisa(deadline);
    source = await open(current, constants.O_RDONLY | NOFOLLOW);
    const before = await source.stat({ bigint: true });
    if (!before.isFile() || !sameFile(entry, before)) throw new Error('changed');

    const trial = await mkdtemp(path.join(trialRoot, TRIAL_PREFIX));
    const copyPath = path.join(trial, COPY_NAME);
    target = await open(copyPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o600);

    const hash = createHash('sha256');
    let total = 0n;
    for (;;) {
      checkVisa(deadline);
      const { bytesRead } = await source.read(buffer, 0, CHUNK_BYTES, null);
      if (bytesRead === 0) break;
      total += BigInt(bytesRead);
      if (total > before.size) throw new Error('changed');
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      await writeAll(target, chunk);
    }
    const after = await source.stat({ bigint: true });
    const entryAfter = await lstat(current, { bigint: true });
    if (total !== before.size || !sameFile(before, after) || !entryAfter.isFile() ||
        !sameFile(before, entryAfter) || await realpath(current) !== resolved) {
      throw new Error('changed');
    }
    await target.sync();
    await target.close();
    target = undefined;
    // Take the copy identity after close, since some file systems settle timestamps on close.
    const copy = await lstat(copyPath, { bigint: true });
    if (copy.isSymbolicLink() || !copy.isFile() || copy.size !== total) throw new Error('short copy');
    return { digest: hash.digest(), copyPath, copy };
  } finally {
    buffer.fill(0);
    await source?.close().catch(() => {});
    await target?.close().catch(() => {});
  }
}

function corrupt(error) {
  return CORRUPT_CODES.has(Number(error?.errcode) & 0xff);
}

function probeMatches(db, probe) {
  try {
    const tables = db.prepare('PRAGMA main.table_list(restore_probe)').all();
    if (tables.length !== 1 || tables[0].schema !== 'main' || tables[0].type !== 'table') return false;
    const rows = db.prepare('SELECT value FROM main.restore_probe WHERE id = ? LIMIT 2').all(probe.id);
    return rows.length === 1 && rows[0].value === probe.value;
  } catch {
    return false;
  }
}

// Runs the fixed checks against the verified copy. Never throws.
function trialDatabase(copyPath, probe) {
  let db;
  try {
    db = new DatabaseSync(copyPath, { readOnly: true, allowExtension: false });
  } catch {
    return { status: 'unavailable', passed: 1 };
  }
  try {
    try {
      db.exec('PRAGMA trusted_schema = OFF');
      if (db.prepare('PRAGMA trusted_schema').get()?.trusted_schema !== 0) return { status: 'unavailable', passed: 1 };
    } catch (error) {
      return { status: corrupt(error) ? 'integrity-failed' : 'unavailable', passed: 1 };
    }
    let rows;
    try {
      rows = db.prepare('PRAGMA integrity_check(1)').all();
    } catch {
      return { status: 'integrity-failed', passed: 1 };
    }
    if (rows.length !== 1 || rows[0].integrity_check !== 'ok') return { status: 'integrity-failed', passed: 1 };
    return probeMatches(db, probe) ? { status: 'restored', passed: 3 } : { status: 'probe-failed', passed: 2 };
  } finally {
    try { db.close(); } catch { /* the trial result stands */ }
  }
}

function outcome(terms, status, passed) {
  const [checksum, integrity, probe] = [0, 1, 2].map((index) => index < passed);
  return validateCapabilityOutput(RESTORE, terms, {
    status,
    checks: { checksum, integrity, probe },
    ...(status === 'restored' && terms.report === 'record'
      ? { record: { id: terms.probe.id, value: terms.probe.value } } : {}),
  });
}

export async function verifySqliteRestore({ folder, file, staging, checksum, probe, report, expiresAt } = {}) {
  const terms = validateCapabilityInput(RESTORE, {
    project: LOCAL_SCOPE, backupId: LOCAL_SCOPE, checksum, probe, report,
  });
  const deadline = Date.parse(expiresAt);
  checkVisa(deadline);
  let status = 'unavailable';
  let passed = 0;
  try {
    // A rejected or missing owner mapping is a signed unavailable result, so the mission can fall back.
    const parts = segmentsOf(file);
    const { root, trialRoot } = await approvedPlaces(folder, staging);
    const { digest, copyPath, copy } = await stageCopy(root, trialRoot, parts, deadline);
    if (!timingSafeEqual(digest, Buffer.from(terms.checksum, 'hex'))) {
      status = 'checksum-mismatch';
    } else {
      passed = 1;
      checkVisa(deadline);
      const staged = await lstat(copyPath, { bigint: true });
      if (staged.isSymbolicLink() || !sameFile(copy, staged)) throw new Error('changed');
      ({ status, passed } = trialDatabase(copyPath, terms.probe));
    }
  } catch (error) {
    if (error instanceof StationError && error.code === 'VISA') throw error;
    status = 'unavailable';
  }
  checkVisa(deadline);
  return outcome(terms, status, passed);
}
