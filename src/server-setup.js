import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { screenSuitcase } from './suitcase.js';
import { StationError, writeAtomic } from './station.js';

export const SERVICE_PORT = 28476;
const INSTALL_DIR = 'field-notes-service';

function readPlan(station, folder) {
  if (!station.has('service-plan.json')) return;
  const record = station.readEnvelope('service-plan.json', 'SETUP', 'service plan');
  if (!station.verifies(record) || record.payload.folder !== folder ||
      record.payload.port !== SERVICE_PORT || !/^[0-9a-f]{32}$/.test(record.payload.proof)) {
    throw new StationError('SETUP', 'this folder does not match the existing service approval');
  }
  return record.payload;
}

async function healthy(settings, plan) {
  try {
    const url = 'http://127.0.0.1:' + plan.port + '/health';
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(600) });
    if (!response.ok || !response.body) return false;
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      if ((bytes += chunk.length) > 4096) return false;
      chunks.push(Buffer.from(chunk));
    }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return data.service === settings.service && data.release === settings.release &&
      data.status === 'ready' && data.proof === plan.proof;
  } catch {
    return false;
  }
}

function requireFreePort(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () => reject(new StationError('SETUP_PORT', 'the approved service port is already in use')));
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => server.close(resolve));
  });
}

function verifyInstalled(file, expected, { allowInstall }) {
  if (!fs.existsSync(file)) {
    if (!allowInstall) throw new StationError('SETUP', 'a configured service file is missing');
    writeAtomic(file, expected, 0o600, { exclusive: true });
    return;
  }
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size !== expected.length || !fs.readFileSync(file).equals(expected)) {
    throw new StationError('SETUP', 'a service file differs from the approved release');
  }
}

export async function setupService(station, passport, approvedFolder) {
  const files = screenSuitcase(passport.suitcase, passport.job, station.readSuitcase(passport));
  const settings = JSON.parse(files['settings.json'].toString('utf8'));
  const result = { service: settings.service, release: settings.release, port: SERVICE_PORT };
  const directory = path.join(approvedFolder, INSTALL_DIR);
  let plan = readPlan(station, approvedFolder);
  const alreadyRunning = plan && await healthy(settings, plan);
  if (!alreadyRunning) await requireFreePort(SERVICE_PORT);
  if (!fs.existsSync(directory) && !alreadyRunning) fs.mkdirSync(directory, { mode: 0o700 });
  if (!fs.lstatSync(directory).isDirectory() || fs.realpathSync(directory) !== directory) {
    throw new StationError('SETUP', 'the installation directory is not a regular directory inside the approved folder');
  }
  for (const [name, bytes] of Object.entries(files)) {
    verifyInstalled(path.join(directory, name), bytes, { allowInstall: !alreadyRunning });
  }
  if (alreadyRunning) return result;
  if (!plan) {
    plan = { folder: approvedFolder, port: SERVICE_PORT, proof: crypto.randomBytes(16).toString('hex') };
    writeAtomic(station.file('service-plan.json'), JSON.stringify(station.sign(plan)), 0o600);
  }

  const child = spawn(process.execPath, [path.join(directory, 'service.mjs'), String(SERVICE_PORT)], {
    cwd: directory,
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
    env: {
      SUPERAGENT_SERVICE_PROOF: plan.proof,
      ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
    },
  });
  let spawnFailed = false;
  child.once('error', () => { spawnFailed = true; });
  try {
    for (let attempt = 0; attempt < 20 && !spawnFailed && child.exitCode === null; attempt += 1) {
      if (await healthy(settings, plan)) {
        child.unref();
        return result;
      }
      await delay(150);
    }
    throw new StationError('SETUP_HEALTH', 'the installed service did not pass its readiness check');
  } catch (error) {
    if (child.pid && child.exitCode === null) child.kill('SIGTERM');
    throw error;
  }
}
