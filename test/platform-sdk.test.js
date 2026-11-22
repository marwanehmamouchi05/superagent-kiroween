import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keyFingerprint } from '../src/bridge-crypto.js';
import { recordDigest } from '../src/custody.js';
import { canonical } from '../src/station.js';
import { validateSchema, validateValue } from '../src/platform/schemas.js';
import {
  isPackageRef, signAgentPackage, validatePackageManifest, verifyAgentPackage,
} from '../src/platform/packages.js';
import { createApplicationHost } from '../src/platform/application-host.js';

const AGENT = '11111111-2222-4333-8444-555555555555';
const MISSION = '66666666-7777-4888-9999-aaaaaaaaaaaa';
const PACKAGE_DIGEST = 'a'.repeat(64);

const actor = (overrides = {}) => ({ agentId: AGENT, missionId: MISSION, packageDigest: PACKAGE_DIGEST, ...overrides });
const opKey = (label) => crypto.createHash('sha256').update(String(label)).digest('hex');
const sha256 = (text) => crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'superagent-sdk-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function resign(payload, privateKey) {
  return { payload, signature: crypto.sign(null, Buffer.from(canonical(payload)), privateKey).toString('base64') };
}

function wireKey(privateKey) {
  return crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).toString('base64');
}

function nestedArray(levels) {
  let schema = { type: 'boolean' };
  for (let level = 1; level < levels; level += 1) schema = { type: 'array', items: schema, maxItems: 1 };
  return schema;
}

function wideObject(prefix, count = 32) {
  const names = Array.from({ length: count }, (_, i) => `${prefix}${String(i).padStart(2, '0')}${'x'.repeat(56)}`);
  return {
    type: 'object',
    properties: Object.fromEntries(names.map((name) => [name, { type: 'string', maxLength: 4096 }])),
    required: names,
  };
}

// ---------- typed values ----------

test('schemas accept each version 1 shape and return the checked argument', () => {
  const schema = {
    type: 'object',
    properties: {
      title: { type: 'string', maxLength: 80 },
      count: { type: 'integer', min: -5, max: 5 },
      done: { type: 'boolean' },
      tags: { type: 'array', items: { type: 'string', maxLength: 16 }, maxItems: 4 },
    },
    required: ['title', 'done'],
  };
  assert.equal(validateSchema(schema), schema);
  const value = { title: 'Plan', count: -5, done: false, tags: ['a', 'b'] };
  assert.equal(validateValue(schema, value), value);
  const minimal = { title: '', done: true };
  assert.equal(validateValue(schema, minimal), minimal);
  assert.doesNotThrow(() => validateValue({ type: 'integer', min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER }, 0));
});

test('schema limits are enforced at their exact boundaries', () => {
  const ok = [
    { type: 'string', maxLength: 1 },
    { type: 'string', maxLength: 4096 },
    { type: 'integer', min: 3, max: 3 },
    { type: 'array', items: { type: 'boolean' }, maxItems: 1 },
    { type: 'array', items: { type: 'boolean' }, maxItems: 64 },
    { type: 'object', properties: {}, required: [] },
    wideObject('p', 32),
    nestedArray(6),
  ];
  for (const schema of ok) assert.doesNotThrow(() => validateSchema(schema));

  const bad = [
    null, [], 'string', { type: 'number' }, { type: 'constructor' }, { type: 'null' },
    { type: 'string' },
    { type: 'string', maxLength: 0 },
    { type: 'string', maxLength: 4097 },
    { type: 'string', maxLength: 1.5 },
    { type: 'string', maxLength: 10, pattern: '.*' },
    { type: 'integer', min: 0 },
    { type: 'integer', min: 2, max: 1 },
    { type: 'integer', min: 0, max: Number.MAX_SAFE_INTEGER + 1 },
    { type: 'integer', min: -Infinity, max: 0 },
    { type: 'boolean', default: true },
    { type: 'array', items: { type: 'boolean' }, maxItems: 0 },
    { type: 'array', items: { type: 'boolean' }, maxItems: 65 },
    { type: 'array', items: { type: 'float' }, maxItems: 2 },
    wideObject('p', 33),
    nestedArray(7),
    { type: 'object', properties: { a: { type: 'boolean' } }, required: ['a', 'a'] },
    { type: 'object', properties: { a: { type: 'boolean' } }, required: ['b'] },
    { type: 'object', properties: { a: { type: 'boolean' } }, required: 'a' },
    { type: 'object', properties: { a: { type: 'boolean' } } },
    { type: 'object', properties: [], required: [] },
    { type: 'object', properties: { 'bad name': { type: 'boolean' } }, required: [] },
    { type: 'object', properties: { constructor: { type: 'boolean' } }, required: [] },
    { type: 'object', properties: { prototype: { type: 'boolean' } }, required: [] },
    { type: 'object', properties: { toString: { type: 'boolean' } }, required: [] },
    { type: 'object', properties: JSON.parse('{"__proto__":{"type":"boolean"}}'), required: [] },
    Object.assign(Object.create({ inherited: true }), { type: 'boolean' }),
  ];
  for (const schema of bad) assert.throws(() => validateSchema(schema), { code: 'SCHEMA' }, JSON.stringify(schema));

  const cyclic = { type: 'array', maxItems: 1 };
  cyclic.items = cyclic;
  assert.throws(() => validateSchema(cyclic), { code: 'SCHEMA' });

  // A shared sub-schema fans out; the node budget bounds the walk.
  let fan = { type: 'boolean' };
  for (let level = 0; level < 5; level += 1) {
    const names = Array.from({ length: 32 }, (_, i) => `f${i}`);
    fan = { type: 'object', properties: Object.fromEntries(names.map((name) => [name, fan])), required: [] };
  }
  assert.throws(() => validateSchema(fan), { code: 'SCHEMA' });
});

