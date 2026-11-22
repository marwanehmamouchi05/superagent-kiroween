import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createApplicationHost } from '../src/platform/application-host.js';
import { createDurableApplicationHost } from '../src/platform/durable-application-host.js';
import { canonical } from '../src/station.js';

const KIB = 1024;
const PROJECT = 'apollo';
const actor = {
  agentId: '11111111-1111-4111-8111-111111111111',
  missionId: '22222222-2222-4222-8222-222222222222',
  packageDigest: 'a'.repeat(64),
};
const otherActor = { ...actor, missionId: '33333333-3333-4333-8333-333333333333' };
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const opKey = (label) => sha256(`op:${label}`);

function randomText(seed, length) {
  let text = '';
  let block = seed;
  while (text.length < length) {
    block = sha256(block);
    text += block;
  }
  return text.slice(0, length);
}

const countSchema = { type: 'object', required: ['count'], properties: { count: { type: 'integer', min: 0, max: 1000000 } } };
const dataSchema = {
  type: 'object',
  required: ['title', 'notes', 'count'],
  properties: {
    title: { type: 'string', maxLength: 200 },
    notes: { type: 'array', maxItems: 64, items: { type: 'string', maxLength: 4096 } },
    count: { type: 'integer', min: 0, max: 1000000 },
  },
};
const commands = {
  'add-note': {
    mode: 'write',
    input: { type: 'object', required: ['text'], properties: { text: { type: 'string', maxLength: 4096 } } },
    output: countSchema,
    apply: ({ data, input }) => ({
      data: { ...data, notes: [...data.notes, input.text].slice(-64), count: data.count + 1 },
      output: { count: data.count + 1 },
      event: `Added note ${data.count + 1}`,
    }),
  },
  'set-note': {
    mode: 'write',
    input: {
      type: 'object',
      required: ['index', 'text'],
      properties: { index: { type: 'integer', min: 0, max: 63 }, text: { type: 'string', maxLength: 4096 } },
    },
    output: countSchema,
    apply: ({ data, input }) => {
      if (input.index >= data.notes.length) throw new Error('no such note');
      const notes = [...data.notes];
      notes[input.index] = input.text;
      return { data: { ...data, notes, count: data.count + 1 }, output: { count: data.count + 1 }, event: `Edited note ${input.index}` };
    },
  },
};
const initialData = { title: 'Apollo', notes: [], count: 0 };

function config(stateDir, overrides = {}) {
  return { id: 'notebook', version: '1.0.0', stateDir, dataSchema, projects: { [PROJECT]: initialData }, commands, ...overrides };
}

const request = (label, text, extra = {}) => ({
  project: PROJECT, command: 'add-note', key: opKey(label), input: { text }, actor, ...extra,
});

// Each test gets a private root; hosts are closed before the directory is removed.
function workspace(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'superagent-durable-'));
  const hosts = [];
  t.after(() => {
    for (const host of hosts) host.close?.();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
  });
  return {
    dir: (name) => path.join(root, name),
    open(name, overrides) {
      const host = createDurableApplicationHost(config(path.join(root, name), overrides));
      hosts.push(host);
      return host;
    },
  };
}

// A fetchObject backed by another host, optionally restricted to a digest list.
function serve(source, allowed = null) {
  const fetched = [];
  const fetchObject = async (digest) => {
    if (allowed && !allowed.includes(digest)) throw new Error('not offered');
    fetched.push(digest);
    return source.readObject(PROJECT, digest);
  };
  return { fetchObject, fetched };
}

function assertCompact(checkpoint, revision) {
  assert.deepEqual(Object.keys(checkpoint), ['type', 'version', 'app', 'project', 'revision', 'head']);
  assert.equal(checkpoint.type, 'superagent-app-checkpoint');
  assert.equal(checkpoint.version, 2);
  assert.deepEqual(checkpoint.app, { id: 'notebook', version: '1.0.0' });
  assert.equal(checkpoint.project, PROJECT);
  assert.equal(checkpoint.revision, revision);
  assert.match(checkpoint.head, /^[0-9a-f]{64}$/);
  assert.ok(Buffer.byteLength(JSON.stringify(checkpoint)) < 256);
}

