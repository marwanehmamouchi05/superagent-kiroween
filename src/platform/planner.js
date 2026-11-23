import { keysAre } from '../backup-records.js';
import { boundedJson, isFieldName, isSlug, platformError, same } from './contracts.js';
import { PLANNER_RUNTIME, validatePackageManifest } from './packages.js';
import { findPlan } from './planner-search.js';
import { validateValue } from './schemas.js';

const object = (properties) => ({ type: 'object', properties, required: [] });
const boolean = { type: 'boolean' };
const isObject = (value) => value && typeof value === 'object' && !Array.isArray(value);
const boundedInt = (value, max) => Number.isSafeInteger(value) && value > 0 && value <= max;
const fail = (message) => { throw platformError('PLAN_DEFINITION', message); };

function requiredField(schema, key) {
  if (schema?.type !== 'object' || !schema.required.includes(key)) fail('Bind or observe a required field from a declared object contract.');
  return schema.properties[key];
}

export function compilePlannerCore(definition) {
  if (!keysAre(definition, ['manifest', 'operation', 'facts', 'slots', 'actions', 'goal', 'output', 'costLimit']) ||
      !boundedJson(definition, 32768)) fail('Provide a bounded planner definition with a manifest, action model and goal.');
  const { manifest, operation, facts, slots, actions, goal, output, costLimit } = definition;
  if (!isSlug(operation) || !Object.hasOwn(manifest?.operations ?? {}, operation) || !boundedInt(costLimit, 2400) ||
      !Array.isArray(actions) || !actions.length || actions.length > 16) fail('Declare an operation, one to sixteen actions, and a cost limit of 1 to 2400.');

  const isScope = (scope) => ['mission', 'host'].includes(scope);
  if (!isObject(facts) || !Object.keys(facts).length || Object.keys(facts).length > 16 ||
      Object.entries(facts).some(([id, scope]) => !isFieldName(id) || !isScope(scope)) || !isObject(slots) ||
      Object.keys(slots).length > 8 || Object.entries(slots).some(([id, slot]) =>
        !isFieldName(id) || !keysAre(slot, ['scope', 'schema']) || !isScope(slot.scope))) {
    fail('Declare one to sixteen facts and up to eight typed slots with mission or host scope.');
  }
  const operationSpec = manifest.operations[operation];
  const compiled = { ...manifest, role: 'agent', runtime: PLANNER_RUNTIME, operations: { [operation]: operationSpec }, state: object({
    facts: object(Object.fromEntries(Object.keys(facts).map((key) => [key, boolean]))),
    slots: object(Object.fromEntries(Object.entries(slots).map(([key, slot]) => [key, slot.schema]))),
    authority: { type: 'string', maxLength: 64 }, awaiting: { type: 'string', maxLength: 64 },
    failed: { type: 'array', maxItems: 16, items: { type: 'string', maxLength: 64 } },
    written: { type: 'array', maxItems: 16, items: { type: 'string', maxLength: 64 } },
    spent: { type: 'integer', min: 0, max: costLimit },
  }) };
  validatePackageManifest(compiled);

  function verifyFacts(value) {
    if (!isObject(value) || Object.entries(value).some(([key, truth]) => !Object.hasOwn(facts, key) || typeof truth !== 'boolean')) {
      fail('Use boolean conditions on declared facts.');
    }
  }
  function slotAtom(id) {
    return '@slot/' + id;
  }
  function verifyBindings(schema, bindings) {
    if (schema.type !== 'object' || !isObject(bindings) || schema.required.some((key) => !Object.hasOwn(bindings, key))) {
      fail('Bind every required field of the approved object contract.');
    }
    const requiredSlots = {};
    for (const [key, binding] of Object.entries(bindings)) {
      if (!Object.hasOwn(schema.properties, key)) fail('A binding names an unapproved field.');
      const target = schema.properties[key];
      if (keysAre(binding, ['value'])) {
        validateValue(target, binding.value, 'planner constant');
        continue;
      }
      if (keysAre(binding, ['input']) && same(target, requiredField(operationSpec.input, binding.input))) continue;
      if (keysAre(binding, ['slot']) && Object.hasOwn(slots, binding.slot) && same(target, slots[binding.slot].schema)) {
        requiredSlots[slotAtom(binding.slot)] = true;
        continue;
      }
      fail('Bind a constant, a required mission input or a declared slot with the exact target type.');
    }
    return requiredSlots;
  }
  verifyFacts(goal);
  if (!Object.keys(goal).length) fail('Declare a goal with at least one observed fact.');
  const target = { ...goal, ...verifyBindings(operationSpec.output, output) };
  const hostFacts = Object.keys(facts).filter((id) => facts[id] === 'host');
  const hostSlots = Object.keys(slots).filter((id) => slots[id].scope === 'host');
  const clearHost = Object.fromEntries([...hostFacts, ...hostSlots.map(slotAtom)].map((key) => [key, null]));
  const ids = new Set();
  const models = actions.map((action) => {
    if (!keysAre(action, ['id', 'type', 'name', 'cost', 'requires', 'input', 'observe', 'save',
      ...(action?.invalidates === undefined ? [] : ['invalidates'])]) ||
        !isSlug(action.id) || action.id === 'prototype' || Object.hasOwn(Object.prototype, action.id) || ids.has(action.id) ||
        !['command', 'delegate'].includes(action.type) || !isSlug(action.name) || !boundedInt(action.cost, 100)) {
      fail('Use unique action IDs, approved operation names and costs from 1 to 100.');
    }
    const { id, type, name, cost, input, observe, save } = action;
    ids.add(id);
    const group = type === 'command' ? compiled.commands : compiled.delegates;
    if (!Object.hasOwn(group, name)) fail('Choose an operation declared by this package.');
    const spec = group[name];
    verifyFacts(action.requires);
    if (!isObject(observe) || !isObject(save) || !Object.keys(observe).length) fail('Verify at least one observation from each action result.');
    const write = spec.mode === 'write';
    const invalidates = action.invalidates ?? [];
    if (!Array.isArray(invalidates) || new Set(invalidates).size !== invalidates.length ||
        invalidates.some((fact) => !write || !Object.hasOwn(facts, fact) || facts[fact] !== 'host')) {
      fail('Only an approved write can invalidate declared host observations.');
    }
    const used = '@write/' + id;
    const requires = { ...action.requires, ...verifyBindings(spec.input, input), ...(write ? { [used]: false } : {}) };
    const effects = write ? { ...clearHost, [used]: true } : {};
    for (const [key, observation] of Object.entries(observe)) {
      if (!Object.hasOwn(facts, key) || !keysAre(observation, ['field', 'equals', 'expected']) || typeof observation.expected !== 'boolean') {
        fail('Specify a typed field comparison and its expected truth value for a declared fact.');
      }
      const schema = requiredField(spec.output, observation.field);
      if (!['boolean', 'integer', 'string'].includes(schema.type)) fail('Observe a scalar field from the declared result.');
      validateValue(schema, observation.equals, 'planner observation');
      effects[key] = observation.expected;
    }
    for (const [key, field] of Object.entries(save)) {
      if (!Object.hasOwn(slots, key) || !same(slots[key].schema, requiredField(spec.output, field))) fail('Save a required result field with the exact slot type.');
      effects[slotAtom(key)] = true;
    }
    return { id, type, name, cost, requires, input, observe, save, write, used, effects, invalidates };
  });
  const maxStates = 256;
  const initialFacts = Object.fromEntries(models.filter(({ write }) => write).map(({ used }) => [used, false]));
  const preflight = findPlan({ facts: initialFacts, goal: target, actions: models, maxSteps: compiled.limits.turns - 1,
    maxCost: costLimit, maxStates });
  if (preflight.status !== 'found') fail(preflight.status === 'limit' ? 'Reduce the action model so the planned goal fits the search limit.'
    : 'The expected effects cannot reach the goal from an empty checkpoint within the declared budgets.');

  return { manifest: compiled, plan: { models, target, output, costLimit, maxStates, hostFacts, hostSlots } };
}

