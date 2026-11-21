import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordDigest } from './custody.js';
import { inspectModelHost, installModel } from './model-package.js';
import { ModelError } from './model.js';
import { StationError, writeAtomic } from './station.js';

const GRANT = 'llama-runtime.json';
const INSTANCE = 'llama-instance.json';
const SHA256 = /^[0-9a-f]{64}$/;

function settings(station) {
  if (!station.model.weights || !station.model.endpoint) {
    throw new StationError('CONFIG', 'configure the Station local model before approving a runner');
  }
  const endpoint = new URL(station.model.endpoint);
  if (endpoint.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(endpoint.hostname) ||
      endpoint.pathname !== '/v1/chat/completions') {
    throw new StationError('CONFIG', 'managed inference needs the numeric loopback llama-server endpoint');
  }
  return { host: endpoint.hostname === '[::1]' ? '::1' : endpoint.hostname, port: Number(endpoint.port || 80) };
}

async function verifyExecutable(file, expected) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new StationError('MODEL_RUNTIME', 'the approved llama-server executable is unavailable');
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== expected) throw new StationError('MODEL_RUNTIME', 'the llama-server executable digest changed');
}

function loadGrant(station) {
  const record = station.readEnvelope(GRANT, 'MODEL_RUNTIME', 'local runtime grant');
  const grant = record.payload;
  const expected = settings(station);
  if (!station.verifies(record) || grant.type !== 'llama-runtime' || grant.stationId !== station.stationId ||
      grant.profile !== station.model.profile || expected.host !== grant.host || expected.port !== grant.port) {
    throw new StationError('MODEL_RUNTIME', 'the runtime grant does not match this Station and model endpoint');
  }
  return grant;
}

export async function approveModelRuntime(station, { approved, executable, digest, threads = 1, context = 2048 }) {
  if (!approved || !executable || !SHA256.test(digest ?? '') || !Number.isInteger(threads) || threads < 1 || threads > 4 ||
      !Number.isInteger(context) || context < 512 || context > 8192) {
    throw new StationError('CONFIG', 'approve an installed llama-server, its SHA-256, and the model resource limits');
  }
  const runtime = fs.realpathSync(executable);
  const name = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  if (path.basename(runtime).toLowerCase() !== name) {
    throw new StationError('CONFIG', 'the managed runtime must be an installed llama-server executable');
  }
  const grant = {
    type: 'llama-runtime', stationId: station.stationId, profile: station.model.profile,
    ...settings(station), executable: runtime, digest, threads, context,
  };
  await verifyExecutable(runtime, digest);
  writeAtomic(station.file(GRANT), JSON.stringify(station.sign(grant)), 0o600);
  return { status: 'approved', stationId: station.stationId, runtimeDigest: digest, port: grant.port };
}

function modelReceipt(station, passport) {
  const record = station.readEnvelope('model-import.json', 'MODEL_RUNTIME', 'verified model import');
  const request = station.readEnvelope('model-request.json', 'MODEL_RUNTIME', 'approved model request');
  const { type, model, agentId, request: requestId } = record.payload;
  const directory = fs.realpathSync(station.file('models'));
  if (!station.verifies(record) || type !== 'model-import' || agentId !== passport.agentId ||
      model?.digest !== station.model.weights || model.file !== path.join(directory, `${model.digest}.gguf`) ||
      !Number.isSafeInteger(model.bytes) || model.bytes < 4 || !station.verifies(request) ||
      request.payload.type !== 'model-request' || requestId !== recordDigest(request) ||
      request.payload.agentId !== agentId || request.payload.weights !== model.digest || request.payload.bytes !== model.bytes) {
    throw new StationError('MODEL_RUNTIME', 'the imported model does not match the active Passport');
  }
  return { directory, model, memoryMiB: request.payload.memoryMiB };
}

function runtimeCredential(station, grant, model) {
  const binding = recordDigest([grant, model.digest]);
  const secret = station.sign({ type: 'local-runtime-credential', binding }).signature;
  const apiKey = crypto.createHash('sha256').update(secret).digest('hex');
  const apiKeyFile = station.file(`llama-auth-${binding}.txt`);
  if (!station.has(path.basename(apiKeyFile))) writeAtomic(apiKeyFile, apiKey + '\n', 0o600, { exclusive: true });
  const stat = fs.lstatSync(apiKeyFile);
  if (!stat.isFile() || stat.size !== 65 || fs.readFileSync(apiKeyFile, 'utf8').trim() !== apiKey) {
    throw new StationError('MODEL_RUNTIME', 'the runtime authentication file is invalid');
  }
  return { apiKey, apiKeyFile, binding };
}

function machineBootTime() {
  return Math.floor(Date.now() / 1000 - os.uptime());
}

function priorRuntime(station, binding) {
  if (!station.has(INSTANCE)) return undefined;
  const record = station.readEnvelope(INSTANCE, 'MODEL_RUNTIME', 'local model instance');
  const { type, pid, bootTime, configuration } = record.payload;
  if (!station.verifies(record) || type !== 'llama-instance' || !Number.isInteger(pid) || pid < 1 ||
      !Number.isInteger(bootTime)) throw new StationError('MODEL_RUNTIME', 'the local model instance record is invalid');
  if (configuration !== binding || Math.abs(bootTime - machineBootTime()) > 3) return undefined;
  try {
    process.kill(pid, 0);
    return pid;
  } catch {
    return undefined;
  }
}

async function ensureInstalledRuntime(station, passport) {
  const grant = loadGrant(station);
  const { model, directory, memoryMiB } = modelReceipt(station, passport);
  const { apiKeyFile, apiKey, binding } = runtimeCredential(station, grant, model);
  const { ensureLlamaServer } = await import('./llama-runner.js');
  const { status } = await ensureLlamaServer({
    ...grant, name: station.model.name, weightsFile: model.file, apiKeyFile, apiKey, priorPid: priorRuntime(station, binding),
    async verifyLaunch() {
      if (!inspectModelHost({ directory, bytes: 1, memoryMiB }).compatible) {
        throw new ModelError('the Station has insufficient free memory for the approved local model');
      }
      await verifyExecutable(grant.executable, grant.digest);
      await installModel({ source: model.file, directory, digest: model.digest, bytes: model.bytes });
    },
    recordLaunch(pid) {
      writeAtomic(station.file(INSTANCE), JSON.stringify(station.sign({
        type: 'llama-instance', configuration: binding, pid, bootTime: machineBootTime(),
      })), 0o600);
    },
  });
  return { status, apiKey };
}

export function hasManagedModel(station) {
  return station.has(GRANT);
}

export async function startInstalledModel(station) {
  const passport = station.loadPassport();
  station.executionGrant(passport);
  const { status } = await ensureInstalledRuntime(station, passport);
  return { status, agentId: passport.agentId, model: station.model.name, digest: station.model.weights };
}

export async function summarizeWithRuntime(station, passport, note) {
  if (!hasManagedModel(station)) return station.model.summarize(note);
  const { apiKey } = await ensureInstalledRuntime(station, passport);
  return station.model.summarize(note, { localApiKey: apiKey });
}
