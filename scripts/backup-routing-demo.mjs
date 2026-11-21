import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createInterface as promptInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { keyFingerprint } from '../src/bridge-crypto.js';
import { openStation } from '../src/station.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const exec = promisify(execFile);
const project = 'kiroween-project';
const backupId = 'project-backup-001';
const modes = ['normal', 'offline', 'decline', 'mismatch', 'interactive'];
const { values } = parseArgs({ options: Object.fromEntries(modes.map((mode) => [mode, { type: 'boolean' }])) });
const selected = modes.filter((mode) => values[mode]);
if (selected.length > 1) throw new Error('Choose one demo mode.');
const mode = selected[0] ?? 'interactive';
const interactive = mode === 'interactive';
const parent = fs.realpathSync(os.tmpdir());
const root = fs.realpathSync(fs.mkdtempSync(path.join(parent, 'superagent-routing-')));
const children = new Set();
const layout = [
  ['home', 'Home', 'Mission owner'],
  ['catalog', 'Catalog', 'Backup manifest'],
  ['preferred', 'Preferred archive', 'Local verifier'],
  ['mirror', 'Mirror archive', 'Local verifier'],
];

function makeStation(id, label, role) {
  const folder = path.join(root, id + '-files');
  fs.mkdirSync(folder);
  const options = { stateDir: path.join(root, id), folder };
  const station = openStation(options);
  return { id, label, role, pin: keyFingerprint(station.publicKey), options };
}

function cliArgs(command, station, ...options) {
  const { stateDir, folder } = station.options;
  return [cli, command, '--state-dir', stateDir, '--folder', folder, ...options];
}

function launch(args) {
  const child = spawn(process.execPath, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  children.add(child);
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (text) => { stderr = (stderr + text).slice(-4096); });
  child.stdin.on('error', () => {});
  const stdout = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => {
      children.delete(child);
      resolve({ code, signal, stderr });
    });
  });
  return { child, closed, stdout };
}

async function startBridge(station, policy) {
  const config = policy ? ['--backup-policy', writeJson(station.id + '-policy.json', policy)] : [];
  const process = launch(cliArgs('bridge-listen', station, '--port', '0', ...config));
  const origin = await Promise.race([
    new Promise((resolve) => {
      process.stdout.on('line', (line) => {
        const url = /^Bridge listening on (http:\/\/127\.0\.0\.1:\d+)$/.exec(line)?.[1];
        if (url) resolve(url);
      });
    }),
    process.closed.then(({ stderr }) => { throw new Error(stderr || 'Bridge exited before listening.'); }),
  ]);
  Object.assign(station, { origin, process });
}

function writeJson(name, value) {
  const file = path.join(root, name);
  fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  return file;
}

async function openView() {
  const clients = new Set();
  const events = [];
  const files = new Map([
    ['/', ['index.html', 'text/html']],
    ['/view.js', ['view.js', 'text/javascript']],
    ['/view.css', ['view.css', 'text/css']],
  ].map(([route, [file, type]]) => [route, { type, body: fs.readFileSync(new URL('../fixtures/backup-routing/' + file, import.meta.url)) }]));
  const frame = (event, index) => 'id: ' + (index + 1) + '\ndata: ' + JSON.stringify(event) + '\n\n';
  const server = http.createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'");
    if (req.method !== 'GET' || req.headers.host !== '127.0.0.1:' + server.address()?.port) {
      res.writeHead(403).end();
      return;
    }
    const asset = files.get(req.url);
    if (asset) {
      res.writeHead(200, { 'Content-Type': asset.type + '; charset=utf-8' }).end(asset.body);
    } else if (req.url === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      const last = Number(req.headers['last-event-id'] ?? 0);
      const offset = Number.isInteger(last) && last >= 0 && last <= events.length ? last : 0;
      res.write(events.slice(offset).map((event, index) => frame(event, offset + index)).join(''));
      clients.add(res);
      res.on('close', () => clients.delete(res));
    } else res.writeHead(req.url === '/favicon.ico' ? 204 : 404).end();
  });
  server.maxConnections = 12;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: 'http://127.0.0.1:' + server.address().port + '/',
    publish(event) {
      events.push(event);
      for (const client of clients) client.write(frame(event, events.length - 1));
    },
    close() {
      for (const client of clients) client.end();
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

let view;
let prompt;
let interrupted = false;
const stopPrompt = new AbortController();
function interrupt() {
  interrupted = true;
  stopPrompt.abort();
  for (const child of children) child.kill();
}
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);

