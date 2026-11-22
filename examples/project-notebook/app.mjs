import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { openStationProfile, startStation, stationAction, stationHistory } from 'superagent-station/sdk';
import { createLibrary } from '../reference-library/library.mjs';
import { createNotebook } from './notebook.mjs';

const { values } = parseArgs({ options: {
  state: { type: 'string' }, role: { type: 'string', default: 'editor' }, 'bridge-port': { type: 'string', default: '0' },
  'app-port': { type: 'string', default: '0' }, package: { type: 'string' },
} });
if (!values.state || !['home', 'editor', 'standby', 'library'].includes(values.role)) throw new Error('Choose a state directory and an application role.');
const root = path.resolve(values.state);
openStationProfile(root, { init: { home: 'Home', editor: 'Editor', standby: 'Standby', library: 'Library' }[values.role] });
const project = 'apollo';
const notebook = values.role === 'library' ? createLibrary(root) : createNotebook(path.join(root, 'notebook'));
const service = await startStation(root, { port: Number(values['bridge-port']), applications: values.role === 'home' ? [] : [notebook] });
const secret = randomBytes(32);
const resources = new Map([['/', ['index.html', 'text/html']], ['/style.css', ['style.css', 'text/css']], ['/screen.js', ['screen.js', 'text/javascript']]]);
const actor = { agentId: randomUUID(), missionId: randomUUID(), packageDigest: '0'.repeat(64) };

function reply(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

async function readJson(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 8192) throw new Error('The input is too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

let origin;
const server = http.createServer(async (req, res) => {
  if (!origin || req.headers.host !== new URL(origin).host) return reply(res, 403, { error: 'Open the private local application address.' });
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'");
  if (req.method === 'GET' && resources.has(req.url)) {
    const [file, type] = resources.get(req.url);
    res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
    return res.end(fs.readFileSync(new URL('./' + file, import.meta.url)));
  }
  const token = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization ?? '')?.[1];
  if (!token || !timingSafeEqual(secret, Buffer.from(token, 'hex'))) return reply(res, 403, { error: 'Open the private application link.' });
  try {
    if (req.method === 'GET' && req.url === '/state') return reply(res, 200, { role: values.role,
      notebook: notebook.snapshot(project), runs: stationHistory(service.op).slice(0, 8).map(({ id, agentId, state, holder, platform, error }) =>
        ({ id, agentId, state, holder, platform, error })), metrics: service.metrics() });
    if (req.method === 'POST' && req.headers.origin === origin && req.headers['content-type'] === 'application/json') {
      const payload = await readJson(req);
      if (['/goal', '/goal-preview'].includes(req.url) && values.package && values.role === 'home') {
        const artifact = JSON.parse(fs.readFileSync(values.package, 'utf8'));
        const { verifyAgentPackage } = await import('superagent-station/sdk');
        const { ref, manifest } = verifyAgentPackage(artifact);
        if (typeof payload.goal !== 'string' || !payload.goal.trim() || payload.goal.length > 160) throw new Error('Enter a recovery goal of up to 160 characters.');
        if (req.url === '/goal-preview') return reply(res, 200, {
          package: ref, project, protected: payload.protected === true,
          actions: ['Open or update the recovery draft', 'Ask the approved library worker for the newest usable backup', 'Save the verified checklist in the note'],
          returnedFields: Object.keys(manifest.operations['prepare-recovery'].output.properties),
        });
        return reply(res, 200, await stationAction(root, 'launch', { protected: payload.protected === true, kind: 'agent',
          input: { ref, operation: 'prepare-recovery', project, input: { goal: payload.goal, project }, initialState: { phase: 0 } } }));
      }
      if (req.url === '/rename' && values.role !== 'library') {
        const key = createHash('sha256').update(randomUUID()).digest('hex');
        const result = await notebook.execute({ project, command: 'rename-note', key, actor,
          input: { id: payload.id, title: payload.title } });
        await stationAction(root, 'app-event', { id: key, app: notebook.id, version: notebook.version, project, name: 'note-renamed' });
        return reply(res, 200, result.output);
      }
    }
    return reply(res, 404, { error: 'Unknown notebook operation.' });
  } catch (error) {
    return reply(res, 400, { error: error.message });
  }
});
server.listen(Number(values['app-port']), '127.0.0.1');
await once(server, 'listening');
origin = 'http://127.0.0.1:' + server.address().port;
const link = path.join(root, 'notebook-link.txt');
fs.writeFileSync(link, origin + '/#' + secret.toString('hex') + '\n', { mode: 0o600 });
console.log(JSON.stringify({ bridge: service.origin, app: origin, link, role: values.role }));
await new Promise((resolve) => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
server.closeAllConnections();
await Promise.all([new Promise((resolve) => server.close(resolve)), service.close()]);
notebook.close?.();
