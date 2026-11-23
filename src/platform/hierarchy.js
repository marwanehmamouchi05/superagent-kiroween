import { keysAre } from '../backup-records.js';
import { boundedJson, isFieldName, isSlug, platformError, same } from './contracts.js';
import { PLANNER_RUNTIME, validatePackageManifest } from './packages.js';
import { compilePlannerCore, planTurn } from './planner.js';
import { findPlan } from './planner-search.js';
import { validateSchema, validateValue } from './schemas.js';

const fail = (message) => { throw platformError('HIERARCHY', message); };

function objectContract(schema) {
  validateSchema(schema);
  if (schema.type !== 'object') fail('Use an object contract for each task input and output.');
  return schema;
}

function requiredProperty(schema, name) {
  if (!isFieldName(name) || !schema?.required.includes(name)) fail('Bind a required field from a declared task.');
  return schema.properties[name];
}

function checkBindings(target, bindings, input, completed) {
  if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings) ||
      target.required.some((field) => !Object.hasOwn(bindings, field))) fail('Bind every required field.');
  for (const [field, binding] of Object.entries(bindings)) {
    if (!Object.hasOwn(target.properties, field)) fail('A binding targets an unapproved field.');
    const schema = target.properties[field];
    if (keysAre(binding, ['value'])) validateValue(schema, binding.value, 'hierarchy constant');
    else if (keysAre(binding, ['input']) && same(schema, requiredProperty(input, binding.input))) continue;
    else if (keysAre(binding, ['step', 'field']) && same(schema, requiredProperty(completed.get(binding.step), binding.field))) continue;
    else fail('Bind a constant, launch field or earlier task output with the exact type.');
  }
}

export function compileHierarchicalPlan(definition) {
  if (!keysAre(definition, ['format', 'manifest', 'operation', 'root', 'tasks']) || definition.format !== 1 ||
      !boundedJson(definition, 44 * 1024) || !definition.tasks || Array.isArray(definition.tasks)) {
    fail('Provide a bounded version 1 hierarchy and its agent manifest.');
  }
  const { manifest, operation, root, tasks } = definition;
  const count = Object.keys(tasks).length;
  if (!isSlug(root) || !Object.hasOwn(tasks, root) || !count || count > 16 ||
      !isSlug(operation) || !Object.hasOwn(manifest?.operations ?? {}, operation)) {
    fail('Choose a declared root task and operation.');
  }
  const plan = {};
  for (const [id, task] of Object.entries(tasks)) {
    if (!isSlug(id) || Object.hasOwn(Object.prototype, id) || !['leaf', 'compound'].includes(task?.kind)) {
      fail('Name each task and declare a leaf or compound method.');
    }
    objectContract(task.input);
    objectContract(task.output);
    if (task.kind === 'leaf') {
      if (!keysAre(task, ['kind', 'input', 'output', 'plan'])) fail('A leaf needs one bounded planner definition.');
      const leaf = compilePlannerCore({ ...task.plan, operation,
        manifest: { ...manifest, operations: { [operation]: { input: task.input, output: task.output } } } });
      plan[id] = { kind: task.kind, planner: leaf.plan };
      continue;
    }
    if (!keysAre(task, ['kind', 'input', 'output', 'methods']) || !Array.isArray(task.methods) ||
        !task.methods.length || task.methods.length > 6) fail('Give each compound task one to six ordered methods.');
    const methods = task.methods.map((method) => {
      if (!keysAre(method, ['steps', 'output', ...(method?.when === undefined ? [] : ['when'])]) ||
          !Array.isArray(method.steps) || !method.steps.length || method.steps.length > 8) {
        fail('A method contains one to eight steps and typed output bindings.');
      }
      if (method.when !== undefined) {
        if (!keysAre(method.when, ['input', 'equals'])) fail('A method guard compares one required input field.');
        const type = requiredProperty(task.input, method.when.input);
        if (!['boolean', 'integer', 'string'].includes(type.type)) fail('A method guard requires a scalar.');
        validateValue(type, method.when.equals, 'method guard');
      }
      const completed = new Map();
      for (const step of method.steps) {
        if (!keysAre(step, ['id', 'task', 'input']) || !isSlug(step.id) || Object.hasOwn(Object.prototype, step.id) ||
            completed.has(step.id) || !Object.hasOwn(tasks, step.task)) fail('A step needs a distinct ID and a declared task.');
        const child = tasks[step.task];
        checkBindings(objectContract(child.input), step.input, task.input, completed);
        completed.set(step.id, objectContract(child.output));
      }
      checkBindings(task.output, method.output, task.input, completed);
      return method;
    });
    plan[id] = { kind: task.kind, methods };
  }
  const rootContract = { input: tasks[root].input, output: tasks[root].output };
  if (!same(manifest.operations[operation], rootContract)) fail('The root uses the exact operation input and output contracts.');
  const memo = new Map();
  const visiting = new Set();
  function size(id) {
    if (memo.has(id)) return memo.get(id);
    if (visiting.has(id)) fail('The task graph contains a cycle.');
    visiting.add(id);
    const task = plan[id];
    const expanded = task.kind === 'leaf' ? 1 : 1 + Math.max(...task.methods.map(({ steps }) =>
      steps.reduce((total, step) => total + size(step.task), 0)));
    visiting.delete(id);
    if (expanded > 32) fail('Reduce the maximum expanded task count.');
    memo.set(id, expanded);
    return expanded;
  }
  for (const id of Object.keys(plan)) size(id);
  const compiled = { ...manifest, role: 'agent', runtime: PLANNER_RUNTIME, operations: { [operation]: rootContract },
    state: { type: 'object', properties: { stack: { type: 'string', maxLength: 4096 } }, required: [] } };
  validatePackageManifest(compiled);
  const source = [findPlan.toString(), planTurn.toString(), hierarchyTurn.toString(),
    'function main(context) { return hierarchyTurn(' + JSON.stringify({ root, plan }) + ', context); }'].join('\n');
  if (Buffer.byteLength(source) > 48 * 1024) fail('Reduce the signed hierarchy controller size.');
  return { manifest: compiled, source, initialState: {} };
}