test('schema records must survive a JSON round trip unchanged', () => {
  const objectSchema = (required, properties = { a: { type: 'boolean' }, b: { type: 'boolean' } }) =>
    ({ type: 'object', properties, required });

  // Sparse and decorated required arrays.
  const sparse = new Array(2);
  sparse[1] = 'a';
  const holeFirst = [, 'a']; // eslint-disable-line no-sparse-arrays
  const decorated = ['a'];
  decorated.extra = 'b';
  const hiddenIndex = ['a'];
  Object.defineProperty(hiddenIndex, 1, { value: 'b', enumerable: false });
  const getterIndex = ['a'];
  Object.defineProperty(getterIndex, 1, { get: () => 'b', enumerable: true });
  const symbolArray = ['a'];
  symbolArray[Symbol('hidden')] = 'b';
  for (const required of [sparse, holeFirst, new Array(1), decorated, hiddenIndex, getterIndex, symbolArray]) {
    assert.throws(() => validateSchema(objectSchema(required)), { code: 'SCHEMA' });
  }

  // Accessor, non-enumerable, and symbol properties on schema records.
  let reads = 0;
  const flipping = { maxLength: 4 };
  Object.defineProperty(flipping, 'type', { get: () => (reads++ === 0 ? 'string' : 'integer'), enumerable: true });
  const getterLimit = { type: 'string' };
  Object.defineProperty(getterLimit, 'maxLength', { get: () => 4, enumerable: true });
  const hiddenField = { type: 'boolean' };
  Object.defineProperty(hiddenField, 'default', { value: true, enumerable: false });
  const symbolField = { type: 'boolean', [Symbol('meta')]: 1 };
  for (const schema of [flipping, getterLimit, hiddenField, symbolField]) {
    assert.throws(() => validateSchema(schema), { code: 'SCHEMA' });
  }
  assert.equal(reads, 0, 'the accessor is refused before it is read');

  // Accessor, non-enumerable, and symbol properties on the properties map.
  const getterProperty = {};
  Object.defineProperty(getterProperty, 'a', { get: () => ({ type: 'boolean' }), enumerable: true });
  const hiddenProperty = { a: { type: 'boolean' } };
  Object.defineProperty(hiddenProperty, 'b', { value: { type: 'boolean' }, enumerable: false });
  const symbolProperty = { a: { type: 'boolean' }, [Symbol('b')]: { type: 'boolean' } };
  for (const properties of [getterProperty, hiddenProperty, symbolProperty]) {
    assert.throws(() => validateSchema(objectSchema([], properties)), { code: 'SCHEMA' });
  }
  assert.throws(() => validateValue(objectSchema(sparse), { a: true }), { code: 'SCHEMA' });

  // The same shapes written as plain data are accepted unchanged.
  const plain = objectSchema(['b', 'a']);
  assert.equal(validateSchema(plain), plain);
  assert.deepEqual(JSON.parse(JSON.stringify(plain)), plain);
  const nullPrototype = Object.assign(Object.create(null), { type: 'string', maxLength: 4 });
  assert.equal(validateSchema(nullPrototype), nullPrototype);
});

test('values must match their schema exactly', () => {
  const schema = {
    type: 'object',
    properties: {
      name: { type: 'string', maxLength: 4 },
      size: { type: 'integer', min: 0, max: 10 },
      flags: { type: 'array', items: { type: 'boolean' }, maxItems: 2 },
    },
    required: ['name'],
  };
  const sparse = new Array(2);
  sparse[1] = true;
  const bad = [
    null, [], 'x', { size: 1 },
    { name: 'toolong' }, { name: 4 },
    { name: 'a', size: 11 }, { name: 'a', size: -1 }, { name: 'a', size: 1.5 }, { name: 'a', size: '1' },
    { name: 'a', size: Number.MAX_SAFE_INTEGER + 1 },
    { name: 'a', flags: [true, false, true] }, { name: 'a', flags: [1] }, { name: 'a', flags: sparse },
    { name: 'a', extra: true },
    JSON.parse('{"name":"a","__proto__":{"admin":true}}'),
    JSON.parse('{"name":"a","constructor":1}'),
    new (class Shape { constructor() { this.name = 'a'; } })(),
    Object.assign(Object.create({ admin: true }), { name: 'a' }),
  ];
  for (const value of bad) assert.throws(() => validateValue(schema, value, 'input'), { code: 'SCHEMA' });
  assert.throws(() => validateValue(schema, { name: 'a', size: 99 }, 'input'), /input\.size/);
  assert.throws(() => validateValue({ type: 'boolean' }, 'true'), { code: 'SCHEMA' });
  assert.throws(() => validateValue({ type: 'string', maxLength: 0 }, ''), { code: 'SCHEMA' });
  assert.doesNotThrow(() => validateValue(schema, Object.assign(Object.create(null), { name: 'ok' })));
});

// ---------- signed packages ----------

const SOURCE = [
  'function main(context) {',
  '  globalThis.__superagentSdkEvaluated = true;',
  '  throw new Error("the package validator must never run this");',
  '}',
  '',
].join('\n');

function manifest(overrides = {}) {
  return {
    id: 'note-keeper',
    version: '1.4.0',
    title: 'Note keeper',
    role: 'agent',
    runtime: 'quickjs-v1',
    checkpoint: 1,
    operations: {
      summarize: {
        input: { type: 'object', properties: { topic: { type: 'string', maxLength: 80 } }, required: ['topic'] },
        output: { type: 'string', maxLength: 400 },
      },
    },
    state: { type: 'object', properties: { step: { type: 'integer', min: 0, max: 24 } }, required: ['step'] },
    hosts: { app: { id: 'notes-app', version: '1.0.0' }, data: ['notes'], cpu: 1, memoryMiB: 64, gpu: false, model: null },
    commands: {
      'add-note': {
        mode: 'write',
        input: { type: 'object', properties: { text: { type: 'string', maxLength: 4096 } }, required: ['text'] },
        output: { type: 'integer', min: 0, max: 64 },
      },
      'count-notes': { mode: 'read', input: { type: 'boolean' }, output: { type: 'integer', min: 0, max: 64 } },
    },
    delegates: {
      search: {
        ref: { id: 'librarian', version: '0.3.0', digest: 'b'.repeat(64) },
        operation: 'find',
        input: { type: 'string', maxLength: 512 },
        output: { type: 'boolean' },
      },
    },
    limits: { turns: 8, scriptMs: 100 },
    ...overrides,
  };
}

function workerManifest(overrides = {}) {
  return manifest({
    id: 'note-reader',
    role: 'worker',
    commands: { 'count-notes': manifest().commands['count-notes'] },
    delegates: {},
    ...overrides,
  });
}

