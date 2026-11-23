import { keysAre } from '../backup-records.js';
import { recordDigest } from '../custody.js';
import { procedure } from '../operator-procedures.js';
import { isSlug } from '../platform/contracts.js';
import { validateValue } from '../platform/schemas.js';
import { automationError, automationKey } from './automation-accounts.js';

export function automationId(value) {
  if (!isSlug(value) || value in Object.prototype) automationError('Choose a lowercase automation ID.');
  return value;
}

export function automationTitle(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 80 || /[\p{Cc}]/u.test(value)) {
    automationError('Provide a short automation title.');
  }
  return value.trim();
}

export function activeAutomationAccount(state, { id, revision, digest }) {
  const account = Object.hasOwn(state.accounts, id) ? state.accounts[id] : null;
  if (!account || account.revoked || (revision !== undefined && account.revision !== revision) ||
      (digest !== undefined && recordDigest(account) !== digest)) {
    automationError(`Review the active approval for account ${id} and update the workflow if it changed.`, 'ACCOUNT_APPROVAL');
  }
  return account;
}

export function requireAutomationDot(config, binding) {
  if (!Object.hasOwn(config.dots ?? {}, binding.dot) || !Number.isSafeInteger(binding.revision)) {
    automationError('Choose an approved Dot and its exact revision.');
  }
  const dot = procedure(config, binding.dot, binding.revision);
  const dotId = config.dots[binding.dot].dotId;
  if ((binding.dotId !== undefined && binding.dotId !== dotId) ||
      (binding.digest !== undefined && binding.digest !== recordDigest(dot))) {
    automationError('The approved Dot changed. Preview a new workflow revision.', 'AUTOMATION_DOT');
  }
  return { dot, dotId };
}

function normalizeTrigger(value) {
  if (keysAre(value, ['type']) && value.type === 'manual') return value;
  if (keysAre(value, ['type', 'name']) && value.type === 'event') return { ...value, name: automationId(value.name) };
  if (keysAre(value, ['type', 'seconds']) && value.type === 'interval' &&
      Number.isSafeInteger(value.seconds) && value.seconds >= 60 && value.seconds <= 86400) return value;
  automationError('Choose a manual trigger, an event name, or an interval between 60 and 86,400 seconds.');
}

function compatible(source, target) {
  if (!source || source.type !== target.type) return false;
  if (source.type === 'string') return source.maxLength <= target.maxLength;
  if (source.type === 'integer') return source.min >= target.min && source.max <= target.max;
  return true;
}

function validateBinding(value, expected, previous, { event, record } = {}) {
  if (keysAre(value, ['from', 'field'])) {
    const source = previous.get(value.from);
    if (source && Object.hasOwn(source, value.field) && compatible(source[value.field], expected)) return;
    automationError('Bind a value to a compatible field approved on an earlier step.', 'AUTOMATION_BINDING');
  }
  if (event && keysAre(value, ['event']) && value.event === 'key') return;
  if (record) automationKey(value);
  else validateValue(expected, value, 'Automation input');
}

function projectedFields(account, names) {
  if (!Array.isArray(names) || !names.length || names.length > 32 || new Set(names).size !== names.length ||
      names.some((name) => typeof name !== 'string' || !Object.hasOwn(account.fields, name))) {
    automationError('Select only the exact fields approved for the chosen account.', 'ACCOUNT_SCOPE');
  }
  return Object.fromEntries(names.map((name) => [name, account.fields[name]]));
}

export function previewAutomation(state, config, request) {
  if (!keysAre(request, ['id', 'title', 'expectedRevision', 'trigger', 'steps']) || !Array.isArray(request.steps) ||
      !request.steps.length || request.steps.length > 16) automationError('Define a workflow with one to sixteen steps.');
  const id = automationId(request.id);
  const title = automationTitle(request.title);
  const revision = (Object.hasOwn(state.plans, id) ? state.plans[id].at(-1).revision : 0) + 1;
  if (request.expectedRevision !== revision - 1) automationError('Reload the current workflow revision and preview again.', 'STALE');
  const trigger = normalizeTrigger(request.trigger);
  const previous = new Map();
  const steps = request.steps.map((step) => {
    const stepId = automationId(step?.id);
    if (previous.has(stepId)) automationError('Use a distinct ID for each workflow step.');
    if (keysAre(step, ['id', 'type', 'dot', 'revision']) && step.type === 'dot') {
      const { dot, dotId } = requireAutomationDot(config, step);
      previous.set(stepId, {});
      return { ...step, dotId, digest: recordDigest(dot), title: dot.title };
    }
    const read = step.type === 'read' && keysAre(step, ['id', 'type', 'account', 'record', 'fields']);
    const create = step.type === 'create' && keysAre(step, ['id', 'type', 'account', 'record', 'values']);
    if (!read && !create) automationError('Choose a read, create, or approved Dot step.');
    const account = activeAutomationAccount(state, { id: automationId(step.account) });
    if (create && account.mode !== 'create') automationError('Approve creation on this account first.', 'ACCOUNT_SCOPE');
    validateBinding(step.record, { type: 'string', maxLength: 64 }, previous, { event: trigger.type === 'event', record: true });
    if (create && (!step.values || typeof step.values !== 'object' || Array.isArray(step.values))) {
      automationError('Choose the approved fields to write to the account.');
    }
    const outputs = projectedFields(account, read ? step.fields : Object.keys(step.values));
    if (create) for (const [field, value] of Object.entries(step.values)) validateBinding(value, outputs[field], previous);
    previous.set(stepId, outputs);
    return { ...step, account: { id: account.id, revision: account.revision, digest: recordDigest(account),
      title: account.title, endpoint: account.endpoint }, outputs };
  });
  return { format: 1, id, title, revision, trigger, steps };
}

export function resolveAutomationValue(value, run) {
  if (keysAre(value, ['event'])) return run.event.key;
  if (keysAre(value, ['from', 'field'])) return run.results.find(({ id }) => id === value.from).value[value.field];
  return value;
}
