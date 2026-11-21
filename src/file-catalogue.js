import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StationError } from './station.js';

const EXTENSIONS = new Set(['.txt', '.md', '.csv', '.tsv', '.json', '.log']);
const MAX_FILES = 500;
const MAX_ENTRIES = 4096;
const MAX_DEPTH = 12;
const MAX_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true });

export function digestFile(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function searchCatalogue(find, query, documents) {
  documents.sort((a, b) => a.path < b.path ? -1 : Number(a.path > b.path));
  return find(query, documents.map(({ path, text }) => ({ path, text })));
}

export function readCatalogueFile(filename) {
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) {
      throw new StationError('CATALOGUE', 'file is outside the configured text and size limits');
    }
    const bytes = Buffer.allocUnsafe(stat.size + 1);
    let read = 0;
    while (read < bytes.length) {
      const count = fs.readSync(fd, bytes, read, bytes.length - read, null);
      if (count === 0) break;
      read += count;
    }
    if (read !== stat.size) throw new StationError('CATALOGUE', 'file changed while it was being read');
    const content = bytes.subarray(0, read);
    if (content.includes(0)) throw new StationError('CATALOGUE', 'file is not searchable text');
    return content;
  } finally {
    fs.closeSync(fd);
  }
}

export function scanCatalogue(verifyPath) {
  const pending = [{ relative: '', depth: 0 }];
  const documents = [];
  let entries = 0;
  let totalBytes = 0;
  let skipped = 0;
  let partial = false;
  while (pending.length > 0) {
    const { relative, depth } = pending.pop();
    let directory;
    try {
      directory = fs.opendirSync(verifyPath(relative || '.'));
    } catch (error) {
      if (relative && ['EACCES', 'EPERM', 'ENOENT', 'OUT_OF_SCOPE'].includes(error.code)) {
        partial = true;
        continue;
      }
      throw error;
    }
    try {
      let item;
      while ((item = directory.readSync()) !== null) {
        if (++entries > MAX_ENTRIES || documents.length >= MAX_FILES) {
          return { documents, partial: true, skipped };
        }
        if (item.name.startsWith('.') || item.isSymbolicLink()) continue;
        const name = relative ? relative + '/' + item.name : item.name;
        if (name.length > 260 || /[\\:\u0000-\u001f\u007f]/.test(name)) {
          skipped += 1;
          continue;
        }
        if (item.isDirectory()) {
          if (depth < MAX_DEPTH) pending.push({ relative: name, depth: depth + 1 });
          else partial = true;
        } else if (item.isFile() && EXTENSIONS.has(path.extname(item.name).toLowerCase())) {
          try {
            const bytes = readCatalogueFile(verifyPath(name));
            if (totalBytes + bytes.length > MAX_TOTAL_BYTES) return { documents, partial: true, skipped };
            documents.push({ path: name, text: decoder.decode(bytes), digest: digestFile(bytes) });
            totalBytes += bytes.length;
          } catch (error) {
            if (!['EACCES', 'EPERM', 'ENOENT', 'ELOOP', 'CATALOGUE', 'OUT_OF_SCOPE', 'ERR_ENCODING_INVALID_ENCODED_DATA']
              .includes(error.code)) throw error;
            skipped += 1;
          }
        }
      }
    } finally {
      directory.closeSync();
    }
  }
  return { documents, partial, skipped };
}
