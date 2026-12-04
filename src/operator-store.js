import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { keyFingerprint } from './bridge-crypto.js';
import { BACKUP_ID, SHA256, keysAre, matches } from './backup-records.js';
import { alternateBridgeOrigins } from './bridge-routes.js';
import { CATALOG, RESTORE, RUN_ID, SEARCH, validateMission } from './capability-records.js';
import { requireCapability, validateCapabilityInput, validateCapabilityOutput } from './capability-registry.js';
import { recordDigest } from './custody.js';
import { approvedEvent, assistantProcedure, findAssistant, grantAssistant, procedure, saveProcedure } from './operator-procedures.js';
import { publishMissionPlan, readMissionPlan, verifyMissionPlan } from './mission-plans.js';
import { configurePlatform, makeAgentRequest } from './platform/store.js';
import { alternateLighthouses, endpointUrl } from './recovery-policy.js';
import { openStation, StationError, writeAtomic } from './station.js';
import { withStationLock } from './station-lock.js';

const CONFIG = 'operator-profile.json';
const SLOTS = new Set(['runs', 'visits', 'standbys']);

function error(message) {
  throw new StationError('OPERATOR', message);
}

function directory(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) error('Choose an absolute path to an approved directory.');
  try {
    const folder = fs.realpathSync(value);
    if (fs.statSync(folder).isDirectory()) return folder;
  } catch { /* Provide one operator-facing error without a path. */ }
  error('The approved directory is missing or inaccessible.');
}

function within(root, candidate) {
  const rel = path.relative(root, candidate);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

function name(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 80 || /[\p{Cc}]/u.test(value)) {
    error('Choose a Station name of up to 80 characters.');
  }
  return value.trim();
}

export function openOperator(root, { init, folder, endpoint } = {}) {
  const identity = openStation({ stateDir: root, create: Boolean(init) });
  const storage = identity.file('operator');
  if (init && !identity.has(CONFIG)) {
    const workspace = folder ?? path.join(storage, 'workspace');
    if (!folder) fs.mkdirSync(workspace, { recursive: true, mode: 0o700 });
    const profile = {
      version: 1, name: name(init), folder: directory(workspace),
      endpoint: endpoint ? endpointUrl(endpoint, 'advertised Bridge') : null,
      peers: [], approvals: [], standbyOwners: [], recovery: null, schedules: [],
    };
    writeAtomic(identity.file(CONFIG), JSON.stringify(identity.sign(profile)), 0o600, { exclusive: true });
  }
  function readConfig() {
    const record = identity.readEnvelope(CONFIG, 'OPERATOR', 'operator profile');
    if (!identity.verifies(record) || record.payload.version !== 1) error('The operator profile version or signature is invalid.');
    return record.payload;
  }
  readConfig();
  return {
    identity, storage, pin: keyFingerprint(identity.publicKey), config: readConfig,
    save(profile) { writeAtomic(identity.file(CONFIG), JSON.stringify(identity.sign(profile)), 0o600); },
  };
}

export async function editOperator(root, apply) {
  return withStationLock(root, () => {
    const op = openOperator(root);
    const config = op.config();
    const result = apply(op, config);
    op.save(config);
    return result;
  });
}

export function peerRecord(op, endpoint, bridgeAlternates) {
  const cfg = op.config();
  const origin = endpoint ?? cfg.endpoint ?? (op.identity.has('operator-bridge.txt')
    ? fs.readFileSync(op.identity.file('operator-bridge.txt'), 'utf8').trim() : undefined);
  if (!origin) error('Start the Bridge or supply its advertised endpoint.');
  const primary = endpointUrl(origin, 'Bridge');
  const backups = alternateBridgeOrigins(bridgeAlternates, primary);
  return { label: cfg.name, pin: op.pin, endpoint: primary, ...(backups.length ? { bridgeAlternates: backups } : {}) };
}

export function airportStatus(op) {
  const { name: label, endpoint, peers, recovery } = op.config();
  const bridge = endpoint ?? (op.identity.has('operator-bridge.txt')
    ? fs.readFileSync(op.identity.file('operator-bridge.txt'), 'utf8').trim() : null);
  return { label, pin: op.pin, bridge, peers, recovery };
}

function known(config, pin) {
  if (!matches(SHA256, pin) || !config.peers.some((peer) => peer.pin === pin)) error('Pair this Station using its verified fingerprint first.');
}

function approvedPins(config, pins) {
  if (!Array.isArray(pins) || pins.length < 1 || pins.length > 12 || new Set(pins).size !== pins.length) {
    error('List one to twelve distinct paired Station fingerprints.');
  }
  pins.forEach((pin) => known(config, pin));
}

