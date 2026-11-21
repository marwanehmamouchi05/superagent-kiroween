#!/usr/bin/env node
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { END_STATES } from './capability-records.js';
import { operatorHistory, operatorVisits } from './operator-run.js';
import { operatorAction, startOperator } from './operator-service.js';
import { openOperator, peerRecord } from './operator-store.js';
import { StationError } from './station.js';
import { withStationLock } from './station-lock.js';
import { readRecord } from './travel.js';

const help = `SuperAgent operator

  init --name <name> [--folder <absolute-path>]
  serve [--port <bridge-port>] [--console-port <port>]
  identity [--endpoint <advertised-origin>]
  pair --file <peer.json> --pin <independently-verified-fingerprint>
  approve --file <capability-policy.json>
  standby-allow --file <approved-owner.json>
  recovery --file <standby-and-lighthouse.json>
  launch --file <mission.json> [--wait]
  history | status --id <mission-id> | visits
  retry --id <mission-id> | cancel --id <mission-id>
  schedule --file <schedule.json> | unschedule --id <schedule-id>
  release-visit --id <visit-id>

Pass --state-dir <profile-directory> or set SUPERAGENT_STATE_DIR.
An HTTPS Bridge accepts --host <bind-IP> --cert <file> --key <file>.
`;

const print = (value) => process.stdout.write(JSON.stringify(value, null, 2) + '\n');
try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      ...Object.fromEntries([
        'state-dir', 'name', 'folder', 'endpoint', 'port', 'console-port', 'host', 'cert', 'key', 'file', 'pin', 'id', 'slot', 'seconds',
      ].map((name) => [name, { type: 'string' }])),
      wait: { type: 'boolean' }, help: { type: 'boolean' },
    },
  });
  const [command] = positionals;
  const root = values['state-dir'] || process.env.SUPERAGENT_STATE_DIR;
  if (values.help || !command) process.stdout.write(help);
  else if (positionals.length !== 1 || !root) throw new StationError('CONFIG', 'Choose one command and a Station state directory.');
  else if (command === 'init') {
    const op = await withStationLock(root, () => openOperator(root, {
      init: values.name ?? 'Station', folder: values.folder, endpoint: values.endpoint,
    }));
    print({ stationFingerprint: op.pin, profile: op.config() });
  } else if (command === 'serve') {
    const service = await startOperator(root, {
      host: values.host, port: Number(values.port ?? 23119), consolePort: Number(values['console-port'] ?? 0),
      cert: values.cert, key: values.key,
    });
    process.stdout.write(`Bridge ${service.origin}\nConsole ${service.console}/\nPrivate link ${service.op.identity.file('operator-link.txt')}\n`);
    await new Promise((resolve) => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
    await service.close();
  } else if (command === 'identity') print(peerRecord(openOperator(root), values.endpoint));
  else if (command === 'visits') print(operatorVisits(openOperator(root)));
  else if (command === 'history' || command === 'status') {
    if (command === 'status' && !values.id) throw new StationError('CONFIG', 'Supply a mission ID.');
    print(operatorHistory(openOperator(root), command === 'status' ? values.id : undefined));
  } else if (['pair', 'approve', 'standby-allow', 'recovery', 'launch', 'schedule', 'unschedule', 'cancel', 'retry', 'release-visit'].includes(command)) {
    const byId = ['unschedule', 'cancel', 'retry', 'release-visit'].includes(command);
    const input = byId ? { id: values.id, slot: values.slot } : readRecord(values.file);
    const result = await operatorAction(root, command, command === 'pair' ? { peer: input, verifiedPin: values.pin } : input);
    if (command !== 'launch' || !values.wait) print(result);
    else {
      const seconds = Number(values.seconds ?? 120);
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 600) throw new StationError('CONFIG', 'Choose a wait from 1 to 600 seconds.');
      const deadline = Date.now() + seconds * 1000;
      let status;
      do {
        [status] = operatorHistory(openOperator(root), result.id);
        if (status?.state === 'paused' || END_STATES.includes(status?.state)) break;
        await delay(250);
      } while (Date.now() < deadline);
      print(status ?? result);
      if (!END_STATES.includes(status?.state)) process.exitCode = 4;
    }
  } else throw new StationError('CONFIG', 'Unknown operator command. See --help.');
} catch (error) {
  process.stderr.write(`error [${error.code ?? 'OPERATOR'}] ${error.message}\n`);
  process.exitCode = 1;
}
