import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { ModelError } from './model.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1']);
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const API_KEY = /^[\x21-\x7e]{16,4096}$/;
const PROBE_MS = 1500;
const POLL_MS = 250;
const STARTUP_MS = 60000;
const HEALTH_LIMIT = 4096;
const MODELS_LIMIT = 65536;

function requirePath(value, label) {
  if (typeof value !== 'string' || !value || value.includes('\0') || !path.isAbsolute(value)) {
    throw new ModelError('the ' + label + ' must be an absolute path');
  }
}

function requireInteger(value, min, max, message) {
  if (!Number.isInteger(value) || value < min || value > max) throw new ModelError(message);
}

function validate({ executable, weightsFile, apiKeyFile, apiKey, host, port, name, threads, context }) {
  requirePath(executable, 'model server executable');
  requirePath(weightsFile, 'model weights file');
  requirePath(apiKeyFile, 'model API key file');
  if (typeof apiKey !== 'string' || !API_KEY.test(apiKey)) {
    throw new ModelError('the local model API key is missing or malformed');
  }
  if (typeof host !== 'string' || !LOOPBACK_HOSTS.has(host) || net.isIP(host) === 0) {
    throw new ModelError('the local model host must be 127.0.0.1 or ::1');
  }
  requireInteger(port, 1, 65535, 'the local model port must be an integer from 1 to 65535');
  if (typeof name !== 'string' || !MODEL_NAME.test(name)) {
    throw new ModelError('the local model name is missing or malformed');
  }
  requireInteger(threads, 1, 4, 'the local model must use 1 to 4 threads');
  requireInteger(context, 512, 8192, 'the local model context must be from 512 to 8192 tokens');
}

async function readLimited(response, limit) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => {});
    throw new Error('response too large');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error('response too large');
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
  return Buffer.concat(chunks).toString('utf8');
}

// The timeout signal covers both the request and the body read.
async function probe(url, { apiKey, limit, timeout }) {
  if (!(timeout > 0)) return null;
  const headers = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeout),
      headers,
    });
    const text = await readLimited(response, limit);
    return { status: response.status, text };
  } catch {
    return null;
  }
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function healthy(base, timeout) {
  const result = await probe(base + '/health', { limit: HEALTH_LIMIT, timeout });
  return result?.status === 200 && parse(result.text)?.status === 'ok';
}

async function servesModel(base, apiKey, name, timeout) {
  const result = await probe(base + '/v1/models', { apiKey, limit: MODELS_LIMIT, timeout });
  if (result?.status !== 200) return false;
  const data = parse(result.text)?.data;
  return Array.isArray(data) && data.length === 1 && data[0]?.id === name;
}

async function rejectsAnonymous(base, timeout) {
  const result = await probe(base + '/v1/models', { limit: MODELS_LIMIT, timeout });
  return result?.status === 401;
}

async function recognizeServer(base, apiKey, name, timeout) {
  return await healthy(base, timeout()) &&
    await rejectsAnonymous(base, timeout()) &&
    await servesModel(base, apiKey, name, timeout());
}

function requireBindable(host, port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () => {
      reject(new ModelError('the local model port is in use by a process that is not the approved model server'));
    });
    server.listen({ host, port, exclusive: true }, () => server.close(() => resolve()));
  });
}

// Pass the operating system and loader settings needed by the approved binary.
function childEnvironment() {
  const allowed = /^(PATH|SYSTEMROOT|WINDIR|LD_LIBRARY_PATH|DYLD_LIBRARY_PATH|TEMP|TMP|TMPDIR|LANG|LC_ALL|USERPROFILE)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key)));
}

function serverArguments({ weightsFile, apiKeyFile, host, port, name, threads, context }) {
  return [
    '--model', weightsFile,
    '--host', host,
    '--port', String(port),
    '--alias', name,
    '--threads', String(threads),
    '--threads-batch', String(threads),
    '--ctx-size', String(context),
    '--parallel', '1',
    '--threads-http', '1',
    '--device', 'none',
    '--n-gpu-layers', '0',
    '--reasoning', 'off',
    '--no-webui',
    '--api-key-file', apiKeyFile,
  ];
}

function hasExited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}

function stopStartedChild(child) {
  if (child.pid && !hasExited(child)) {
    try {
      child.kill();
    } catch {
      // The child may have exited between the check and the signal.
    }
  }
}

export async function ensureLlamaServer(options = {}) {
  validate(options);
  const { executable, apiKey, host, port, name, priorPid, verifyLaunch, recordLaunch } = options;
  const base = 'http://' + (host === '::1' ? '[::1]' : host) + ':' + port;

  if (priorPid && await recognizeServer(base, apiKey, name, () => PROBE_MS)) return { status: 'running', pid: priorPid };
  await verifyLaunch();
  await requireBindable(host, port);

  let child;
  try {
    child = spawn(executable, serverArguments(options), {
      cwd: path.dirname(executable),
      env: childEnvironment(),
      shell: false,
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
  } catch {
    throw new ModelError('the approved model server could not be launched');
  }
  let launchFailed = false;
  child.on('error', () => { launchFailed = true; });

  const deadline = Date.now() + STARTUP_MS;
  const remaining = () => Math.min(PROBE_MS, deadline - Date.now());
  const alive = () => !launchFailed && Boolean(child.pid) && !hasExited(child);
  try {
    if (child.pid) recordLaunch(child.pid);
    while (alive() && remaining() > 0) {
      if (await recognizeServer(base, apiKey, name, remaining) && alive()) {
        child.unref();
        return { status: 'started', pid: child.pid };
      }
      const pause = Math.min(POLL_MS, deadline - Date.now());
      if (pause > 0) await delay(pause);
    }
    throw new ModelError(alive()
      ? 'the local model server did not become ready within 60 seconds'
      : 'the local model server exited before it became ready');
  } catch (error) {
    stopStartedChild(child);
    throw error instanceof ModelError ? error : new ModelError('the local model server failed to start');
  }
}
