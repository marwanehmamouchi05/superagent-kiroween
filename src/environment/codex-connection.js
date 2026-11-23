import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { openOperator } from '../operator-store.js';
import { StationError, writeAtomic } from '../station.js';
import { codexProcessEnvironment } from './codex-exec.js';

const FILE = 'codex-connection.json';
const FRAME_LIMIT = 256 * 1024;
const execute = promisify(execFile);

function failure(message) { return new StationError('CODEX_CONNECTION', message); }

function nativeInstructionsDigest() {
  const root = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const hash = createHash('sha256');
  let present = false;
  for (const name of ['AGENTS.override.md', 'AGENTS.md']) {
    const file = path.join(root, name);
    const info = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!info) continue;
    if (!info.isFile() || info.size > 64 * 1024) throw failure('Use bounded regular files for native Codex instructions.');
    const bytes = fs.readFileSync(file);
    hash.update(name + '\0' + bytes.length + '\0').update(bytes);
    present = true;
  }
  return present ? hash.digest('hex') : null;
}

async function installedExecutable(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || !/^codex(?:\.exe)?$/i.test(path.basename(file))) {
    throw failure('Supply the exact installed Codex executable.');
  }
  try {
    const executable = fs.realpathSync(file);
    if (!fs.statSync(executable).isFile()) throw new Error();
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(executable)) hash.update(chunk);
    return { executable, executableDigest: hash.digest('hex') };
  } catch { throw failure('The approved Codex executable is unavailable.'); }
}

export function savedCodexConnection(op) {
  if (!op.identity.has(FILE)) return null;
  const record = op.identity.readEnvelope(FILE, 'CODEX_CONNECTION', 'Codex connection');
  if (!op.identity.verifies(record) || record.payload.version !== 1) throw failure('The saved Codex connection did not verify.');
  return record.payload;
}

export async function verifyCodexConnection(root, input) {
  const runtime = await installedExecutable(input.executable);
  const instructionsDigest = nativeInstructionsDigest();
  if (input.instructionsDigest !== undefined && input.instructionsDigest !== instructionsDigest) {
    throw failure('Review the current native Codex instructions and supply their exact digest.');
  }
  const op = openOperator(root);
  const cwd = path.join(op.storage, 'codex-probe');
  fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
  const child = spawn(runtime.executable, ['app-server', '--listen', 'stdio://'], {
    cwd, env: codexProcessEnvironment(), shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  let pending;
  let partial = '';
  let failed;
  const stop = (error) => {
    failed = error;
    if (pending) { clearTimeout(pending.timer); pending.reject(error); pending = undefined; }
  };
  child.on('error', () => stop(failure('Could not start the approved local Codex App Server.')));
  child.stdin.on('error', () => stop(failure('The local Codex process closed its request channel.')));
  child.once('close', () => stop(failure('Codex App Server disconnected.')));
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    partial += chunk;
    let newline;
    while ((newline = partial.indexOf('\n')) >= 0) {
      const line = partial.slice(0, newline);
      partial = partial.slice(newline + 1);
      if (!line.trim()) continue;
      if (Buffer.byteLength(line) > FRAME_LIMIT) return stop(failure('A Codex App Server reply exceeded its size limit.'));
      let message;
      try { message = JSON.parse(line); } catch { return stop(failure('Codex sent an invalid protocol reply.')); }
      if (!message || typeof message !== 'object' || Array.isArray(message)) return stop(failure('Codex sent an invalid protocol reply.'));
      if (message.id !== pending?.id || !pending || message.method) continue;
      const request = pending;
      pending = undefined;
      clearTimeout(request.timer);
      if (message.error || !Object.hasOwn(message, 'result')) request.reject(failure('The installed Codex App Server declined the read-only probe.'));
      else request.resolve(message.result);
    }
    if (Buffer.byteLength(partial) > FRAME_LIMIT) stop(failure('A Codex App Server frame exceeded its size limit.'));
  });
  function call(id, method, params) {
    if (failed) return Promise.reject(failed);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => stop(failure('Codex App Server did not answer in time.')), 12000);
      pending = { id, timer, resolve, reject };
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }
  try {
    await call(1, 'initialize', { clientInfo: { name: 'superagent_environment', title: 'SuperAgent Environment', version: '1.4.0' } });
    child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
    const account = await call(2, 'account/read', { refreshToken: false });
    const { data } = await call(3, 'model/list', { limit: 30 });
    const mode = account?.account?.type;
    const auth = ['chatgpt', 'apiKey'].includes(mode) ? mode : null;
    const connection = { version: 1, status: auth ? 'connected' : 'sign-in-needed', auth, ...runtime, instructionsDigest,
      instructionsApproved: instructionsDigest === null || input.instructionsDigest === instructionsDigest,
      models: Array.isArray(data) ? data.flatMap(({ model, id, isDefault }) => typeof (model ?? id) === 'string'
        ? [{ id: model ?? id, isDefault: isDefault === true }] : []).slice(0, 30) : [], checkedAt: new Date().toISOString() };
    writeAtomic(op.identity.file(FILE), JSON.stringify(op.identity.sign(connection)), 0o600);
    return connection;
  } finally {
    child.stdin.end();
    if (child.exitCode === null) child.kill();
  }
}

export async function approvedCodexReview(op, model, cwd) {
  const connection = savedCodexConnection(op);
  if (connection?.auth !== 'chatgpt' || !connection.executableDigest || !connection.models.some(({ id }) => id === model)) {
    throw failure('Verify the installed Codex CLI with ChatGPT sign-in and select an available model.');
  }
  const runtime = await installedExecutable(connection.executable);
  if (runtime.executableDigest !== connection.executableDigest) {
    throw failure('The Codex executable changed. Review it and run codex-probe again.');
  }
  const instructionsDigest = nativeInstructionsDigest();
  if (!connection.instructionsApproved || instructionsDigest !== connection.instructionsDigest) {
    throw failure('Review the native Codex instructions and verify their digest with codex-probe.');
  }
  let status;
  try {
    status = await execute(runtime.executable, ['login', 'status'], {
      cwd, env: codexProcessEnvironment(), windowsHide: true, timeout: 10000, maxBuffer: 8192,
    });
  } catch { throw failure('Sign in with ChatGPT in the approved Codex CLI and verify the connection.'); }
  if (!/logged in using chatgpt/i.test(status.stdout + status.stderr)) {
    throw failure('Sign in with ChatGPT in the approved Codex CLI and verify the connection.');
  }
  return { ...runtime, instructionsDigest };
}
