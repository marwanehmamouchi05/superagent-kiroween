#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { openStation, StationError, DEFAULT_FOLDER } from './station.js';
import { BridgeCryptoError, keyFingerprint } from './bridge-crypto.js';
import {
  departOverBridge, inspectBridge, listenForBridge, resendOverBridge, resolveBridgeVisit, returnOverBridge,
} from './bridge-delivery.js';
import { isBridgeTransportFailure } from './bridge-inbox-wire.js';
import { readBridgeStations } from './bridge-stations.js';
import { createModel, ModelError } from './model.js';
import { approveModelRuntime, hasManagedModel, startInstalledModel } from './model-runtime.js';
import { withStationLock } from './station-lock.js';
import { arrive, closeVisa, depart, exportPassport, issueVisa, reenter, returnHome, returnReason } from './travel.js';
import { buildRecoveryPlan, prepareStandby } from './recovery-policy.js';
import { pulseRecovery, readRecoveryFindings, reconcileRecovery, recover, releaseRecovery } from './recovery.js';
import { jobPolicy } from './job-policy.js';
import { grantResidentProgram } from './program-access.js';
import { runProgram } from './program-work.js';
import { closeWorkOrder, exportWorkIdentity, inviteWork, runWorkOrder } from './work-orders.js';
import { collectWorkPlan, startWorkPlan } from './work-plans.js';