export function configureOperator(op, config, action, data) {
  if (action === 'procedure-save' || action === 'procedure-rollback') {
    if (Object.hasOwn(config.dots ?? {}, data.id) || Object.hasOwn(config.skills ?? {}, data.id)) {
      error('Use the Dot or verified skill approval workflow to change this entry.');
    }
    const chosen = action === 'procedure-save' ? data : procedure(config, data.id, data.to);
    const mission = configuredMission(op, config, chosen.request);
    return saveProcedure(config, { ...chosen, revision: data.revision,
      request: { ...mission, protected: chosen.request.protected === true } });
  }
  if (action === 'app-event') return approvedEvent(config, data).map(({ request, runId }) => queueRun(op, config, request, runId));
  if (action === 'assistant-grant') return grantAssistant(config, data);
  if (action === 'assistant-revoke') {
    if (!Object.hasOwn(config.assistants ?? {}, data.id)) error('Choose an existing assistant profile.');
    delete config.assistants[data.id];
    return { revoked: data.id };
  }
  if (['package-install', 'package-approve', 'package-revoke', 'resource-policy', 'worker-reside'].includes(action)) {
    return configurePlatform(op, config, action, data);
  }
  if (action === 'plan-save') return publishMissionPlan(op, data);
  if (action === 'pair') {
    const { peer, verifiedPin } = data;
    if (!keysAre(peer, ['label', 'pin', 'endpoint', ...(peer?.alternates === undefined ? [] : ['alternates']),
      ...(peer?.authority === undefined ? [] : ['authority']), ...(peer?.bridgeAlternates === undefined ? [] : ['bridgeAlternates'])]) ||
        !matches(SHA256, verifiedPin) || peer.pin !== verifiedPin || peer.pin === op.pin) {
      error('Enter the fingerprint verified with the peer owner.');
    }
    const next = { label: name(peer.label), pin: peer.pin, endpoint: endpointUrl(peer.endpoint, 'Bridge') };
    const backups = alternateBridgeOrigins(peer.bridgeAlternates, next.endpoint);
    if (backups.length) next.bridgeAlternates = backups;
    if (peer.alternates !== undefined) next.alternates = alternateLighthouses(peer.alternates, next.endpoint);
    if (peer.authority !== undefined || next.alternates?.length) {
      if (!matches(SHA256, peer.authority)) error('Verify the shared authority store fingerprint before pairing alternate Lighthouse gateways.');
      next.authority = peer.authority;
    }
    config.peers = [...config.peers.filter((record) => record.pin !== peer.pin), next];
    return next;
  }
  if (action === 'unpair') {
    known(config, data.pin);
    config.peers = config.peers.filter(({ pin }) => pin !== data.pin);
    config.standbyOwners = config.standbyOwners.filter((pin) => pin !== data.pin);
    if (config.recovery && [config.recovery.standby, config.recovery.lighthouse].includes(data.pin)) {
      config.recovery = null;
    }
    return { revoked: data.pin };
  }
  if (action === 'approve') {
    requireCapability(data?.id);
    approvedPins(config, data.owners);
    const folder = directory(data.folder);
    if (within(folder, op.identity.dir)) error('Approve a data directory that excludes Station state.');
    const common = { id: data.id, folder, owners: data.owners };
    let approval;
    if (data.id === CATALOG) {
      validateCapabilityInput(CATALOG, { project: data.project });
      validateCapabilityOutput(CATALOG, { project: data.project }, { backups: data.backups });
      approval = { ...common, project: data.project, backups: data.backups };
    } else if (data.id === RESTORE) {
      const { project, probe, report, archives, catalogs } = data;
      validateMission('restore', { project, probe, report });
      approvedPins(config, catalogs);
      if (!Array.isArray(archives) || archives.length < 1 || archives.length > 12 ||
          new Set(archives.map((item) => item?.backupId)).size !== archives.length ||
          !archives.every((entry) => keysAre(entry, ['backupId', 'file']) && matches(BACKUP_ID, entry.backupId) &&
            typeof entry.file === 'string' && entry.file.length < 512 && entry.file.length > 0)) {
        error('Approve one to twelve backup IDs and their relative files.');
      }
      const staging = directory(data.staging);
      if (staging === folder || !within(folder, staging)) error('Choose a private staging subdirectory in the archive folder.');
      if (data.holdBackupId !== undefined && !archives.some(({ backupId }) => backupId === data.holdBackupId)) {
        error('Choose an approved backup ID for the verification hold.');
      }
      approval = { ...common, project, probe, report, archives, catalogs, staging, hold: data.hold === true,
        ...(data.holdBackupId ? { holdBackupId: data.holdBackupId } : {}) };
    } else {
      approval = common;
    }
    config.approvals = [...config.approvals.filter((old) => !(old.id === approval.id && old.project === approval.project)), approval];
    return { id: approval.id, folder, ...(approval.project ? { project: approval.project } : {}) };
  }
  if (action === 'standby-allow') {
    known(config, data.owner);
    config.standbyOwners = [...new Set([...config.standbyOwners, data.owner])];
    return { approvedOwner: data.owner };
  }
  if (action === 'recovery') {
    known(config, data.standby);
    known(config, data.lighthouse);
    if (data.standby === data.lighthouse || !Number.isInteger(data.leaseSeconds) || data.leaseSeconds < 2 || data.leaseSeconds > 120) {
      error('Choose different standby and Lighthouse Stations and a lease of 2 to 120 seconds.');
    }
    config.recovery = { standby: data.standby, lighthouse: data.lighthouse, leaseSeconds: data.leaseSeconds };
    return config.recovery;
  }
  if (action === 'schedule') {
    const request = data.procedureId === undefined ? data : procedure(config, data.procedureId, data.revision).request;
    const mission = configuredMission(op, config, request);
    if (!Number.isInteger(data.interval) || data.interval < 60 || data.interval > 86400 || config.schedules.length >= 32) {
      error('Choose an interval from 60 seconds to one day. A Station supports up to 32 schedules.');
    }
    const schedule = {
      id: crypto.randomUUID(), ...mission, interval: data.interval,
      protected: request.protected === true, nextAt: Date.now() + data.interval * 1000,
    };
    config.schedules.push(schedule);
    return schedule;
  }
  if (action === 'unschedule') {
    config.schedules = config.schedules.filter(({ id }) => id !== data.id);
    return { removed: data.id };
  }
  error('Choose a supported operator action.');
}

