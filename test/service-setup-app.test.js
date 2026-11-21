import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createService } from '../suitcases/service-setup/service.mjs';

const serviceUrl = new URL('../suitcases/service-setup/service.mjs', import.meta.url);
const settingsUrl = new URL('../suitcases/service-setup/settings.json', import.meta.url);
const settings = JSON.parse(fs.readFileSync(settingsUrl, 'utf8'));
const PROOF = '0123456789abcdef0123456789abcdef';

async function withServer(t, proof = PROOF) {
  const server = createService(settings, proof);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  return `http://127.0.0.1:${server.address().port}`;
}

test('settings.json has the exact approved content', () => {
  assert.deepEqual(settings, {
    schema: 1,
    service: 'field-notes',
    release: '1.0.0',
    sample: 'Field survey archive ready.',
  });
});

test('createService returns an unbound server', () => {
  const server = createService(settings, PROOF);
  assert.equal(server.listening, false);
  assert.equal(server.address(), null);
});

test('GET /health returns the exact ready document with the proof', async (t) => {
  const base = await withServer(t);
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/json/);
  assert.equal(
    await res.text(),
    JSON.stringify({ service: 'field-notes', release: '1.0.0', status: 'ready', proof: PROOF }),
  );
});

test('GET /status returns the exact sample document without the proof', async (t) => {
  const base = await withServer(t);
  const res = await fetch(`${base}/status`);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.equal(
    text,
    JSON.stringify({ service: 'field-notes', release: '1.0.0', sample: 'Field survey archive ready.' }),
  );
  assert.ok(!text.includes(PROOF));
});

test('other routes are rejected with 404', async (t) => {
  const base = await withServer(t);
  for (const route of ['/', '/health/', '/health?x=1', '/Health', '/admin', '/status/extra', '/..%2Fsettings.json']) {
    const res = await fetch(`${base}${route}`);
    assert.equal(res.status, 404, route);
    assert.deepEqual(await res.json(), { error: 'not_found' });
  }
  const post = await fetch(`${base}/admin`, { method: 'POST', body: 'x' });
  assert.equal(post.status, 404);
});

test('other methods on known routes are rejected with 405', async (t) => {
  const base = await withServer(t);
  for (const route of ['/health', '/status']) {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const res = await fetch(`${base}${route}`, { method, body: 'ignored' });
      assert.equal(res.status, 405, `${method} ${route}`);
      assert.equal(res.headers.get('allow'), 'GET');
      assert.deepEqual(await res.json(), { error: 'method_not_allowed' });
    }
    const head = await fetch(`${base}${route}`, { method: 'HEAD' });
    assert.equal(head.status, 405);
  }
});

test('invalid settings and proofs are rejected', () => {
  const bad = [
    null,
    [],
    'settings',
    { ...settings, extra: true },
    { schema: 1, service: 'field-notes', release: '1.0.0' },
    { ...settings, schema: 2 },
    { ...settings, service: 'Field Notes' },
    { ...settings, release: '1.0' },
    { ...settings, sample: '' },
    { ...settings, sample: 'line\nbreak' },
    { ...settings, sample: 'x'.repeat(201) },
    { ...settings, service: 5 },
  ];
  for (const value of bad) {
    assert.throws(() => createService(value, PROOF), (e) => e instanceof TypeError || e instanceof RangeError);
  }
  for (const proof of [undefined, 5, '', 'abc', PROOF.toUpperCase(), `${PROOF}0`, 'g'.repeat(32), PROOF.slice(1)]) {
    assert.throws(() => createService(settings, proof), TypeError, String(proof));
  }
});

test('direct invocation refuses a missing proof and an invalid port without binding', () => {
  const script = fileURLToPath(serviceUrl);
  const run = (args, proof) =>
    spawnSync(process.execPath, [script, ...args], {
      encoding: 'utf8',
      timeout: 10_000,
      env: { ...process.env, SUPERAGENT_SERVICE_PROOF: proof ?? '' },
    });

  const cases = [
    run(['50123'], ''),
    run(['50123'], 'NOT-A-PROOF'),
    run(['80'], PROOF),
    run(['0'], PROOF),
    run(['70000'], PROOF),
    run(['abc'], PROOF),
    run([], PROOF),
  ];
  for (const result of cases) {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /^error: /);
    assert.ok(!result.stderr.includes(PROOF) && !result.stdout.includes(PROOF));
  }
});

test('service source binds loopback only and stays self-contained', () => {
  const source = fs.readFileSync(serviceUrl, 'utf8');
  assert.ok(source.includes("'127.0.0.1'"));
  assert.ok(!source.includes('0.0.0.0'));
  assert.ok(!/child_process|node:net|node:https|node:dgram|eval\(|new Function|fetch\(/.test(source));
  assert.ok(!/from '(?!node:)/.test(source), 'built-in imports only');
});
