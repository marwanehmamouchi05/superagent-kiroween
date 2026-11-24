import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createProject,
  draftIntent,
  recordProjectEntry,
  retrieveProjectContext,
  prepareProjectHandoff,
  WORKSPACE_CONTEXT_PROFILES,
} from '../src/workspace/context.js';

const OWNER = { kind: 'owner', ref: 'support-tests' };
const PROJECT = { kind: 'project' };
const PRIVATE = { kind: 'mission', id: 't1' };
const open = () => createProject({ id: 'support-demo', title: 'Support demo' });
const add = (project, entry) =>
  recordProjectEntry(project, { expectedRevision: project.revision,
    entry: { kind: 'evidence', source: OWNER, scope: PROJECT, ...entry } }).project;
const context = (project, extra = {}, options) => retrieveProjectContext(project, { query: 'claim', ...extra }, options);
const task = 'Verify the claim';
const intent = { id: 'goal', kind: 'intent', text: task, brief: draftIntent({ request: task, mode: 'test' }) };
const handoff = (project) => prepareProjectHandoff(add(project, intent), { task }).context;

const text = (id) => `claim ${id} observed`;
const ev = (id, extra = {}) => ({ id, text: text(id), ...extra });
const shown = (result, id) => result.entries.some((entry) => entry.id === id);

async function build(entries) {
  let project = open();
  for (const entry of entries) project = add(project, entry);
  return project;
}

test('support is kept in supplied order; records without it carry no support key', async () => {
  const project = await build([ev('a'), ev('b'), ev('c'), ev('d', { support: [['b', 'a'], ['c']] })]);
  const json = JSON.stringify(await context(project));
  assert.match(json, /"support":\[\["b","a"\],\["c"\]\]/);
  assert.equal(json.match(/"support"/g).length, 1);
  assert.match(json, /supported by b, a/);
});

test('a correction invalidates dependants; the replacement supports only what cites it', async () => {
  const project = await build([
    ev('a'),
    ev('b', { support: [['a']] }),
    ev('a2', { supersedes: 'a' }),
    ev('c', { support: [['a2']] }),
  ]);
  for (const result of [await context(project), await handoff(project)]) {
    assert.equal(shown(result, 'a'), false);
    assert.equal(shown(result, 'b'), false);
    assert.ok(shown(result, 'a2'));
    assert.ok(shown(result, 'c'));
  }
});

test('invalidation is transitive while an independent alternative survives', async () => {
  const project = await build([
    ev('a'),
    ev('x'),
    ev('b', { support: [['a']] }),
    ev('c', { support: [['b']] }),
    ev('d', { support: [['b'], ['x']] }),
    ev('a2', { supersedes: 'a' }),
  ]);
  const result = await context(project);
  assert.equal(shown(result, 'b'), false);
  assert.equal(shown(result, 'c'), false);
  assert.ok(shown(result, 'd'));
  assert.match(JSON.stringify(result), /supported by x/);
});

test('every member of an alternative must be live; any live alternative is enough', async () => {
  const history = [
    ev('a'),
    ev('b'),
    ev('c'),
    ev('all', { support: [['a', 'b']] }),
    ev('any', { support: [['a', 'b'], ['c']] }),
  ];
  assert.match(JSON.stringify(await context(await build(history))), /supported by a, b/);

  const result = await context(await build([...history, ev('b2', { supersedes: 'b' })]));
  assert.equal(shown(result, 'all'), false);
  assert.ok(shown(result, 'any'));
  assert.match(JSON.stringify(result), /supported by c/);
});

test('ordinary links stay descriptive and are not support', async () => {
  const project = await build([ev('a'), ev('b', { links: ['a'] }), ev('a2', { supersedes: 'a' })]);
  const result = await context(project);
  assert.ok(shown(result, 'b'));
  assert.doesNotMatch(JSON.stringify(result), /supported by/);
});

test('support obeys the link scope rule', async () => {
  const project = await build([ev('secret', { scope: PRIVATE })]);
  await assert.rejects(async () => add(project, ev('leak', { support: [['secret']] })), { code: 'SCOPE_MISMATCH' });
});

test('support shape is strict', async () => {
  const project = await build([ev('a'), ev('b')]);
  const sparseGroup = [];
  sparseGroup[1] = 'a';
  const cases = [
    [null, 'INVALID_INPUT'],
    [undefined, 'INVALID_INPUT'],
    [[], 'INVALID_INPUT'],
    ['a', 'INVALID_INPUT'],
    [['a'], 'INVALID_INPUT'],
    [[[]], 'INVALID_INPUT'],
    [[sparseGroup], 'INVALID_INPUT'],
    [[, ['a']], 'INVALID_INPUT'], // eslint-disable-line no-sparse-arrays
    [[['a', 'a']], 'INVALID_INPUT'],
    [[['a', 'b'], ['b', 'a']], 'INVALID_INPUT'],
    [[['a'], ['b'], ['a', 'b'], ['a'], ['b']], 'LIMIT_EXCEEDED'],
    [[['a', 'b', 'a', 'b', 'a']], 'LIMIT_EXCEEDED'],
    [[['missing']], 'DANGLING_LINK'],
    [[['bad14']], 'DANGLING_LINK'], // self reference
    [[['later']], 'DANGLING_LINK'], // forward reference
  ];
  for (const [index, [support, code]] of cases.entries()) {
    await assert.rejects(async () => add(project, ev(`bad${index}`, { support })), { code }, `case ${index}`);
  }
  const withLater = add(project, ev('later'));
  await assert.rejects(
    async () => add(project, { id: 'goal', kind: 'intent', text: 'claim goal', support: [['a']] }),
    { message: /support is only allowed on evidence/ },
  );
  const result = await context(withLater);
  assert.ok(shown(result, 'a') && shown(result, 'b') && shown(result, 'later'));
});

test('only live evidence reaches the semantic ranker, in append order', async () => {
  const project = await build([
    ev('a'),
    ev('b', { support: [['a']] }),
    ev('x'),
    ev('y', { support: [['x']] }),
    ev('private', { scope: PRIVATE }),
    ev('a2', { supersedes: 'a' }),
  ]);
  const documents = [];
  const semanticRanker = {
    rank: ({ documents: docs }) => {
      documents.push(...docs);
      return docs.map(() => 1);
    },
  };
  await context(project, { profile: WORKSPACE_CONTEXT_PROFILES.semantic }, { semanticRanker });
  assert.deepEqual(documents, [text('x'), text('y'), text('a2')]);
});

test('stored dependency metadata is validated when loading a project', async () => {
  const project = structuredClone(await build([ev('a'), ev('b', { support: [['a']] })]));
  project.entries[1].support = [['unknown']];
  assert.throws(() => context(project), { code: 'INVALID_PROJECT' });
});

test('a superseded pinned intent remains readable while a finding loses its premise', async () => {
  const project = await build([
    intent,
    ev('old-finding', { support: [[intent.id]] }),
    { ...intent, id: 'revised-goal', supersedes: intent.id },
  ]);
  const result = prepareProjectHandoff(project, { task, intentId: intent.id });
  assert.equal(result.intent.id, intent.id);
  assert.equal(result.intent.status, 'superseded');
  assert.equal(shown(result.context, 'old-finding'), false);
});