export function slotPath(op, kind, id) {
  if (!SLOTS.has(kind) || !matches(kind === 'visits' ? SHA256 : RUN_ID, id)) error('Use a valid run or visit ID.');
  return path.join(op.storage, kind, id);
}

export function openSlot(op, kind, id, folder, create = false) {
  return openStation({ stateDir: slotPath(op, kind, id), identityDir: op.identity.dir, folder, create });
}

export function saveSlot(station, label, value, exclusive = false) {
  writeAtomic(station.file(label + '.json'), JSON.stringify(station.sign(value)), 0o600, { exclusive });
}

export function readSlot(station, label) {
  const record = station.readEnvelope(label + '.json', 'OPERATOR', label);
  if (!station.verifies(record)) error('A saved run record failed its signature check.');
  return record.payload;
}

export function slotIds(op, kind) {
  const parent = path.join(op.storage, kind);
  if (!fs.existsSync(parent)) return [];
  return fs.readdirSync(parent, { withFileTypes: true }).filter((entry) =>
    entry.isDirectory() && matches(kind === 'visits' ? SHA256 : RUN_ID, entry.name)).map(({ name }) => name);
}

export function configuredMission(op, config, data) {
  if (data.procedureId !== undefined) return configuredMission(op, config, procedure(config, data.procedureId, data.revision).request);
  if (data.protected && !config.recovery) error('Authorize a standby and Lighthouse before starting a protected run.');
  if (data.planId !== undefined || data.plan !== undefined) {
    const plan = data.planId !== undefined ? readMissionPlan(op, data.planId, data.revision) : data.plan;
    verifyMissionPlan(plan, op.identity.publicKeyB64);
    return { kind: 'plan', input: {}, plan };
  }
  if (data.kind === 'agent') return { kind: 'agent', input: makeAgentRequest(op, data) };
  return { kind: data.kind, input: validateMission(data.kind, data.input) };
}

export function agentDestination(op, config, request, kind) {
  const { destination } = request;
  if (destination === undefined) return;
  if (kind !== 'agent' || typeof destination !== 'string') error('Choose a destination for an installed agent package.');
  if (request.protected && [config.recovery?.standby, config.recovery?.lighthouse].includes(destination)) {
    error('Choose an initial Station outside this mission’s standby and Lighthouse.');
  }
  if (destination !== op.pin && !config.peers.some(({ pin }) => pin === destination)) {
    error('Pair and verify the destination Station before sending an agent.');
  }
  return destination;
}

export function queueRun(op, config, data, id = crypto.randomUUID(), requester, workspace) {
  const request = data.procedureId === undefined ? data : procedure(config, data.procedureId, data.revision).request;
  const mission = configuredMission(op, config, request);
  const destination = agentDestination(op, config, request, mission.kind);
  const station = openSlot(op, 'runs', id, config.folder, true);
  if (station.has('run.json')) return readSlot(station, 'run');
  const run = {
    id, agentId: crypto.randomUUID(), ...mission, folder: config.folder,
    protected: request.protected === true, peers: config.peers, recovery: request.protected ? config.recovery : null,
    ...(destination ? { destination } : {}),
    ...(requester ? { requester } : {}),
    ...(workspace ? { workspace } : {}),
    createdAt: new Date().toISOString(),
  };
  saveSlot(station, 'run', run, true);
  return run;
}

export function queueAssistantRun(op, config, token, id) {
  const profile = findAssistant(config, token);
  if (!profile) error('The assistant profile is invalid or revoked.');
  const { request } = assistantProcedure(config, profile, id);
  return queueRun(op, config, request, undefined, profile.fingerprint);
}

export function dueRuns(op, config, now = Date.now()) {
  for (const schedule of config.schedules) {
    if (schedule.nextAt > now) continue;
    const hash = recordDigest([schedule.id, schedule.nextAt]);
    const id = hash.slice(0, 8) + '-' + hash.slice(8, 12) + '-' + hash.slice(12, 16) + '-' + hash.slice(16, 20) + '-' + hash.slice(20, 32);
    queueRun(op, config, schedule, id);
    schedule.nextAt += (Math.floor((now - schedule.nextAt) / (schedule.interval * 1000)) + 1) * schedule.interval * 1000;
  }
}
