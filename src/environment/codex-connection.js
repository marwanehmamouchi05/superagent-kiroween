import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { openOperator } from '../operator-store.js';
import { StationError, writeAtomic } from '../station.js';

const FILE = 'codex-connection.json';
const FRAME_LIMIT = 256 * 1024;

function failure(message) { return new StationError('CODEX_CONNECTION', message); }

export function savedCodexConnection(op) {
  if (!op.identity.has(FILE)) return null;
  const record = op.identity.readEnvelope(FILE, 'CODEX_CONNECTION', 'Codex connection');
  if (!op.identity.verifies(record) || record.payload.version !== 1) throw failure('The saved Codex connection did not verify.');
  return record.payload;
}

export async function verifyCodexConnection(root, input) {
  if (typeof input.executable !== 'string' || !path.isAbsolute(input.executable) ||
      !/^codex(?:\.exe)?$/i.test(path.basename(input.executable))) throw failure('Supply the exact installed Codex executable.');
  const op = openOperator(root);
  const cwd = path.join(op.storage, 'codex-probe');
  fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
  const child = spawn(input.executable, ['app-server', '--listen', 'stdio://'], {
    cwd, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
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
    const connection = { version: 1, status: auth ? 'connected' : 'sign-in-needed', auth,
      models: Array.isArray(data) ? data.flatMap(({ model, id, isDefault }) => typeof (model ?? id) === 'string'
        ? [{ id: model ?? id, isDefault: isDefault === true }] : []).slice(0, 30) : [], checkedAt: new Date().toISOString() };
    writeAtomic(op.identity.file(FILE), JSON.stringify(op.identity.sign(connection)), 0o600);
    return connection;
  } finally {
    child.stdin.end();
    if (child.exitCode === null) child.kill();
  }
}
