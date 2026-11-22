import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { runPlatformDemo } from '../scripts/platform-demo.mjs';

test('a lost application object acknowledgment does not repeat a durable native edit', { timeout: 65000 }, async () => {
  let acknowledgedObjects = 0;
  let dropped = false;
  const lighthouseProxy = async (upstream) => {
    const server = http.createServer(async (req, res) => {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        const operation = JSON.parse(body).payload?.op;
        const response = await fetch(new URL(req.url, upstream), { method: 'POST', body,
          headers: { 'content-type': 'application/json' } });
        const bytes = Buffer.from(await response.arrayBuffer());
        if (response.ok && operation === 'project-put' && JSON.parse(bytes).payload?.result &&
            ++acknowledgedObjects === 2) {
          dropped = true;
          res.destroy();
          return;
        }
        res.writeHead(response.status, { 'content-type': 'application/json' });
        res.end(bytes);
      } catch {
        res.destroy();
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return { endpoint: 'http://127.0.0.1:' + server.address().port, async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    } };
  };
  const { evidence } = await runPlatformDemo({ output: () => {}, lighthouseProxy });
  assert.equal(dropped, true);
  assert.equal(evidence.reopenedProjectRevision, 2);
  assert.equal(evidence.projectRestartVerified, true);
  assert.equal(evidence.verified.delegations, 1);
  assert.equal(evidence.verified.recoveryHops, 1);
});