test('the durable host keeps the v1 descriptor and request validation', (t) => {
  const space = workspace(t);
  const durable = space.open('durable');
  const v1 = createApplicationHost(config(space.dir('v1')));
  assert.deepEqual(durable.describe(), v1.describe());
  assertCompact(durable.checkpoint(PROJECT), 0);
  assert.throws(() => durable.checkpoint('other'), { code: 'APP_PROJECT' });
  return Promise.all([
    assert.rejects(durable.execute({ ...request('bad', 'x'), key: 'A'.repeat(64) }), { code: 'APP_COMMAND' }),
    assert.rejects(durable.execute({ ...request('bad', 'x'), actor: { ...actor, extra: 1 } }), { code: 'APP_COMMAND' }),
    assert.rejects(durable.execute({ ...request('bad', 'x'), command: 'missing' }), { code: 'APP_COMMAND' }),
  ]);
});

test('300 sequential edits persist with receipts and compact checkpoints, and retries survive restart', { timeout: 120000 }, async (t) => {
  const space = workspace(t);
  let host = space.open('store');
  let last;
  for (let index = 1; index <= 300; index += 1) {
    last = await host.execute(request(index, `note ${index}`));
    assert.equal(last.cached, false);
    assert.deepEqual(last.output, { count: index });
  }
  assertCompact(last.snapshot, 300);
  assert.deepEqual(host.checkpoint(PROJECT), last.snapshot);

  const view = host.snapshot(PROJECT);
  assert.deepEqual(Object.keys(view), ['data', 'revision', 'receipts', 'events']);
  assert.equal(view.revision, 300);
  assert.equal(view.data.count, 300);
  assert.equal(view.data.notes.at(-1), 'note 300');
  assert.ok(view.receipts.length > 0 && view.receipts.length <= 32);
  assert.equal(view.receipts.at(-1).key, opKey(300));
  assert.deepEqual(view.events.at(-1), { revision: 300, key: opKey(300), summary: 'Added note 300' });
  assert.deepEqual(host.receipt(PROJECT, opKey(1)).output, { count: 1 });
  assert.equal(host.receipt(PROJECT, opKey('never')), null);

  host.close();
  assert.throws(() => host.checkpoint(PROJECT), { code: 'APP_CLOSED' });
  host = space.open('store');
  assert.deepEqual(host.checkpoint(PROJECT), last.snapshot);
  const retried = await host.execute(request(150, 'note 150'));
  assert.equal(retried.cached, true);
  assert.deepEqual(retried.output, { count: 150 });
  assert.deepEqual(retried.snapshot, last.snapshot);
  await assert.rejects(host.execute(request(150, 'different')), { code: 'APP_CONFLICT' });
  await assert.rejects(host.execute(request(150, 'note 150', { actor: otherActor })), { code: 'APP_CONFLICT' });
  assert.equal(host.checkpoint(PROJECT).revision, 300);
});

