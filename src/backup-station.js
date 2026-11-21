import { keyFingerprint, verifySignedRecord } from './bridge-crypto.js';
import { resendOverBridge, returnOverBridge } from './bridge-delivery.js';
import { recordDigest, verifyCustody } from './custody.js';
import { endpointUrl } from './recovery-policy.js';
import { publicKeyFromWire, StationError } from './station.js';
import { localTravel, readRecord, requireVisa, reserveVisa, returnReason } from './travel.js';
import { openWork } from './work-orders.js';
import {
  BACKUP_ID, BACKUP_JOB, MAX_BACKUPS, MAX_BACKUP_STATIONS, OFFER_TTL_MS, SHA256,
  backupOperation, checkBackupLeg, keysAre, matches, validBackupList, validBackupScope, verifyBackupOffer, verifyBackupResult,
} from './backup-records.js';
import { verifyArchiveFile } from './backup-archive.js';

const MISSION_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function readBackupPolicy(file) {
  const data = readRecord(file);
  const common = ['project', 'operation', 'owners', 'minutes'];
  if (!matches(BACKUP_ID, data?.project) || !Number.isInteger(data.minutes) || data.minutes < 1 || data.minutes > 60 ||
      !Array.isArray(data.owners) || data.owners.length < 1 || data.owners.length > MAX_BACKUP_STATIONS ||
      !data.owners.every((owner) => keysAre(owner, ['pin', 'endpoint']) && matches(SHA256, owner.pin)) ||
      new Set(data.owners.map(({ pin }) => pin)).size !== data.owners.length) {
    throw new StationError('BACKUP_POLICY', 'Configure a project, approved owners, and a Visa duration of 1 to 60 minutes.');
  }
  const owners = data.owners.map(({ pin, endpoint }) => ({ pin, endpoint: endpointUrl(endpoint, 'return Bridge') }));
  if (data.operation === 'catalog' && keysAre(data, [...common, 'backups']) && validBackupList(data.backups)) {
    return { ...data, owners };
  }
  if (data.operation === 'verify' && keysAre(data, [...common, 'catalogs', 'archives', 'report']) &&
      Array.isArray(data.catalogs) && data.catalogs.length > 0 && data.catalogs.length <= MAX_BACKUP_STATIONS &&
      data.catalogs.every((pin) => matches(SHA256, pin)) && ['match-only', 'match-and-digest'].includes(data.report) &&
      Array.isArray(data.archives) && data.archives.length > 0 && data.archives.length <= MAX_BACKUPS &&
      data.archives.every((archive) => keysAre(archive, ['backupId', 'file']) && matches(BACKUP_ID, archive.backupId) &&
        typeof archive.file === 'string' && archive.file.length > 0 && archive.file.length <= 500) &&
      new Set(data.archives.map(({ backupId }) => backupId)).size === data.archives.length) {
    return { ...data, owners };
  }
  throw new StationError('BACKUP_POLICY', 'Configure the catalog entries or the archive IDs, files, and trusted catalogs.');
}

function configuredOwner(policy, holder) {
  const pin = keyFingerprint(publicKeyFromWire(holder, 'ed25519'));
  const owner = policy.owners.find((entry) => entry.pin === pin);
  if (!owner) throw new StationError('BACKUP_POLICY', 'The Station owner has not approved this requester.');
  return owner;
}

function catalogAuthorizes(station, policy, catalog, { scope, agentId, missionId, passport }) {
  const body = verifyBackupResult(catalog, { agentId, missionId, passport });
  const pin = keyFingerprint(publicKeyFromWire(body.station, 'ed25519'));
  const recipient = keyFingerprint(station.publicKey);
  if (!policy.catalogs.includes(pin) || body.scope.operation !== 'catalog' || body.scope.project !== scope.project ||
      !body.backups.some(({ backupId, expected, copies }) =>
        backupId === scope.backupId && expected === scope.expected && copies.includes(recipient))) {
    throw new StationError('BACKUP_POLICY', 'The requested copy and checksum need a finding from an approved catalog.');
  }
}

