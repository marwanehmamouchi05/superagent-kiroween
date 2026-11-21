// Field-notes service carried in the signed setup suitcase.
// Library use: createService(settings, proof) returns an unbound http.Server.
// Direct use:  node service.mjs PORT   (binds 127.0.0.1 only; proof comes from the
//              SUPERAGENT_SERVICE_PROOF environment variable).
// Routes: GET /health and GET /status. Everything else is rejected.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = '127.0.0.1';
const PROOF_RE = /^[0-9a-f]{32}$/;
const SERVICE_RE = /^[a-z][a-z0-9-]{0,63}$/;
const RELEASE_RE = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const SAMPLE_MAX_CHARS = 200;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const SETTINGS_KEYS = ['release', 'sample', 'schema', 'service'];
const MIN_PORT = 1024;
const MAX_PORT = 65535;

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function checkSettings(settings) {
  if (!isPlainObject(settings)) throw new TypeError('settings must be a plain object');
  const keys = Object.keys(settings).sort();
  if (keys.length !== SETTINGS_KEYS.length || keys.some((key, i) => key !== SETTINGS_KEYS[i])) {
    throw new TypeError('settings must contain exactly schema, service, release, and sample');
  }
  if (settings.schema !== 1) throw new RangeError('unsupported settings schema');
  if (typeof settings.service !== 'string' || !SERVICE_RE.test(settings.service)) {
    throw new TypeError('settings.service is invalid');
  }
  if (typeof settings.release !== 'string' || !RELEASE_RE.test(settings.release)) {
    throw new TypeError('settings.release is invalid');
  }
  if (
    typeof settings.sample !== 'string' ||
    settings.sample.length < 1 ||
    settings.sample.length > SAMPLE_MAX_CHARS ||
    CONTROL_RE.test(settings.sample)
  ) {
    throw new TypeError('settings.sample is invalid');
  }
  return { service: settings.service, release: settings.release, sample: settings.sample };
}

function checkProof(proof) {
  if (typeof proof !== 'string' || !PROOF_RE.test(proof)) {
    throw new TypeError('proof must be 32 lowercase hex characters');
  }
  return proof;
}

function send(res, status, text, extraHeaders = {}) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  res.end(text);
}

export function createService(settings, proof) {
  const config = checkSettings(settings);
  const instanceProof = checkProof(proof);

  // Fixed responses are built once, so nothing from a request reaches a response.
  const routes = new Map([
    ['/health', JSON.stringify({ service: config.service, release: config.release, status: 'ready', proof: instanceProof })],
    ['/status', JSON.stringify({ service: config.service, release: config.release, sample: config.sample })],
  ]);
  const notFound = JSON.stringify({ error: 'not_found' });
  const notAllowed = JSON.stringify({ error: 'method_not_allowed' });

  const server = http.createServer((req, res) => {
    req.resume();
    const body = routes.get(req.url);
    if (body === undefined) return send(res, 404, notFound);
    if (req.method !== 'GET') return send(res, 405, notAllowed, { allow: 'GET' });
    return send(res, 200, body);
  });
  server.headersTimeout = 5_000;
  server.requestTimeout = 10_000;
  server.keepAliveTimeout = 2_000;
  return server;
}

function parsePort(text) {
  if (typeof text !== 'string' || !/^\d{1,5}$/.test(text)) throw new RangeError('PORT must be a whole number');
  const port = Number(text);
  if (port < MIN_PORT || port > MAX_PORT) throw new RangeError(`PORT must be from ${MIN_PORT} to ${MAX_PORT}`);
  return port;
}

function main(argv, env) {
  if (argv.length !== 1) throw new TypeError('usage: node service.mjs PORT');
  const port = parsePort(argv[0]);
  const proof = env.SUPERAGENT_SERVICE_PROOF;
  if (proof === undefined) throw new TypeError('SUPERAGENT_SERVICE_PROOF is not set');
  checkProof(proof);

  const settings = JSON.parse(fs.readFileSync(new URL('./settings.json', import.meta.url), 'utf8'));
  const server = createService(settings, proof);
  server.on('error', (error) => {
    console.error(`service error: ${error.code ?? 'unknown'}`);
    process.exitCode = 1;
  });
  server.listen(port, HOST, () => {
    console.log(`${settings.service} ${settings.release} listening on ${HOST}:${port}`);
  });
  const stop = () => server.close(() => process.exit(0));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

function isDirectRun() {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  try {
    main(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exitCode = 1;
  }
}
