import { isSlug, platformError } from '../platform/contracts.js';
import { signAgentPackage } from '../platform/packages.js';

export const CREATOR_REPAIR = 'planner-action-equivalence-v1';
const fragment = '  const goalEntries = entriesOf(goal);';

export function synthesizeCreatorEdits(approval) {
  if (approval?.synthesis !== CREATOR_REPAIR || approval.entry !== 'find-plan' || approval.fragment !== fragment) {
    throw platformError('MAINTENANCE', 'Choose the approved planner action-equivalence repair strategy and source fragment.');
  }
  const keys = [
    ['same-effects', 'action.effects'],
    ['same-requirements-and-effects', '[action.requires, action.effects]'],
    ['same-model-and-cost', '[action.requires, action.effects, action.cost]'],
  ];
  return keys.map(([id, key]) => ({ id, replacement: [
    '  const cheapest = new Map();',
    '  for (const action of model) {',
    '    const signature = JSON.stringify(' + key + ');',
    '    if (!cheapest.has(signature) || action.cost < cheapest.get(signature).cost) cheapest.set(signature, action);',
    '  }',
    '  const retained = new Set(cheapest.values());',
    '  for (let index = model.length - 1; index >= 0; index--) if (!retained.has(model[index])) model.splice(index, 1);',
    fragment,
  ].join('\n') }));
}

export function createCreatorRepairPackage({ privateKey, experiment } = {}) {
  if (!isSlug(experiment)) throw platformError('CREATOR', 'Name the approved experiment ID.');
  const input = { type: 'object', properties: {}, required: [] };
  const text = { type: 'string', maxLength: 64 };
  const commandInput = { type: 'object', properties: { experiment: text }, required: ['experiment'] };
  const output = { type: 'object', properties: { finding: text, selected: text, passed: { type: 'boolean' } },
    required: ['finding', 'selected', 'passed'] };
  const manifest = {
    id: 'creator-repair', version: '1.0.0', title: 'Creator source repair', runtime: 'quickjs-v1', checkpoint: 1, role: 'agent',
    operations: { repair: { input, output } }, state: input,
    hosts: { app: { id: 'maintenance-workbench', version: '1.0.0' }, data: [], cpu: 1, memoryMiB: 128, gpu: false, model: null },
    commands: { evaluate: { mode: 'write', input: commandInput, output } }, delegates: {}, limits: { turns: 3, scriptMs: 120 },
  };
  const source = [
    'function main({ state, last }) {',
    '  if (last) return { type: "finish", state, output: last.output };',
    '  return { type: "command", name: "evaluate", state, input: { experiment: ' + JSON.stringify(experiment) + ' } };',
    '}',
  ].join('\n');
  return signAgentPackage({ manifest, source, privateKey });
}