function hierarchyTurn({ root, plan }, context) {
  function frame(task, input) {
    return { task, input, method: null, cursor: 0, completed: {}, plannerState: {} };
  }
  function bindings(spec, current) {
    return Object.fromEntries(Object.entries(spec).map(([key, from]) => [key, Object.hasOwn(from, 'value')
      ? from.value : Object.hasOwn(from, 'input') ? current.input[from.input] : current.completed[from.step][from.field]]));
  }
  const stack = context.state.stack ? JSON.parse(context.state.stack) : [frame(root, context.input)];
  let last = context.last;
  for (let transition = 0; transition < 70 && stack.length; transition++) {
    const current = stack.at(-1);
    const task = plan[current.task];
    let output;
    if (task.kind === 'leaf') {
      const next = planTurn(task.planner, { ...context, input: current.input, state: current.plannerState, last });
      if (next.type === 'pause') return next;
      if (next.type !== 'finish') {
        current.plannerState = next.state;
        const checkpoint = JSON.stringify(stack);
        return checkpoint.length <= 4096 ? { ...next, state: { stack: checkpoint } } : { type: 'pause', reason: 'budget' };
      }
      output = next.output;
      last = null;
    } else {
      if (current.method === null) {
        current.method = task.methods.findIndex(({ when }) => !when || current.input[when.input] === when.equals);
        if (current.method < 0) return { type: 'pause', reason: 'unreachable' };
      }
      const method = task.methods[current.method];
      const step = method.steps[current.cursor];
      if (step) {
        stack.push(frame(step.task, bindings(step.input, current)));
        continue;
      }
      output = bindings(method.output, current);
    }
    stack.pop();
    const parent = stack.at(-1);
    if (!parent) return { type: 'finish', state: {}, output };
    const step = plan[parent.task].methods[parent.method].steps[parent.cursor];
    parent.completed[step.id] = output;
    parent.cursor++;
  }
  return { type: 'pause', reason: 'checkpoint' };
}
