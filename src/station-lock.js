import crypto from 'node:crypto';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { realResolve, StationError } from './station.js';

// Bind a local OS resource for the lifetime of each CLI command. The OS
// releases it on process exit, including an interrupted run.
export async function acquireStationLock(stateDir, { waitMs = 0 } = {}) {
  if (!stateDir) {
    throw new StationError('CONFIG', 'state directory required: pass --state-dir or set SUPERAGENT_STATE_DIR');
  }
  let resolved;
  try {
    resolved = realResolve(stateDir);
  } catch {
    throw new StationError('CONFIG', 'state directory cannot be resolved');
  }
  const win = process.platform === 'win32';
  const digest = crypto.createHash('sha256').update(win ? resolved.toLowerCase() : resolved).digest();
  const name = 'superagent-' + digest.toString('hex');
  const address = win
    ? { path: '\\\\.\\pipe\\' + name }
    : process.platform === 'linux' ? { path: '\0' + name }
    : { host: '127.0.0.1', port: 49152 + (digest.readUInt16BE(0) % 16384) };
  const deadline = Date.now() + waitMs;
  let server;
  for (;;) {
    server = net.createServer((socket) => socket.destroy());
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen({ ...address, exclusive: true }, resolve);
      });
      break;
    } catch (error) {
      const code = error.code === 'EADDRINUSE' ? 'BUSY' : 'LOCK';
      if (code === 'LOCK' || Date.now() >= deadline) throw new StationError(code, 'could not acquire the local Station lock');
      await delay(35);
    }
  }
  return () => new Promise((resolve) => server.close(resolve));
}

export async function withStationLock(stateDir, operation, options) {
  const release = await acquireStationLock(stateDir, options);
  try {
    return await operation();
  } finally {
    await release();
  }
}