test('project data beyond 48 KiB transfers cold and then as a delta with retained receipts', { timeout: 60000 }, async (t) => {
  const space = workspace(t);
  const source = space.open('source');
  for (let index = 0; index < 64; index += 1) await source.execute(request(index, randomText(`note-${index}`, 4000)));
  const first = source.checkpoint(PROJECT);
  assertCompact(first, 64);
  assert.ok(Buffer.byteLength(JSON.stringify(source.snapshot(PROJECT).data)) > 200 * KIB);

  const full = source.objectsSince(PROJECT, first);
  assert.equal(new Set(full).size, full.length);
  for (const digest of full) {
    const bytes = source.readObject(PROJECT, digest);
    assert.ok(Buffer.isBuffer(bytes) && bytes.length <= 48 * KIB);
    assert.equal(sha256(bytes), digest);
  }

  const replica = space.open('replica');
  const cold = serve(source, full);
  assert.deepEqual(await replica.restore(PROJECT, first, cold.fetchObject), first);
  assert.ok(cold.fetched.length > 0 && cold.fetched.every((digest) => full.includes(digest)));
  assert.deepEqual(replica.snapshot(PROJECT), source.snapshot(PROJECT));

  const edit = { project: PROJECT, command: 'set-note', key: opKey('edit'), input: { index: 10, text: randomText('edit', 3000) }, actor };
  await source.execute(edit);
  const second = source.checkpoint(PROJECT);
  const delta = source.objectsSince(PROJECT, second, first);
  const bytesOf = (list) => list.reduce((sum, digest) => sum + source.readObject(PROJECT, digest).length, 0);
  assert.ok(delta.length < full.length / 2, `delta ${delta.length} of ${full.length} objects`);
  assert.ok(bytesOf(delta) < bytesOf(full) / 3, `delta ${bytesOf(delta)} of ${bytesOf(full)} bytes`);
  assert.ok(delta.includes(second.head));

  const warm = serve(source, delta);
  assert.deepEqual(await replica.restore(PROJECT, second, warm.fetchObject), second);
  assert.ok(warm.fetched.every((digest) => delta.includes(digest)));
  assert.deepEqual(replica.snapshot(PROJECT).data, source.snapshot(PROJECT).data);
  assert.deepEqual(replica.receipt(PROJECT, opKey(0)), source.receipt(PROJECT, opKey(0)));
  assert.deepEqual(replica.receipt(PROJECT, opKey('edit')).output, { count: 65 });
  assert.deepEqual(replica.objectsSince(PROJECT, second, first).sort(), [...delta].sort());

  const retried = await replica.execute(edit);
  assert.equal(retried.cached, true);
  assert.deepEqual(retried.snapshot, second);
  assert.throws(() => source.objectsSince(PROJECT, first, second), { code: 'APP_DIVERGED' });
  assert.throws(() => source.objectsSince(PROJECT, { ...second, head: 'b'.repeat(64) }), { code: 'APP_SNAPSHOT' });
});

test('restore rejects mutated or oversized objects, rollback, divergence, and unrelated roots', { timeout: 60000 }, async (t) => {
  const space = workspace(t);
  const source = space.open('source');
  const rootCheckpoint = source.checkpoint(PROJECT);
  await source.execute(request(1, 'one'));
  const one = source.checkpoint(PROJECT);
  await source.execute(request(2, 'two'));
  const two = source.checkpoint(PROJECT);
  const objects = source.objectsSince(PROJECT, two);
  const replica = space.open('replica');

  const mutate = (target) => async (digest) => {
    const bytes = Buffer.from(source.readObject(PROJECT, digest));
    if (digest === target) bytes[bytes.length - 2] ^= 1;
    return bytes;
  };
  for (const digest of objects) {
    await assert.rejects(replica.restore(PROJECT, two, mutate(digest)), { code: 'APP_OBJECT' });
  }
  await assert.rejects(replica.restore(PROJECT, two, async () => Buffer.alloc(48 * KIB + 1)), { code: 'APP_OBJECT' });
  await assert.rejects(replica.restore(PROJECT, two, async () => 'text'), { code: 'APP_OBJECT' });
  assert.deepEqual(replica.checkpoint(PROJECT), rootCheckpoint);

  // A forged head with a valid digest that points the real commit at other data.
  const [rootHead] = source.objectsSince(PROJECT, rootCheckpoint);
  const realHead = JSON.parse(source.readObject(PROJECT, two.head));
  const forged = Buffer.from(canonical({ ...realHead, data: JSON.parse(source.readObject(PROJECT, rootHead)).data }));
  const forgedCheckpoint = { ...two, head: sha256(forged) };
  await assert.rejects(replica.restore(PROJECT, forgedCheckpoint,
    async (digest) => (digest === forgedCheckpoint.head ? forged : source.readObject(PROJECT, digest))), { code: 'APP_SNAPSHOT' });

  await assert.rejects(replica.restore(PROJECT, { ...two, app: { id: 'notebook', version: '1.0.1' } }, serve(source).fetchObject),
    { code: 'APP_SNAPSHOT' });
  await assert.rejects(replica.restore(PROJECT, { ...two, project: 'other' }, serve(source).fetchObject), { code: 'APP_SNAPSHOT' });
  await assert.rejects(replica.restore(PROJECT, { ...two, extra: true }, serve(source).fetchObject), { code: 'APP_SNAPSHOT' });

  const first = serve(source);
  assert.deepEqual(await replica.restore(PROJECT, two, first.fetchObject), two);
  const again = serve(source);
  assert.deepEqual(await replica.restore(PROJECT, two, again.fetchObject), two);
  assert.deepEqual(await replica.restore(PROJECT, two), two);
  assert.equal(again.fetched.length, 0);
  // The replica restored only revision 2's head; a lower revision is still refused as older.
  await assert.rejects(replica.restore(PROJECT, one, serve(source).fetchObject),
    { code: 'APP_DIVERGED', message: /older .*restore revision 2 or later/ });
  await assert.rejects(source.restore(PROJECT, one, serve(source).fetchObject), { code: 'APP_DIVERGED', message: /older/ });

  const fork = space.open('fork');
  let forkTwo;
  for (let index = 1; index <= 3; index += 1) {
    await fork.execute(request(`fork-${index}`, `fork ${index}`));
    if (index === 2) forkTwo = fork.checkpoint(PROJECT);
  }
  await assert.rejects(replica.restore(PROJECT, forkTwo, serve(fork).fetchObject),
    { code: 'APP_DIVERGED', message: /diverges .*same revision/ });
  await assert.rejects(replica.restore(PROJECT, fork.checkpoint(PROJECT), serve(fork).fetchObject),
    { code: 'APP_DIVERGED', message: /does not descend/ });

  const unrelated = space.open('unrelated', { projects: { [PROJECT]: { ...initialData, title: 'Other' } } });
  await unrelated.execute(request(1, 'one'));
  const fresh = space.open('fresh');
  await assert.rejects(fresh.restore(PROJECT, unrelated.checkpoint(PROJECT), serve(unrelated).fetchObject), { code: 'APP_DIVERGED' });
  assert.equal(fresh.checkpoint(PROJECT).revision, 0);
  assert.deepEqual(replica.checkpoint(PROJECT), two);
});

