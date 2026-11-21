import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import test from 'node:test';
import { SERVICE_PORT } from '../src/server-setup.js';
import { openStation } from '../src/station.js';

test('the setup agent leaves an occupied service port and approved directory untouched', async (t) => {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(parent, 'superagent-provision-')));
  t.after(() => {
    assert.equal(path.dirname(root), parent);
    assert.match(path.basename(root), /^superagent-provision-/);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const folder = path.join(root, 'approved');
  fs.mkdirSync(folder);
  const owner = net.createServer((socket) => socket.end());
  owner.listen(SERVICE_PORT, '127.0.0.1');
  await once(owner, 'listening');
  t.after(() => new Promise((resolve) => owner.close(resolve)));
  const station = openStation({ stateDir: path.join(root, 'agent'), folder });
  await station.start({ job: 'server-setup', maxSteps: 0 });
  await assert.rejects(station.resume(), { code: 'SETUP_PORT' });
  assert.deepEqual(fs.readdirSync(folder), []);
  assert.equal(station.readCheckpoint().nextStep, 0);
  assert.ok(!station.has('service-plan.json'));
});
