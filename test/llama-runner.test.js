import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { ensureLlamaServer } from '../src/llama-runner.js';

const apiKey = 'synthetic-local-key-for-testing';
const name = 'synthetic-model';

async function modelListener(t) {
  const received = [];
  const server = http.createServer((req, res) => {
    received.push({ url: req.url, authorization: req.headers.authorization });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/health') return res.end(JSON.stringify({ status: 'ok' }));
    if (req.headers.authorization === `Bearer ${apiKey}`) return res.end(JSON.stringify({ data: [{ id: name }] }));
    res.statusCode = 401;
    res.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const options = {
    executable: process.execPath, weightsFile: path.resolve('synthetic.gguf'),
    apiKeyFile: path.resolve('synthetic-key.txt'), apiKey, name, host: '127.0.0.1',
    port: server.address().port, threads: 1, context: 1024,
    async verifyLaunch() {}, recordLaunch() { assert.fail('an occupied port must not launch a child'); },
  };
  return { received, options };
}

test('an occupied port without a saved instance gets neither a model token nor a replacement process', async (t) => {
  const { received, options } = await modelListener(t);
  await assert.rejects(ensureLlamaServer(options), { code: 'MODEL' });
  assert.deepEqual(received, []);
});

test('a saved instance must reject anonymous model requests and serve the approved alias', async (t) => {
  const { received, options } = await modelListener(t);
  assert.deepEqual(await ensureLlamaServer({ ...options, priorPid: process.pid }), { status: 'running', pid: process.pid });
  assert.deepEqual(received, [
    { url: '/health', authorization: undefined },
    { url: '/v1/models', authorization: undefined },
    { url: '/v1/models', authorization: `Bearer ${apiKey}` },
  ]);
});
