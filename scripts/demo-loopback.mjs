import { once } from 'node:events';
import { createConnection, createServer } from 'node:net';

export async function requireDemoLoopback() {
  const address = '127.0.0.1';
  const server = createServer((socket) => socket.end());
  const signal = AbortSignal.timeout(3500);
  let client;
  try {
    server.listen(0, address);
    await once(server, 'listening', { signal });
    client = createConnection(server.address().port, address);
    await once(client, 'connect', { signal });
  } catch (error) {
    throw new Error('The local demo could not listen and connect on ' + address + ' (' + (error.code ?? error.name) +
      '). Run it on a machine that permits local sockets or follow the offline verification steps in the judge quickstart.', { cause: error });
  } finally {
    client?.destroy();
    server.close();
  }
}