export function answerBackupRequest(station, policy, { action, project, request }) {
  if (project !== policy.project) return { status: 'declined', code: 'PROJECT' };
  if (station.admissionStatus() !== 'open') return { status: 'declined', code: 'ADMISSION' };
  if (action === 'discover') {
    if (station.has('arrival.json') || station.has('passport.json') || station.has('standby.json')) {
      return { status: 'declined', code: 'OCCUPIED' };
    }
    return { status: 'available', offer: station.sign({
      type: 'backup-offer', version: 1, station: station.publicKeyB64, project,
      operation: policy.operation, expiresAt: new Date(Date.now() + OFFER_TTL_MS).toISOString(),
      ...(policy.operation === 'verify' ? { backupIds: policy.archives.map(({ backupId }) => backupId) } : {}),
    }) };
  }

  const bundle = request?.payload?.travel;
  const { passport, holder } = verifyCustody(bundle?.passport, bundle?.hops);
  const owner = configuredOwner(policy, holder);
  const payload = verifySignedRecord(request, publicKeyFromWire(holder, 'ed25519'));
  const base = ['type', 'version', 'travel', 'missionId', 'offer', 'scope'];
  const scope = payload.scope;
  if (holder !== passport.issuerPublicKey || passport.job !== BACKUP_JOB ||
      !matches(MISSION_ID, payload.missionId) || payload.type !== 'backup-visa-request' || payload.version !== 1 ||
      !validBackupScope(scope) || scope.project !== project || scope.operation !== policy.operation ||
      !keysAre(payload, scope.operation === 'verify' ? [...base, 'catalog'] : base)) {
    throw new StationError('VISA', 'The request needs a scoped backup mission from its home Station.');
  }
  const offer = verifyBackupOffer(payload.offer, station.publicKey, { station: station.publicKeyB64, project });
  if (offer.operation !== scope.operation) throw new StationError('VISA', 'The request differs from the Station offer.');
  const binding = { missionId: payload.missionId, passport: recordDigest(bundle.passport), scope };
  if (scope.operation === 'verify') {
    if (!offer.backupIds.includes(scope.backupId) || !policy.archives.some((entry) => entry.backupId === scope.backupId)) {
      throw new StationError('BACKUP_POLICY', 'The Station does not approve verification of this backup ID.');
    }
    catalogAuthorizes(station, policy, payload.catalog, { ...binding, agentId: passport.agentId });
  }
  const narrowed = scope.report === 'match-and-digest' && policy.report === 'match-only';
  if (narrowed) binding.scope = { ...scope, report: 'match-only' };
  const visa = reserveVisa(station, { bundle, pin: owner.pin, minutes: policy.minutes, returnOnExpiry: true, backup: binding });
  return { status: narrowed ? 'narrowed' : 'approved', request: recordDigest(request), visa };
}

async function inspectBackup(station, context, visa, permit, policy) {
  const { scope, missionId, passport } = visa.backup;
  const controller = await station.loadController(context.passport);
  const op = controller.visitOperation(scope);
  if (scope.project !== policy.project || scope.operation !== policy.operation ||
      op !== backupOperation(scope) || !context.grant.ops.includes(op)) {
    throw new StationError('GOVERNOR', 'The Station has no permission for this backup action.');
  }
  let finding;
  if (scope.operation === 'catalog') {
    finding = { backups: policy.backups };
  } else {
    const entry = policy.archives.find(({ backupId }) => backupId === scope.backupId);
    const approvedScope = scope.report === 'match-only' || policy.report === 'match-and-digest';
    if (!entry || !approvedScope) throw new StationError('GOVERNOR', 'The archive no longer approves this scope.');
    try {
      const { observed, matches } = await verifyArchiveFile(context.grant.folder, entry.file, scope.expected, visa.expiresAt);
      finding = { matched: matches, ...(scope.report === 'match-and-digest' ? { observed } : {}) };
    } catch (error) {
      if (error.code !== 'BACKUP_FILE') throw error;
      finding = { matched: null };
    }
  }
  station.executionGrant(context.passport);
  const completedAt = new Date().toISOString();
  const result = station.sign({
    type: 'backup-result', version: 1, agentId: visa.agentId, missionId, passport, station: station.publicKeyB64,
    permit, completedAt, scope, ...finding,
  });
  verifyBackupResult(result, { expiresAt: visa.expiresAt });
  const cp = context.checkpoint;
  return { ...cp, backup: { ...cp.backup, results: [...cp.backup.results, result] } };
}

export async function advanceBackupVisit(station, policy) {
  const visit = station.visit();
  if (!visit?.backup) return false;
  const owner = configuredOwner(policy, visit.homePublicKey);
  if (station.departure()) {
    await resendOverBridge(station, { endpoint: owner.endpoint, pin: owner.pin });
    return true;
  }
  if (!returnReason(station, visit)) {
    const context = await openWork(station);
    const checkpoint = context.checkpoint;
    const visa = requireVisa(checkpoint.backup.pending, station.publicKey);
    checkBackupLeg(checkpoint, localTravel(station).passport, visa, visit.permit);
    if (context.grant.folder !== station.folderReal()) throw new StationError('GOVERNOR', 'The backup folder changed.');
    await context.commit(checkpoint, 'backup-' + visit.permit, () => inspectBackup(station, context, visa, visit.permit, policy));
  }
  await returnOverBridge(station, { endpoint: owner.endpoint, pin: owner.pin });
  return true;
}
