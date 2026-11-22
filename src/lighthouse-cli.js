#!/usr/bin/env node
import fs from 'node:fs';
import { once } from 'node:events';
import { parseArgs } from 'node:util';
import { createLighthouseServer } from './lighthouse.js';
import { withStationLock } from './station-lock.js';

try {
  const { values } = parseArgs({ options: {
    'state-dir': { type: 'string' },
    host: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string', default: '23118' },
    cert: { type: 'string' },
    key: { type: 'string' },
    quorum: { type: 'string' },
    'owner-pin': { type: 'string', multiple: true, default: [] },
  } });
  if (Boolean(values.cert) !== Boolean(values.key) ||
      (!values.cert && !['127.0.0.1', '::1'].includes(values.host))) {
    throw new Error('configure TLS certificate and key for a non-loopback Lighthouse');
  }
  if (!['127.0.0.1', '::1'].includes(values.host) && !values['owner-pin'].length) {
    throw new Error('configure at least one --owner-pin for non-loopback enrollment');
  }
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('invalid port');
  const tls = values.cert ? { cert: fs.readFileSync(values.cert), key: fs.readFileSync(values.key) } : undefined;
  const quorum = values.quorum ? JSON.parse(fs.readFileSync(values.quorum, 'utf8')) : undefined;
  await withStationLock(values['state-dir'], async () => {
    const { server, pin, authority } = createLighthouseServer({
      stateDir: values['state-dir'], tls, ownerPins: values['owner-pin'], quorum,
    });
    server.listen(port, values.host);
    await once(server, 'listening');
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
    process.stdout.write(`Lighthouse port: ${server.address().port}\nLighthouse fingerprint: ${pin}\nAuthority store: ${authority}\n`);
    await once(server, 'close');
  });
} catch (error) {
  process.stderr.write('Lighthouse error: ' + error.message + '\n');
  process.exitCode = 1;
}