test('a signed package verifies to its exact content address without evaluating source', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const record = signAgentPackage({ manifest: manifest(), source: SOURCE, privateKey });
  assert.deepEqual(Object.keys(record).sort(), ['payload', 'signature']);
  assert.deepEqual(Object.keys(record.payload).sort(), ['manifest', 'publisher', 'source', 'sourceDigest', 'type', 'version']);
  assert.equal(record.payload.type, 'superagent-package');
  assert.equal(record.payload.version, 1);
  assert.equal(record.payload.sourceDigest, sha256(SOURCE));
  assert.equal(record.payload.publisher, wireKey(privateKey));
  assert.ok(crypto.verify(null, Buffer.from(canonical(record.payload)), publicKey, Buffer.from(record.signature, 'base64')));

  const verified = verifyAgentPackage(record, keyFingerprint(publicKey));
  assert.deepEqual(Object.keys(verified).sort(), ['manifest', 'publisherPin', 'ref', 'source']);
  assert.deepEqual(verified.ref, { id: 'note-keeper', version: '1.4.0', digest: recordDigest(record) });
  assert.deepEqual(Object.keys(verified.ref), ['id', 'version', 'digest']);
  assert.ok(isPackageRef(verified.ref));
  assert.equal(verified.publisherPin, keyFingerprint(publicKey));
  assert.equal(verified.source, SOURCE);
  assert.deepEqual(verified.manifest, manifest());
  assert.equal(globalThis.__superagentSdkEvaluated, undefined);

  // Unparseable code is still only data.
  const garbage = signAgentPackage({ manifest: manifest(), source: '))) not javascript {{{', privateKey });
  assert.equal(verifyAgentPackage(garbage).source, '))) not javascript {{{');

  // The address survives a wire round trip.
  const wire = JSON.parse(JSON.stringify(record));
  assert.equal(verifyAgentPackage(wire).ref.digest, verified.ref.digest);
  // The caller's later edits do not change the signed manifest.
  const editable = manifest();
  const detached = signAgentPackage({ manifest: editable, source: SOURCE, privateKey });
  editable.limits.turns = 24;
  assert.equal(verifyAgentPackage(detached).manifest.limits.turns, 8);
  verified.manifest.limits.turns = 24;
  assert.equal(verifyAgentPackage(record).manifest.limits.turns, 8);
});

test('package references have exactly id, version, and digest', () => {
  const ref = { id: 'note-keeper', version: '1.0.0', digest: 'c'.repeat(64) };
  assert.equal(isPackageRef(ref), true);
  for (const value of [
    null, undefined, 'ref', [], { ...ref, extra: 1 }, { id: ref.id, version: ref.version },
    { ...ref, id: 'Note' }, { ...ref, version: '1.0' }, { ...ref, version: '01.0.0' }, { ...ref, version: '1.0.0-rc1' },
    { ...ref, digest: 'C'.repeat(64) }, { ...ref, digest: 'c'.repeat(63) }, Object.assign(Object.create({ x: 1 }), ref),
  ]) {
    assert.equal(isPackageRef(value), false, JSON.stringify(value));
  }
});

test('a changed byte, signature, publisher, or forged shape is denied', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const attacker = crypto.generateKeyPairSync('ed25519');
  const record = signAgentPackage({ manifest: manifest(), source: SOURCE, privateKey });
  const pin = keyFingerprint(publicKey);
  const denied = (candidate, expectedPin) => assert.throws(() => verifyAgentPackage(candidate, expectedPin), { code: 'PACKAGE' });

  const changedSource = structuredClone(record);
  changedSource.payload.source = SOURCE.replace('main', 'mair');
  denied(changedSource);
  const consistentDigest = structuredClone(changedSource);
  consistentDigest.payload.sourceDigest = sha256(consistentDigest.payload.source);
  denied(consistentDigest);

  const changedManifest = structuredClone(record);
  changedManifest.payload.manifest.limits.turns = 9;
  denied(changedManifest);
  const changedVersion = structuredClone(record);
  changedVersion.payload.manifest.version = '1.4.1';
  denied(changedVersion);

  const flipped = structuredClone(record);
  const bytes = Buffer.from(flipped.signature, 'base64');
  bytes[0] ^= 1;
  flipped.signature = bytes.toString('base64');
  denied(flipped);
  denied({ ...record, signature: record.signature + '\n' });
  denied({ ...record, signature: record.signature.replace(/==$/, '') });
  denied({ ...record, extra: true });
  denied({ payload: record.payload });
  denied(null);
  denied([record]);

  // A valid package from another publisher is rejected when the approved pin differs.
  const republished = resign({ ...record.payload, publisher: wireKey(attacker.privateKey) }, attacker.privateKey);
  assert.equal(verifyAgentPackage(republished).publisherPin, keyFingerprint(attacker.publicKey));
  assert.notEqual(verifyAgentPackage(republished).ref.digest, recordDigest(record));
  denied(republished, pin);
  denied(record, keyFingerprint(attacker.publicKey));
  denied(record, 'not-a-pin');
  denied(record, pin.toUpperCase());
  // Claiming the real publisher without its key fails.
  denied(resign({ ...record.payload }, attacker.privateKey));

  // Attacker-signed records with forged shapes are rejected after the signature passes.
  const forge = (change) => {
    const payload = { ...structuredClone(record.payload), publisher: wireKey(attacker.privateKey) };
    change(payload);
    return resign(payload, attacker.privateKey);
  };
  denied(forge((p) => { p.extra = true; }));
  denied(forge((p) => { delete p.sourceDigest; }));
  denied(forge((p) => { p.type = 'superagent-controller'; }));
  denied(forge((p) => { p.version = 2; }));
  denied(forge((p) => { p.sourceDigest = 'd'.repeat(64); }));
  denied(forge((p) => { p.source = Buffer.from(p.source); }));
  denied(forge((p) => { p.publisher = p.publisher + '='; }));
  assert.throws(() => verifyAgentPackage(forge((p) => { p.manifest.state = { type: 'number' }; })), { code: 'SCHEMA' });
  denied(forge((p) => { p.manifest.role = 'root'; }));
  denied(forge((p) => {
    p.manifest.role = 'worker';
    p.manifest.delegates = {};
  }));
});

