import assert from 'node:assert/strict';
import test from 'node:test';
import { compileAgentPlan, compileHierarchicalPlan } from '../sdk/index.js';
import { evaluateController } from '../src/platform/sandbox.js';

const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const boolean = { type: 'boolean' };
const string = { type: 'string', maxLength: 40 };
const none = object({});
const lookup = object({ name: string });
const checked = object({ healthy: boolean, name: string });
const changed = object({ changed: boolean });
const commands = {
  'inspect-item': { mode: 'read', input: lookup, output: checked },
  'repair-item': { mode: 'write', input: lookup, output: changed },
  'confirm-item': { mode: 'read', input: lookup, output: checked },
};
const manifest = {
  id: 'lab.workspace-hierarchy', version: '1.0.0', title: 'Artifact triage',
  checkpoint: 1, operations: { triage: { input: lookup, output: checked } },
  hosts: { app: { id: 'artifact-lab', version: '1.0.0' }, data: [], cpu: 1, memoryMiB: 16, gpu: false, model: null },
  commands, delegates: {}, limits: { turns: 12, scriptMs: 150 },
};
const observed = (field) => ({ field, equals: true, expected: true });
const lookupCheck = (name) => ({ id: name, type: 'command', name, cost: 1, requires: {},
  input: { name: { input: 'name' } }, observe: { healthy: observed('healthy') }, save: { name: 'name' } });
const lowLevel = (actions) => ({
  facts: { healthy: 'host', repaired: 'host' }, slots: { name: { scope: 'mission', schema: string } },
  actions, goal: { healthy: true }, output: { healthy: { value: true }, name: { slot: 'name' } }, costLimit: 10,
});
const repair = { id: 'repair', type: 'command', name: 'repair-item', cost: 2, requires: { healthy: false },
  input: { name: { input: 'name' } }, observe: { repaired: observed('changed') }, save: {}, invalidates: ['healthy'] };

async function turn(source, state, last, authority = 'a'.repeat(64), allowed = Object.keys(commands)) {
  const result = await evaluateController(source, { state, last, input: { name: 'release' },
    operation: 'triage', planning: { authority, commands: allowed, delegates: [], turnsLeft: 12 } }, 150);
  return result.action;
}

test('repair and recheck follows a verified relevant change and leaves unrelated failures suppressed', async () => {
  const first = lookupCheck('inspect-item');
  const { source } = compileAgentPlan({ manifest, operation: 'triage', ...lowLevel([first, repair]) });
  const check = await turn(source, {}, null);
  assert.equal(check.name, 'inspect-item');
  const bad = { type: 'command', name: check.name, output: { healthy: false, name: 'release' } };
  const fix = await turn(source, check.state, bad);
  assert.equal(fix.name, 'repair-item');
  const next = await turn(source, fix.state, { type: 'command', name: fix.name, output: { changed: true } });
  assert.equal(next.name, check.name);
  const rejected = await turn(source, fix.state, { type: 'command', name: fix.name, output: { changed: false } });
  assert.equal(rejected.type, 'pause');
  const unrelated = compileAgentPlan({ manifest, operation: 'triage',
    ...lowLevel([first, { ...repair, invalidates: ['repaired'] }]) });
  assert.equal((await turn(unrelated.source, check.state, bad)).type, 'pause');
});

function hierarchy() {
  const leaf = (command) => ({ kind: 'leaf', input: lookup, output: checked,
    plan: { ...lowLevel([lookupCheck(command)]), facts: { healthy: 'mission', repaired: 'host' } } });
  const method = { steps: [
    { id: 'inspect', task: 'initial', input: { name: { input: 'name' } } },
    { id: 'confirm', task: 'secondary', input: { name: { step: 'inspect', field: 'name' } } },
  ], output: { healthy: { step: 'confirm', field: 'healthy' }, name: { step: 'confirm', field: 'name' } } };
  return { format: 1, manifest, root: 'root', operation: 'triage', tasks: {
    root: { kind: 'compound', input: lookup, output: checked, methods: [method] },
    initial: leaf('inspect-item'), secondary: leaf('confirm-item'),
  } };
}

test('a hierarchy hands off typed findings and resumes the unfinished leaf under narrowed authority', async () => {
  const { source, initialState } = compileHierarchicalPlan(hierarchy());
  const one = await turn(source, initialState, null);
  assert.equal(one.name, 'inspect-item');
  const two = await turn(source, structuredClone(one.state),
    { type: 'command', name: one.name, output: { healthy: true, name: 'approved-child' } }, 'b'.repeat(64), ['confirm-item']);
  assert.equal(two.name, 'confirm-item');
  assert.deepEqual(two.input, { name: 'approved-child' });
  const stack = JSON.parse(two.state.stack);
  assert.equal(stack[0].completed.inspect.name, 'approved-child');
  const complete = await turn(source, two.state, { type: 'command', name: two.name,
    output: { healthy: true, name: 'approved-child' } }, 'b'.repeat(64), ['confirm-item']);
  assert.deepEqual(complete.output, { healthy: true, name: 'approved-child' });
});

test('a hierarchy rejects invalid bindings, cycles, and changed root types before signing', () => {
  const forward = hierarchy();
  forward.tasks.root.methods[0].steps.reverse();
  assert.throws(() => compileHierarchicalPlan(forward), { code: 'HIERARCHY' });
  const cycle = hierarchy();
  cycle.tasks.root.methods[0].steps[0].task = 'root';
  assert.throws(() => compileHierarchicalPlan(cycle), /cycle/);
  const wrongRoot = hierarchy();
  wrongRoot.manifest = { ...manifest, operations: { triage: { input: none, output: checked } } };
  assert.throws(() => compileHierarchicalPlan(wrongRoot), /exact operation/);
});