test('v1 project files and snapshots import once and map identically across hosts', { timeout: 60000 }, async (t) => {
  const space = workspace(t);
  const legacyDir = space.dir('legacy');
  const v1 = createApplicationHost(config(legacyDir));
  const snapshots = [];
  for (let index = 1; index <= 3; index += 1) snapshots.push((await v1.execute(request(`v1-${index}`, `legacy ${index}`))).snapshot);
  const v1File = path.join(legacyDir, `project-${PROJECT}.json`);
  const v1Bytes = fs.readFileSync(v1File);
  const v1Stat = fs.statSync(v1File);

  let imported = space.open('legacy');
  const checkpoint = imported.checkpoint(PROJECT);
  assertCompact(checkpoint, 3);
  const view = imported.snapshot(PROJECT);
  assert.deepEqual(view.data, snapshots[2].data);
  assert.deepEqual(view.receipts, snapshots[2].receipts);
  assert.deepEqual(view.events, snapshots[2].events);
  assert.ok(fs.readFileSync(v1File).equals(v1Bytes));
  assert.equal(fs.statSync(v1File).mtimeMs, v1Stat.mtimeMs);

  fs.mkdirSync(space.dir('copy'));
  fs.copyFileSync(v1File, path.join(space.dir('copy'), `project-${PROJECT}.json`));
  const copy = space.open('copy');
  assert.deepEqual(copy.checkpoint(PROJECT), checkpoint);
  assert.deepEqual(copy.objectsSince(PROJECT, checkpoint), imported.objectsSince(PROJECT, checkpoint));

  const replay = await imported.execute(request('v1-2', 'legacy 2'));
  assert.equal(replay.cached, true);
  assert.deepEqual(replay.output, snapshots[1].receipts[1].output);
  await assert.rejects(imported.execute(request('v1-2', 'collision')), { code: 'APP_CONFLICT' });
  const native = await imported.execute(request('native-4', 'native 4'));
  assert.equal(native.snapshot.revision, 4);

  imported.close();
  imported = space.open('legacy');
  assert.deepEqual(imported.checkpoint(PROJECT), native.snapshot);
  assert.ok(fs.readFileSync(v1File).equals(v1Bytes));

  const restored = space.open('restored');
  assert.deepEqual(await restored.restore(PROJECT, snapshots[2]), checkpoint);
  assert.deepEqual(await restored.restore(PROJECT, snapshots[2]), checkpoint);
  // Imported intermediate revisions keep no head; the mapped v1 commits still prove lineage.
  await assert.rejects(restored.restore(PROJECT, snapshots[1]), { code: 'APP_DIVERGED', message: /older .*restore revision 3/ });
  await assert.rejects(copy.restore(PROJECT, snapshots[1]), { code: 'APP_DIVERGED', message: /older/ });
  assert.deepEqual(restored.receipt(PROJECT, opKey('v1-1')), snapshots[2].receipts[0]);
  const delta = imported.objectsSince(PROJECT, native.snapshot, checkpoint);
  assert.deepEqual(await restored.restore(PROJECT, native.snapshot, serve(imported, delta).fetchObject), native.snapshot);
  await assert.rejects(imported.restore(PROJECT, snapshots[2]), { code: 'APP_DIVERGED', message: /older/ });

  const stepwise = space.open('stepwise');
  await stepwise.restore(PROJECT, snapshots[0]);
  assert.deepEqual(await stepwise.restore(PROJECT, snapshots[2]), checkpoint);
});

