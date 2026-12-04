import { keysAre, SHA256 } from '../backup-records.js';
import { recordDigest } from '../custody.js';
import { canonical, StationError } from '../station.js';
import { isPackageRef } from './packages.js';

export const AGENT_CAPABILITY = 'agent.run.v1';
export const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const MAX_ARTIFACT = 96 * 1024;
export const MAX_PROGRESS = 160 * 1024;
export const defaultBudget = Object.freeze({ turns: 16, seconds: 180, transferBytes: 1048576, modelCalls: 0, inputTokens: 0, outputTokens: 0 });

export function platformError(code, message) {
  return new StationError(code, message);
}

export function listOf(value, validate, max = 8) {
  return Array.isArray(value) && value.length <= max && new Set(value).size === value.length && value.every(validate);
}

export const isSlug = (value) => typeof value === 'string' && SLUG.test(value);
export const isFieldName = (value) => typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(value) &&
  value !== 'prototype' && !(value in Object.prototype);
export const isDigest = (value) => typeof value === 'string' && SHA256.test(value);
export const isId = (value) => typeof value === 'string' && UUID.test(value);
export const same = (a, b) => canonical(a) === canonical(b);
export const jsonBytes = (value) => Buffer.byteLength(JSON.stringify(value));

export function boundedJson(value, bytes = 8192) {
  let count = 0;
  function visit(node, depth) {
    if (++count > 8192 || depth > 12) return false;
    if (node === null || typeof node === 'boolean' || typeof node === 'string' || Number.isSafeInteger(node)) return true;
    if (Array.isArray(node)) return node.length <= 512 && [...node].every((item) => visit(item, depth + 1));
    if (!node || typeof node !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(node))) return false;
    return Object.entries(node).every(([key, item]) => !['__proto__', 'prototype', 'constructor'].includes(key) && visit(item, depth + 1));
  }
  return visit(value, 0) && jsonBytes(value) <= bytes;
}

export function validateAgentRequest(request) {
  const fields = ['ref', 'operation', 'project', 'input', 'initialState', 'budget'];
  if (!keysAre(request, fields) || !isPackageRef(request.ref) || !isSlug(request.operation) || !isSlug(request.project) ||
      !boundedJson(request.input) || !boundedJson(request.initialState)) {
    throw platformError('AGENT_REQUEST', 'Use a package reference, operation, project, typed input, and initial state.');
  }
  const { budget } = request;
  const limits = { turns: [1, 24], seconds: [10, 1800], transferBytes: [16384, 8388608], modelCalls: [0, 8], inputTokens: [0, 32768], outputTokens: [0, 8192] };
  if (!keysAre(budget, Object.keys(limits)) || Object.entries(limits).some(([key, [min, max]]) =>
    !Number.isSafeInteger(budget[key]) || budget[key] < min || budget[key] > max)) {
    throw platformError('AGENT_BUDGET', 'Provide bounded turn, time, transfer and model budgets.');
  }
  return request;
}

export function commandId(mission, passport, turn, kind) {
  return recordDigest([mission, passport, turn, kind]);
}

export function grantScope(request, policy) {
  return {
    ref: request.ref, operation: request.operation, project: request.project, request: recordDigest(request),
    commands: policy.commands, delegates: policy.delegates, model: policy.model, snapshots: policy.snapshots, returns: policy.returns,
  };
}

export function requestedAgentScope(request, manifest) {
  return grantScope(request, {
    commands: Object.keys(manifest.commands), delegates: Object.keys(manifest.delegates),
    model: manifest.hosts.model, snapshots: true, returns: null,
  });
}

export function validateAgentScope(value) {
  if (!keysAre(value, ['ref', 'operation', 'project', 'request', 'commands', 'delegates', 'model', 'snapshots', 'returns']) ||
      !isPackageRef(value.ref) || !isSlug(value.operation) || !isSlug(value.project) || !isDigest(value.request) ||
      !listOf(value.commands, isSlug) || !listOf(value.delegates, isSlug) || !(value.model === null || isSlug(value.model)) ||
      typeof value.snapshots !== 'boolean' || !(value.returns === null || listOf(value.returns, isFieldName, 32))) {
    throw platformError('VISA', 'The agent grant needs a package, request, project, and bounded approvals.');
  }
  return value;
}

export function validateAgentFinding(input, value) {
  validateAgentScope(input);
  if (!keysAre(value, ['output', 'journal']) || !boundedJson(value.output) || !isDigest(value.journal)) {
    throw platformError('AGENT_RESULT', 'The agent result needs a typed output and journal digest.');
  }
  return value;
}

export function initialProgress(request, startedAt) {
  return { version: 1, state: request.initialState, last: null, turn: 0, startedAt, project: null, pending: null, journal: [], routes: [],
    transferBytes: 0, packageBytes: 0, result: null, grant: null, retry: null };
}

export function requireProgress(progress, request) {
  if (!keysAre(progress, ['version', 'state', 'last', 'turn', 'startedAt', 'project', 'pending', 'journal', 'routes', 'transferBytes', 'packageBytes', 'result', 'grant', 'retry']) ||
      progress.version !== 1 || !Number.isSafeInteger(progress.turn) || progress.turn < 0 || progress.turn > request.budget.turns ||
      !Number.isFinite(Date.parse(progress.startedAt)) || !Array.isArray(progress.journal) || progress.journal.length !== progress.turn ||
      !Array.isArray(progress.routes) || progress.routes.length > 24 || !Number.isSafeInteger(progress.transferBytes) || progress.transferBytes < 0 ||
      !Number.isSafeInteger(progress.packageBytes) || progress.packageBytes < 0 ||
      (progress.retry !== null && (!keysAre(progress.retry, ['id', 'offset']) || !isId(progress.retry.id) ||
        !Number.isInteger(progress.retry.offset) || progress.retry.offset < 0 || progress.retry.offset > 64)) || !boundedJson(progress, MAX_PROGRESS)) {
    throw platformError('CHECKPOINT', 'The portable agent checkpoint is malformed or too large.');
  }
  return progress;
}

export function requireAgentLeg(checkpoint, passport, scope) {
  const request = checkpoint.capability?.mission?.input;
  if (checkpoint.capability?.version !== 3 || !same(passport.agentPackage, request?.ref) || !same(scope.ref, request?.ref) ||
      scope.request !== recordDigest(request) || scope.operation !== request.operation || scope.project !== request.project) {
    throw platformError('VISA', 'The Visa does not match the Passport package, operation and original request.');
  }
}

export function projectOutput(schema, value, fields) {
  if (fields === null) return value;
  if (schema.type !== 'object') throw platformError('APPROVAL_REQUIRED', 'Approve a complete scalar result or use an object output schema.');
  return Object.fromEntries(fields.filter((field) => Object.hasOwn(value, field)).map((field) => [field, value[field]]));
}

export function projectedSchema(schema, fields) {
  if (fields === null) return schema;
  if (schema.type !== 'object' || fields.some((field) => !Object.hasOwn(schema.properties, field))) {
    throw platformError('APPROVAL_REQUIRED', 'The approved result fields must belong to the operation output.');
  }
  return { type: 'object', properties: Object.fromEntries(fields.map((field) => [field, schema.properties[field]])),
    required: schema.required.filter((field) => fields.includes(field)) };
}