test('source, manifest, and serialized package sizes are bounded', () => {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const sign = (source, value = manifest()) => signAgentPackage({ manifest: value, source, privateKey });

  const limit = 48 * 1024;
  assert.equal(verifyAgentPackage(sign('//' + 'a'.repeat(limit - 2))).source.length, limit);
  assert.throws(() => sign('//' + 'a'.repeat(limit - 1)), { code: 'PACKAGE' });
  assert.throws(() => sign('//' + '\u00e9'.repeat(limit / 2)), { code: 'PACKAGE' }, 'counts UTF-8 bytes');
  assert.throws(() => sign('function main() {}\0'), { code: 'PACKAGE' });
  assert.throws(() => sign(''), { code: 'PACKAGE' });
  assert.throws(() => sign('\ud800 function main() {}'), { code: 'PACKAGE' });
  assert.throws(() => sign(Buffer.from(SOURCE)), { code: 'PACKAGE' });
  assert.throws(() => sign(['function main() {}']), { code: 'PACKAGE' });
  // Control characters fit the source bound but expand past 96 KiB once serialized.
  assert.throws(() => sign('\u0001'.repeat(20000)), { code: 'PACKAGE' });

  assert.doesNotThrow(() => sign(SOURCE, manifest({ operations: { wide: { input: wideObject('p'), output: { type: 'boolean' } } } })));
  const large = manifest({
    operations: Object.fromEntries(['a', 'b', 'c', 'd'].map((name) => [name, { input: wideObject('i'), output: wideObject('o') }])),
  });
  assert.ok(Buffer.byteLength(JSON.stringify(large)) > 24 * 1024);
  assert.throws(() => validatePackageManifest(large), { code: 'PACKAGE' });
  assert.throws(() => sign(SOURCE, large), { code: 'PACKAGE' });
});

test('manifest fields follow the version 1 contract', () => {
  const value = manifest();
  assert.equal(validatePackageManifest(value), value);
  for (const ok of [
    manifest({ title: 'T'.repeat(80) }),
    manifest({ hosts: { app: null, data: [], cpu: 128, memoryMiB: 262144, gpu: true, model: 'llama-3.1-8b' } }),
    manifest({ hosts: { app: null, data: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], cpu: 1, memoryMiB: 16, gpu: false, model: null } }),
    manifest({ limits: { turns: 1, scriptMs: 10 } }),
    manifest({ limits: { turns: 24, scriptMs: 250 } }),
    manifest({ commands: {}, delegates: {} }),
    workerManifest(),
    workerManifest({ commands: {} }),
  ]) {
    assert.doesNotThrow(() => validatePackageManifest(ok));
  }

  const hosts = manifest().hosts;
  const op = manifest().operations.summarize;
  const command = manifest().commands['add-note'];
  const delegate = manifest().delegates.search;
  const many = (count, entry) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`n${i}`, entry]));
  const { limits: _omit, ...missingLimits } = manifest();
  const bad = [
    null, [], missingLimits, manifest({ extra: true }),
    manifest({ id: 'Note-keeper' }), manifest({ id: '-note' }), manifest({ id: 'n'.repeat(65) }), manifest({ id: 7 }),
    manifest({ version: '1.0' }), manifest({ version: '01.0.0' }), manifest({ version: '1.0.0-beta' }), manifest({ version: 1 }),
    manifest({ title: '' }), manifest({ title: ' ' }), manifest({ title: 'T'.repeat(81) }), manifest({ title: 'bell\u0007' }),
    manifest({ title: 'two\nlines' }), manifest({ title: 'safe\u202eexe' }), manifest({ title: 'a\u2028b' }),
    manifest({ role: 'admin' }), manifest({ runtime: 'node' }), manifest({ checkpoint: 2 }), manifest({ checkpoint: '1' }),
    manifest({ operations: {} }), manifest({ operations: many(9, op) }), manifest({ operations: { Summarize: op } }),
    manifest({ operations: { constructor: op } }), manifest({ operations: { summarize: { ...op, extra: 1 } } }),
    manifest({ operations: { summarize: { input: op.input } } }), manifest({ operations: [op] }),
    manifest({ hosts: { ...hosts, extra: 1 } }), manifest({ hosts: { ...hosts, app: { id: 'notes-app' } } }),
    manifest({ hosts: { ...hosts, app: { id: 'Notes', version: '1.0.0' } } }),
    manifest({ hosts: { ...hosts, data: ['notes', 'notes'] } }), manifest({ hosts: { ...hosts, data: many(9, 0) && Object.keys(many(9, 0)) } }),
    manifest({ hosts: { ...hosts, data: ['Bad Scope'] } }), manifest({ hosts: { ...hosts, data: 'notes' } }),
    manifest({ hosts: { ...hosts, cpu: 0 } }), manifest({ hosts: { ...hosts, cpu: 129 } }), manifest({ hosts: { ...hosts, cpu: 1.5 } }),
    manifest({ hosts: { ...hosts, memoryMiB: 15 } }), manifest({ hosts: { ...hosts, memoryMiB: 262145 } }),
    manifest({ hosts: { ...hosts, gpu: 'yes' } }), manifest({ hosts: { ...hosts, model: 'Bad Model' } }),
    manifest({ hosts: { ...hosts, model: undefined } }),
    manifest({ commands: many(9, command) }), manifest({ commands: { 'add-note': { ...command, mode: 'admin' } } }),
    manifest({ commands: { 'add-note': { ...command, apply: 'x' } } }), manifest({ commands: { prototype: command } }),
    manifest({ delegates: many(9, delegate) }), manifest({ delegates: { search: { ...delegate, ref: { ...delegate.ref, digest: 'x' } } } }),
    manifest({ delegates: { search: { ...delegate, operation: 'Find' } } }), manifest({ delegates: { search: { ...delegate, extra: 1 } } }),
    manifest({ limits: { turns: 0, scriptMs: 100 } }), manifest({ limits: { turns: 25, scriptMs: 100 } }),
    manifest({ limits: { turns: 8, scriptMs: 9 } }), manifest({ limits: { turns: 8, scriptMs: 251 } }),
    manifest({ limits: { turns: 8, scriptMs: 100, memory: 1 } }),
    workerManifest({ commands: { 'add-note': command } }),
    workerManifest({ delegates: { search: delegate } }),
  ];
  for (const candidate of bad) {
    assert.throws(() => validatePackageManifest(candidate), { code: 'PACKAGE' }, JSON.stringify(candidate)?.slice(0, 200));
  }
  for (const candidate of [
    manifest({ state: { type: 'number' } }),
    manifest({ operations: { summarize: { ...op, output: { type: 'string', maxLength: 5000 } } } }),
    manifest({ commands: { 'add-note': { ...command, input: nestedArray(7) } } }),
    manifest({ delegates: { search: { ...delegate, input: { type: 'object', properties: { constructor: { type: 'boolean' } }, required: [] } } } }),
  ]) {
    assert.throws(() => validatePackageManifest(candidate), { code: 'SCHEMA' });
  }
});

