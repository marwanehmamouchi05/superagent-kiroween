#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createDurableApplicationHost } from 'superagent-station/sdk';

const { values } = parseArgs({ options: { out: { type: 'string' } } });
const base = fs.realpathSync(os.tmpdir());
const root = fs.mkdtempSync(path.join(base, 'superagent-project-benchmark-'));
const integer = (max) => ({ type: 'integer', min: 0, max });
const text = { type: 'string', maxLength: 4096 };
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const options = {
  id: 'benchmark.notes', version: '1.0.0',
  dataSchema: object({ sections: { type: 'array', items: text, maxItems: 64 } }),
  projects: { notes: { sections: Array.from({ length: 64 }, () => '') } },
  commands: {
    edit: { mode: 'write', input: object({ index: integer(63), text }), output: object({ index: integer(63) }),
      apply({ data, input }) {
        data.sections[input.index] = input.text;
        return { data, output: { index: input.index }, event: 'Updated section ' + input.index };
      } },
  },
};
const actor = { agentId: 'a'.repeat(8) + '-aaaa-aaaa-aaaa-' + 'a'.repeat(12),
  missionId: 'b'.repeat(8) + '-bbbb-bbbb-bbbb-' + 'b'.repeat(12), packageDigest: 'c'.repeat(64) };
const hash = (value) => createHash('sha256').update(value).digest('hex');
const body = (index) => Array.from({ length: 64 }, (_, block) => hash(index + ':' + block)).join('');
let source;
let replica;
try {
  source = createDurableApplicationHost({ ...options, stateDir: path.join(root, 'source') });
  replica = createDurableApplicationHost({ ...options, stateDir: path.join(root, 'replica') });
  for (let index = 0; index < 64; index++) {
    await source.execute({ project: 'notes', command: 'edit', key: hash('write:' + index), actor, input: { index, text: body(index) } });
  }
  async function transfer(from, target) {
    const pending = new Set(source.objectsSince('notes', target, from));
    let objects = 0;
    let bytes = 0;
    const cpu = process.cpuUsage();
    const start = performance.now();
    await replica.restore('notes', target, (digest) => {
      assert(pending.has(digest));
      const buffer = source.readObject('notes', digest);
      objects++;
      bytes += buffer.length;
      return buffer;
    });
    assert.deepEqual(replica.checkpoint('notes'), target);
    const used = process.cpuUsage(cpu);
    return { revision: target.revision, checkpointBytes: Buffer.byteLength(JSON.stringify(target)),
      objects, bytes, cpuMicros: used.user + used.system, elapsedMs: Math.round(performance.now() - start) };
  }
  const original = source.checkpoint('notes');
  const cold = await transfer(null, original);
  await source.execute({ project: 'notes', command: 'edit', key: hash('one update'), actor, input: { index: 15, text: body(1000) } });
  const delta = await transfer(original, source.checkpoint('notes'));
  assert.deepEqual(replica.snapshot('notes'), source.snapshot('notes'));
  assert.deepEqual(replica.receipt('notes', hash('write:0')), source.receipt('notes', hash('write:0')));
  assert(delta.bytes < cold.bytes);
  const json = JSON.stringify({ platform: process.platform, mode: 'local SDK object transfer',
    nativeBytes: Buffer.byteLength(JSON.stringify(source.snapshot('notes').data)), cold, delta, modelCalls: 0 }, null, 2) + '\n';
  if (values.out) fs.writeFileSync(values.out, json, { flag: 'wx' });
  process.stdout.write(json);
} finally {
  source?.close();
  replica?.close();
  assert.equal(path.dirname(root), base);
  assert.match(path.basename(root), /^superagent-project-benchmark-/);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
}
