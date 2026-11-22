import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findPlan } from '../src/platform/planner-search.js';

function plan(overrides) {
  return findPlan({
    facts: {},
    goal: {},
    actions: [],
    maxSteps: 8,
    maxCost: 100,
    maxStates: 256,
    ...overrides,
  });
}

function act(id, cost, requires, effects) {
  return { id, cost, requires, effects };
}

function found(actions, cost) {
  return { status: 'found', actions, cost };
}

const unreachable = { status: 'unreachable', actions: [], cost: null };
const limit = { status: 'limit', actions: [], cost: null };

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

test('a goal already satisfied by the facts needs zero steps', () => {
  assert.deepEqual(
    plan({ facts: { ready: true }, goal: { ready: true }, maxSteps: 0, maxStates: 1 }),
    found([], 0),
  );
  assert.deepEqual(
    plan({ facts: { ready: false }, goal: { ready: false }, maxSteps: 0, maxStates: 1 }),
    found([], 0),
  );
  assert.deepEqual(plan({ facts: { ready: true }, goal: {}, maxSteps: 0, maxStates: 1 }), found([], 0));
});

test('an atom no action can set is unreachable', () => {
  const actions = [act('noop', 1, {}, { other: true })];
  assert.deepEqual(plan({ goal: { done: true }, actions }), unreachable);
});

test('false is distinct from unknown in requirements and goals', () => {
  const open = act('open', 1, { locked: false }, { open: true });
  assert.deepEqual(plan({ facts: {}, goal: { open: true }, actions: [open] }), unreachable);
  assert.deepEqual(plan({ facts: { locked: true }, goal: { open: true }, actions: [open] }), unreachable);
  assert.deepEqual(plan({ facts: { locked: false }, goal: { open: true }, actions: [open] }), found(['open'], 1));

  const inspect = act('inspect', 2, {}, { locked: false });
  assert.deepEqual(plan({ facts: {}, goal: { locked: false }, actions: [] }), unreachable);
  assert.deepEqual(plan({ facts: {}, goal: { locked: false }, actions: [inspect] }), found(['inspect'], 2));
  assert.deepEqual(plan({ facts: {}, goal: { open: true }, actions: [inspect, open] }), found(['inspect', 'open'], 3));
});

test('null effects forget observations instead of setting them false', () => {
  const write = act('write', 1, {}, { written: true, verified: null });
  const verify = act('verify', 1, { written: true }, { verified: true });
  assert.deepEqual(
    plan({ facts: { verified: true }, goal: { written: true, verified: true }, actions: [write, verify] }),
    found(['write', 'verify'], 2),
  );

  const forget = act('forget', 1, {}, { verified: null });
  assert.deepEqual(plan({ facts: { verified: true }, goal: { verified: false }, actions: [forget] }), unreachable);

  const needsUnknownFalse = act('finish', 1, { verified: false }, { done: true });
  assert.deepEqual(
    plan({ facts: { verified: true }, goal: { done: true }, actions: [forget, needsUnknownFalse] }),
    unreachable,
  );
});

test('least cost wins over fewer steps', () => {
  const actions = [
    act('direct', 5, {}, { done: true }),
    act('prepare', 1, {}, { prepared: true }),
    act('complete', 1, { prepared: true }, { done: true }),
  ];
  assert.deepEqual(plan({ goal: { done: true }, actions }), found(['prepare', 'complete'], 2));
});

test('fewer steps break cost ties before action order', () => {
  const actions = [
    act('half', 1, {}, { half: true }),
    act('rest', 1, { half: true }, { done: true }),
    act('whole', 2, {}, { done: true }),
  ];
  assert.deepEqual(plan({ goal: { done: true }, actions }), found(['whole'], 2));
});

test('input action order breaks remaining ties', () => {
  const a = act('a', 1, {}, { a: true });
  const b = act('b', 1, {}, { b: true });
  assert.deepEqual(plan({ goal: { a: true, b: true }, actions: [a, b] }), found(['a', 'b'], 2));
  assert.deepEqual(plan({ goal: { a: true, b: true }, actions: [b, a] }), found(['b', 'a'], 2));

  const viaA = [act('setA', 1, {}, { a: true }), act('finishA', 1, { a: true }, { done: true })];
  const viaB = [act('setB', 1, {}, { b: true }), act('finishB', 1, { b: true }, { done: true })];
  assert.deepEqual(
    plan({ goal: { done: true }, actions: [viaA[0], viaB[0], viaA[1], viaB[1]] }),
    found(['setA', 'finishA'], 2),
  );
  assert.deepEqual(
    plan({ goal: { done: true }, actions: [viaB[0], viaA[0], viaA[1], viaB[1]] }),
    found(['setB', 'finishB'], 2),
  );
});

test('action order ties are resolved even when the earlier path is found later', () => {
  // X is cheaper to start, so its branch expands first, but Y comes first in
  // the input and both complete plans cost 3 in 2 steps to the same facts.
  const actions = [
    act('Y', 2, {}, { y: true }),
    act('X', 1, {}, { x: true }),
    act('FY', 1, { y: true }, { y: null, done: true }),
    act('FX', 2, { x: true }, { x: null, done: true }),
  ];
  assert.deepEqual(plan({ goal: { done: true }, actions }), found(['Y', 'FY'], 3));
});

