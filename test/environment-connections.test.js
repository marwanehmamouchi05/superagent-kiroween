import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openStationProfile, startStation, stationAction } from '../sdk/index.js';

test('model connections reopen and test the approved local profile without persisting session credentials', async () => {
  const temp = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp, 'superagent-model-connections-'));
  const station = openStationProfile(root, { init: 'Connections verification' });
  let calls = 0;
  const local = createServer((req, res) => {
    if (req.url !== '/health' || req.method !== 'GET') return res.writeHead(404).end();
    calls += 1;
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: 'ok' }));
  });
  local.listen(0, '127.0.0.1');
  await once(local, 'listening');
  let workspace;
  try {
    const profile = { id: 'local-model', provider: 'llama', model: 'approved-local',
      endpoint: `http://127.0.0.1:${local.address().port}`, weights: 'a'.repeat(64) };
    const saved = await stationAction(root, 'model-save', profile);
    assert.equal(saved.saved, true);
    await assert.rejects(stationAction(root, 'model-save', { ...profile, endpoint: 'http://127.0.0.1:9' }), { code: 'MODEL_CONNECTION' });
    await assert.rejects(stationAction(root, 'model-save', { id: 'secret', provider: 'openai', model: 'fixture', apiKey: 'fixture-secret' }),
      { code: 'MODEL_CONNECTION' });
    workspace = await startStation(root, { port: 0, consolePort: 0 });
    async function action(name, data) {
      const link = new URL(fs.readFileSync(station.identity.file('operator-link.txt'), 'utf8').trim());
      const reply = await fetch(new URL('/api/action', link), { method: 'POST', headers: { origin: link.origin,
        'Content-Type': 'application/json', authorization: `Bearer ${link.hash.slice(1)}` }, body: JSON.stringify({ action: name, data }) });
      assert.equal(reply.status, 200);
      return reply.json();
    }
    assert.equal((await action('connections-list', {})).models[0].active, true);
    const tested = await action('model-test', { id: profile.id });
    assert.deepEqual(tested, { id: profile.id, digest: saved.digest, verified: true, modelCalls: 0 });
    assert.ok(calls >= 1);
    await action('model-connect', { id: 'session-cloud', provider: 'openai', model: 'fixture', apiKey: 'fixture-secret' });
    assert.equal((await action('connections-list', {})).active.length, 2);
    assert.ok(!fs.readFileSync(station.identity.file('model-connections.json'), 'utf8').includes('fixture-secret'));
    await workspace.close();
    workspace = await startStation(root, { port: 0, consolePort: 0 });
    assert.deepEqual((await action('connections-list', {})).active.map(({ id }) => id), ['local-model']);
    await action('model-disconnect', { id: profile.id, digest: saved.digest });
    assert.deepEqual((await action('connections-list', {})).active, []);
  } finally {
    await workspace?.close();
    await new Promise((resolve) => { local.close(resolve); local.closeAllConnections(); });
    const safe = fs.realpathSync(root);
    if (path.dirname(safe) === temp && path.basename(safe).startsWith('superagent-model-connections-')) {
      fs.rmSync(safe, { recursive: true, force: true, maxRetries: 3 });
    }
  }
});
