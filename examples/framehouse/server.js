import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { canonical, writeAtomic } from '../../src/station.js';
import { withStationLock } from '../../src/station-lock.js';
import {
  permittedProgramAction, programSignature, PROGRAM_LIMIT, PROGRAM_RECORD, validProgramBinding, verifiesProgramSignature,
} from '../../src/program-access.js';
import { newGame, patrol, playerTurn, rivalTurn } from './relay-run.js';

const NAME = 'framehouse';
const STATE = 'workbench.json';
const ARCHIVE = 'review-archive.txt';
const EXPORTS = 'export-queue.json';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const ASSETS = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/workbench.js', ['workbench.js', 'text/javascript; charset=utf-8']],
]);
const PROJECTS = [
  { id: 'F04', title: 'Tideglass', task: 'Color pass', initials: 'MC', artist: 'Mira Chen', status: 'review', due: 'Today' },
  { id: 'F08', title: 'Paper Satellites', task: 'Lighting', initials: 'TL', artist: 'Theo Lee', status: 'active', due: 'Tomorrow' },
  { id: 'F13', title: 'Night Orchard', task: 'Final mix', initials: 'RS', artist: 'Rina Shah', status: 'review', due: 'Today' },
  { id: 'F17', title: 'Quiet Current', task: 'Delivery', initials: 'JV', artist: 'Jules Vega', status: 'ready', due: 'Friday' },
  { id: 'F21', title: 'Waterline', task: 'Compositing', initials: 'AN', artist: 'Avery Nwosu', status: 'active', due: 'Friday' },
];
const DEFAULT_LAYOUT = { view: 'timeline', scale: 'standard', order: ['queue', 'systems', 'review'] };

function checkedFile(folder, filename) {
  const file = path.join(folder, filename);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > PROGRAM_LIMIT || fs.realpathSync(file) !== file) throw new Error('Invalid studio file.');
  return fs.readFileSync(file, 'utf8');
}

function statusOf(check) {
  try { return check(); } catch { return 'down'; }
}

function serviceHealth(folder) {
  return [
    { id: 'review-archive', label: 'Review archive', status: statusOf(() =>
      checkedFile(folder, ARCHIVE).trim() ? 'ok' : 'degraded') },
    { id: 'export-queue', label: 'Export queue', status: statusOf(() => {
      const queue = JSON.parse(checkedFile(folder, EXPORTS));
      if (!Array.isArray(queue.pending) || !queue.pending.every((id) => typeof id === 'string')) return 'down';
      return queue.pending.length <= 2 ? 'ok' : 'degraded';
    }) },
    { id: 'workbench', label: 'Studio workbench', status: 'ok' },
  ];
}

function knownLayout(value) {
  return value && ['timeline', 'reviews'].includes(value.view) && ['standard', 'large'].includes(value.scale) &&
    Array.isArray(value.order) && value.order.length === 3 && new Set(value.order).size === 3 &&
    value.order.every((name) => ['queue', 'review', 'systems'].includes(name));
}

function expectedBrief(services, projects) {
  const attention = services.filter(({ status }) => status !== 'ok').map(({ id, status }) => ({ id, status }))
    .sort((a, b) => a.id.localeCompare(b.id, 'en'));
  return { ready: services.length - attention.length, attention, pendingReviews: projects.filter((item) => item.status === 'review').length };
}

function viewFor(role, state, services) {
  if (role === 'interface-designer') return { layout: state.layout, queue: state.projects.map(({ status }) => ({ status })) };
  if (role === 'game-rival') return { game: state.game };
  return { services: services.map(({ id, status }) => ({ id, status })), queue: state.projects.map(({ status }) => ({ status })), brief: state.brief?.value ?? null };
}

function outcome(role, request, state, services) {
  if (role === 'interface-designer') {
    if (!knownLayout(request.value)) throw new Error('This layout is outside the workbench grammar.');
    const { view, scale, order } = request.value;
    return { layout: { view, scale, order }, layoutBy: request.agentId };
  }
  if (role === 'game-rival') {
    if (state.game.mode !== 'superagent') throw new Error('This playtest has a classic rival.');
    return { game: rivalTurn(state.game, request.value, { type: 'superagent', agentId: request.agentId }) };
  }
  const brief = expectedBrief(services, state.projects);
  const value = request.value ?? {};
  if (canonical(brief) !== canonical({ ready: value.ready, attention: value.attention, pendingReviews: value.pendingReviews })) return;
  const note = value.note;
  if (note !== undefined && (typeof note !== 'string' || note.length > 500)) throw new Error('The local note is too long.');
  return { brief: { value: { ...brief, ...(note ? { note } : {}) }, agentId: request.agentId, at: new Date().toISOString() } };
}

