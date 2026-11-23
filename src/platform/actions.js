import { keysAre } from '../backup-records.js';
import { boundedJson, isSlug, platformError, same } from './contracts.js';
import { PLANNER_RUNTIME } from './packages.js';
import { validateValue } from './schemas.js';

export const plannerPauses = new Map([
  ['checkpoint', 'The last signed action does not match the planner checkpoint. Inspect the run before retrying.'],
  ['search-limit', 'The planner reached its search limit. Reduce the action model or break the goal into smaller steps.'],
  ['budget', 'The approved budget cannot complete the remaining goal. Review the last signed result before starting a fresh run.'],
  ['scope', 'No plan satisfies the goal under the current approval. Review the Visa and signed results, then approve an eligible path if appropriate.'],
  ['worker-unavailable', 'No approved live worker or alternative can satisfy the goal. Bring an approved worker online, then retry.'],
  ['unreachable', 'No eligible plan satisfies the remaining goal. Review the last signed result and the action model.'],
]);

export function plannerContext(manifest, scope, authority, turnsLeft, protectedRun = false) {
  if (manifest.runtime !== PLANNER_RUNTIME) return {};
  const commands = scope.commands.filter((name) => !protectedRun || scope.snapshots || manifest.commands[name].mode === 'read');
  return { planning: { authority, turnsLeft, commands, delegates: scope.delegates } };
}

export function validateAction(action, manifest, operation, scope) {
  const type = action?.type;
  if (type === 'pause' && manifest.runtime === PLANNER_RUNTIME && keysAre(action, ['type', 'reason']) && plannerPauses.has(action.reason)) {
    return action;
  }
  const fields = type === 'finish' ? ['type', 'state', 'output'] : type === 'infer'
    ? ['type', 'state', 'prompt'] : ['type', 'state', 'name', 'input'];
  if (!['command', 'delegate', 'infer', 'finish'].includes(type) || !keysAre(action, fields) || !boundedJson(action, 16384)) {
    throw platformError('AGENT_PROTOCOL', 'Return a typed command, delegation, inference, or finish action.');
  }
  validateValue(manifest.state, action.state, 'checkpoint state');
  if (type === 'finish') validateValue(manifest.operations[operation].output, action.output, 'operation output');
  else if (type === 'infer') {
    if (!scope.model || !manifest.hosts.model || typeof action.prompt !== 'string' || action.prompt.length < 1 || action.prompt.length > 4096) {
      throw platformError('APPROVAL_REQUIRED', 'The Station must approve the model and the prompt must fit the operation.');
    }
  } else {
    const group = type === 'command' ? 'commands' : 'delegates';
    if (!isSlug(action.name) || !scope[group].includes(action.name) || !Object.hasOwn(manifest[group], action.name)) {
      throw platformError('APPROVAL_REQUIRED', 'The action is outside the receiving Station approval.');
    }
    validateValue(manifest[group][action.name].input, action.input, 'action input');
  }
  return action;
}

export function applicationFor(op, manifest, project, scope) {
  const app = manifest.hosts.app;
  if (!app) return undefined;
  const host = op.platform?.hosts.get(app.id + '@' + app.version);
  const info = host?.describe();
  if (!info?.projects.includes(project) || (typeof host.available === 'function' && !host.available())) {
    throw platformError('APPLICATION', 'Start a compatible host with the approved project.');
  }
  for (const name of scope.commands) {
    const actual = Object.hasOwn(info.commands, name) && info.commands[name];
    const declared = manifest.commands[name];
    if (!actual || !same(actual, declared)) throw platformError('APPROVAL_REQUIRED', 'The native command schema or privileges differ from the approved package.');
  }
  return host;
}