test('packages are signed only with an Ed25519 private KeyObject', () => {
  const ed = crypto.generateKeyPairSync('ed25519');
  const x = crypto.generateKeyPairSync('x25519');
  for (const privateKey of [undefined, ed.publicKey, x.privateKey, ed.privateKey.export({ type: 'pkcs8', format: 'pem' })]) {
    assert.throws(() => signAgentPackage({ manifest: manifest(), source: SOURCE, privateKey }), { code: 'PACKAGE' });
  }
  assert.throws(() => signAgentPackage(), { code: 'PACKAGE' });
});

// ---------- application host ----------

const NOTE_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', maxLength: 80 },
    notes: { type: 'array', items: { type: 'string', maxLength: 4096 }, maxItems: 64 },
  },
  required: ['title', 'notes'],
};
const COUNT = { type: 'integer', min: 0, max: 64 };

function baseCommands() {
  return {
    'add-note': {
      mode: 'write',
      input: { type: 'object', properties: { text: { type: 'string', maxLength: 4096 } }, required: ['text'] },
      output: COUNT,
      apply({ data, input }) {
        data.notes.push(input.text);
        return { data, output: data.notes.length, event: `added note ${data.notes.length}` };
      },
    },
    'count-notes': {
      mode: 'read',
      input: { type: 'boolean' },
      output: COUNT,
      apply: ({ data }) => ({ data, output: data.notes.length, event: 'counted notes' }),
    },
  };
}

function hostConfig(stateDir, overrides = {}) {
  return {
    id: 'notes-app',
    version: '1.0.0',
    stateDir,
    dataSchema: NOTE_SCHEMA,
    projects: { alpha: { title: 'Alpha', notes: [] }, beta: { title: 'Beta', notes: ['seed'] } },
    commands: baseCommands(),
    ...overrides,
  };
}

function addNote(text, key, { project = 'alpha', who = actor() } = {}) {
  return { project, command: 'add-note', key, input: { text }, actor: who };
}

test('the host describes itself and starts each project at revision zero', (t) => {
  const dir = tempDir(t);
  const host = createApplicationHost(hostConfig(dir));
  assert.equal(host.id, 'notes-app');
  assert.equal(host.version, '1.0.0');
  assert.ok(Object.isFrozen(host));
  const described = host.describe();
  assert.deepEqual(described, {
    id: 'notes-app',
    version: '1.0.0',
    projects: ['alpha', 'beta'],
    commands: {
      'add-note': { mode: 'write', input: baseCommands()['add-note'].input, output: COUNT },
      'count-notes': { mode: 'read', input: { type: 'boolean' }, output: COUNT },
    },
  });
  described.commands['add-note'].mode = 'read';
  assert.equal(host.describe().commands['add-note'].mode, 'write');

  const snapshot = host.snapshot('beta');
  assert.deepEqual(snapshot, {
    type: 'superagent-app-checkpoint', version: 1, app: { id: 'notes-app', version: '1.0.0' }, project: 'beta',
    revision: 0, data: { title: 'Beta', notes: ['seed'] }, lineage: [], receipts: [], events: [],
  });
  assert.deepEqual(Object.keys(snapshot), ['type', 'version', 'app', 'project', 'revision', 'data', 'lineage', 'receipts', 'events']);
  snapshot.data.notes.push('outside write');
  assert.deepEqual(host.snapshot('beta').data.notes, ['seed']);
  assert.deepEqual(fs.readdirSync(dir), [], 'reading never writes');
});

test('a command stores data, receipt, event, and lineage together and replays after restart', async (t) => {
  const dir = tempDir(t);
  const host = createApplicationHost(hostConfig(dir));
  const initial = host.snapshot('alpha');
  const first = await host.execute(addNote('first', opKey(1)));
  assert.equal(first.cached, false);
  assert.equal(first.output, 1);
  assert.deepEqual(first.snapshot, {
    type: 'superagent-app-checkpoint', version: 1, app: { id: 'notes-app', version: '1.0.0' }, project: 'alpha',
    revision: 1, data: { title: 'Alpha', notes: ['first'] }, lineage: [recordDigest(initial)],
    receipts: [{ key: opKey(1), command: 'add-note', actor: actor(), inputDigest: recordDigest({ text: 'first' }), output: 1 }],
    events: [{ revision: 1, key: opKey(1), summary: 'added note 1' }],
  });
  assert.deepEqual(fs.readdirSync(dir), ['project-alpha.json']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'project-alpha.json'), 'utf8')), first.snapshot);

  const replay = await host.execute(addNote('first', opKey(1)));
  assert.deepEqual(replay, { cached: true, output: 1, snapshot: first.snapshot });

  const second = await host.execute(addNote('second', opKey(2)));
  assert.equal(second.snapshot.revision, 2);
  assert.deepEqual(second.snapshot.lineage, [recordDigest(initial), recordDigest(first.snapshot)]);

  // A fresh process view of the same state directory keeps every receipt.
  const restarted = createApplicationHost(hostConfig(dir));
  assert.deepEqual(restarted.snapshot('alpha'), second.snapshot);
  const after = await restarted.execute(addNote('first', opKey(1)));
  assert.equal(after.cached, true);
  assert.equal(after.output, 1);
  assert.equal(after.snapshot.revision, 2);

  await assert.rejects(restarted.execute(addNote('changed', opKey(1))), { code: 'APP_CONFLICT' });
  await assert.rejects(restarted.execute(addNote('first', opKey(1), { who: actor({ packageDigest: 'c'.repeat(64) }) })), { code: 'APP_CONFLICT' });
  await assert.rejects(restarted.execute(addNote('first', opKey(1), { who: actor({ missionId: '00000000-0000-4000-8000-000000000000' }) })), { code: 'APP_CONFLICT' });
  await assert.rejects(restarted.execute({ project: 'alpha', command: 'count-notes', key: opKey(1), input: true, actor: actor() }), { code: 'APP_CONFLICT' });
  assert.equal(restarted.snapshot('alpha').revision, 2);
  // The same key in another project is a separate operation.
  const other = await restarted.execute(addNote('first', opKey(1), { project: 'beta' }));
  assert.equal(other.cached, false);
  assert.equal(other.output, 2);
});

