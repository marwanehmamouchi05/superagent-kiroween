import { createHash, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { StationError } from './station.js';

const MAX_BYTES = 512n * 1024n * 1024n;
const CHUNK_BYTES = 64 * 1024;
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

export async function verifyArchiveFile(folder, relativeFile, expected, expiresAt) {
  const deadline = Date.parse(expiresAt);
  checkVisa(deadline);
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) throw fail('Expected digest is invalid.');
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw fail('Backup folder is not approved.');
  const parts = segmentsOf(relativeFile);
  const buffer = Buffer.alloc(CHUNK_BYTES);
  let handle;
  try {
    const root = await realpath(folder);
    if (!(await lstat(root)).isDirectory()) throw fail('Backup folder is not approved.');
    let target = root;
    let entry;
    for (const [index, part] of parts.entries()) {
      target = path.join(target, part);
      entry = await lstat(target, { bigint: true });
      const last = index === parts.length - 1;
      if (entry.isSymbolicLink() || (last ? !entry.isFile() : !entry.isDirectory())) {
        throw fail('Backup file is not approved.');
      }
    }
    if (entry.size > MAX_BYTES) throw fail('Backup file is too large.');
    const resolved = await realpath(target);
    const relative = path.relative(root, resolved);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw fail('Backup file is not approved.');
    }
    handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || !sameFile(entry, before)) throw fail('Backup file changed.');

    const hash = createHash('sha256');
    let total = 0n;
    for (;;) {
      checkVisa(deadline);
      const { bytesRead } = await handle.read(buffer, 0, CHUNK_BYTES, null);
      if (bytesRead === 0) break;
      total += BigInt(bytesRead);
      if (total > before.size) throw fail('Backup file changed.');
      hash.update(buffer.subarray(0, bytesRead));
    }
    const observed = hash.digest();
    const after = await handle.stat({ bigint: true });
    const entryAfter = await lstat(target, { bigint: true });
    if (total !== before.size || !sameFile(before, after) || !entryAfter.isFile() ||
        !sameFile(before, entryAfter) || await realpath(target) !== resolved) {
      throw fail('Backup file changed.');
    }
    checkVisa(deadline);
    return { observed: observed.toString('hex'), matches: timingSafeEqual(observed, Buffer.from(expected, 'hex')) };
  } catch (error) {
    if (error instanceof StationError) throw error;
    throw fail('Backup file is not accessible.');
  } finally {
    buffer.fill(0);
    await handle?.close().catch(() => {});
  }
}