test('cheaper-longer and more expensive-shorter paths to the same facts both survive', () => {
  // step1..step3 reach {x} for cost 3 in 3 turns; jump reaches {x} for cost 5
  // in 1 turn. Finishing from {x} takes 2 more turns.
  const actions = [
    act('step1', 1, {}, { p: true }),
    act('step2', 1, { p: true }, { q: true }),
    act('step3', 1, { q: true }, { x: true, p: null, q: null }),
    act('jump', 5, {}, { x: true }),
    act('finishA', 1, { x: true }, { y: true }),
    act('finishB', 1, { y: true }, { done: true }),
  ];
  const goal = { done: true };
  assert.deepEqual(
    plan({ goal, actions, maxSteps: 5 }),
    found(['step1', 'step2', 'step3', 'finishA', 'finishB'], 5),
  );
  assert.deepEqual(plan({ goal, actions, maxSteps: 4 }), found(['jump', 'finishA', 'finishB'], 7));
  assert.deepEqual(plan({ goal, actions, maxSteps: 2 }), unreachable);
});

test('maxSteps caps the number of turns', () => {
  const actions = [
    act('one', 1, {}, { one: true }),
    act('two', 1, { one: true }, { two: true }),
    act('three', 1, { two: true }, { done: true }),
  ];
  assert.deepEqual(plan({ goal: { done: true }, actions, maxSteps: 2 }), unreachable);
  assert.deepEqual(plan({ goal: { done: true }, actions, maxSteps: 3 }), found(['one', 'two', 'three'], 3));
});

test('maxCost caps total cost inclusively', () => {
  const actions = [
    act('one', 1, {}, { one: true }),
    act('two', 2, { one: true }, { done: true }),
  ];
  assert.deepEqual(plan({ goal: { done: true }, actions, maxCost: 2 }), unreachable);
  assert.deepEqual(plan({ goal: { done: true }, actions, maxCost: 3 }), found(['one', 'two'], 3));

  const withDetour = [act('cheapLong', 1, {}, { half: true }), act('rest', 1, { half: true }, { done: true }), act('pricey', 4, {}, { done: true })];
  assert.deepEqual(plan({ goal: { done: true }, actions: withDetour, maxCost: 3, maxSteps: 1 }), unreachable);
});

test('maxStates counts the initial state', () => {
  const actions = [act('finish', 1, {}, { done: true })];
  assert.deepEqual(plan({ goal: { done: true }, actions, maxStates: 1 }), limit);
  assert.deepEqual(plan({ goal: { done: true }, actions, maxStates: 2 }), found(['finish'], 1));
  assert.deepEqual(plan({ goal: { done: true }, actions: [], maxStates: 1 }), unreachable);
});

test('maxStates reports limit when a discarded state could lead to a better plan', () => {
  // States: {}, {c}, {g}, {c, g}. The best plan needs all four.
  const actions = [
    act('cheap', 1, {}, { c: true }),
    act('cheapGoal', 1, { c: true }, { g: true }),
    act('expensiveGoal', 5, {}, { g: true }),
  ];
  assert.deepEqual(plan({ goal: { g: true }, actions, maxStates: 3 }), limit);
  assert.deepEqual(plan({ goal: { g: true }, actions, maxStates: 4 }), found(['cheap', 'cheapGoal'], 2));
});

test('maxStates still returns a plan that ranks ahead of every discarded state', () => {
  const actions = [act('finish', 1, {}, { done: true }), act('detour', 5, {}, { other: true })];
  assert.deepEqual(plan({ goal: { done: true }, actions, maxStates: 2 }), found(['finish'], 1));
});

test('maxStates bounds a large search', () => {
  const actions = [];
  const goal = {};
  for (let i = 0; i < 20; i += 1) {
    actions.push(act(`set${i}`, 1, {}, { [`a${i}`]: true }));
    goal[`a${i}`] = true;
  }
  assert.deepEqual(plan({ goal, actions, maxSteps: 20, maxStates: 256 }), limit);
});

test('inputs are not mutated and results are deterministic', () => {
  const input = deepFreeze({
    facts: { verified: true, locked: false },
    goal: { written: true, verified: true },
    actions: [
      { id: 'write', cost: 2, requires: { locked: false }, effects: { written: true, verified: null } },
      { id: 'verify', cost: 1, requires: { written: true }, effects: { verified: true } },
      { id: 'lock', cost: 1, requires: {}, effects: { locked: true } },
    ],
    maxSteps: 4,
    maxCost: 10,
    maxStates: 256,
  });
  const snapshot = structuredClone(input);
  const first = findPlan(input);
  const second = findPlan(input);
  assert.deepEqual(first, found(['write', 'verify'], 3));
  assert.deepEqual(second, first);
  assert.deepEqual(input, snapshot);
});

test('findPlan source runs without module scope', () => {
  const source = findPlan.toString();
  assert.match(source, /^function findPlan\(/);
  const embedded = new Function(`"use strict"; return (${source});`)();
  const actions = [
    act('write', 1, {}, { written: true, verified: null }),
    act('verify', 1, { written: true }, { verified: true }),
  ];
  const input = { facts: { verified: true }, goal: { written: true, verified: true }, actions, maxSteps: 4, maxCost: 10, maxStates: 16 };
  assert.deepEqual(embedded(input), findPlan(input));
  assert.deepEqual(embedded(input), found(['write', 'verify'], 2));
});
