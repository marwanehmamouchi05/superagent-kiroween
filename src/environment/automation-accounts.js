import { isIP } from 'node:net';
import { keysAre } from '../backup-records.js';
import { validateSchema, validateValue } from '../platform/schemas.js';
import { StationError } from '../station.js';

const RECORD_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const RESPONSE_LIMIT = 64 * 1024;

export function automationError(message, code = 'AUTOMATION') {
  throw new StationError(code, message);
}

export function automationKey(value) {
  if (typeof value !== 'string' || !RECORD_KEY.test(value)) {
    automationError('Choose a record key of up to 64 letters, digits, underscores or hyphens.');
  }
  return value;
}

function normalizeEndpoint(value) {
  if (typeof value !== 'string' || value.length > 500) automationError('Enter the approved account collection URL.');
  let url;
  try { url = new URL(value); } catch { automationError('Enter the approved account collection URL.'); }
  const loopback = isIP(url.hostname) === 4 && url.hostname === '127.0.0.1';
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password ||
      url.search || url.hash || !/^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\/?$/.test(url.pathname)) {
    automationError('Use an HTTPS collection URL with an exact path. Local account fixtures may use HTTP on 127.0.0.1.');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url.href;
}

export function normalizeAutomationConnection(data) {
  if (!keysAre(data, ['id', 'title', 'endpoint', 'credentialEnv', 'mode', 'fields', 'expectedRevision']) ||
      typeof data.credentialEnv !== 'string' || !/^SUPERAGENT_ACCOUNT_[A-Z0-9_]{1,60}$/.test(data.credentialEnv) ||
      !['read', 'create'].includes(data.mode) || !Number.isSafeInteger(data.expectedRevision) || data.expectedRevision < 0) {
    automationError('Approve a read or create account with a dedicated Station credential reference and expected revision.');
  }
  const fields = validateSchema({ type: 'object', properties: data.fields, required: [] }).properties;
  if (Object.keys(fields).length < 1 || Object.values(fields).some(({ type }) => !['boolean', 'integer', 'string'].includes(type))) {
    automationError('Approve at least one scalar field for this account.');
  }
  return { ...data, endpoint: normalizeEndpoint(data.endpoint), fields };
}

async function boundedJson(response) {
  if (!response.body || !/^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel();
    automationError('The approved account must return a bounded JSON record.', 'ACCOUNT_RESPONSE');
  }
  const parts = [];
  let length = 0;
  for await (const bytes of response.body) {
    length += bytes.byteLength;
    if (length > RESPONSE_LIMIT) automationError('The account record exceeds the response limit.', 'ACCOUNT_RESPONSE');
    parts.push(bytes);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(parts, length).toString('utf8')); }
  catch { automationError('The account returned invalid JSON.', 'ACCOUNT_RESPONSE'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    automationError('The account must return a JSON object for the record.', 'ACCOUNT_RESPONSE');
  }
  return value;
}

export async function automationAccountRequest(account, record, { fields, create, operationKey } = {}) {
  const token = process.env[account.credentialEnv];
  if (typeof token !== 'string' || !/^[!-~]{1,4096}$/.test(token)) {
    automationError(`Configure the Station credential for ${account.title}.`, 'ACCOUNT_CREDENTIAL');
  }
  const url = new URL(automationKey(record), account.endpoint);
  const headers = { accept: 'application/json', authorization: 'Bearer ' + token };
  const options = { headers, redirect: 'error', signal: AbortSignal.timeout(3000) };
  if (create !== undefined) {
    if (account.mode !== 'create') automationError('Approve creation on this account first.', 'ACCOUNT_SCOPE');
    Object.assign(headers, { 'content-type': 'application/json', 'idempotency-key': operationKey, 'if-none-match': '*' });
    options.method = 'PUT';
    options.body = JSON.stringify(create);
  }
  let response;
  try {
    response = await fetch(url, options);
    if (create !== undefined || response.status === 404 || !response.ok) await response.body?.cancel();
    if (create !== undefined && (response.ok || response.status === 412 || response.status === 409)) return null;
    if (create === undefined && response.status === 404) return null;
    if (response.status === 401 || response.status === 403) {
      automationError(`Review the credential and remote permissions for ${account.title}.`, 'ACCOUNT_DENIED');
    }
    if (!response.ok) automationError(`${account.title} returned HTTP ${response.status}. Check the account and retry.`, 'ACCOUNT_RESPONSE');
    const value = await boundedJson(response);
    return Object.fromEntries(fields.map((field) => {
      if (!Object.hasOwn(value, field)) automationError(`The account response needs the approved field ${field}.`, 'ACCOUNT_RESPONSE');
      const fieldValue = validateValue(account.fields[field], value[field], `Account field ${field}`);
      if (typeof fieldValue === 'string' && fieldValue.includes(token)) {
        automationError('The account response included its credential in an approved field.', 'ACCOUNT_RESPONSE');
      }
      return [field, fieldValue];
    }));
  } catch (error) {
    if (error instanceof StationError) throw error;
    automationError(`Check that ${account.title} is reachable and retry the same run.`, 'ACCOUNT_UNAVAILABLE');
  }
}