const USAGE = `Usage: node src/cli.js <command> [options]

Commands:
  start     Start a project report or a scoped field job
  resume    Continue the mission from the saved checkpoint
  resident-check  Verify standing Residence and the job to resume at sign-in
  inspect   Print agent ID, controller digest, and checkpoint progress
  find      Search the librarian's approved folders for a file by its contents
  monitor   Report incidents from the log guard's approved audit logs
  program   Work inside the application named by the Station grant
  program-approve   Approve a local application for a resident job
  identity  Print or create a Station identity for owner approval
  standby   Approve this Station as a recovery destination for one owner
  recover   Restore the latest Bridge checkpoint to the approved standby
  release   Authorize an immediate move to the approved standby
  pulse     Renew a resident's Lighthouse lease
  reconcile  Send a disconnected Station's saved result and check its authority
  findings   Read or export signed late findings from the previous Station
  passport  Export the resident's public passport with --out
  visa      Approve a visit with --passport, --pin, --folder, and --out
  visa-close  Close a reserved Visa before admission and optionally export its signed closure
  depart    Suspend the resident and seal its capsule for --out or --bridge
  arrive    Admit the capsule with --capsule and --folder
  return    Seal a return capsule after Visa expiry or a closed admission
  reenter   Restore the returned agent at its home Station with --capsule
  bridge-listen  Receive approved capsules for one or more Stations
  bridge-send    Retry delivery of the Station's prepared capsule
  bridge-resolve  Check an interrupted visit or reclaim it with a signed closure
  backup-find    Route a mission to find a verified backup of one project
  work-identity   Export the current coordinator Passport and Station proof
  work-invite     Approve one coordinator request for a local specialist
  work-plan       Save and dispatch a plan with signed work invitations
  work-status     Collect findings for the saved plan
  work-run        Execute an approved queued order on this Station
  work-close      Close an unused or pending work invitation
  admission Inspect or update the receiving Station's policy
  model-offer     Authorize an approved model for the settlement trip
  model-request   Check the host and request that model over the Bridge
  model-send      Verify the source model and send it directly with --bridge
  model-import    Verify and install received weights from the Station inbox
  model-runtime-approve   Approve the local llama-server executable and limits
  model-start     Start or verify the approved local runtime for the installed model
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
  --closure <file>    Receiver-signed closure for a visit that never arrived
  --pin <sha256>      Other Station's verified public-key fingerprint
  --bridge <origin>  Receiving Bridge HTTPS or loopback HTTP origin
  --bridge-alternate <origin>  Backup origin for visit or return, repeat up to three times
  --stations <file>  JSON list of separate Station state and approved folders for one Bridge
  --backup-policy <file>  Owner policy for a catalog or archive Bridge listener
  --project <id>     Project for the backup mission
  --trusted <file>   JSON array of trusted backup Station fingerprints and Bridge origins
  --events           Stream backup mission events as JSON lines
  --pause-after-discovery  Wait for Enter after collecting the signed offers
  --host <ip>        Bridge listener bind address (default: 127.0.0.1)
  --port <n>         Bridge listener port (default: 23119)
  --cert <file>      TLS certificate for the Bridge listener
  --key <file>       TLS private key for the Bridge listener
  --minutes <n>      Visa or work invitation duration from 1 to 60 minutes (default: 30)
  --return-on-expiry  Approve return to the home Station when the Visa expires
  --wait             Wait for return, delivery, or takeover, renew a lease, or keep watching
  --status <policy>   Set the Station to open, occupied, or unsafe
  --settlement       Approve a model settlement trip (both Visa and departure)
  --asset <file>     Owner-approved source GGUF for a model offer or dispatch
  --offer <file>     Signed home model offer for this trip
  --request <file>   Signed visitor model request
  --memory-mib <n>   Free-memory requirement for the offered model
  --runtime <path>   Installed llama-server executable on this Station
  --runtime-sha256 <sha256>  Approved SHA-256 of the local executable
  --threads <n>      Managed inference CPU threads from 1 to 4 (default: 1)
  --context <n>      Managed inference context from 512 to 8192 (default: 2048)
  --approve          Explicit operator approval for a local authorization
  --plan <file>      JSON list of signed work invitations and bounded inputs
  --order-id <uuid>  Work invitation to close
  --birth-permit <file>  Original owner's signed approval for one child
  --run              Start local execution after a successful arrival
  --job <name>       Start a scoped report, field, or program job
  --suitcase <name>  Pack or explicitly admit a published tool release
  --program <name>  Approve a named program on a Visa or resident grant
  --query <text>     Describe the file to find (find)
  --seconds <n>     Log monitoring duration from 1 to 600 seconds
  --poll-ms <n>     Log monitoring interval from 50 to 5000 milliseconds
  --lighthouse <url>   Public HTTPS or loopback HTTP Lighthouse origin
  --lighthouse-pin <sha256>  Verified Lighthouse fingerprint
  --standby <file>   Signed standby offer for a recoverable start
  --standby-pin <sha256>   Verified standby Station fingerprint
  --lease-seconds <n>     Idle recovery lease from 2 to 120 seconds (default: 30)
  --agent-id <uuid>       Agent to restore at the approved standby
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
      closure: { type: 'string' },
      pin: { type: 'string' },
      bridge: { type: 'string' },
      'bridge-alternate': { type: 'string', multiple: true },
      stations: { type: 'string' },
      'backup-policy': { type: 'string' },
      project: { type: 'string' },
      trusted: { type: 'string' },
      events: { type: 'boolean' },
      'pause-after-discovery': { type: 'boolean' },
      host: { type: 'string' },
      port: { type: 'string' },
      cert: { type: 'string' },
      key: { type: 'string' },
      minutes: { type: 'string' },
      cloud: { type: 'boolean' },
      'remote-model': { type: 'boolean' },
      'local-model': { type: 'boolean' },
      'return-on-expiry': { type: 'boolean' },
      wait: { type: 'boolean' },
      run: { type: 'boolean' },
      job: { type: 'string' },
      suitcase: { type: 'string' },
      program: { type: 'string' },
      query: { type: 'string' },
      seconds: { type: 'string' },
      'poll-ms': { type: 'string' },
      lighthouse: { type: 'string' },
      'lighthouse-pin': { type: 'string' },
      standby: { type: 'string' },
      'standby-pin': { type: 'string' },
      'lease-seconds': { type: 'string' },
      'agent-id': { type: 'string' },
      status: { type: 'string' },
      settlement: { type: 'boolean' },
      asset: { type: 'string' },
      offer: { type: 'string' },
      request: { type: 'string' },
      'memory-mib': { type: 'string' },
      runtime: { type: 'string' },
      'runtime-sha256': { type: 'string' },
      threads: { type: 'string' },
      context: { type: 'string' },
      approve: { type: 'boolean' },
      plan: { type: 'string' },
      'order-id': { type: 'string' },
      'birth-permit': { type: 'string' },
    },
  });
} catch (e) {
  fail(`${e.message}\n\n${USAGE}`, 2);
}

const [command] = parsed.positionals;
function bridgeForTravel(values) {
  if (values['bridge-alternate'] && values.bridge === undefined) {
    throw new StationError('CONFIG', 'provide the primary Bridge origin with --bridge');
  }
  if (values.bridge !== undefined && values.out !== undefined) {
    throw new StationError('CONFIG', 'choose either the Bridge origin or the capsule output file');
  }
  return values.bridge;
}

const commands = {
  start: (station) => {
    const values = parsed.values;
    const recovery = values.lighthouse ? buildRecoveryPlan(station, {
      endpoint: values.lighthouse, pin: values['lighthouse-pin'],
      standbyFile: values.standby, standbyPin: values['standby-pin'],
      leaseMs: Number(values['lease-seconds'] ?? 30) * 1000, job: values.job,
    }) : undefined;
    return station.start({ maxSteps, job: values.job, suitcase: values.suitcase, recovery });
  },
  resume: (station) => station.resume({ maxSteps }),
  'resident-check': (station) => {
    const passport = station.loadPassport();
    const visit = station.visit();
    if (visit && !visit.recovered && !station.settlement()) {
      throw new StationError('RESIDENCE', 'sign-in requires standing Residence');
    }
    const grant = station.executionGrant(passport);
    if (grant.folder !== station.folderReal()) {
      throw new StationError('GOVERNOR', 'sign-in folder differs from the approved Governor folder');
    }
    station.requireCheckpoint(passport);
    const job = passport.job === 'log-guard' ? 'monitor' : jobPolicy(passport.job).program ? 'program' : 'resume';
    return { stationId: station.stationId, resumeCommand: job };
  },
  inspect: inspectBridge,
  find: (station) => station.findFile({ query: parsed.values.query, out: parsed.values.out }),
  monitor: (station) => station.monitorLogs({
    seconds: Number(parsed.values.seconds ?? 20),
    pollMs: Number(parsed.values['poll-ms'] ?? 100),
    notify: (report) => process.stdout.write('alert: ' + JSON.stringify(report) + '\n'),
  }),
  'work-identity': (station) => exportWorkIdentity(station, { out: parsed.values.out }),
  'work-invite': (station) => inviteWork(station, {
    passportFile: parsed.values.passport, pin: parsed.values.pin, endpoint: parsed.values.bridge,
    out: parsed.values.out, approved: parsed.values.approve, minutes: Number(parsed.values.minutes ?? 30),
  }),
  'work-plan': (station) => startWorkPlan(station, parsed.values.plan, { out: parsed.values.out }),
  'work-status': (station) => collectWorkPlan(station, { out: parsed.values.out }),
  'work-run': runWorkOrder,
  'work-close': (station) => closeWorkOrder(station, { id: parsed.values['order-id'], approved: parsed.values.approve }),
  program: runProgram,
  'program-approve': (station) => grantResidentProgram(station, {
    program: parsed.values.program, approved: parsed.values.approve,
  }),
  identity: (station) => ({ stationId: station.stationId, stationFingerprint: keyFingerprint(station.publicKey) }),
  standby: (station) => prepareStandby(station, {
    pin: parsed.values.pin, job: parsed.values.job, out: parsed.values.out,
  }),
  recover: async (station) => {
    const restored = await recover(station, {
      endpoint: parsed.values.lighthouse, pin: parsed.values['lighthouse-pin'], agentId: parsed.values['agent-id'],
    });
    if (parsed.values.run) await station.resume({ maxSteps });
    return parsed.values.run ? station.inspect() : restored;
  },
  pulse: (station) => pulseRecovery(station),
  release: (station) => releaseRecovery(station),
  reconcile: reconcileRecovery,
  findings: (station) => readRecoveryFindings(station, { out: parsed.values.out }),
  passport: (station) => exportPassport(station, { out: parsed.values.out }),
  visa: (station) => issueVisa(station, {
    passportFile: parsed.values.passport,
    pin: parsed.values.pin,
    out: parsed.values.out,
    minutes: parsed.values.minutes === undefined ? undefined : Number(parsed.values.minutes),
    returnOnExpiry: parsed.values['return-on-expiry'],
    settlement: parsed.values.settlement,
    suitcase: parsed.values.suitcase,
    program: parsed.values.program,
  }),
  'visa-close': (station) => closeVisa(station, { out: parsed.values.out }),
  depart: (station) => {
    const values = parsed.values;
    const endpoint = bridgeForTravel(values);
    const terms = { visaFile: values.visa, pin: values.pin, settlement: values.settlement };
    return endpoint === undefined
      ? depart(station, { ...terms, out: values.out })
      : departOverBridge(station, { ...terms, endpoint, bridgeAlternates: values['bridge-alternate'] });
  },
  arrive: (station) => {
    const admitted = arrive(station, { capsuleFile: parsed.values.capsule });
    return parsed.values.run ? station.resume({ maxSteps }) : admitted;
  },
  return: (station) => {
    const values = parsed.values;
    const endpoint = bridgeForTravel(values);
    return endpoint === undefined
      ? returnHome(station, { out: values.out })
      : returnOverBridge(station, { endpoint, pin: values.pin, bridgeAlternates: values['bridge-alternate'] });
  },
  reenter: (station) => reenter(station, { capsuleFile: parsed.values.capsule }),
  'bridge-listen': (stationOptions) => listenForBridge(stationOptions, {
    host: parsed.values.host,
    port: parsed.values.port === undefined ? undefined : Number(parsed.values.port),
    cert: parsed.values.cert,
    key: parsed.values.key,
    backupPolicy: parsed.values['backup-policy'],
  }),
  'backup-find': async (stationOptions) => {
    const { findVerifiedBackup } = await import('./backup-mission.js');
    const events = parsed.values.events;
    const result = await findVerifiedBackup(stationOptions, {
      project: parsed.values.project,
      trusted: parsed.values.trusted,
      seconds: Number(parsed.values.seconds ?? 45),
      notify: events ? (event) => process.stdout.write(JSON.stringify(event) + '\n') : undefined,
      onDiscovery: parsed.values['pause-after-discovery'] ? async () => {
        const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
        try {
          for await (const _ of lines) return;
          throw new StationError('BACKUP', 'Input closed before the routing mission resumed.');
        } finally {
          lines.close();
        }
      } : undefined,
    });
    const output = events ? JSON.stringify({ type: 'done', ...result }) : JSON.stringify(result, null, 2);
    await new Promise((resolve) => process.stdout.write(output + '\n', resolve));
    process.exit(result.status === 'verified' ? 0 : result.status === 'unverified' ? 3 : 4);
  },
  'bridge-send': (station) => resendOverBridge(station, {
    endpoint: parsed.values.bridge, pin: parsed.values.pin, visaFile: parsed.values.visa,
    bridgeAlternates: parsed.values['bridge-alternate'],
  }),
  'bridge-resolve': (station) => resolveBridgeVisit(station, {
    endpoint: parsed.values.bridge, pin: parsed.values.pin, visaFile: parsed.values.visa,
    bridgeAlternates: parsed.values['bridge-alternate'],
    closureFile: parsed.values.closure,
  }),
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
  'model-send': async (station) => {
    const { authorizeModelDispatch, sendModel } = await import('./settlement.js');
    const { asset, offer, request, bridge } = parsed.values;
    const options = { asset, offerFile: offer, requestFile: request };
    return bridge === undefined ? authorizeModelDispatch(station, options)
      : sendModel(station, { ...options, endpoint: bridge });
  },
  'model-import': async (station) => (await import('./settlement.js')).importRequestedModel(station),
  'model-runtime-approve': (station) => approveModelRuntime(station, {
    approved: parsed.values.approve, executable: parsed.values.runtime, digest: parsed.values['runtime-sha256'],
    threads: Number(parsed.values.threads ?? 1), context: Number(parsed.values.context ?? 2048),
  }),
  'model-start': startInstalledModel,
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
  const stationsFile = parsed.values.stations;
  if (stationsFile !== undefined && (command !== 'bridge-listen' || parsed.values.folder !== undefined ||
      parsed.values['state-dir'] !== undefined)) {
    throw new StationError('CONFIG', 'use --stations in place of --folder and --state-dir on bridge-listen');
  }
  if (['visa', 'visa-close', 'arrive', 'bridge-listen', 'standby', 'recover'].includes(command) &&
      !parsed.values.folder && stationsFile === undefined) {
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
    create: ['start', 'visa', 'identity', 'standby', 'backup-find'].includes(command) ||
      (command === 'admission' && parsed.values.status !== undefined),
  };
  if (command === 'bridge-listen') {
    await commands[command](stationsFile === undefined ? stationOptions : readBridgeStations(stationsFile, stationOptions));
    process.exit(0);
  }
  if (command === 'backup-find') await commands[command](stationOptions);
  if (command === 'return' && parsed.values.wait) {
    const station = await withStationLock(stateDir, () => openStation(stationOptions));
    const visit = station.visit();
    if (!visit?.returnKey) throw new StationError('VISA', 'no return is approved for this visitor');
    while (!station.departure() && !station.settlement() && !returnReason(station, visit)) {
      const remaining = Date.parse(visit.expiresAt) - Date.now();
      if (remaining > 0) await delay(Math.min(remaining, 1000));
    }
  }
  if (command === 'pulse' && parsed.values.wait) {
    const station = openStation(stationOptions);
    const initial = await pulseRecovery(station);
    process.stdout.write(`Keeping the Lighthouse lease for ${initial.agentId}.\n`);
    for (;;) {
      await delay(Math.max(500, Math.floor(initial.leaseMs / 3)));
      try {
        await pulseRecovery(station);
      } catch (error) {
        if (!['LIGHTHOUSE_OFFLINE', 'STALE'].includes(error.code)) throw error;
      }
    }
  }
  const waitForModel = ['resume', 'monitor', 'program', 'model-start'].includes(command) && parsed.values.wait;
  let wokeRuntime = false;
  const run = () => withStationLock(stateDir, async () => {
    const station = openStation(stationOptions);
    if (['resume', 'monitor', 'program', 'find', 'work-plan', 'work-status', 'work-run'].includes(command) &&
        station.has('unsent-checkpoint.json') &&
        (station.has('retired.json') || station.departure())) {
      await reconcileRecovery(station);
    }
    if (!wokeRuntime && waitForModel && command !== 'model-start' && station.settlement() && hasManagedModel(station)) {
      await startInstalledModel(station);
      wokeRuntime = true;
    }
    return commands[command](station);
  });
  const keepMonitoring = ['monitor', 'program'].includes(command) && parsed.values.wait;
  const workReport = ['work-plan', 'work-status'].includes(command);
  const waitForPlan = workReport && parsed.values.wait;
  const watchInbox = command === 'work-run' && parsed.values.wait;
  const waitForVisit = command === 'bridge-resolve' && parsed.values.wait && parsed.values.closure === undefined;
  const waitForBridge = waitForVisit || (parsed.values.wait &&
    (command === 'bridge-send' || (['return', 'model-send'].includes(command) && parsed.values.bridge !== undefined)));
  for (;;) {
    let result;
    try {
      result = await run();
    } catch (error) {
      const waitingForRecovery = command === 'recover' && parsed.values.wait &&
        ['ACTIVE', 'STALE', 'LIGHTHOUSE_OFFLINE'].includes(error.code);
      const waitingForBridge = waitForBridge && (isBridgeTransportFailure(error) || error.code === 'BUSY');
      const waitingForModel = waitForModel && ['MODEL', 'PROGRAM_OFFLINE', 'LIGHTHOUSE_OFFLINE', 'BUSY', 'STALE'].includes(error.code);
      const waitingForWork = (waitForPlan || watchInbox) && ['BUSY', 'LIGHTHOUSE_OFFLINE', 'STALE', 'WORK_EXPIRED'].includes(error.code);
      if (!waitingForRecovery && !waitingForBridge && !waitingForModel && !waitingForWork) throw error;
      await delay(waitingForModel ? 5000 : waitingForBridge ? 1000 : 500);
      continue;
    }
    if ((waitForVisit || waitForPlan) && result.status === 'pending') {
      await delay(waitForVisit ? 5000 : 1500);
      continue;
    }
    if (workReport) {
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    } else if (!(watchInbox && result.status === 'idle') && (!keepMonitoring || command !== 'program' || result.applied)) {
      for (const [key, value] of Object.entries(result)) {
        process.stdout.write(`${key}: ${Array.isArray(value) ? value.join(', ') : value}\n`);
      }
    }
    if (!keepMonitoring && !watchInbox) break;
    await delay(watchInbox ? 500 : 100); // Release the local Station lock between runs.
  }
} catch (e) {
  if (e instanceof StationError || e instanceof BridgeCryptoError || e instanceof ModelError) {
    fail(`error [${e.code}]: ${e.message}`);
  }
  fail(`unexpected error: ${e?.message ?? e}`);
}
