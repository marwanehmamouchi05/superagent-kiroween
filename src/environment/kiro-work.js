import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { recordDigest } from '../custody.js';
import { openOperator } from '../operator-store.js';
import { isDigest, isSlug } from '../platform/contracts.js';
import { StationError, writeAtomic } from '../station.js';
import { acquireStationLock, withStationLock } from '../station-lock.js';
import { createKiroAcpClient } from './kiro-acp.js';
import { stationKiroBudget } from './kiro-budget.js';
import { openKiroSession } from './kiro-session.js';
import { approvedGuidance } from './guidance.js';

const execute = promisify(execFile);
const CONNECTION = 'kiro-connection.json';
const PROGRESS_KINDS = new Set(['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update',
  'plan', 'session_info_update', 'config_option_update']);

function fail(message, code = 'KIRO_WORK') { throw new StationError(code, message); }

export function savedKiroConnection(op) {
  if (!op.identity.has(CONNECTION)) return null;
  const record = op.identity.readEnvelope(CONNECTION, 'KIRO_ACCOUNT', 'Kiro connection');
  if (!op.identity.verifies(record) || record.payload.type !== 'kiro-connection' || record.payload.format !== 1 ||
      record.payload.auth !== 'google' || !isDigest(record.payload.executableDigest) || !Array.isArray(record.payload.models)) {
    fail('Verify the installed Kiro CLI again.', 'KIRO_ACCOUNT');
  }
  return record.payload;
}

export async function kiroExecutableDigest(executable) {
  try {
    const hash = createHash('sha256');
    for await (const bytes of fs.createReadStream(executable)) hash.update(bytes);
    return hash.digest('hex');
  } catch { fail('The approved Kiro executable is unavailable.', 'KIRO_ACCOUNT'); }
}

function oauthEnvironment() {
  const env = { ...process.env };
  delete env.KIRO_API_KEY;
  return env;
}

async function checkProfile(op, input) {
  if (typeof input.executable !== 'string' || !path.isAbsolute(input.executable) ||
      !/^kiro-cli(?:\.exe)?$/i.test(path.basename(input.executable)) || typeof input.model !== 'string' ||
      !/^[a-z0-9][a-z0-9.-]{0,79}$/.test(input.model)) fail('Supply the absolute Kiro CLI path and exact model ID.');
  const home = path.join(op.storage, 'kiro');
  const cwd = path.join(home, 'review');
  fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
  if (fs.readdirSync(cwd).length) fail('Use the Station’s empty Kiro review directory.');
  let auth;
  try {
    auth = await execute(input.executable, ['whoami'], {
      cwd, windowsHide: true, env: oauthEnvironment(), timeout: 10000, maxBuffer: 16000,
    });
  } catch { fail('Start the approved Kiro CLI and check its account sign-in.', 'KIRO_ACCOUNT'); }
  if (!/logged in with google/i.test(auth.stdout)) fail('Sign in to the approved Kiro Google account.', 'KIRO_ACCOUNT');
  return { executable: input.executable, cwd, model: input.model, home };
}

function startClient(profile, onUpdate, timeoutMs = 30_000) {
  return createKiroAcpClient({ ...profile, onUpdate, timeoutMs, maxPending: 16,
    spawnProcess: (command, args, options) => spawn(command, args, { ...options, env: oauthEnvironment() }) });
}

export async function verifyKiroConnection(root, input) {
  const op = openOperator(root);
  const profile = await checkProfile(op, input);
  const client = startClient(profile);
  try {
    const session = await openKiroSession(client, profile);
    const connection = { type: 'kiro-connection', format: 1, auth: 'google', executable: profile.executable,
      executableDigest: await kiroExecutableDigest(profile.executable), checkedAt: Date.now(), defaultModel: session.model,
      models: [...new Set(session.availableModels)].slice(0, 64) };
    writeAtomic(op.identity.file(CONNECTION), JSON.stringify(op.identity.sign(connection)), 0o600);
    return { connected: true, auth: 'google', protocolVersion: 1, model: session.model, models: session.availableModels,
      budget: await stationKiroBudget(root), executableDigest: connection.executableDigest };
  } finally { await client.close(); }
}

function workFile(op, id) {
  if (!isSlug(id) || id in Object.prototype) fail('Use an approved stable Kiro work order ID.');
  return path.join(op.storage, 'kiro', id + '.json');
}

function readWork(op, id) {
  const file = workFile(op, id);
  if (!fs.existsSync(file)) fail('Choose an existing Kiro work order.');
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!op.identity.verifies(record) || record.payload.id !== id || record.payload.format !== 1) {
    fail('Restore the verified Kiro work record.');
  }
  return record;
}

export function savedKiroReview(op, id) {
  return fs.existsSync(workFile(op, id)) ? readWork(op, id) : null;
}

