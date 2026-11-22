#!/usr/bin/env node
import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { END_STATES } from './capability-records.js';
import { keyFingerprint } from './bridge-crypto.js';
import { listMissionPlans, planSummary, readMissionPlan } from './mission-plans.js';
import { operatorHistory, operatorVisits, readOperatorRunRecord } from './operator-run.js';
import { operatorAction, startOperator } from './operator-service.js';
import { openOperator, peerRecord } from './operator-store.js';
import { verifyMissionRecord } from './run-record.js';
import { StationError } from './station.js';
import { withStationLock } from './station-lock.js';
import { exportRecord, readRecord, requireOutput } from './travel.js';
import { signAgentPackage, verifyAgentPackage } from './platform/packages.js';
import { packageInventory } from './platform/store.js';
import { createAnthropicProvider } from './platform/anthropic.js';
import { isSlug } from './platform/contracts.js';

const help = `SuperAgent operator

  init --name <name> [--folder <absolute-path>]
  serve [--port <bridge-port>] [--console-port <port>] [--anthropic <provider.json>]
  identity [--endpoint <advertised-origin>]
  pair --file <peer.json> --pin <independently-verified-fingerprint>
  approve --file <capability-policy.json>
  standby-allow --file <approved-owner.json>
  recovery --file <standby-and-lighthouse.json>
  launch --file <mission.json> [--wait]
  plan-list | plan-read --id <plan-id> [--revision <number>]
  plan-preview --file <definition.json> [--protected]
  plan-save --file <definition.json> [--id <plan-id> --revision <expected-revision>]
  launch --plan <plan-id> [--revision <number>] [--protected] [--wait]
  schedule --plan <plan-id> [--revision <number>] --interval <seconds> [--protected]
  history | status --id <mission-id> | visits
  export-run --id <mission-id> --out <record.json>
  verify-record --file <record.json> --trust <fingerprints.json>
  retry --id <mission-id> | cancel --id <mission-id>
  schedule --file <schedule.json> | unschedule --id <schedule-id>
  release-visit --id <visit-id>
  package-key --out <publisher.pem>
  package-build --file <manifest.json> --source <controller.js> --key <publisher.pem> --out <package.json>
  package-inspect --file <package.json> [--pin <publisher-fingerprint>]
  package-install --file <package.json> --pin <publisher-fingerprint>
  package-list | package-approve --file <scope.json> | package-revoke --file <scope.json>
  worker-reside --file <worker.json> | resource-policy --file <resources.json>
  app-scaffold --out <new-application-directory>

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
        'plan', 'revision', 'interval', 'out', 'trust', 'source', 'anthropic',
      ].map((name) => [name, { type: 'string' }])),
      wait: { type: 'boolean' }, protected: { type: 'boolean' }, help: { type: 'boolean' },
    },
  });
  const [command] = positionals;
  const root = values['state-dir'] || process.env.SUPERAGENT_STATE_DIR;
  const revision = values.revision === undefined ? undefined : Number(values.revision);
  if (values.help || !command) process.stdout.write(help);
  else if (positionals.length !== 1) throw new StationError('CONFIG', 'Choose one operator command.');
  else if (command === 'verify-record') print(verifyMissionRecord(readRecord(values.file), readRecord(values.trust)));
  else if (command === 'package-key') {
    if (!values.out) throw new StationError('CONFIG', 'Choose a new private publisher key file.');
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    fs.writeFileSync(values.out, privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
    print({ publisherPin: keyFingerprint(publicKey), keyFile: path.resolve(values.out) });
  } else if (command === 'package-build') {
    if (!values.source || !values.key || !values.out || fs.statSync(values.source).size > 48 * 1024 || fs.statSync(values.key).size > 4096) {
      throw new StationError('CONFIG', 'Supply a bounded controller file, a private publisher key and an output file.');
    }
    const record = signAgentPackage({ manifest: readRecord(values.file), source: fs.readFileSync(values.source, 'utf8'),
      privateKey: createPrivateKey(fs.readFileSync(values.key)) });
    exportRecord(path.resolve(values.out), record);
    const { ref, publisherPin } = verifyAgentPackage(record);
    print({ ref, publisherPin, file: path.resolve(values.out) });
  } else if (command === 'package-inspect') {
    const { ref, manifest, publisherPin } = verifyAgentPackage(readRecord(values.file), values.pin);
    print({ ref, manifest, publisherPin });
  } else if (command === 'app-scaffold') {
    if (!values.out || fs.existsSync(values.out)) throw new StationError('CONFIG', 'Choose a new directory for the reviewable application starter.');
    fs.cpSync(fileURLToPath(new URL('../examples/', import.meta.url)), path.resolve(values.out), {
      recursive: true, force: false, errorOnExist: true,
    });
    print({ directory: path.resolve(values.out), entry: 'project-notebook/app.mjs' });
  }
  else if (!root) throw new StationError('CONFIG', 'Specify a Station state directory.');
  else if (command === 'init') {
    const op = await withStationLock(root, () => openOperator(root, {
      init: values.name ?? 'Station', folder: values.folder, endpoint: values.endpoint,
    }));
    print({ stationFingerprint: op.pin, profile: op.config() });
  } else if (command === 'serve') {
    let models;
    if (values.anthropic) {
      const { id, model, system, tools, history, cache } = readRecord(values.anthropic);
      if (!isSlug(id)) throw new StationError('CONFIG', 'Provide a model adapter ID.');
      models = [createAnthropicProvider({ id, model, system, tools, history, cache,
        receiptDir: path.resolve(root, 'operator', 'model-receipts', id) })];
    }
    const service = await startOperator(root, {
      host: values.host, port: Number(values.port ?? 23119), consolePort: Number(values['console-port'] ?? 0),
      cert: values.cert, key: values.key, models,
    });
    process.stdout.write(`Bridge ${service.origin}\nConsole ${service.console}/\nPrivate link ${service.op.identity.file('operator-link.txt')}\n`);
    await new Promise((resolve) => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
    await service.close();
  } else if (command === 'identity') print(peerRecord(openOperator(root), values.endpoint));
  else if (command === 'package-list') print(packageInventory(openOperator(root)));
  else if (command === 'package-install') print(await operatorAction(root, command, { record: readRecord(values.file), publisherPin: values.pin }));
  else if (['package-approve', 'package-revoke', 'worker-reside', 'resource-policy'].includes(command)) {
    print(await operatorAction(root, command, readRecord(values.file)));
  }
  else if (command === 'plan-list') print(listMissionPlans(openOperator(root)));
  else if (command === 'plan-read') print(planSummary(readMissionPlan(openOperator(root), values.id, revision)));
  else if (command === 'plan-preview' || command === 'plan-save') {
    print(await operatorAction(root, command, {
      definition: readRecord(values.file), id: values.id, revision, protected: values.protected,
    }));
  } else if (command === 'export-run') {
    const op = openOperator(root);
    const record = readOperatorRunRecord(op, values.id);
    const output = requireOutput(op.identity, values.out);
    exportRecord(output, record);
    print({ missionId: record.payload.run.missionId, output });
  }
  else if (command === 'visits') print(operatorVisits(openOperator(root)));
  else if (command === 'history' || command === 'status') {
    if (command === 'status' && !values.id) throw new StationError('CONFIG', 'Supply a mission ID.');
    print(operatorHistory(openOperator(root), command === 'status' ? values.id : undefined));
  } else if (['pair', 'approve', 'standby-allow', 'recovery', 'launch', 'schedule', 'unschedule', 'cancel', 'retry', 'release-visit'].includes(command)) {
    const byId = ['unschedule', 'cancel', 'retry', 'release-visit'].includes(command);
    if (values.plan && values.file) throw new StationError('CONFIG', 'Choose a saved plan or a standalone mission file.');
    const planned = ['launch', 'schedule'].includes(command) && values.plan;
    const input = byId ? { id: values.id, slot: values.slot } : planned ? {
      planId: values.plan, revision, protected: values.protected, ...(command === 'schedule' ? { interval: Number(values.interval) } : {}),
    } : readRecord(values.file);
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
