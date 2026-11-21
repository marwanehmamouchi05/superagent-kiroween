// Operator-supplied Bridge Station list: a small JSON file naming existing
// Station state directories and approved folders. Every path must be a real,
// existing directory (no symlink or junction aliases) and no two configured
// paths may be equal or nested, including a Station's own state and folder.
import fs from 'node:fs';
import path from 'node:path';
import { createModel, FIXTURE_MODEL } from './model.js';
import { StationError, realResolve } from './station.js';

const MAX_BYTES = 64 * 1024;
const MAX_ENTRIES = 64;
const MAX_PATH_CHARS = 4096;
const ROLES = ['stateDir', 'folder'];
const WIN = process.platform === 'win32';

function fail(message) {
  return new StationError('CONFIG', `Bridge Station config: ${message}`);
}

function compareKey(p) {
  return WIN ? p.toLowerCase() : p;
}

function samePath(a, b) {
  return compareKey(a) === compareKey(b);
}

function isInside(root, candidate) {
  const rel = path.relative(compareKey(root), compareKey(candidate));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function readConfigText(filename) {
  if (typeof filename !== 'string' || filename.length === 0) {
    throw fail('a config file path is required');
  }
  let fd;
  try {
    try {
      fd = fs.openSync(filename, 'r');
    } catch (e) {
      throw fail(e.code === 'ENOENT' ? `file not found: ${filename}` : `file cannot be opened: ${filename}`);
    }
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw fail(`not a regular file: ${filename}`);
    if (stat.size > MAX_BYTES) throw fail(`file is larger than ${MAX_BYTES} bytes`);
    // Read at most one byte past the limit so a file that grows after fstat is still rejected.
    const buf = Buffer.alloc(MAX_BYTES + 1);
    let length = 0;
    for (;;) {
      const n = fs.readSync(fd, buf, length, buf.length - length, null);
      if (n === 0) break;
      length += n;
      if (length > MAX_BYTES) throw fail(`file is larger than ${MAX_BYTES} bytes`);
    }
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, length));
    } catch {
      throw fail('file is not valid UTF-8');
    }
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } catch (e) {
    if (e instanceof StationError) throw e;
    throw fail(`file cannot be read: ${filename}`);
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function parseEntries(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw fail('invalid JSON');
  }
  if (!Array.isArray(data)) throw fail('top level must be a JSON array of Station entries');
  if (data.length < 1 || data.length > MAX_ENTRIES) {
    throw fail(`expected 1 to ${MAX_ENTRIES} Station entries, found ${data.length}`);
  }
  data.forEach((entry, i) => {
    const label = `entry ${i + 1}`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw fail(`${label} must be an object with stateDir and folder`);
    }
    const keys = Object.keys(entry);
    const extra = keys.filter((k) => k !== 'model' && !ROLES.includes(k));
    if (extra.length > 0) throw fail(`${label} has unexpected field(s): ${extra.join(', ')}`);
    for (const role of ROLES) {
      if (!Object.hasOwn(entry, role)) throw fail(`${label} is missing ${role}`);
      const value = entry[role];
      if (typeof value !== 'string' || value.trim().length === 0) {
        throw fail(`${label} ${role} must be a nonempty path string`);
      }
      if (value.length > MAX_PATH_CHARS || value.includes('\0')) {
        throw fail(`${label} ${role} is not a usable path`);
      }
    }
  });
  return data;
}

function stationModel(config, fallback, label) {
  if (config === undefined) return fallback;
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      Object.keys(config).some((name) => !['mode', 'envPrefix'].includes(name)) ||
      !['fixture', 'local', 'remote'].includes(config.mode)) {
    throw fail(`${label} model must set a fixture, local, or remote mode`);
  }
  if (config.mode === 'fixture') return FIXTURE_MODEL;
  const prefix = config.envPrefix ?? 'SUPERAGENT_MODEL';
  if (typeof prefix !== 'string' || !/^[A-Z][A-Z0-9_]{0,59}$/.test(prefix)) {
    throw fail(`${label} model environment prefix is invalid`);
  }
  const environment = Object.fromEntries(['ENDPOINT', 'NAME', 'DIGEST', 'API_KEY']
    .map((field) => [`SUPERAGENT_MODEL_${field}`, process.env[`${prefix}_${field}`]]));
  return createModel({ enabled: config.mode === 'remote', local: config.mode === 'local', environment });
}

function resolveDirectory(baseDir, value, label) {
  const configured = path.resolve(baseDir, value);
  let stat;
  try {
    stat = fs.statSync(configured);
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') throw fail(`${label} does not exist: ${configured}`);
    throw fail(`${label} cannot be inspected: ${configured}`);
  }
  if (!stat.isDirectory()) throw fail(`${label} is not a directory: ${configured}`);
  let real;
  try {
    real = realResolve(configured);
  } catch {
    throw fail(`${label} cannot be resolved: ${configured}`);
  }
  if (!samePath(real, configured)) {
    throw fail(`${label} goes through a symlink or junction (${configured} resolves to ${real}); configure the real path`);
  }
  return real;
}

export function readBridgeStations(filename, defaults = {}) {
  if (defaults === null || typeof defaults !== 'object' || Array.isArray(defaults)) {
    throw fail('defaults must be an options object');
  }
  const entries = parseEntries(readConfigText(filename));

  // Relative entries are anchored at the config file's real directory.
  let baseDir;
  try {
    baseDir = realResolve(path.dirname(path.resolve(filename)));
  } catch {
    throw fail(`config directory cannot be resolved: ${path.dirname(path.resolve(filename))}`);
  }

  const seen = [];
  const records = entries.map((entry, i) => {
    const resolved = {};
    for (const role of ROLES) {
      const label = `entry ${i + 1} ${role}`;
      const real = resolveDirectory(baseDir, entry[role], label);
      for (const other of seen) {
        if (samePath(real, other.real)) {
          throw fail(`${label} is the same directory as ${other.label}: ${real}`);
        }
        if (isInside(other.real, real)) {
          throw fail(`${label} (${real}) is inside ${other.label} (${other.real})`);
        }
        if (isInside(real, other.real)) {
          throw fail(`${other.label} (${other.real}) is inside ${label} (${real})`);
        }
      }
      seen.push({ real, label });
      resolved[role] = real;
    }
    return {
      ...defaults, stateDir: resolved.stateDir, folder: resolved.folder, create: false,
      model: stationModel(entry.model, defaults.model, `entry ${i + 1}`),
    };
  });
  return records;
}
