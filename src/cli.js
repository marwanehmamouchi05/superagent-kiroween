#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { openStation, StationError, DEFAULT_FOLDER } from './station.js';
import { BridgeCryptoError } from './bridge-crypto.js';
import { createModel, ModelError } from './model.js';
import { withStationLock } from './station-lock.js';
import { arrive, depart, exportPassport, issueVisa, reenter, returnHome, returnReason } from './travel.js';

const USAGE = `Usage: node src/cli.js <command> [options]

Commands:
  start     Start a project report or a scoped field job
  resume    Continue the mission from the saved checkpoint
  inspect   Print agent ID, controller digest, and checkpoint progress
  passport  Export the resident's public passport with --out
  visa      Approve a visit with --passport, --pin, --folder, and --out
  depart    Suspend the resident and seal its capsule with --visa, --pin, and --out
  arrive    Admit the capsule with --capsule and --folder
  return    Seal a return capsule after Visa expiry or a closed admission
  reenter   Restore the returned agent at its home Station with --capsule
  admission Inspect or update the receiving Station's policy
  model-offer     Authorize an approved model for the settlement trip
  model-request   Check the host and request that model over the Bridge
  model-send      Verify that the requesting visitor can receive the source model
  model-import    Verify and install received weights from the Station inbox
  naturalize      Grant standing Residence and local Citizenship
  birth-offer     Approve a single child for a specific receiving Station
  birth-admit     Register that child after destination approval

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
  --return-on-expiry  Approve return to the home Station when the Visa expires
  --wait             Wait for expiry or closed admission before returning
  --status <policy>   Set the Station to open, occupied, or unsafe
  --settlement       Approve a model settlement trip (both Visa and departure)
  --asset <file>     Owner-approved source GGUF for a model offer or dispatch
  --offer <file>     Signed home model offer for this trip
  --request <file>   Signed visitor model request
  --memory-mib <n>   Free-memory requirement for the offered model
  --approve          Explicit operator approval for naturalization or birth
  --birth-permit <file>  Original owner's signed approval for one child
  --run              Start local execution after a successful arrival
  --job <name>       Start a report, delivery, guard, appearance, or code job
  --local-model      Use the configured loopback model for synthetic notes
  --remote-model     Use a configured remote HTTPS model for synthetic notes
  --cloud            Alias for --remote-model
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
      'remote-model': { type: 'boolean' },
      'local-model': { type: 'boolean' },
      'return-on-expiry': { type: 'boolean' },
      wait: { type: 'boolean' },
      run: { type: 'boolean' },
      job: { type: 'string' },
      status: { type: 'string' },
      settlement: { type: 'boolean' },
      asset: { type: 'string' },
      offer: { type: 'string' },
      request: { type: 'string' },
      'memory-mib': { type: 'string' },
      approve: { type: 'boolean' },
      'birth-permit': { type: 'string' },
    },
  });
} catch (e) {
  fail(`${e.message}\n\n${USAGE}`, 2);
}

const [command] = parsed.positionals;
const commands = {
  start: (station) => station.start({ maxSteps, job: parsed.values.job }),
  resume: (station) => station.resume({ maxSteps }),
  inspect: (station) => station.inspect(),
  passport: (station) => exportPassport(station, { out: parsed.values.out }),
  visa: (station) => issueVisa(station, {
    passportFile: parsed.values.passport,
    pin: parsed.values.pin,
    out: parsed.values.out,
    minutes: parsed.values.minutes === undefined ? undefined : Number(parsed.values.minutes),
    returnOnExpiry: parsed.values['return-on-expiry'],
    settlement: parsed.values.settlement,
  }),
  depart: (station) => depart(station, {
    visaFile: parsed.values.visa, pin: parsed.values.pin, out: parsed.values.out, settlement: parsed.values.settlement,
  }),
  arrive: (station) => {
    const admitted = arrive(station, { capsuleFile: parsed.values.capsule });
    return parsed.values.run ? station.resume({ maxSteps }) : admitted;
  },
  return: (station) => returnHome(station, { out: parsed.values.out }),
  reenter: (station) => reenter(station, { capsuleFile: parsed.values.capsule }),
  admission: (station) => parsed.values.status === undefined
    ? { stationId: station.stationId, admission: station.admissionStatus() }
    : station.setAdmission(parsed.values.status),
  'model-offer': async (station) => (await import('./settlement.js')).offerModel(station, {
    asset: parsed.values.asset, pin: parsed.values.pin, out: parsed.values.out,
    memoryMiB: Number(parsed.values['memory-mib']),
  }),
  'model-request': async (station) => (await import('./settlement.js')).requestModel(station, {
    offerFile: parsed.values.offer, out: parsed.values.out,
  }),
  'model-send': async (station) => (await import('./settlement.js')).authorizeModelDispatch(station, {
    asset: parsed.values.asset, offerFile: parsed.values.offer, requestFile: parsed.values.request,
  }),
  'model-import': async (station) => (await import('./settlement.js')).importRequestedModel(station),
  naturalize: async (station) => (await import('./settlement.js')).naturalize(station, { approved: parsed.values.approve }),
  'birth-offer': async (station) => (await import('./birth.js')).approveBirth(station, {
    approved: parsed.values.approve, destination: parsed.values.pin, job: parsed.values.job, out: parsed.values.out,
  }),
  'birth-admit': async (station) => (await import('./birth.js')).registerBirth(station, {
    approved: parsed.values.approve, permitFile: parsed.values['birth-permit'],
  }),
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
  const stationOptions = {
    stateDir,
    folder: parsed.values.folder ?? DEFAULT_FOLDER,
    model: createModel({
      enabled: parsed.values.cloud || parsed.values['remote-model'],
      local: parsed.values['local-model'],
    }),
    create: command === 'start' || command === 'visa' || (command === 'admission' && parsed.values.status !== undefined),
  };
  if (command === 'return' && parsed.values.wait) {
    const station = await withStationLock(stateDir, () => openStation(stationOptions));
    const visit = station.visit();
    if (!visit?.returnKey) throw new StationError('VISA', 'no return is approved for this visitor');
    while (!station.departure() && !station.settlement() && !returnReason(station, visit)) {
      const remaining = Date.parse(visit.expiresAt) - Date.now();
      if (remaining > 0) await delay(Math.min(remaining, 1000));
    }
  }
  const result = await withStationLock(stateDir, () => {
    return commands[command](openStation(stationOptions));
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
