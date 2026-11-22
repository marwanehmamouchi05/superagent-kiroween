import { keysAre } from '../backup-records.js';
import { boundedJson, isSlug, platformError, same } from './contracts.js';
import { validateValue } from './schemas.js';

export function validateAction(action, manifest, operation, scope) {
  const type = action?.type;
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
  if (!info?.projects.includes(project)) throw platformError('APPLICATION', 'Start a compatible host with the approved project.');
  for (const name of scope.commands) {
    const actual = Object.hasOwn(info.commands, name) && info.commands[name];
    const declared = manifest.commands[name];
    if (!actual || !same(actual, declared)) throw platformError('APPROVAL_REQUIRED', 'The native command schema or privileges differ from the approved package.');
  }
  return host;
}