export async function kiroReviewStatus(root, id) {
  const op = openOperator(root);
  const record = readWork(op, id);
  if (!['starting', 'running'].includes(record.payload.phase)) return record;
  let release;
  try { release = await acquireStationLock(workFile(op, id)); }
  catch (error) { if (error.code === 'BUSY') return record; throw error; }
  try {
    const current = readWork(op, id);
    if (!['starting', 'running'].includes(current.payload.phase)) return current;
    const stopped = op.identity.sign({ ...current.payload, phase: 'interrupted', error: 'KIRO_REVIEW_INTERRUPTED' });
    writeAtomic(workFile(op, id), JSON.stringify(stopped), 0o600);
    return stopped;
  } finally { await release(); }
}

export function requestKiroReviewCancellation(root, id) {
  const op = openOperator(root);
  const record = readWork(op, id);
  if (record.payload.phase !== 'running') return { id, phase: record.payload.phase };
  writeAtomic(workFile(op, id) + '.cancel', JSON.stringify(op.identity.sign({ id, requestedAt: Date.now() })), 0o600);
  return { id, phase: 'cancellation-requested' };
}

export async function runKiroReview(root, input) {
  const op = openOperator(root);
  const file = workFile(op, input.id);
  const brief = input.brief;
  const timeoutMs = input.timeoutMs ?? 120_000;
  if (typeof brief !== 'string' || !brief.trim() || Buffer.byteLength(brief) > 60 * 1024 ||
      !Number.isSafeInteger(input.limit) || input.limit <= 0 || !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 900_000) {
    fail('Provide the reviewed brief, credit reservation, and an optional time limit of up to fifteen minutes.');
  }
  const briefDigest = recordDigest(input.guidance ? [input.model, brief, input.guidance] : [input.model, brief]);
  return withStationLock(file, async () => {
    if (fs.existsSync(file)) {
      const existing = readWork(op, input.id);
      if (existing.payload.briefDigest !== briefDigest) fail('This ID already names a different approved review.');
      return existing;
    }
    const profile = await checkProfile(op, input);
    const guide = input.guidance === undefined ? null : approvedGuidance(op, input.guidance);
    const prompt = 'Review the supplied material. Work in text only. Return specific changes and their verification.\n\n' +
      (guide ? 'Owner-approved review preferences follow. Apply them within the assignment and its existing permissions.\n' + guide.text + '\n\n' : '') + brief;
    if (Buffer.byteLength(prompt) > 64 * 1024) fail('Reduce the reviewed brief to fit with the approved guidance.');
    const budget = await stationKiroBudget(root);
    if (!budget || budget.bucket !== input.bucket) fail('Reconcile the approved Kiro credit bucket first.', 'KIRO_BUDGET');
    await stationKiroBudget(root, { type: 'reserve', jobId: input.id, limit: input.limit });
    const state = { format: 1, type: 'kiro-review', id: input.id, model: profile.model, briefDigest,
      creditReservation: input.limit, timeoutMs, phase: 'starting', start: Date.now(), progress: {}, output: '',
      ...(guide ? { guidance: { id: guide.id, sha256: guide.sha256, commit: guide.commit, source: guide.url } } : {}) };
    const persist = () => { const record = op.identity.sign(state); writeAtomic(file, JSON.stringify(record), 0o600); return record; };
    let savedAt = Date.now();
    persist();
    const client = startClient(profile, ({ sessionId, update }) => {
      if (sessionId !== state.sessionId || !PROGRESS_KINDS.has(update?.sessionUpdate)) return;
      const kind = update.sessionUpdate;
      state.progress[kind] = (state.progress[kind] ?? 0) + 1;
      if (kind === 'agent_message_chunk' && update.content?.type === 'text' && typeof update.content.text === 'string') {
        state.output += update.content.text.slice(0, 48_000 - state.output.length);
      }
      if (Date.now() - savedAt >= 1000) { persist(); savedAt = Date.now(); }
    }, timeoutMs);
    let timer;
    try {
      const session = await openKiroSession(client, profile);
      state.phase = 'running';
      state.sessionId = session.id;
      persist();
      const cancellation = () => { void session.cancel().catch(() => {}); };
      timer = setInterval(() => {
        try {
          if (!fs.existsSync(file + '.cancel')) return;
          const marker = JSON.parse(fs.readFileSync(file + '.cancel', 'utf8'));
          if (op.identity.verifies(marker) && marker.payload.id === input.id) { clearInterval(timer); cancellation(); }
        } catch { /* Only a readable, signed cancellation can stop the reviewed turn. */ }
      }, 300);
      const result = await session.prompt(prompt);
      state.stopReason = result?.stopReason ?? 'unknown';
      state.phase = state.stopReason === 'end_turn' ? 'completed' : state.stopReason === 'cancelled' ? 'cancelled' : 'interrupted';
    } catch (error) {
      state.phase = 'interrupted';
      state.error = error.code === 'TIMEOUT' ? 'KIRO_TIMEOUT' : error instanceof StationError ? error.code : 'KIRO_TRANSPORT';
    } finally { clearInterval(timer); await client.close(); }
    state.finishedAt = Date.now();
    return persist();
  });
}
