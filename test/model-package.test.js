import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StationError } from '../src/station.js';
import { inspectModelHost, installModel } from '../src/model-package.js';

// Each test works under a temp root outside the repository, removed afterwards.
function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'superagent-model-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const inbox = path.join(root, 'inbox');
  const models = path.join(root, 'models');
  fs.mkdirSync(inbox);
  fs.mkdirSync(models);
  return { root, inbox, models };
}

// Small synthetic GGUF-like blob: magic, version 3, then filler.
function blob(size = 256, fill = 7) {
  const data = Buffer.alloc(size, fill);
  data.write('GGUF', 0, 'ascii');
  data.writeUInt32LE(3, 4);
  return data;
}

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const isModelError = (e) => e instanceof StationError && e.code === 'MODEL_PACKAGE';

function stage(inbox, data, name = 'model.gguf') {
  const file = path.join(inbox, name);
  fs.writeFileSync(file, data);
  return file;
}

test('inspectModelHost reports compatibility without changing anything', (t) => {
  const { models } = sandbox(t);
  const ok = inspectModelHost({ directory: models, bytes: 256, memoryMiB: 1 });
  assert.equal(ok.compatible, true);
  assert.ok(ok.freeDiskBytes > 256);
  assert.ok(ok.freeMemoryMiB >= 1);

  assert.equal(inspectModelHost({ directory: models, bytes: Number.MAX_SAFE_INTEGER, memoryMiB: 1 }).compatible, false);
  assert.equal(inspectModelHost({ directory: models, bytes: 256, memoryMiB: Number.MAX_SAFE_INTEGER }).compatible, false);
  assert.deepEqual(fs.readdirSync(models), []);

  assert.throws(() => inspectModelHost({ directory: models, bytes: 0, memoryMiB: 1 }), isModelError);
  assert.throws(() => inspectModelHost({ directory: models, bytes: 1.5, memoryMiB: 1 }), isModelError);
  assert.throws(() => inspectModelHost({ directory: models, bytes: 256, memoryMiB: -1 }), isModelError);
  assert.throws(
    () => inspectModelHost({ directory: path.join(models, 'missing'), bytes: 256, memoryMiB: 1 }),
    isModelError,
  );
});

test('successful import commits <digest>.gguf and keeps the source', async (t) => {
  const { inbox, models } = sandbox(t);
  const data = blob();
  const source = stage(inbox, data);
  const digest = sha(data);

  const result = await installModel({ source, directory: models, bytes: data.length, digest });
  assert.equal(result.digest, digest);
  assert.equal(result.bytes, data.length);
  assert.equal(path.basename(result.file), `${digest}.gguf`);
  assert.equal(path.dirname(result.file), fs.realpathSync(models));
  assert.ok(fs.readFileSync(result.file).equals(data));
  assert.ok(fs.readFileSync(source).equals(data), 'source is intact');
  assert.deepEqual(fs.readdirSync(models), [`${digest}.gguf`], 'no temp files remain');
});

test('an identical retry succeeds and leaves the file unchanged', async (t) => {
  const { inbox, models } = sandbox(t);
  const data = blob();
  const source = stage(inbox, data);
  const args = { source, directory: models, bytes: data.length, digest: sha(data) };

  const first = await installModel(args);
  const second = await installModel(args);
  assert.deepEqual(second, first);
  assert.ok(fs.readFileSync(first.file).equals(data));
  assert.equal(fs.readdirSync(models).length, 1);
});

test('digest mismatch, size mismatch, and bad magic are rejected cleanly', async (t) => {
  const { inbox, models } = sandbox(t);
  const data = blob();
  const source = stage(inbox, data);
  const good = { source, directory: models, bytes: data.length, digest: sha(data) };

  await assert.rejects(installModel({ ...good, digest: sha(Buffer.from('other')) }), isModelError);
  await assert.rejects(installModel({ ...good, bytes: data.length - 1 }), isModelError);
  await assert.rejects(installModel({ ...good, bytes: data.length + 1 }), isModelError);
  await assert.rejects(installModel({ ...good, digest: 'ABC' }), isModelError);

  const plain = Buffer.alloc(64, 1);
  const plainSource = stage(inbox, plain, 'plain.bin');
  await assert.rejects(
    installModel({ source: plainSource, directory: models, bytes: plain.length, digest: sha(plain) }),
    isModelError,
  );

  assert.deepEqual(fs.readdirSync(models), [], 'nothing committed and no temp left behind');
  assert.ok(fs.readFileSync(source).equals(data), 'source is intact');
});

test('a conflicting target is never overwritten', async (t) => {
  const { inbox, models } = sandbox(t);
  const data = blob();
  const source = stage(inbox, data);
  const digest = sha(data);
  const target = path.join(fs.realpathSync(models), `${digest}.gguf`);
  const other = blob(data.length, 9);
  fs.writeFileSync(target, other);

  await assert.rejects(installModel({ source, directory: models, bytes: data.length, digest }), isModelError);
  assert.ok(fs.readFileSync(target).equals(other), 'conflicting file is unchanged');
  assert.deepEqual(fs.readdirSync(models), [`${digest}.gguf`]);
});

test('nonregular and symlink sources are rejected', async (t) => {
  const { inbox, models } = sandbox(t);
  const data = blob();
  const digest = sha(data);
  const real = stage(inbox, data);

  await assert.rejects(installModel({ source: inbox, directory: models, bytes: data.length, digest }), isModelError);

  const link = path.join(inbox, 'link.gguf');
  try {
    fs.symlinkSync(real, link, 'file');
  } catch (e) {
    t.diagnostic(`symlink check skipped: ${e.code}`);
    return;
  }
  await assert.rejects(installModel({ source: link, directory: models, bytes: data.length, digest }), isModelError);
  assert.deepEqual(fs.readdirSync(models), []);
});
