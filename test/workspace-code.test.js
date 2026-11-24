import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { openStationProfile, startStation, stationHistory } from '../sdk/index.js';
import { createWorkspaceCode } from '../src/workspace/code-host.js';

test('approved code edits are pinned, dispatched once and preserve unrelated files', async () => {
  const parent = fs.realpathSync(os.tmpdir());
  const folder = fs.mkdtempSync(path.join(parent, 'superagent-code-test-'));
  const root = path.join(folder, 'station');
  const checkout = path.join(folder, 'checkout');
  fs.mkdirSync(checkout);
  const op = openStationProfile(root, { init: 'Code Station' });
  const file = path.join(checkout, 'example.mjs');
  const other = path.join(checkout, 'other.mjs');
  fs.writeFileSync(file, 'export const title = "Old";\r\nexport const keep = true;\r\n');
  fs.writeFileSync(other, 'export const title = "Keep";\n');
  const code = createWorkspaceCode(root, { directory: checkout, title: 'Test checkout', files: ['example.mjs'] });
  let service;
  try {
    assert.throws(() => code.capture('other.mjs'), { code: 'WORKSPACE_CODE' });
    const original = code.capture('example.mjs');
    assert.throws(() => code.preview(original, { find: 'export const title = "Old";', replace: 'export const title = ;' }),
      /syntax check/);
    const change = code.preview(original, { find: '"Old"', replace: '"New"' });
    fs.appendFileSync(file, '// Changed after review.\r\n');
    await assert.rejects(code.launch(change, randomUUID()), /source changed since review/);
    assert.match(fs.readFileSync(file, 'utf8'), /Changed after review/);
    fs.writeFileSync(file, original.source);
    service = await startStation(root, { headless: true, port: 0, applications: [code.host] });
    const id = randomUUID();
    const first = await code.launch(change, id);
    assert.deepEqual(await code.launch(change, id), first);
    let settled;
    for (let attempt = 0; attempt < 160; attempt++) {
      [settled] = stationHistory(op, id);
      if (['completed', 'paused', 'cancelled', 'unverified'].includes(settled.state)) break;
      await wait(50);
    }
    assert.equal(settled.state, 'completed', settled.error?.message);
    assert.equal(settled.agentId, first.agentId);
    assert.deepEqual(settled.platform.output, { file: 'example.mjs', sha256: change.after, check: 'JavaScript syntax and read-back' });
    assert.equal(fs.readFileSync(file, 'utf8'), 'export const title = "New";\r\nexport const keep = true;\r\n');
    assert.equal(fs.readFileSync(other, 'utf8'), 'export const title = "Keep";\n');
    assert.equal(code.host.snapshot('workspace-development').revision, 1);
  } finally {
    await service?.close();
    code.host.close();
    assert.equal(path.dirname(fs.realpathSync(folder)), parent);
    assert.match(path.basename(folder), /^superagent-code-test-/);
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  }
});