export function compileAgentPlan(definition) {
  const { manifest, plan } = compilePlannerCore(definition);
  const source = `${findPlan.toString()}\n${planTurn.toString()}\nfunction main(context) { return planTurn(${JSON.stringify(plan)}, context); }`;
  if (Buffer.byteLength(source) > 48 * 1024) fail('Reduce the action model so the signed controller fits 48 KiB.');
  return { manifest, source, initialState: {} };
}

// Embedded in the signed controller. Every fact placed in state comes from the previous signed turn.
export function planTurn(plan, { input, state: saved, last, planning }) {
  const { models, target, output, costLimit, maxStates, hostFacts, hostSlots } = plan;
  const { authority, commands, delegates, turnsLeft } = planning;
  const changed = saved.authority !== authority;
  const state = { facts: { ...saved.facts }, slots: { ...saved.slots }, authority, awaiting: '',
    failed: changed ? [] : [...(saved.failed ?? [])], written: [...(saved.written ?? [])], spent: saved.spent ?? 0 };
  function forgetHost() {
    for (const key of hostFacts) delete state.facts[key];
    for (const key of hostSlots) delete state.slots[key];
  }
  if (saved.awaiting) {
    const action = models.find(({ id }) => id === saved.awaiting);
    if (!action || last?.type !== action.type || last.name !== action.name) return { type: 'pause', reason: 'checkpoint' };
    if (action.write) {
      state.written.push(action.id);
      forgetHost();
    }
    let matched = true;
    for (const [fact, { field, equals, expected }] of Object.entries(action.observe)) {
      const observed = last.output[field] === equals;
      state.facts[fact] = observed;
      if (observed !== expected) matched = false;
    }
    for (const [slot, field] of Object.entries(action.save)) {
      state.slots[slot] = last.output[field];
    }
    if (matched && action.write && action.invalidates.length) {
      state.failed = state.failed.filter((id) => {
        const read = models.find((item) => item.id === id);
        return !read || !Object.keys(read.observe).some((fact) => action.invalidates.includes(fact));
      });
    }
    if (!matched && !changed) state.failed.push(action.id);
  }
  if (changed) forgetHost();

  const available = models.filter(({ type, name }) => (type === 'command' ? commands : delegates).includes(name));
  const usable = available.flatMap((model) => {
    if (state.written.includes(model.id)) return [];
    if (!state.failed.includes(model.id)) return [model];
    const observed = Object.keys(model.observe);
    return available.filter((repair) => repair.write && !state.written.includes(repair.id) &&
      repair.invalidates.some((fact) => observed.includes(fact))).map((repair) => ({
      ...model, requires: { ...model.requires, [repair.used]: true },
    }));
  });
  const facts = { ...state.facts };
  for (const id of Object.keys(state.slots)) facts['@slot/' + id] = true;
  for (const { id, write, used } of models) {
    if (write) facts[used] = state.written.includes(id);
  }
  const planResult = findPlan({ facts, goal: target, actions: usable, maxSteps: turnsLeft - 1,
    maxCost: costLimit - state.spent, maxStates });
  function fields(bindings) {
    return Object.fromEntries(Object.entries(bindings).map(([key, binding]) => [key,
      Object.hasOwn(binding, 'value') ? binding.value : Object.hasOwn(binding, 'input') ? input[binding.input] : state.slots[binding.slot]]));
  }
  if (planResult.status === 'found') {
    if (!planResult.actions.length) return { type: 'finish', output: fields(output), state };
    const action = usable.find(({ id }) => id === planResult.actions[0]);
    state.awaiting = action.id;
    state.spent += action.cost;
    return { type: action.type, name: action.name, input: fields(action.input), state };
  }
  if (planResult.status === 'limit') return { type: 'pause', reason: 'search-limit' };
  if (turnsLeft <= 1 || state.spent === costLimit) return { type: 'pause', reason: 'budget' };
  return { type: 'pause', reason: available.length < models.length ? 'scope' : 'unreachable' };
}
