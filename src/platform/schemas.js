// Version 1 typed values for SDK operation, state, command, and checkpoint contracts.
// Only finite JSON shapes are accepted: bounded strings, safe integers, booleans,
// bounded arrays, and closed objects nested at most six levels deep.
import { StationError } from '../station.js';

const MAX_DEPTH = 6;
const MAX_STRING = 4096;
const MAX_ITEMS = 64;
const MAX_PROPERTIES = 32;
// Shared sub-schemas are legal in JavaScript callers, so bound the total walk as well.
const MAX_NODES = 2048;
const PROPERTY_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const SHAPES = new Map([
  ['string', ['type', 'maxLength']],
  ['integer', ['type', 'min', 'max']],
  ['boolean', ['type']],
  ['array', ['type', 'items', 'maxItems']],
  ['object', ['type', 'properties', 'required']],
]);

function fail(label, message) {
  return new StationError('SCHEMA', `${label} ${message}`);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// A schema record must survive a JSON round trip unchanged: only enumerable,
// string-keyed data properties, and arrays without holes or extra fields.
const INDEX = /^(?:0|[1-9][0-9]*)$/;
function hasOnlyDataProperties(value) {
  const array = Array.isArray(value);
  let indexes = 0;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') return false;
    if (array && key === 'length') continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) return false;
    if (array) {
      if (!INDEX.test(key) || Number(key) >= value.length) return false;
      indexes += 1;
    }
  }
  return !array || indexes === value.length;
}

function hasExactKeys(value, keys) {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

// Reject __proto__, constructor, prototype, and every other inherited Object member.
function isPropertyName(name) {
  return typeof name === 'string' && PROPERTY_NAME.test(name) && name !== 'prototype' && !(name in Object.prototype);
}

function isLimit(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function checkSchema(schema, label, depth, budget) {
  if (depth > MAX_DEPTH) throw fail(label, `nests deeper than ${MAX_DEPTH} levels`);
  budget.nodes += 1;
  if (budget.nodes > MAX_NODES) throw fail(label, `exceeds ${MAX_NODES} schema nodes`);
  if (!isPlainObject(schema) || !hasOnlyDataProperties(schema) ||
      typeof schema.type !== 'string' || !SHAPES.has(schema.type)) {
    throw fail(label, 'must be a string, integer, boolean, array, or object schema');
  }
  if (!hasExactKeys(schema, SHAPES.get(schema.type))) {
    throw fail(label, `has unexpected fields for a ${schema.type} schema`);
  }
  switch (schema.type) {
    case 'string':
      if (!isLimit(schema.maxLength, 1, MAX_STRING)) {
        throw fail(label, `maxLength must be an integer from 1 to ${MAX_STRING}`);
      }
      return;
    case 'integer':
      if (!Number.isSafeInteger(schema.min) || !Number.isSafeInteger(schema.max) || schema.min > schema.max) {
        throw fail(label, 'min and max must be safe integers with min no greater than max');
      }
      return;
    case 'boolean':
      return;
    case 'array':
      if (!isLimit(schema.maxItems, 1, MAX_ITEMS)) {
        throw fail(label, `maxItems must be an integer from 1 to ${MAX_ITEMS}`);
      }
      checkSchema(schema.items, `${label}.items`, depth + 1, budget);
      return;
    case 'object': {
      const { properties, required } = schema;
      if (!isPlainObject(properties) || !hasOnlyDataProperties(properties)) {
        throw fail(label, 'properties must be an object of plain data fields');
      }
      const names = Object.keys(properties);
      if (names.length > MAX_PROPERTIES) throw fail(label, `declares more than ${MAX_PROPERTIES} properties`);
      for (const name of names) {
        if (!isPropertyName(name)) throw fail(label, 'declares a reserved or invalid property name');
        checkSchema(properties[name], `${label}.${name}`, depth + 1, budget);
      }
      if (!Array.isArray(required) || required.length > names.length || !hasOnlyDataProperties(required) ||
          new Set(required).size !== required.length ||
          !required.every((name) => typeof name === 'string' && Object.hasOwn(properties, name))) {
        throw fail(label, 'required must list unique declared property names');
      }
      return;
    }
    default:
      throw fail(label, 'has an unsupported type');
  }
}

function checkValue(schema, value, label) {
  switch (schema.type) {
    case 'string':
      if (typeof value !== 'string' || value.length > schema.maxLength) {
        throw fail(label, `must be a string of at most ${schema.maxLength} characters`);
      }
      return;
    case 'integer':
      if (!Number.isSafeInteger(value) || value < schema.min || value > schema.max) {
        throw fail(label, `must be an integer from ${schema.min} to ${schema.max}`);
      }
      return;
    case 'boolean':
      if (typeof value !== 'boolean') throw fail(label, 'must be a boolean');
      return;
    case 'array':
      if (!Array.isArray(value) || value.length > schema.maxItems) {
        throw fail(label, `must be an array of at most ${schema.maxItems} items`);
      }
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.hasOwn(value, index)) throw fail(label, 'must not be sparse');
        checkValue(schema.items, value[index], `${label}[${index}]`);
      }
      return;
    case 'object': {
      if (!isPlainObject(value)) throw fail(label, 'must be a plain object');
      const keys = Object.keys(value);
      for (const key of keys) {
        if (!Object.hasOwn(schema.properties, key)) {
          throw fail(label, `has an undeclared field ${JSON.stringify(key.slice(0, 64))}`);
        }
      }
      for (const name of schema.required) {
        if (!Object.hasOwn(value, name)) throw fail(label, `is missing the required field ${JSON.stringify(name)}`);
      }
      for (const key of keys) checkValue(schema.properties[key], value[key], `${label}.${key}`);
      return;
    }
    default:
      throw fail(label, 'has an unsupported type');
  }
}

export function validateSchema(schema) {
  checkSchema(schema, 'schema', 1, { nodes: 0 });
  return schema;
}

export function validateValue(schema, value, label = 'value') {
  validateSchema(schema);
  checkValue(schema, value, typeof label === 'string' && label !== '' ? label.slice(0, 120) : 'value');
  return value;
}