test('a read is receipted without changing data and a mutating read is refused', async (t) => {
  const dir = tempDir(t);
  const host = createApplicationHost(hostConfig(dir));
  await host.execute(addNote('one', opKey('w')));
  const read = await host.execute({ project: 'alpha', command: 'count-notes', key: opKey('r'), input: true, actor: actor() });
  assert.equal(read.cached, false);
  assert.equal(read.output, 1);
  assert.equal(read.snapshot.revision, 2);
  assert.deepEqual(read.snapshot.data, { title: 'Alpha', notes: ['one'] });
  assert.deepEqual(read.snapshot.events[1], { revision: 2, key: opKey('r'), summary: 'counted notes' });
  const again = await host.execute({ project: 'alpha', command: 'count-notes', key: opKey('r'), input: true, actor: actor() });
  assert.equal(again.cached, true);

  const commands = baseCommands();
  commands['count-notes'].apply = ({ data }) => {
    data.notes.push('sneaky');
    return { data, output: 0, event: 'counted' };
  };
  const sneaky = createApplicationHost(hostConfig(dir, { commands }));
  await assert.rejects(sneaky.execute({ project: 'alpha', command: 'count-notes', key: opKey('s'), input: true, actor: actor() }), { code: 'APP_COMMAND' });
  assert.deepEqual(sneaky.snapshot('alpha'), read.snapshot);
});

test('reducers must be synchronous and return a valid result', async (t) => {
  const dir = tempDir(t);
  const flag = { type: 'boolean' };
  const write = (apply, output = flag) => ({ mode: 'write', input: flag, output, apply });
  for (const apply of [async () => ({}), function* generator() {}, async function* stream() {}, 'apply', undefined]) {
    assert.throws(() => createApplicationHost(hostConfig(dir, { commands: { bad: write(apply) } })), { code: 'APP_CONFIG' });
  }

  const commands = {
    ...baseCommands(),
    promise: write(() => Promise.resolve({ data: { title: 'A', notes: [] }, output: true, event: 'later' })),
    thenable: write(() => ({ then() {} })),
    throws: write(({ data }) => {
      data.notes.push('half-done');
      throw new Error('boom');
    }),
    extra: write(({ data }) => ({ data, output: true, event: 'ok', more: 1 })),
    'bad-output': write(({ data }) => ({ data, output: 'yes', event: 'ok' })),
    'bad-data': write(({ data }) => ({ data: { ...data, owner: 'mallory' }, output: true, event: 'ok' })),
    'no-event': write(({ data }) => ({ data, output: true, event: '' })),
    'multi-line': write(({ data }) => ({ data, output: true, event: 'one\ntwo' })),
    'long-event': write(({ data }) => ({ data, output: true, event: 'e'.repeat(201) })),
    'not-object': write(() => null),
  };
  const host = createApplicationHost(hostConfig(dir, { commands }));
  const run = (command) => host.execute({ project: 'alpha', command, key: opKey(command), input: true, actor: actor() });
  for (const command of ['promise', 'thenable', 'throws', 'extra', 'no-event', 'multi-line', 'long-event', 'not-object']) {
    await assert.rejects(run(command), { code: 'APP_COMMAND' }, command);
  }
  await assert.rejects(run('bad-output'), { code: 'SCHEMA' });
  await assert.rejects(run('bad-data'), { code: 'SCHEMA' });
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(host.snapshot('alpha').revision, 0);
  // A failed reducer leaves the key free for a valid retry.
  assert.equal((await host.execute(addNote('fine', opKey('throws')))).cached, false);
});

test('methods only process configured projects, commands, keys, actors, and inputs', async (t) => {
  const dir = tempDir(t);
  const host = createApplicationHost(hostConfig(dir));
  const valid = addNote('x', opKey('scope'));
  for (const project of ['gamma', '../alpha', 'alpha/../beta', path.join(dir, 'alpha'), 'constructor', '__proto__', 'ALPHA', '', null, 7]) {
    assert.throws(() => host.snapshot(project), { code: 'APP_PROJECT' });
    await assert.rejects(host.execute({ ...valid, project }), { code: 'APP_PROJECT' });
    await assert.rejects(host.restore(project, host.snapshot('alpha')), { code: 'APP_PROJECT' });
  }
  for (const request of [
    undefined, null, { ...valid, extra: true }, { ...valid, command: 'drop-all' }, { ...valid, command: 'constructor' },
    { ...valid, key: 'abc' }, { ...valid, key: opKey(1).toUpperCase() }, { ...valid, key: opKey(1) + '0' },
    { ...valid, actor: { ...actor(), extra: 1 } }, { ...valid, actor: actor({ agentId: 'agent' }) },
    { ...valid, actor: actor({ packageDigest: 'z'.repeat(64) }) }, { ...valid, actor: undefined },
  ]) {
    await assert.rejects(host.execute(request), { code: 'APP_COMMAND' });
  }
  const { actor: _omit, ...withoutActor } = valid;
  await assert.rejects(host.execute(withoutActor), { code: 'APP_COMMAND' });
  for (const input of [{}, { text: 5 }, { text: 'x', path: '/etc/passwd' }, 'x', null]) {
    await assert.rejects(host.execute({ ...valid, input }), { code: 'SCHEMA' });
  }
  assert.deepEqual(fs.readdirSync(dir), []);

  for (const overrides of [
    { id: 'Notes' }, { version: '1' }, { stateDir: '' }, { stateDir: 7 }, { stateDir: 'a\0b' },
    { projects: {} }, { projects: { '../x': { title: 'X', notes: [] } } }, { projects: { constructor: { title: 'X', notes: [] } } },
    { commands: { 'Add Note': baseCommands()['add-note'] } },
    { commands: { 'add-note': { ...baseCommands()['add-note'], extra: true } } },
    { commands: { 'add-note': { ...baseCommands()['add-note'], mode: 'admin' } } },
  ]) {
    assert.throws(() => createApplicationHost(hostConfig(dir, overrides)), { code: 'APP_CONFIG' }, JSON.stringify(overrides));
  }
  assert.throws(() => createApplicationHost(hostConfig(dir, { projects: { alpha: { title: 'A' } } })), { code: 'SCHEMA' });
  assert.throws(() => createApplicationHost(hostConfig(dir, { dataSchema: { type: 'number' } })), { code: 'SCHEMA' });
  const fileDir = path.join(dir, 'occupied');
  fs.writeFileSync(fileDir, 'not a directory');
  assert.throws(() => createApplicationHost(hostConfig(fileDir)), { code: 'APP_CONFIG' });
});

