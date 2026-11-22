import { keysAre } from '../backup-records.js';
import { boundedJson, isSlug, platformError, same } from './contracts.js';
import { validatePackageManifest } from './packages.js';
import { validateValue } from './schemas.js';

export function composeAgentPackage({ manifest, operation, steps, output } = {}) {
  const fail = (message) => { throw platformError('WORKFLOW', message); };
  if (!manifest || !isSlug(operation) || !Object.hasOwn(manifest.operations ?? {}, operation) ||
      !Array.isArray(steps) || !steps.length || steps.length > 12 || !boundedJson({ steps, output }, 16384)) {
    fail('choose one operation and one to twelve typed workflow steps');
  }
  const contract = manifest.operations[operation];
  const available = new Map();
  const integer = (max) => ({ type: 'integer', min: 0, max });
  const object = (properties, required) => ({ type: 'object', properties, required });
  function bindingSchema(binding, target) {
    if (keysAre(binding, ['value'])) {
      if (!target) fail('a condition must read a declared field');
      validateValue(target, binding.value, 'constant binding');
      return target;
    }
    const source = keysAre(binding, ['input']) ? { schema: contract.input, field: binding.input }
      : keysAre(binding, ['step', 'field']) && { schema: available.get(binding.step), field: binding.field };
    const schema = source?.schema;
    if (schema?.type !== 'object' || !schema.required.includes(source.field) ||
        !Object.hasOwn(schema.properties, source.field)) fail('bind a required input or an earlier unconditional output field');
    if (target && !same(schema.properties[source.field], target)) fail('the binding must match the exact type of the permitted field');
    return schema.properties[source.field];
  }
  function validateFields(schema, bindings) {
    if (schema?.type !== 'object' || !bindings || typeof bindings !== 'object' || Array.isArray(bindings) ||
        schema.required.some((key) => !Object.hasOwn(bindings, key))) fail('supply bindings for the required object fields');
    for (const [key, binding] of Object.entries(bindings)) {
      if (!Object.hasOwn(schema.properties, key)) fail('a binding names a field outside the approved operation');
      bindingSchema(binding, schema.properties[key]);
    }
  }
  const known = new Set();
  for (const step of steps) {
    if (!keysAre(step, ['id', 'type', 'name', 'input', ...(step?.when === undefined ? [] : ['when'])]) ||
        !isSlug(step.id) || Object.hasOwn(Object.prototype, step.id) || known.has(step.id) ||
        !['command', 'delegate'].includes(step.type)) fail('use unique step IDs and declared command or delegate operations');
    known.add(step.id);
    const operations = step.type === 'delegate' ? manifest.delegates : manifest.commands;
    const spec = Object.hasOwn(operations ?? {}, step.name) && operations[step.name];
    if (!spec) fail('the step operation is absent from the package contract');
    validateFields(spec.input, step.input);
    if (step.when !== undefined) {
      if (!keysAre(step.when, ['binding', 'equals'])) fail('compare a declared field with a constant value');
      const schema = bindingSchema(step.when.binding);
      if (!['boolean', 'integer', 'string'].includes(schema.type)) fail('conditions compare scalar fields');
      validateValue(schema, step.when.equals, 'condition value');
    } else {
      available.set(step.id, spec.output);
    }
  }
  validateFields(contract.output, output);
  const compiled = { ...manifest, role: 'agent', operations: { [operation]: contract }, state: object({
    index: integer(steps.length), previous: integer(steps.length),
    results: object(Object.fromEntries(available), []),
  }, ['index', 'previous', 'results']) };
  validatePackageManifest(compiled);
  if (compiled.limits.turns <= steps.length) fail('allow enough turns for each step and an approved result');
  const source = `function main({ input, state, last }) {
  const steps = ${JSON.stringify(steps)};
  const output = ${JSON.stringify(output)};
  const results = { ...state.results };
  if (state.previous > 0) {
    const previous = steps[state.previous - 1];
    if (!previous.when) results[previous.id] = last.output;
  }
  const value = (binding) => Object.hasOwn(binding, 'value') ? binding.value
    : Object.hasOwn(binding, 'input') ? input[binding.input] : results[binding.step][binding.field];
  const fields = (bindings) => Object.fromEntries(Object.entries(bindings).map(([key, binding]) => [key, value(binding)]));
  for (let index = state.index; index < steps.length; index++) {
    const step = steps[index];
    if (step.when && value(step.when.binding) !== step.when.equals) continue;
    return { type: step.type, name: step.name, input: fields(step.input),
      state: { index: index + 1, previous: index + 1, results } };
  }
  return { type: 'finish', output: fields(output), state: { index: steps.length, previous: 0, results } };
}`;
  return { manifest: compiled, source, initialState: { index: 0, previous: 0, results: {} } };
}
