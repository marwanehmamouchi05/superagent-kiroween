// Bounded Kiro CLI V3 ACP transport: newline-delimited JSON-RPC 2.0 over a child's stdio.
// Session lifecycle, authentication, model selection and product policy belong to the caller.
// This module never logs, and its error messages never include remote frame content.
import { spawn } from 'node:child_process';

export const KIRO_ACP_ARGS = Object.freeze(['acp', '--agent-engine=v3']);

const DEFAULTS = Object.freeze({
  timeoutMs: 120_000,
  maxPending: 64,
  maxFrameBytes: 8 * 1024 * 1024,
  closeTimeoutMs: 2_000
});
const MAX_TIMER_MS = 2_147_483_647;
const METHOD_NOT_FOUND = Object.freeze({ code: -32601, message: 'Method not found' });
const INVALID_PARAMS = Object.freeze({ code: -32602, message: 'Invalid params' });

export class KiroAcpError extends Error {
  constructor(code, message, { cause, ...details } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'KiroAcpError';
    this.code = code;
    Object.assign(this, details);
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isStructured = (value) => value !== null && typeof value === 'object';
const isRequestId = (value) => typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
const idKey = (id) => typeof id + ':' + id;
const validMs = (value) => Number.isInteger(value) && value > 0 && value <= MAX_TIMER_MS;
const validText = (value) => typeof value === 'string' && value !== '' && !value.includes('\0');
const cancelled = () => ({ outcome: { outcome: 'cancelled' } });
const invalidOptions = (message) => new KiroAcpError('INVALID_OPTIONS', message);

function readOptions(options) {
  if (!isObject(options)) throw invalidOptions('Pass Kiro ACP client options.');
  const {
    executable, cwd, spawnProcess = spawn, onUpdate, onPermission,
    timeoutMs = DEFAULTS.timeoutMs, maxPending = DEFAULTS.maxPending,
    maxFrameBytes = DEFAULTS.maxFrameBytes, closeTimeoutMs = DEFAULTS.closeTimeoutMs
  } = options;
  if (!validText(executable)) throw invalidOptions('Pass the Kiro CLI executable path.');
  if (!validText(cwd)) throw invalidOptions('Pass the working directory for the Kiro CLI.');
  if (typeof spawnProcess !== 'function') throw invalidOptions('spawnProcess must be a function.');
  if (onUpdate !== undefined && typeof onUpdate !== 'function') throw invalidOptions('onUpdate must be a function.');
  if (onPermission !== undefined && typeof onPermission !== 'function') {
    throw invalidOptions('onPermission must be a function.');
  }
  if (!validMs(timeoutMs)) throw invalidOptions('timeoutMs must be a positive integer number of milliseconds.');
  if (!validMs(closeTimeoutMs)) throw invalidOptions('closeTimeoutMs must be a positive integer number of milliseconds.');
  if (!Number.isSafeInteger(maxPending) || maxPending < 1) throw invalidOptions('maxPending must be a positive integer.');
  if (!Number.isSafeInteger(maxFrameBytes) || maxFrameBytes < 1) {
    throw invalidOptions('maxFrameBytes must be a positive integer.');
  }
  return { executable, cwd, spawnProcess, onUpdate, onPermission, timeoutMs, maxPending, maxFrameBytes, closeTimeoutMs };
}

function validPermissionParams(params) {
  return isObject(params) && Array.isArray(params.options) &&
    params.options.every((option) => isObject(option) && typeof option.optionId === 'string');
}

// Accept only the documented outcomes, and only options the agent offered. Anything else is a cancellation.
function permissionResult(decision, offered) {
  if (!isObject(decision) || !isObject(decision.outcome)) return cancelled();
  const { outcome, _meta: meta } = decision;
  if (outcome.outcome !== 'selected' || typeof outcome.optionId !== 'string' || !offered.has(outcome.optionId)) {
    return cancelled();
  }
  const result = { outcome: { outcome: 'selected', optionId: outcome.optionId } };
  if (meta !== undefined) {
    if (!isObject(meta)) return cancelled();
    result._meta = meta;
  }
  return result;
}

function validRpcError(error) {
  return isObject(error) && Number.isInteger(error.code) && typeof error.message === 'string';
}

export function createKiroAcpClient(options) {
  const config = readOptions(options);
  const { maxPending, maxFrameBytes, closeTimeoutMs } = config;

  let child;
  try {
    child = config.spawnProcess(config.executable, [...KIRO_ACP_ARGS], {
      cwd: config.cwd,
      shell: false,
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true
    });
  } catch (cause) {
    throw new KiroAcpError('SPAWN_FAILED', 'The Kiro ACP process could not be started.', { cause });
  }
  if (!child || typeof child.on !== 'function' || typeof child.kill !== 'function' ||
      typeof child.stdin?.write !== 'function' || typeof child.stdout?.on !== 'function') {
    try { child?.kill?.(); } catch { /* best effort */ }
    throw new KiroAcpError('SPAWN_FAILED', 'The Kiro ACP process did not expose standard input and output.');
  }

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const pending = new Map();
  const expired = new Set();
  const incoming = new Map();
  const exitWaiters = new Set();
  let nextId = 1;
  let state = 'open';
  let failure;
  let parts = [];
  let size = 0;
  let exited = false;
  let exitStatus = { exitCode: null, signal: null };
  let stdoutEnded = false;
  let exitTimer;
  let terminating;

  function fail(error) {
    if (state !== 'open') return false;
    state = 'closed';
    failure = error;
    clearTimeout(exitTimer);
    child.stdout.off('data', onData);
    parts = [];
    size = 0;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
    expired.clear();
    for (const controller of incoming.values()) controller.abort();
    incoming.clear();
    return true;
  }

  function markExited() {
    exited = true;
    for (const done of exitWaiters) done();
    exitWaiters.clear();
  }

  function waitExit() {
    if (exited) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); resolve(true); };
      const timer = setTimeout(() => { exitWaiters.delete(done); resolve(false); }, closeTimeoutMs);
      exitWaiters.add(done);
    });
  }

  function safeKill(signal) {
    if (exited) return;
    try { child.kill(signal); } catch { /* the exit wait bounds this */ }
  }

  // End input, then escalate. Always resolves within three close timeouts.
  function terminate() {
    terminating ??= (async () => {
      try { child.stdin.end(); } catch { /* already closed */ }
      if (await waitExit()) return;
      safeKill('SIGTERM');
      if (await waitExit()) return;
      safeKill('SIGKILL');
      await waitExit();
    })();
    return terminating;
  }

  function processLost(cause) {
    return new KiroAcpError('PROCESS_EXITED', 'The Kiro ACP process stopped.', { ...exitStatus, cause });
  }

  function protocolFailure(message) {
    fail(new KiroAcpError('PROTOCOL', message));
    terminate();
  }

  function closedError() {
    return new KiroAcpError('CLOSED', 'The Kiro ACP client is closed.', { cause: failure });
  }

  function encode(message) {
    let text;
    try { text = JSON.stringify(message); }
    catch (cause) { throw new KiroAcpError('INVALID_ARGUMENT', 'The message could not be encoded as JSON.', { cause }); }
    if (Buffer.byteLength(text) > maxFrameBytes) {
      throw new KiroAcpError('FRAME_TOO_LARGE', 'The message exceeds the frame byte limit.', { maxFrameBytes });
    }
    return text + '\n';
  }

  function outgoing(method, params) {
    if (!validText(method)) throw new KiroAcpError('INVALID_ARGUMENT', 'Pass a JSON-RPC method name.');
    if (params !== undefined && !isStructured(params)) {
      throw new KiroAcpError('INVALID_ARGUMENT', 'JSON-RPC params must be an object or an array.');
    }
  }

  function write(frame) {
    try { child.stdin.write(frame); }
    catch (cause) {
      if (fail(processLost(cause))) terminate();
      throw failure;
    }
  }

  function reply(id, body, fallback = { error: { code: -32603, message: 'Internal error' } }) {
    if (state !== 'open') return;
    let frame;
    try { frame = encode({ jsonrpc: '2.0', id, ...body }); }
    catch {
      try { frame = encode({ jsonrpc: '2.0', id, ...fallback }); }
      catch { return protocolFailure('The reply does not fit the Kiro ACP frame limit.'); }
    }
    try { write(frame); } catch { /* the transport has already failed */ }
  }

  function deliverUpdate(params) {
    if (!config.onUpdate) return;
    try {
      const result = config.onUpdate(params);
      if (typeof result?.then === 'function') result.then(undefined, () => {});
    } catch { /* caller errors must not break the transport */ }
  }

  async function answerPermission(id, key, params) {
    const controller = new AbortController();
    const offered = new Set(params.options.map(({ optionId }) => optionId));
    incoming.set(key, controller);
    let decision;
    if (config.onPermission) {
      try { decision = await config.onPermission(params, { signal: controller.signal }); }
      catch { decision = undefined; }
    }
    if (incoming.get(key) !== controller) return;
    incoming.delete(key);
    reply(id, { result: permissionResult(decision, offered) }, { result: cancelled() });
  }

  function handleAgentMessage(message) {
    const { method, params } = message;
    if (typeof method !== 'string') return protocolFailure('The agent sent a malformed message.');
    if (!Object.hasOwn(message, 'id')) {
      if (method === 'session/update' && isObject(params)) deliverUpdate(params);
      return;
    }
    const { id } = message;
    if (!isRequestId(id)) return protocolFailure('The agent sent a request with an invalid ID.');
    const key = idKey(id);
    if (incoming.has(key)) return protocolFailure('The agent reused a pending request ID.');
    if (method !== 'session/request_permission') return reply(id, { error: { ...METHOD_NOT_FOUND } });
    if (!validPermissionParams(params)) return reply(id, { error: { ...INVALID_PARAMS } });
    if (incoming.size >= maxPending) return reply(id, { result: cancelled() });
    answerPermission(id, key, params);
  }

  function handleResponse(message) {
    const { id } = message;
    const hasResult = Object.hasOwn(message, 'result');
    const hasError = Object.hasOwn(message, 'error');
    if (typeof id !== 'number' || hasResult === hasError || (hasError && !validRpcError(message.error))) {
      return protocolFailure('The agent sent an invalid reply.');
    }
    const entry = pending.get(id);
    if (!entry) {
      if (expired.delete(id)) return;
      return protocolFailure('The agent replied to an unknown request.');
    }
    pending.delete(id);
    clearTimeout(entry.timer);
    if (hasResult) return entry.resolve(message.result);
    const { code, message: text, data } = message.error;
    const rpcError = data === undefined ? { code, message: text } : { code, message: text, data };
    entry.reject(new KiroAcpError('REMOTE_ERROR', `The agent returned JSON-RPC error ${code}.`, { rpcError }));
  }

  function handleLine(bytes) {
    let text;
    try { text = decoder.decode(bytes); }
    catch { return protocolFailure('The agent sent a frame that is not valid UTF-8.'); }
    if (text.trim() === '') return;
    let message;
    try { message = JSON.parse(text); }
    catch { return protocolFailure('The agent sent a frame that is not valid JSON.'); }
    if (!isObject(message) || message.jsonrpc !== '2.0') {
      return protocolFailure('The agent sent a frame that is not a JSON-RPC 2.0 object.');
    }
    if (Object.hasOwn(message, 'method')) return handleAgentMessage(message);
    return handleResponse(message);
  }

  function onData(chunk) {
    const data = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    let start = 0;
    while (state === 'open') {
      const newline = data.indexOf(0x0a, start);
      if (newline === -1) break;
      const piece = data.subarray(start, newline);
      if (size + piece.length > maxFrameBytes) return protocolFailure('The agent sent a frame over the byte limit.');
      const line = size === 0 ? piece : Buffer.concat([...parts, piece], size + piece.length);
      parts = [];
      size = 0;
      start = newline + 1;
      handleLine(line);
    }
    if (state !== 'open' || start >= data.length) return;
    const rest = data.subarray(start);
    if (size + rest.length > maxFrameBytes) return protocolFailure('The agent sent a frame over the byte limit.');
    parts.push(rest);
    size += rest.length;
  }

  function onStdoutEnd() {
    stdoutEnded = true;
    clearTimeout(exitTimer);
    if (fail(processLost())) terminate();
  }

  child.stdout.on('data', onData);
  child.stdout.once('end', onStdoutEnd);
  child.stdout.once('close', onStdoutEnd);
  child.stdout.on('error', (cause) => { if (fail(processLost(cause))) terminate(); });
  child.stdin.on('error', (cause) => { if (fail(processLost(cause))) terminate(); });
  child.once('exit', (exitCode, signal) => {
    exitStatus = { exitCode: exitCode ?? null, signal: signal ?? null };
    markExited();
    if (state !== 'open') return;
    // Let buffered replies drain; a descendant holding stdout open must not keep the client alive.
    const lost = () => { if (fail(processLost())) terminate(); };
    if (stdoutEnded) lost();
    else exitTimer = setTimeout(lost, closeTimeoutMs);
  });
  child.on('error', (cause) => {
    if (child.pid === undefined) {
      markExited();
      fail(new KiroAcpError('SPAWN_FAILED', 'The Kiro ACP process could not be started.', { cause }));
      return;
    }
    if (fail(processLost(cause))) terminate();
  });

  function request(method, params) {
    if (state !== 'open') return Promise.reject(closedError());
    let frame;
    const id = nextId;
    try {
      outgoing(method, params);
      if (pending.size >= maxPending) {
        throw new KiroAcpError('BUSY', 'Too many Kiro ACP requests are pending.', { maxPending });
      }
      frame = encode(params === undefined ? { jsonrpc: '2.0', id, method } : { jsonrpc: '2.0', id, method, params });
    } catch (error) {
      return Promise.reject(error);
    }
    nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        expired.add(id);
        if (expired.size > maxPending) expired.delete(expired.values().next().value);
        reject(new KiroAcpError('TIMEOUT', `The Kiro ACP request timed out after ${config.timeoutMs} ms.`, { method }));
      }, config.timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try { write(frame); } catch { /* fail() rejected this request */ }
    });
  }

  function notify(method, params) {
    if (state !== 'open') return Promise.reject(closedError());
    try {
      outgoing(method, params);
      write(encode(params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params }));
    } catch (error) {
      return Promise.reject(error);
    }
    return Promise.resolve();
  }

  function close() {
    fail(new KiroAcpError('CLOSED', 'The Kiro ACP client was closed.'));
    return terminate();
  }

  return Object.freeze({ request, notify, close });
}