async function readBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > PROGRAM_LIMIT) throw new Error('Request is too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function send(response, status, body, type = 'application/json; charset=utf-8') {
  response.writeHead(status, {
    'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  });
  response.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

function loadState(folder) {
  const filename = path.join(folder, STATE);
  if (fs.existsSync(filename)) return JSON.parse(checkedFile(folder, STATE));
  const first = { revision: 0, layout: DEFAULT_LAYOUT, projects: PROJECTS, game: newGame(), brief: null, receipts: [] };
  const files = [[ARCHIVE, 'Tideglass F04\nNight Orchard F13\n'], [EXPORTS, '{"pending":["F17"]}\n']];
  for (const [name, data] of files) {
    const target = path.join(folder, name);
    if (!fs.existsSync(target)) writeAtomic(target, data, 0o600, { exclusive: true });
  }
  writeAtomic(filename, JSON.stringify(first), 0o600, { exclusive: true });
  return first;
}

async function startProgram(root, port) {
  let state = loadState(root);
  const registrationFile = path.join(root, PROGRAM_RECORD);
  const previous = fs.existsSync(registrationFile) ? JSON.parse(checkedFile(root, PROGRAM_RECORD)) : null;
  const instance = previous?.instance ?? crypto.randomUUID();
  const secret = previous?.secret ?? crypto.randomBytes(32).toString('hex');
  if (previous) {
    const { secret: key, ...binding } = previous;
    if (!validProgramBinding(binding, NAME) || typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) {
      throw new Error('The existing program registration is invalid.');
    }
  }

  const commit = (updates, receipt) => {
    const next = {
      ...state, ...updates, revision: state.revision + 1,
      ...(receipt ? { receipts: [...state.receipts.slice(-39), receipt] } : {}),
    };
    writeAtomic(path.join(root, STATE), JSON.stringify(next), 0o600);
    state = next;
  };

  function agentRequest(request, signature, response) {
    if (!request || request.instance !== instance || typeof request.agentId !== 'string' || !UUID.test(request.agentId) ||
        !permittedProgramAction(request.role, request.kind) || !verifiesProgramSignature(secret, request, signature)) {
      return send(response, 403, { error: 'This program action needs an approved Station.' });
    }
    const answer = (status, info) => {
      const payload = { instance, kind: request.kind, ...info };
      send(response, status, { payload, signature: programSignature(secret, { request, response: payload }) });
    };
    const health = serviceHealth(root);
    if (request.kind === 'inspect') {
      return answer(200, { revision: state.revision, snapshot: viewFor(request.role, state, health) });
    }
    const effect = programSignature(secret, request);
    const prior = state.receipts.find((item) => item.effect === effect);
    if (prior) return answer(200, { revision: prior.revision });
    if (request.revision !== state.revision) return answer(409, { conflict: true, revision: state.revision });
    const updates = outcome(request.role, request, state, health);
    if (!updates) return answer(409, { conflict: true, revision: state.revision });
    commit(updates, { effect, revision: state.revision + 1 });
    return answer(200, { revision: state.revision });
  }

  const assets = new Map([...ASSETS].map(([route, [file, type]]) =>
    [route, { content: fs.readFileSync(new URL('./' + file, import.meta.url)), type }]));
  const server = http.createServer({ requestTimeout: 4000 }, async (request, response) => {
    try {
      if (request.headers.host !== '127.0.0.1:' + server.address().port) return send(response, 403, { error: 'Use the local studio address.' });
      if (request.method === 'GET' && request.url === '/favicon.ico') {
        response.writeHead(204);
        return response.end();
      }
      if (request.method === 'GET' && assets.has(request.url)) {
        const asset = assets.get(request.url);
        return send(response, 200, asset.content, asset.type);
      }
      if (state.game.turn === 'rival' && Date.now() >= state.game.due) commit({ game: patrol(state.game, 'fallback') });
      if (request.method === 'GET' && request.url === '/state') {
        const { receipts, ...publicState } = state;
        return send(response, 200, { ...publicState, services: serviceHealth(root) });
      }
      if (request.method !== 'POST' || !['/play', '/superagent'].includes(request.url)) {
        return send(response, 404, { error: 'This route is unavailable.' });
      }
      if (request.headers.origin && request.headers.origin !== 'http://' + request.headers.host) {
        return send(response, 403, { error: 'Use the studio on this device.' });
      }
      if (request.headers['content-type'] !== 'application/json') {
        return send(response, 415, { error: 'Send a JSON action.' });
      }
      const body = await readBody(request);
      if (request.url === '/superagent') return agentRequest(body, request.headers['x-program-signature'], response);
      if (body.action === 'reset') commit({ game: newGame(body.mode) });
      else if (body.action === 'move') commit({ game: playerTurn(state.game, body.to, Date.now()) });
      else return send(response, 400, { error: 'Choose a game action.' });
      return send(response, 200, { game: state.game });
    } catch {
      if (!response.headersSent) send(response, 400, { error: 'That action is unavailable. Refresh the workbench and try again.' });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port ?? previous?.port ?? 0, '127.0.0.1', resolve);
  });
  const actualPort = server.address().port;
  const binding = { id: NAME, instance, port: actualPort };
  try {
    if (!previous || previous.port !== actualPort) {
      writeAtomic(registrationFile, JSON.stringify({ ...binding, secret }), 0o600);
    }
  } catch (error) {
    server.close();
    throw error;
  }
  return { server, url: 'http://127.0.0.1:' + actualPort, binding };
}

export function listenFramehouse({ folder, port }) {
  const root = fs.realpathSync(folder);
  const ready = Promise.withResolvers();
  const closed = withStationLock(root, async () => {
    const running = await startProgram(root, port);
    ready.resolve({ ...running, closed });
    await once(running.server, 'close');
  });
  void closed.catch(ready.reject);
  return ready.promise;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { folder: { type: 'string' }, port: { type: 'string' } } });
  if (!values.folder) throw new Error('Pass an existing program state directory with --folder.');
  const running = await listenFramehouse({ folder: values.folder, port: values.port === undefined ? undefined : Number(values.port) });
  console.log(running.url);
}
