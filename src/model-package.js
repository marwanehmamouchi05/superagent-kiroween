// Portable GGUF model installation: host inspection and a verified, atomic import.
// Model artifacts must live outside the repository.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StationError } from './station.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GGUF_MAGIC = Buffer.from('GGUF', 'ascii');
const DIGEST_RE = /^[0-9a-f]{64}$/;
const CHUNK_BYTES = 1024 * 1024;
const MIB = 1024 * 1024;

function fail(message) {
  return new StationError('MODEL_PACKAGE', message);
}

function isInside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function outsideRepo(realPath, label) {
  if (isInside(fs.realpathSync(REPO_ROOT), realPath)) {
    throw fail(`${label} must be outside the repository`);
  }
}

function requirePositiveInteger(value, label, minimum = 1) {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw fail(`${label} must be an integer of at least ${minimum}`);
  }
}

// Existing local directory, resolved through links, outside the repository.
function approvedDirectory(directory) {
  if (typeof directory !== 'string' || directory === '' || directory.includes('\0')) {
    throw fail('directory must be a non-empty path');
  }
  const resolved = path.resolve(directory);
  if (/^[\\/]{2}/.test(resolved)) throw fail('network paths are not allowed');
  let real;
  try {
    real = fs.realpathSync(resolved);
    if (!fs.statSync(real).isDirectory()) throw new Error('not a directory');
  } catch {
    throw fail('directory must be an existing local directory');
  }
  outsideRepo(real, 'directory');
  return real;
}

export function inspectModelHost({ directory, bytes, memoryMiB } = {}) {
  const dir = approvedDirectory(directory);
  requirePositiveInteger(bytes, 'bytes');
  requirePositiveInteger(memoryMiB, 'memoryMiB');

  let freeDiskBytes;
  try {
    const stats = fs.statfsSync(dir);
    freeDiskBytes = Math.floor(Number(stats.bavail) * Number(stats.bsize));
  } catch {
    throw fail('could not read free disk space');
  }
  const freeMemoryMiB = Math.floor(os.freemem() / MIB);
  return {
    compatible: freeDiskBytes >= bytes && freeMemoryMiB >= memoryMiB,
    freeDiskBytes,
    freeMemoryMiB,
  };
}

// Hash an existing target and compare it with the expected size and digest.
// Returns true when identical, throws on any conflict.
async function requireIdenticalTarget(target, bytes, digest) {
  let handle;
  try {
    const link = await fsp.lstat(target);
    if (link.isSymbolicLink() || !link.isFile() || link.size !== bytes) {
      throw fail('target exists with different content');
    }
    handle = await fsp.open(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > bytes) throw fail('target exists with different content');
      hash.update(buffer.subarray(0, bytesRead));
    }
    if (total !== bytes || hash.digest('hex') !== digest) {
      throw fail('target exists with different content');
    }
    return true;
  } catch (e) {
    if (e instanceof StationError) throw e;
    throw fail('target exists and could not be verified');
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function targetExists(target) {
  try {
    await fsp.lstat(target);
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw fail('target could not be inspected');
  }
}

async function writeAll(handle, buffer, length) {
  let offset = 0;
  while (offset < length) {
    const { bytesWritten } = await handle.write(buffer, offset, length - offset, null);
    if (bytesWritten === 0) throw fail('model file write made no progress');
    offset += bytesWritten;
  }
}

export async function installModel({ source, directory, bytes, digest } = {}) {
  const dir = approvedDirectory(directory);
  requirePositiveInteger(bytes, 'bytes', GGUF_MAGIC.length);
  if (typeof digest !== 'string' || !DIGEST_RE.test(digest)) {
    throw fail('digest must be 64 lowercase hex characters');
  }
  if (typeof source !== 'string' || source === '' || source.includes('\0')) {
    throw fail('source must be a non-empty path');
  }

  const target = path.join(dir, `${digest}.gguf`);
  const result = { file: target, digest, bytes };
  let tmp;
  let sourceHandle;
  let tmpHandle;
  let ownsTmp = false;

  try {
    const sourceStat = await fsp.lstat(source).catch(() => {
      throw fail('source file not found');
    });
    if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) {
      throw fail('source must be a regular file and not a link');
    }
    outsideRepo(await fsp.realpath(source), 'source');
    if (sourceStat.size !== bytes) throw fail('source size does not match the approved size');

    // An identical earlier install is a no-op. A different file is a conflict.
    if (await targetExists(target)) {
      await requireIdenticalTarget(target, bytes, digest);
      return result;
    }

    sourceHandle = await fsp.open(source, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const opened = await sourceHandle.stat();
    if (!opened.isFile() || opened.size !== bytes) {
      throw fail('source size does not match the approved size');
    }

    tmp = path.join(dir, `.${digest}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    tmpHandle = await fsp.open(tmp, 'wx', 0o600);
    ownsTmp = true;

    const hash = crypto.createHash('sha256');
    const head = Buffer.alloc(GGUF_MAGIC.length);
    const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
    let total = 0;
    let magicChecked = false;
    for (;;) {
      const { bytesRead } = await sourceHandle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      if (total + bytesRead > bytes) throw fail('source is larger than the approved size');
      if (total < head.length) {
        buffer.copy(head, total, 0, Math.min(bytesRead, head.length - total));
      }
      total += bytesRead;
      if (!magicChecked && total >= head.length) {
        if (!head.equals(GGUF_MAGIC)) throw fail('source is not a GGUF file');
        magicChecked = true;
      }
      hash.update(buffer.subarray(0, bytesRead));
      await writeAll(tmpHandle, buffer, bytesRead);
    }
    if (total !== bytes) throw fail('source is smaller than the approved size');
    if (hash.digest('hex') !== digest) throw fail('source digest does not match the approved digest');

    await tmpHandle.sync();
    await tmpHandle.close();
    tmpHandle = undefined;

    // A hard link fails if the target exists, so a conflicting file is never replaced.
    try {
      await fsp.link(tmp, target);
    } catch (e) {
      if (e.code !== 'EEXIST') {
        throw fail('could not commit the model file without overwriting');
      }
      await requireIdenticalTarget(target, bytes, digest);
    }
    return result;
  } catch (e) {
    if (e instanceof StationError) throw e;
    throw fail(`model install failed${e?.code ? ` (${e.code})` : ''}`);
  } finally {
    await sourceHandle?.close().catch(() => {});
    await tmpHandle?.close().catch(() => {});
    if (ownsTmp) await fsp.rm(tmp, { force: true }).catch(() => {});
  }
}
