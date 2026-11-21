#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { openStation, StationError, DEFAULT_FOLDER } from './station.js';
import { BridgeCryptoError } from './bridge-crypto.js';
import { createModel, ModelError } from './model.js';
import { withStationLock } from './station-lock.js';
import { arrive, depart, exportPassport, issueVisa } from './travel.js';

const USAGE = `Usage: node src/cli.js <command> [options]

Commands:
  start     Start a synthetic project-report mission
  resume    Continue the mission from the saved checkpoint
  inspect   Print agent ID, controller digest, and checkpoint progress
  passport  Export the resident's public passport with --out
  visa      Approve a visit with --passport, --pin, --folder, and --out
  depart    Suspend the resident and seal its capsule with --visa, --pin, and --out
  arrive    Admit the capsule with --capsule and --folder

Options:
  --state-dir <dir>   Station state directory outside the repository
                      (or set SUPERAGENT_STATE_DIR)
  --folder <dir>      Approved folder (default: fixtures/project-notes)
  --max-steps <n>     Run at most n steps, then stop (start/resume)
  --out <file>        Write a new public record or an encrypted capsule
  --passport <file>   Source public passport for an approved visit
  --visa <file>       Destination-signed visa
  --capsule <file>    Encrypted controller and mission checkpoint to receive
  --pin <sha256>      Other Station's verified public-key fingerprint
  --minutes <n>      Visa duration from 1 to 60 minutes (default: 30)
  --cloud            Use the configured cloud model with approved synthetic notes
`;

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      'state-dir': { type: 'string' },
      folder: { type: 'string' },
      'max-steps': { type: 'string' },
      out: { type: 'string' },
      passport: { type: 'string' },
      visa: { type: 'string' },
      capsule: { type: 'string' },
      pin: { type: 'string' },
      minutes: { type: 'string' },
      cloud: { type: 'boolean' },
    },
  });
} catch (e) {
  fail(`${e.message}\n\n${USAGE}`, 2);
}

const [command] = parsed.positionals;
const commands = {
  start: (station) => station.start({ maxSteps }),
  resume: (station) => station.resume({ maxSteps }),
  inspect: (station) => station.inspect(),
  passport: (station) => exportPassport(station, { out: parsed.values.out }),
  visa: (station) => issueVisa(station, {
    passportFile: parsed.values.passport,
    pin: parsed.values.pin,
    out: parsed.values.out,
    minutes: parsed.values.minutes === undefined ? undefined : Number(parsed.values.minutes),
  }),
  depart: (station) => depart(station, { visaFile: parsed.values.visa, pin: parsed.values.pin, out: parsed.values.out }),
  arrive: (station) => arrive(station, { capsuleFile: parsed.values.capsule }),
};
if (!Object.hasOwn(commands, command) || parsed.positionals.length !== 1) {
  fail(USAGE, 2);
}

let maxSteps;
if (parsed.values['max-steps'] !== undefined) {
  maxSteps = Number(parsed.values['max-steps']);
  if (!Number.isInteger(maxSteps) || maxSteps < 0) fail('--max-steps must be a non-negative integer', 2);
}

try {
  if (['visa', 'arrive'].includes(command) && !parsed.values.folder) {
    throw new StationError('CONFIG', 'specify the approved folder with --folder');
  }
  const stateDir = parsed.values['state-dir'] || process.env.SUPERAGENT_STATE_DIR;
  const result = await withStationLock(stateDir, () => {
    const station = openStation({
      stateDir,
      folder: parsed.values.folder ?? DEFAULT_FOLDER,
      model: createModel({ enabled: parsed.values.cloud }),
      create: command === 'start' || command === 'visa',
    });
    return commands[command](station);
  });
  for (const [key, value] of Object.entries(result)) {
    process.stdout.write(`${key}: ${Array.isArray(value) ? value.join(', ') : value}\n`);
  }
} catch (e) {
  if (e instanceof StationError || e instanceof BridgeCryptoError || e instanceof ModelError) {
    fail(`error [${e.code}]: ${e.message}`);
  }
  fail(`unexpected error: ${e?.message ?? e}`);
}