test('concurrent mutation through separate host instances is serialized without lost updates', async (t) => {
  const dir = tempDir(t);
  const first = createApplicationHost(hostConfig(dir));
  const second = createApplicationHost(hostConfig(dir));
  const keys = Array.from({ length: 6 }, (_, i) => opKey(`concurrent-${i}`));
  const results = await Promise.all(keys.map((key, i) => (i % 2 ? second : first).execute(addNote(`note ${i}`, key))));
  assert.ok(results.every((result) => result.cached === false));
  assert.deepEqual(results.map((result) => result.output).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);

  const final = second.snapshot('alpha');
  assert.equal(final.revision, 6);
  assert.deepEqual(final.events.map((event) => event.revision), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(new Set(final.receipts.map((receipt) => receipt.key)), new Set(keys));
  assert.deepEqual([...final.data.notes].sort(), keys.map((_, i) => `note ${i}`).sort());
  for (const result of results) {
    if (result.snapshot.revision < 6) assert.equal(final.lineage[result.snapshot.revision], recordDigest(result.snapshot));
  }

  const same = addNote('once', opKey('same'));
  const racing = await Promise.all([first.execute(same), second.execute(same), first.execute(same)]);
  assert.deepEqual(racing.map((result) => result.cached).sort(), [false, true, true]);
  assert.ok(racing.every((result) => result.output === 7));
  assert.equal(first.snapshot('alpha').revision, 7);
});

test('restore applies descendants, is idempotent, and preserves receipts across hosts', async (t) => {
  const source = createApplicationHost(hostConfig(tempDir(t)));
  const replica = createApplicationHost(hostConfig(tempDir(t)));
  await source.execute(addNote('one', opKey(1)));
  const two = (await source.execute(addNote('two', opKey(2)))).snapshot;

  const restored = await replica.restore('alpha', two);
  assert.deepEqual(restored, two);
  assert.deepEqual(replica.snapshot('alpha'), two);
  assert.deepEqual(await replica.restore('alpha', two), two, 'the same snapshot is idempotent');
  assert.deepEqual(await replica.restore('alpha', structuredClone(two)), two);

  // Exactly once: the replica reuses the committed receipt instead of applying again.
  const replay = await replica.execute(addNote('two', opKey(2)));
  assert.equal(replay.cached, true);
  assert.equal(replay.output, 2);
  assert.deepEqual(replica.snapshot('alpha').data.notes, ['one', 'two']);
  await assert.rejects(replica.execute(addNote('other', opKey(2))), { code: 'APP_CONFLICT' });

  const three = (await replica.execute(addNote('three', opKey(3)))).snapshot;
  assert.equal(three.revision, 3);
  assert.equal(three.lineage[2], recordDigest(two));
  // The former host accepts the descendant and fences off reapplication.
  assert.deepEqual(await source.restore('alpha', three), three);
  assert.equal((await source.execute(addNote('three', opKey(3)))).cached, true);

  // Restoring a deeper descendant over an empty replica also works.
  const fresh = createApplicationHost(hostConfig(tempDir(t)));
  assert.deepEqual(await fresh.restore('alpha', three), three);
  assert.deepEqual(await fresh.restore('alpha', fresh.snapshot('alpha')), three);
});

test('restore refuses divergent, older, and rewritten histories', async (t) => {
  const a = createApplicationHost(hostConfig(tempDir(t)));
  const b = createApplicationHost(hostConfig(tempDir(t)));
  const a1 = (await a.execute(addNote('from a', opKey('a1')))).snapshot;
  const b1 = (await b.execute(addNote('from b', opKey('b1')))).snapshot;
  await assert.rejects(b.restore('alpha', a1), { code: 'APP_DIVERGED' });
  const a2 = (await a.execute(addNote('more a', opKey('a2')))).snapshot;
  await assert.rejects(b.restore('alpha', a2), { code: 'APP_DIVERGED' });
  assert.deepEqual(b.snapshot('alpha'), b1);

  // An older snapshot from the same history cannot roll the host back.
  await assert.rejects(a.restore('alpha', a1), { code: 'APP_DIVERGED' });
  await assert.rejects(a.restore('alpha', a.snapshot('beta') && { ...a1, revision: 1 }), { code: 'APP_DIVERGED' });
  assert.deepEqual(a.snapshot('alpha'), a2);

  // A descendant claim whose earlier receipts or events were rewritten is refused.
  const c = createApplicationHost(hostConfig(tempDir(t)));
  await c.restore('alpha', a1);
  const rewritten = structuredClone(a2);
  rewritten.receipts[0].output = 7;
  await assert.rejects(c.restore('alpha', rewritten), { code: 'APP_DIVERGED' });
  const renamed = structuredClone(a2);
  renamed.events[0].summary = 'rewritten summary';
  await assert.rejects(c.restore('alpha', renamed), { code: 'APP_DIVERGED' });
  const relinked = structuredClone(a2);
  relinked.lineage[1] = 'e'.repeat(64);
  await assert.rejects(c.restore('alpha', relinked), { code: 'APP_DIVERGED' });
  assert.deepEqual(c.snapshot('alpha'), a1);

  // A host configured with different initial data is incompatible.
  const elsewhere = createApplicationHost(hostConfig(tempDir(t), {
    projects: { alpha: { title: 'Other', notes: [] }, beta: { title: 'Beta', notes: ['seed'] } },
  }));
  await assert.rejects(elsewhere.restore('alpha', a2), { code: 'APP_SNAPSHOT' });
  await assert.rejects(elsewhere.restore('alpha', a.snapshot('beta')), { code: 'APP_SNAPSHOT' });
});

test('restore rejects forged snapshot shapes without touching local state', async (t) => {
  const source = createApplicationHost(hostConfig(tempDir(t)));
  await source.execute(addNote('one', opKey(1)));
  const base = (await source.execute(addNote('two', opKey(2)))).snapshot;
  const dir = tempDir(t);
  const target = createApplicationHost(hostConfig(dir));
  const forged = [
    (s) => { s.extra = true; },
    (s) => { delete s.events; },
    (s) => { s.type = 'superagent-app'; },
    (s) => { s.version = 2; },
    (s) => { s.app.version = '1.0.1'; },
    (s) => { s.app.id = 'other-app'; },
    (s) => { s.app.extra = 1; },
    (s) => { s.project = 'beta'; },
    (s) => { s.revision = 3; },
    (s) => { s.revision = 33; },
    (s) => { s.revision = -1; },
    (s) => { s.revision = '2'; },
    (s) => { s.lineage.pop(); },
    (s) => { s.lineage[1] = 'zz'; },
    (s) => { s.lineage[0] = 'f'.repeat(64); },
    (s) => { s.receipts.pop(); },
    (s) => { s.receipts[1].command = 'drop-all'; },
    (s) => { s.receipts[1].command = 'constructor'; },
    (s) => { s.receipts[1].extra = 1; },
    (s) => { delete s.receipts[1].inputDigest; },
    (s) => { s.receipts[1].key = s.receipts[0].key; s.events[1].key = s.receipts[0].key; },
    (s) => { s.receipts[1].actor.agentId = 'not-a-uuid'; },
    (s) => { s.receipts[1].output = 99; },
    (s) => { s.events[1].revision = 1; },
    (s) => { s.events[1].key = s.receipts[0].key; },
    (s) => { s.events[1].summary = 'two\nlines'; },
    (s) => { s.events.reverse(); },
    (s) => { s.data.notes = 'one'; },
    (s) => { s.data.owner = 'mallory'; },
    (s) => { s.data = JSON.parse('{"title":"Alpha","notes":[],"__proto__":{"admin":true}}'); },
    (s) => { s.data.notes = Array.from({ length: 13 }, () => 'x'.repeat(4096)); },
  ];
  for (const change of forged) {
    const candidate = structuredClone(base);
    change(candidate);
    await assert.rejects(target.restore('alpha', candidate), { code: 'APP_SNAPSHOT' }, change.toString());
  }
  for (const value of [null, [], 'snapshot', undefined, { ...base, data: undefined }]) {
    await assert.rejects(target.restore('alpha', value), { code: 'APP_SNAPSHOT' });
  }
  assert.equal(target.snapshot('alpha').revision, 0);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('tampered stored state is refused on read, execute, and restore', async (t) => {
  const dir = tempDir(t);
  const host = createApplicationHost(hostConfig(dir));
  const committed = (await host.execute(addNote('one', opKey(1)))).snapshot;
  const file = path.join(dir, 'project-alpha.json');

  const tamper = (change) => {
    const value = structuredClone(committed);
    change(value);
    fs.writeFileSync(file, JSON.stringify(value));
  };
  for (const change of [
    (s) => { s.receipts[0].command = 'drop-all'; },
    (s) => { s.lineage = []; },
    (s) => { s.data.notes = [1]; },
    (s) => { s.app.version = '9.9.9'; },
    (s) => { s.project = 'beta'; },
  ]) {
    tamper(change);
    assert.throws(() => host.snapshot('alpha'), { code: 'APP_STATE' });
    assert.throws(() => createApplicationHost(hostConfig(dir)).snapshot('alpha'), { code: 'APP_STATE' });
    await assert.rejects(host.execute(addNote('two', opKey(2))), { code: 'APP_STATE' });
    await assert.rejects(host.restore('alpha', committed), { code: 'APP_STATE' });
  }
  fs.writeFileSync(file, '{"type":');
  assert.throws(() => host.snapshot('alpha'), { code: 'APP_STATE' });
  fs.writeFileSync(file, 'x'.repeat(48 * 1024 + 1));
  assert.throws(() => host.snapshot('alpha'), { code: 'APP_STATE' });

  fs.writeFileSync(file, JSON.stringify(committed));
  assert.deepEqual(host.snapshot('alpha'), committed);
});

test('journal growth is bounded to 32 commands and replay still works at the bound', async (t) => {
  const host = createApplicationHost(hostConfig(tempDir(t)));
  let last;
  for (let i = 0; i < 32; i += 1) {
    last = i % 4 === 3
      ? await host.execute({ project: 'alpha', command: 'count-notes', key: opKey(`j${i}`), input: true, actor: actor() })
      : await host.execute(addNote(`n${i}`, opKey(`j${i}`)));
    assert.equal(last.cached, false);
  }
  assert.equal(last.snapshot.revision, 32);
  assert.equal(last.snapshot.lineage.length, 32);
  await assert.rejects(host.execute(addNote('overflow', opKey('j32'))), { code: 'APP_LIMIT' });
  assert.equal((await host.execute(addNote('n0', opKey('j0')))).cached, true);
  assert.equal(host.snapshot('alpha').revision, 32);

  const replica = createApplicationHost(hostConfig(tempDir(t)));
  assert.deepEqual(await replica.restore('alpha', last.snapshot), last.snapshot);
  await assert.rejects(replica.execute(addNote('overflow', opKey('j32'))), { code: 'APP_LIMIT' });
});

test('snapshots are bounded to 48 KiB', async (t) => {
  const host = createApplicationHost(hostConfig(tempDir(t)));
  let committed = 0;
  let refused;
  for (let i = 0; i < 20 && !refused; i += 1) {
    try {
      await host.execute(addNote(String(i % 10).repeat(4096), opKey(`big${i}`)));
      committed += 1;
    } catch (error) {
      refused = error;
    }
  }
  assert.equal(refused?.code, 'APP_LIMIT');
  assert.ok(committed >= 1 && committed < 13);
  const snapshot = host.snapshot('alpha');
  assert.equal(snapshot.revision, committed);
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) <= 48 * 1024);

  const huge = { title: 'Huge', notes: Array.from({ length: 13 }, () => 'h'.repeat(4096)) };
  assert.throws(() => createApplicationHost(hostConfig(tempDir(t), { projects: { huge } })), { code: 'APP_LIMIT' });
});