try {
  const stations = layout.map(([id, label, role]) => makeStation(id, label, role));
  const [home, catalog, preferred, mirror] = stations;
  const sample = gzipSync(Buffer.from(JSON.stringify({
    files: { 'README.md': '# Kiroween routing sample\n', 'src/mission.txt': 'Private synthetic project snapshot.\n' },
  })));
  const expected = createHash('sha256').update(sample).digest('hex');
  for (const archive of [preferred, mirror]) {
    const bytes = archive === preferred && mode === 'mismatch' ? Buffer.concat([sample, Buffer.from('changed')]) : sample;
    fs.writeFileSync(path.join(archive.options.folder, 'project-backup.gz'), bytes);
  }
  await startBridge(home);
  const common = { project, owners: [{ pin: home.pin, endpoint: home.origin }], minutes: 2 };
  const archivePolicy = {
    ...common, operation: 'verify', report: 'match-only', catalogs: [catalog.pin],
    archives: [{ backupId, file: 'project-backup.gz' }],
  };
  await Promise.all([
    startBridge(catalog, {
      ...common, operation: 'catalog', backups: [{ backupId, expected, copies: [preferred.pin, mirror.pin] }],
    }),
    startBridge(preferred, archivePolicy),
    startBridge(mirror, archivePolicy),
  ]);
  const peers = stations.slice(1).map(({ pin, origin }) => ({ pin, endpoint: origin }));
  const trusted = writeJson('trusted.json', peers);
  const roster = stations.map(({ id, label, role, pin, origin }) => ({ id, label, role, pin, origin }));
  const name = (pin) => roster.find((entry) => entry.pin === pin)?.label ?? 'Station';
  view = await openView();
  view.publish({ type: 'topology', stations: roster, mode });
  console.log('Live view ' + view.url);
  if (interactive) {
    prompt = promptInterface({ input: process.stdin, output: process.stdout });
    prompt.on('SIGINT', interrupt);
  }

  const mission = launch(cliArgs('backup-find', home, '--project', project, '--trusted', trusted,
    '--events', '--pause-after-discovery', '--seconds', '40'));
  let result;
  let intervention;
  mission.stdout.on('line', (line) => {
    const event = JSON.parse(line);
    view.publish(event);
    if (event.type === 'mission') console.log('Passport ' + event.agentId + ' / mission ' + event.missionId);
    if (event.type === 'route') console.log(name(event.pin) + ' — ' + event.why);
    if (event.type === 'visa') console.log(name(event.station) + ' granted ' + (event.scope.report ?? 'catalog') + ' access');
    if (event.type === 'finding' && event.receipt.payload.scope.operation === 'verify') {
      console.log(name(event.station) + ' signed a ' + (event.receipt.payload.matched ? 'match' : 'non-match') + ' finding');
    }
    if (event.type === 'done') result = event;
    if (event.type !== 'discovered') return;
    intervention = (async () => {
      console.log('Discovered ' + event.offers.length + ' signed offers.');
      if (interactive) await prompt.question('Open the live view, then press Enter to take the preferred archive offline. ', { signal: stopPrompt.signal });
      if (mode === 'offline' || interactive) {
        preferred.process.child.kill();
        await preferred.process.closed;
        view.publish({ type: 'archive-offline', station: preferred.pin });
        console.log('Stopped the preferred archive after discovery.');
      } else if (mode === 'decline') {
        await exec(process.execPath, cliArgs('admission', preferred, '--status', 'occupied'), { windowsHide: true });
      }
      mission.child.stdin.end('\n');
    })();
    intervention.catch(() => mission.child.kill());
  });
  const outcome = await mission.closed;
  await intervention;
  if (outcome.code !== 0 || result?.status !== 'verified') {
    throw new Error(outcome.stderr || 'The mission did not return a verified backup.');
  }
  console.log('Verified ' + result.result.payload.scope.backupId + ' through ' + name(result.routes.at(-1).pin) + '.');
  console.log('RESULT ' + JSON.stringify({ scenario: mode, stations: roster, ...result }));
  if (interactive) await prompt.question('Press Enter to close the live view. ', { signal: stopPrompt.signal });
} catch (error) {
  if (!interrupted) {
    console.error(error.message);
    process.exitCode = 1;
  }
} finally {
  prompt?.close();
  await view?.close();
  const exits = [...children].map((child) => once(child, 'close'));
  for (const child of children) child.kill();
  await Promise.all(exits);
  if (fs.realpathSync(root) === root && path.dirname(root) === parent &&
      /^superagent-routing-[^\\/]+$/.test(path.basename(root))) {
    fs.rmSync(root, { recursive: true, force: true });
  }
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', interrupt);
}