test('malformed v1 files and tampered stored state are rejected', async (t) => {
  const space = workspace(t);
  fs.mkdirSync(space.dir('broken'));
  fs.writeFileSync(path.join(space.dir('broken'), `project-${PROJECT}.json`), '{"type":"superagent-app-checkpoint"}');
  const broken = space.open('broken');
  assert.throws(() => broken.checkpoint(PROJECT), { code: 'APP_STATE' });

  let host = space.open('tampered');
  await host.execute(request(1, 'one'));
  host.close();
  const db = new DatabaseSync(path.join(space.dir('tampered'), 'application-v2.sqlite'));
  db.prepare('UPDATE heads SET data = ? WHERE project = ?').run(canonical({ ...initialData, count: 7 }), PROJECT);
  db.close();
  host = space.open('tampered');
  assert.throws(() => host.checkpoint(PROJECT), { code: 'APP_STATE' });
});

test('a schema-valid edit to the receipt index never replays a different result', async (t) => {
  const space = workspace(t);
  const file = path.join(space.dir('index'), 'application-v2.sqlite');
  const edit = (statement, ...values) => {
    const db = new DatabaseSync(file);
    try {
      db.prepare(statement).run(...values);
    } finally {
      db.close();
    }
  };

  // Tampered while the host is open: lookups compare the row with the immutable commit.
  const live = space.open('index');
  await live.execute(request(1, 'one'));
  await live.execute(request(2, 'two'));
  edit('UPDATE revisions SET output = ? WHERE project = ? AND op_key = ?', '{"count":99}', PROJECT, opKey(1));
  assert.throws(() => live.receipt(PROJECT, opKey(1)), { code: 'APP_STATE' });
  await assert.rejects(live.execute(request(1, 'one')), { code: 'APP_STATE' });
  assert.throws(() => live.snapshot(PROJECT), { code: 'APP_STATE' });
  live.close();

  // Tampered before opening: the chain walk refuses the stored state.
  const reopened = space.open('index');
  assert.throws(() => reopened.checkpoint(PROJECT), { code: 'APP_STATE' });
  reopened.close();

  // A restored row followed by a hidden key: the retry is refused, not executed again.
  edit('UPDATE revisions SET output = ? WHERE project = ? AND op_key = ?', '{"count":1}', PROJECT, opKey(1));
  const repaired = space.open('index');
  assert.deepEqual((await repaired.execute(request(1, 'one'))).output, { count: 1 });
  edit('UPDATE revisions SET op_key = ? WHERE project = ? AND op_key = ?', opKey('hidden'), PROJECT, opKey(2));
  await assert.rejects(repaired.execute(request(2, 'two')), { code: 'APP_STATE' });
  assert.throws(() => repaired.receipt(PROJECT, opKey('hidden')), { code: 'APP_STATE' });
  assert.equal(repaired.checkpoint(PROJECT).revision, 2);
});

test('a newly created store is private on POSIX', { skip: process.platform === 'win32' }, (t) => {
  const space = workspace(t);
  space.open('private').checkpoint(PROJECT);
  assert.equal(fs.statSync(path.join(space.dir('private'), 'application-v2.sqlite')).mode & 0o777, 0o600);
});
