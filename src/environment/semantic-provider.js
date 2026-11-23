import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StationError } from '../station.js';

const SCRIPT = fileURLToPath(new URL('../../scripts/workspace-semantic.py', import.meta.url));
const MAX_DOCUMENTS = 128;
const MAX_INPUT_BYTES = 1_048_576;
const MAX_OUTPUT_BYTES = 8192;
const MAX_CACHED_QUERIES = 32;
const TIMEOUT_MS = 12_000;

function fail(message, code = 'SEMANTIC_CONFIG') {
  return new StationError(code, message);
}

function approvedPath(value, label, isDirectory = false) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw fail(`Choose an absolute ${label} path.`);
  try {
    const resolved = fs.realpathSync(value);
    const status = fs.statSync(resolved);
    if (isDirectory ? status.isDirectory() : status.isFile()) return resolved;
  } catch { /* Provide a path-free diagnostic. */ }
  throw fail(`The approved ${label} does not exist or is inaccessible.`);
}

export function createLocalSemanticRanker(profile, { start = spawn } = {}) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile) ||
      Object.keys(profile).some((key) => !['python', 'model', 'tokenizer', 'dependencies'].includes(key))) {
    throw fail('Configure the local Python, MiniLM model, and tokenizer paths.');
  }
  const exe = approvedPath(profile.python, 'Python interpreter');
  const model = approvedPath(profile.model, 'MiniLM model');
  const tokenizer = approvedPath(profile.tokenizer, 'MiniLM tokenizer');
  const dependencies = profile.dependencies === undefined ? undefined : approvedPath(profile.dependencies, 'dependency directory', true);
  const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'LANG']
    .filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
  env.PYTHONIOENCODING = 'utf-8';
  if (dependencies) env.PYTHONPATH = dependencies;
  const cache = new Map();
  let busy = false;

  async function rank({ query, documents }) {
    if (typeof query !== 'string' || !Array.isArray(documents) || documents.some((value) => typeof value !== 'string')) {
      throw fail('Supply workspace query and evidence text.');
    }
    if (documents.length > MAX_DOCUMENTS) {
      throw fail('Select a smaller approved project scope or use the lexical context profile.', 'SEMANTIC_LIMIT');
    }
    const input = JSON.stringify({ query, documents });
    if (Buffer.byteLength(input) > MAX_INPUT_BYTES) throw fail('Reduce the evidence volume for this local profile.', 'SEMANTIC_LIMIT');
    if (documents.length === 0 || !query.trim()) return documents.map(() => 0);
    // The scoped caller has already filtered the documents. Cache numeric
    // scores by the full query and admitted corpus digest without storing text.
    const key = createHash('sha256').update(input).digest('hex');
    if (cache.has(key)) return [...cache.get(key)];
    if (busy) throw fail('Wait for the current local semantic lookup to finish.', 'SEMANTIC_BUSY');
    busy = true;
    try {
      const scores = await new Promise((resolve, reject) => {
        const worker = start(exe, ['-B', '-s', SCRIPT, '--model', model, '--tokenizer', tokenizer],
          { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env });
        let output = Buffer.alloc(0);
        let violation;
        const timer = setTimeout(() => {
          violation = fail('The verified local semantic encoder timed out.', 'SEMANTIC_TIMEOUT');
          worker.kill();
          reject(violation);
        }, TIMEOUT_MS);
        worker.stdout.on('data', (chunk) => {
          if (output.length + chunk.length > MAX_OUTPUT_BYTES) {
            violation = fail('The semantic encoder output exceeded its contract.', 'SEMANTIC_OUTPUT');
            worker.kill();
          } else if (!violation) output = Buffer.concat([output, chunk]);
        });
        worker.stdin.on('error', () => { /* Process close reports the failure. */ });
        worker.on('error', () => {
          clearTimeout(timer);
          reject(fail('Start the approved local Python encoder and verify its dependencies.', 'SEMANTIC_UNAVAILABLE'));
        });
        worker.on('close', (code) => {
          clearTimeout(timer);
          if (violation) return reject(violation);
          if (code !== 0) return reject(fail('Check the pinned local model, tokenizer, and encoder dependencies.', 'SEMANTIC_UNAVAILABLE'));
          try {
            const scores = JSON.parse(output.toString('utf8'));
            if (!Array.isArray(scores) || scores.length !== documents.length ||
                !scores.every((score) => Number.isFinite(score) && score >= -1 && score <= 1)) {
              throw fail('The semantic encoder returned invalid similarities.', 'SEMANTIC_OUTPUT');
            }
            return resolve(scores);
          } catch {
            return reject(fail('The semantic encoder returned invalid similarities.', 'SEMANTIC_OUTPUT'));
          }
        });
        worker.stdin.end(input, 'utf8');
      });
      if (cache.size >= MAX_CACHED_QUERIES) cache.delete(cache.keys().next().value);
      cache.set(key, scores);
      return [...scores];
    } finally {
      busy = false;
    }
  }
  return Object.freeze({ rank, device: 'cpu', profile: 'workspace-minilm-v1' });
}
