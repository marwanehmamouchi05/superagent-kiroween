// Local resident Station: key custody, signed passport, residence and Governor
// grants, gated file operations, and durable atomic checkpoints.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURE_MODEL, FIXTURE_PROFILE } from './model.js';
import { jobPolicy } from './job-policy.js';
import { checkShield, screenController } from './airport.js';
import { loadFileFinder, loadGuardTool, loadLogDetector, makeSuitcase, requireApprovedSuitcase, screenSuitcase } from './suitcase.js';
import { digestFile, readCatalogueFile, scanCatalogue, searchCatalogue } from './file-catalogue.js';
import { verifyRecoveryPlan } from './recovery-policy.js';
import { connectRecovery } from './recovery.js';
import { summarizeWithRuntime } from './model-runtime.js';
import { setupService } from './server-setup.js';
import { readAlertLedger, readLogSnapshot, watchLogs } from './log-monitor.js';
import { isPackageRef } from './platform/packages.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_FOLDER = path.join(REPO_ROOT, 'fixtures', 'project-notes');
export const DEFAULT_CONTROLLER = path.join(REPO_ROOT, 'controller', 'controller.js');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_NOTES = 20;
const MAX_TEXT = 10000;
const DENIAL_CODES = new Set(['VALIDATION', 'RESIDENCE', 'GOVERNOR', 'OUT_OF_SCOPE', 'VISA', 'DEPARTED', 'BIRTH', 'CONFLICT', 'ADMISSION']);
const ADMISSION_STATUSES = ['open', 'occupied', 'unsafe'];

export class StationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'StationError';
    this.code = code;
  }
}

// ---------- helpers ----------

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function publicKeyFromWire(encoded, type) {
  try {
    if (typeof encoded !== 'string' || encoded.length > 128) throw new Error('encoding');
    const der = Buffer.from(encoded, 'base64');
    if (der.toString('base64') !== encoded) throw new Error('encoding');
    const key = crypto.createPublicKey({ key: der, type: 'spki', format: 'der' });
    if (key.asymmetricKeyType !== type) throw new Error('type');
    return key;
  } catch {
    throw new StationError('IDENTITY', 'invalid public key');
  }
}

export function controllerBytesDigest(bytes) {
  const text = bytes.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(bytes)) {
    throw new StationError('IDENTITY', 'controller package must be valid UTF-8');
  }
  return sha256(text.replace(/\r\n/g, '\n'));
}

function readController(controllerPath) {
  try {
    return fs.readFileSync(controllerPath);
  } catch {
    throw new StationError('IDENTITY', 'identity verification failed: controller package unreadable');
  }
}

export function controllerDigest(controllerPath) {
  return controllerBytesDigest(readController(controllerPath));
}

// Resolve a path through symlinks/junctions, including a not-yet-created tail.
// Throws if an existing component cannot be resolved (for example a dangling link).
export function realResolve(target) {
  let cur = path.resolve(target);
  const rest = [];
  for (;;) {
    let exists = true;
    try {
      fs.lstatSync(cur);
    } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') exists = false;
      else throw e;
    }
    if (exists) return path.join(fs.realpathSync(cur), ...rest.reverse());
    const parent = path.dirname(cur);
    if (parent === cur) return path.join(cur, ...rest.reverse());
    rest.push(path.basename(cur));
    cur = parent;
  }
}

function isInside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

const WINDOWS_RENAME_BACKOFF_MS = [10, 20, 40, 80, 160, 250, 250, 250];

export function writeAtomic(file, data, mode = 0o644, { exclusive = false } = {}) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx', mode);
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    if (exclusive) {
      fs.linkSync(tmp, file);
      fs.unlinkSync(tmp);
    } else {
      for (let attempt = 0; ; attempt += 1) {
        try {
          fs.renameSync(tmp, file);
          break;
        } catch (error) {
          if (process.platform !== 'win32' || attempt === WINDOWS_RENAME_BACKOFF_MS.length ||
              !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
          // A Windows reader or scanner can temporarily block an atomic replacement.
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WINDOWS_RENAME_BACKOFF_MS[attempt]);
        }
      }
    }
  } catch {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw new StationError('STORAGE', `could not write ${path.basename(file)}`);
  }
}

const stepMarker = (missionId, index) => `<!-- mission:${missionId} step:${index} -->`;

// ---------- gated file operations ----------

class Gate {
  constructor({ station, passport, folderReal, missionId, preparing = false }) {
    this.station = station;
    this.passport = passport;
    this.folderReal = folderReal;
    this.missionId = missionId;
    this.preparing = preparing;
  }

  run(req) {
    try {
      const real = this.check(req);
      if (this.passport.recovery && ['append', 'create', 'replace'].includes(req.op) &&
          this.station.recoveryWork?.kind !== 'effect') {
        throw new StationError('RECOVERY', 'a file change requires a Lighthouse effect reservation');
      }
      return this.exec(req, real);
    } catch (e) {
      if (e instanceof StationError && DENIAL_CODES.has(e.code)) this.recordDenial(req, e);
      throw e;
    }
  }

  recordDenial(req, err) {
    const event = {
      time: new Date().toISOString(),
      missionId: this.missionId,
      op: typeof req?.op === 'string' ? req.op : null,
      path: typeof req?.path === 'string' ? req.path : null,
      code: err.code,
      reason: err.message,
    };
    try {
      fs.appendFileSync(path.join(this.station.dir, 'denials.log'), `${JSON.stringify(event)}\n`);
    } catch { /* denial still stands */ }
  }

  check(req) {
    // 1. schema
    if (!req || typeof req !== 'object' || typeof req.op !== 'string') {
      throw new StationError('VALIDATION', 'invalid tool request schema');
    }
    if (req.op === 'birth') {
      throw new StationError('BIRTH', 'creating a child requires independent owner and destination approval');
    }
    if (!['list', 'read', 'append', 'create', 'replace', 'catalogue', 'provision', 'log-snapshot'].includes(req.op)) {
      throw new StationError('VALIDATION', `unknown operation: ${req.op.slice(0, 20)}`);
    }
    if (typeof req.path !== 'string' || req.path === '' || req.path.includes('\0')) {
      throw new StationError('VALIDATION', 'invalid tool request schema: path');
    }
    if (['append', 'create', 'replace'].includes(req.op) && (typeof req.data !== 'string' || req.data.length > MAX_TEXT)) {
      throw new StationError('VALIDATION', 'invalid tool request schema: data');
    }
    if (req.op === 'replace' && (typeof req.previous !== 'string' || req.previous.length > MAX_TEXT)) {
      throw new StationError('VALIDATION', 'invalid tool request schema: expected content');
    }
    if (this.passport.recovery && !this.station.recoveryWork &&
        !(this.preparing && req.op === 'list' && req.path === '.')) {
      throw new StationError('RECOVERY', 'this operation needs current Lighthouse authorization');
    }
    // The owning Station checks residence and governance or the approved visit.
    const grant = this.station.executionGrant(this.passport);
    if (grant.folder !== this.folderReal) {
      if (grant.type === 'arrival') throw new StationError('VISA', 'visa folder differs from the configured folder');
      throw new StationError('GOVERNOR', 'governor grant names a different folder than configured');
    }
    if (!grant.ops.includes(req.op)) {
      throw new StationError('GOVERNOR', `operation not permitted by grant: ${req.op}`);
    }
    const policy = jobPolicy(this.passport.job);
    if (policy?.target && (req.op !== policy.target.op || req.path !== policy.target.path)) {
      throw new StationError('OUT_OF_SCOPE', 'only the named file is approved for this job');
    }
    // 4. path scope
    if (req.path.split(/[\\/]/).includes('..')) {
      throw new StationError('OUT_OF_SCOPE', 'path is outside the Approved_Folder');
    }
    let real;
    try {
      real = realResolve(path.resolve(this.folderReal, req.path));
    } catch {
      throw new StationError('OUT_OF_SCOPE', 'path is outside the Approved_Folder (unresolvable)');
    }
    if (!isInside(this.folderReal, real)) {
      throw new StationError('OUT_OF_SCOPE', 'path is outside the Approved_Folder');
    }
    if (policy?.target && real !== path.join(this.folderReal, policy.target.path)) {
      throw new StationError('OUT_OF_SCOPE', 'the named file must be directly inside the approved folder');
    }
    return real;
  }

  exec(req, real) {
    try {
      if (req.op === 'provision') throw new StationError('SETUP', 'installation is mediated by the Station');
      if (req.op === 'log-snapshot') {
        if (req.path !== '.') throw new StationError('OUT_OF_SCOPE', 'monitoring uses the approved log folder');
        return { data: readLogSnapshot(real, (name) => this.check({ op: 'log-snapshot', path: name })) };
      }
      if (req.op === 'catalogue') {
        if (req.path !== '.') throw new StationError('OUT_OF_SCOPE', 'search uses the approved library root');
        return { data: scanCatalogue((item) => this.check({ op: 'catalogue', path: item })) };
      }
      if (req.op === 'list') {
        const names = fs
          .readdirSync(real, { withFileTypes: true })
          .filter((d) => d.isFile())
          .map((d) => d.name)
          .sort();
        return { data: names };
      }
      if (req.op === 'read') {
        if (!fs.statSync(real).isFile()) throw new StationError('VALIDATION', 'not a file');
        const text = fs.readFileSync(real, 'utf8');
        if (text.length > MAX_TEXT * 100) throw new StationError('VALIDATION', 'file too large');
        return { data: text };
      }
      if (req.op === 'create' || req.op === 'replace') {
        return this.writeScopedFile(req, real);
      }
      let previous = Buffer.alloc(0);
      let mode = 0o644;
      try {
        previous = fs.readFileSync(real);
        mode = fs.statSync(real).mode & 0o777;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      writeAtomic(real, Buffer.concat([previous, Buffer.from(req.data, 'utf8')]), mode);
      return { data: null };
    } catch (e) {
      if (e instanceof StationError) throw e;
      if (e.code === 'ENOENT') throw new StationError('NOT_FOUND', 'file not found');
      throw new StationError('STORAGE', `file operation failed: ${req.op}`);
    }
  }

  writeScopedFile(req, filename) {
    let stat;
    try {
      stat = fs.lstatSync(filename);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (!stat && req.op === 'create') {
      writeAtomic(filename, req.data, 0o644, { exclusive: true });
      return { data: null };
    }
    if (!stat?.isFile() || stat.size > MAX_TEXT * 4) {
      throw new StationError('CONFLICT', 'the approved file is not a small regular file');
    }
    const existing = fs.readFileSync(filename, 'utf8');
    if (existing === req.data) return { data: null };
    if (req.op === 'replace' && existing.trimEnd() === req.previous) {
      writeAtomic(filename, req.data, stat.mode & 0o777);
      return { data: null };
    }
    throw new StationError('CONFLICT', 'the approved file already exists or differs from its expected content');
  }
}

// ---------- Station ----------

export function openStation({
  stateDir,
  identityDir,
  folder = DEFAULT_FOLDER,
  controllerPath = DEFAULT_CONTROLLER,
  model = FIXTURE_MODEL,
  create = true,
} = {}) {
  if (!stateDir) {
    throw new StationError('CONFIG', 'state directory required: pass --state-dir or set SUPERAGENT_STATE_DIR');
  }
  const dir = path.resolve(stateDir);
  let inRepo;
  try {
    inRepo = isInside(fs.realpathSync(REPO_ROOT), realResolve(dir));
  } catch {
    throw new StationError('CONFIG', 'state directory cannot be resolved');
  }
  if (inRepo) {
    throw new StationError('CONFIG', 'state directory configuration is inside the repository');
  }

  if (identityDir) {
    const identity = openStation({ stateDir: identityDir, create: false });
    if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    else if (!fs.existsSync(dir)) throw new StationError('CONFIG', 'no Station slot found');
    return new Station({ dir, folder, controllerPath, privateKey: identity.privateKey, model });
  }
  const keyPath = path.join(dir, 'station-key.pem');
  let privateKey;
  if (fs.existsSync(keyPath)) {
    try {
      privateKey = crypto.createPrivateKey(fs.readFileSync(keyPath, 'utf8'));
      if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('type');
    } catch {
      throw new StationError('KEY_INVALID', 'station key file is unreadable or invalid');
    }
  } else {
    if (!create) throw new StationError('CONFIG', 'no station found in the state directory');
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      throw new StationError('STORAGE', 'could not create the state directory');
    }
    const pair = crypto.generateKeyPairSync('ed25519');
    writeAtomic(keyPath, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), 0o600);
    privateKey = pair.privateKey;
  }
  return new Station({ dir, folder, controllerPath, privateKey, model });
}

class Station {
  constructor({ dir, folder, controllerPath, privateKey, model }) {
    this.dir = dir;
    this.folder = folder;
    this.controllerPath = controllerPath;
    this.model = model;
    this.privateKey = privateKey;
    this.publicKey = crypto.createPublicKey(privateKey);
    const der = this.publicKey.export({ type: 'spki', format: 'der' });
    this.publicKeyB64 = der.toString('base64');
    this.stationId = sha256(der).slice(0, 16);
  }

  file(name) {
    return path.join(this.dir, name);
  }

  // --- signing ---

  sign(payload) {
    const sig = crypto.sign(null, Buffer.from(canonical(payload)), this.privateKey);
    return { payload, signature: sig.toString('base64') };
  }

  verifies(env, publicKey = this.publicKey) {
    try {
      return crypto.verify(
        null,
        Buffer.from(canonical(env.payload)),
        publicKey,
        Buffer.from(env.signature, 'base64'),
      );
    } catch {
      return false;
    }
  }

  readEnvelope(name, code, label) {
    let text;
    try {
      text = fs.readFileSync(this.file(name), 'utf8');
    } catch {
      throw new StationError(code, `${label} missing or unreadable`);
    }
    let env;
    try {
      env = JSON.parse(text);
    } catch {
      throw new StationError(code, `${label} malformed`);
    }
    if (!env || typeof env.payload !== 'object' || env.payload === null || typeof env.signature !== 'string') {
      throw new StationError(code, `${label} malformed`);
    }
    return env;
  }

  has(name) {
    return fs.existsSync(this.file(name));
  }

  assertNotDeparted() {
    if (this.departure() || this.has('retired.json')) {
      throw new StationError('DEPARTED', 'this Station handed off execution authority');
    }
  }

  authority() {
    if (!this.has('authority.json')) return undefined;
    const record = this.readEnvelope('authority.json', 'DEPARTED', 'restored authority');
    if (!this.verifies(record) || record.payload.type !== 'authority' || !Array.isArray(record.payload.hops)) {
      throw new StationError('DEPARTED', 'invalid restored authority');
    }
    return record.payload;
  }

  departure() {
    if (!this.has('departure.json')) return undefined;
    const record = this.readEnvelope('departure.json', 'DEPARTED', 'departure');
    if (!this.verifies(record) || record.payload.type !== 'departure') {
      throw new StationError('DEPARTED', 'invalid departure record');
    }
    return this.authority()?.consumesDeparture === sha256(canonical(record)) ? undefined : record;
  }

  visit() {
    if (!this.has('arrival.json')) return undefined;
    const record = this.readEnvelope('arrival.json', 'VISA', 'arrival');
    const grant = record.payload;
    if (!this.verifies(record) || grant.type !== 'arrival' || grant.stationId !== this.stationId ||
        typeof grant.folder !== 'string' || !Array.isArray(grant.ops) || !grant.passport?.payload ||
        typeof grant.homePublicKey !== 'string' || !Number.isFinite(Date.parse(grant.expiresAt))) {
      throw new StationError('VISA', 'invalid local arrival record');
    }
    return grant;
  }

  settlement() {
    if (!this.has('citizenship.json')) return undefined;
    const record = this.readEnvelope('citizenship.json', 'RESIDENCE', 'settlement');
    if (!this.verifies(record) || record.payload.type !== 'citizenship' ||
        record.payload.stationId !== this.stationId || !UUID_RE.test(record.payload.agentId)) {
      throw new StationError('RESIDENCE', 'invalid local citizenship');
    }
    return record.payload;
  }

  admissionStatus() {
    if (!this.has('admission.json')) return 'open';
    const record = this.readEnvelope('admission.json', 'ADMISSION', 'Station admission policy');
    if (!this.verifies(record) || record.payload.type !== 'admission' ||
        record.payload.stationId !== this.stationId || !ADMISSION_STATUSES.includes(record.payload.status)) {
      throw new StationError('ADMISSION', 'invalid Station admission policy');
    }
    return record.payload.status;
  }

  setAdmission(status) {
    if (!ADMISSION_STATUSES.includes(status)) {
      throw new StationError('CONFIG', 'choose open, occupied, or unsafe');
    }
    writeAtomic(this.file('admission.json'), JSON.stringify(this.sign({
      type: 'admission', stationId: this.stationId, status, updatedAt: new Date().toISOString(),
    })), 0o600);
    return { stationId: this.stationId, admission: status };
  }

  executionGrant(passport) {
    this.assertNotDeparted();
    this.assertModel(passport);
    const admission = this.admissionStatus();
    const visit = this.visit();
    const guest = visit && !visit.recovered;
    const settled = this.settlement();
    if (settled && (settled.agentId !== passport.agentId || settled.modelProfile !== this.model.profile)) {
      throw new StationError('RESIDENCE', 'citizenship does not match this agent and model');
    }
    if (admission === 'unsafe' || (guest && !settled && admission === 'occupied')) {
      throw new StationError('ADMISSION', 'the Station has paused the agent because it is ' + admission);
    }
    if (guest && !settled) {
      if (visit.programUnavailable) throw new StationError('PROGRAM', 'the approved program became unavailable before arrival');
      if (visit.passport.payload.agentId !== passport.agentId || Date.parse(visit.expiresAt) <= Date.now()) {
        throw new StationError('VISA', 'visa expired or issued for another agent');
      }
      if (visit.shield) checkShield(visit.shield);
      if (canonical(visit.suitcase) !== canonical(passport.suitcase)) {
        throw new StationError('SUITCASE', 'the Visa does not authorize this suitcase');
      }
      return visit;
    }
    this.loadGrant('residence-grant.json', 'residence', passport, 'RESIDENCE');
    const governor = this.loadGrant('governor-grant.json', 'governor', passport, 'GOVERNOR');
    if (!Array.isArray(governor.ops)) throw new StationError('GOVERNOR', 'invalid Governor operations');
    if (canonical(governor.suitcase) !== canonical(passport.suitcase)) {
      throw new StationError('SUITCASE', 'the Governor grant does not authorize this suitcase');
    }
    return governor;
  }

  controllerFile(job) {
    if (this.has('arrival.json')) return this.file('visiting-controller.mjs');
    const policy = jobPolicy(job);
    return (policy?.target || policy?.suitcase || policy?.backup || policy?.capability) ? policy.controller : this.controllerPath;
  }

  assertModel(passport) {
    if ((passport.modelProfile ?? FIXTURE_PROFILE) !== this.model.profile) {
      throw new StationError('MODEL', 'the approved model profile is unavailable at this Station');
    }
  }

  // --- passport ---

  createPassport(job, { agentId = crypto.randomUUID(), lineage, suitcase, recovery, agentPackage } = {}) {
    if (!UUID_RE.test(agentId)) throw new StationError('IDENTITY', 'invalid agent identifier');
    if (agentPackage !== undefined && (job !== 'capability-mission' || !isPackageRef(agentPackage))) {
      throw new StationError('IDENTITY', 'A portable Passport needs an approved package reference.');
    }
    const suitcaseId = suitcase ?? jobPolicy(job)?.suitcase;
    const cargo = suitcaseId === undefined ? undefined : makeSuitcase(suitcaseId, job);
    const passport = this.sign({
      type: 'passport',
      agentId,
      issuerPublicKey: this.publicKeyB64,
      controllerDigest: controllerDigest(this.controllerFile(job)),
      modelProfile: this.model.profile,
      ...(job === undefined ? {} : { job }),
      ...(lineage ? { lineage } : {}),
      ...(cargo ? { suitcase: cargo.descriptor } : {}),
      ...(recovery ? { recovery } : {}),
      ...(agentPackage ? { agentPackage } : {}),
      issuedAt: new Date().toISOString(),
    });
    verifyRecoveryPlan(passport.payload);
    if (cargo) writeAtomic(this.file('suitcase.json'), JSON.stringify(cargo.bundle), 0o600);
    writeAtomic(this.file('passport.json'), JSON.stringify(passport, null, 2));
    return passport.payload;
  }

  loadPassport() {
    const visit = this.visit();
    const env = visit?.passport ?? this.readEnvelope('passport.json', 'IDENTITY', 'passport');
    const p = env.payload;
    if (
      p.type !== 'passport' ||
      typeof p.agentId !== 'string' ||
      typeof p.issuerPublicKey !== 'string' ||
      typeof p.controllerDigest !== 'string' ||
      !jobPolicy(p.job) ||
      (p.agentPackage !== undefined && (p.job !== 'capability-mission' || !isPackageRef(p.agentPackage))) ||
      (p.modelProfile !== undefined && typeof p.modelProfile !== 'string')
    ) {
      throw new StationError('IDENTITY', 'identity verification failed: passport malformed');
    }
    const issuer = visit?.homePublicKey ?? this.publicKeyB64;
    if (p.issuerPublicKey !== issuer) {
      throw new StationError('ISSUER_MISMATCH', 'passport issuer does not match the approved home authority');
    }
    const trustedKey = visit ? publicKeyFromWire(issuer, 'ed25519') : this.publicKey;
    if (!this.verifies(env, trustedKey)) {
      throw new StationError('IDENTITY', 'identity verification failed: signature');
    }
    if (!UUID_RE.test(p.agentId)) {
      throw new StationError('IDENTITY', 'identity verification failed: agentId');
    }
    requireApprovedSuitcase(p.suitcase, p.job);
    verifyRecoveryPlan(p);
    if (controllerDigest(this.controllerFile(p.job)) !== p.controllerDigest) {
      throw new StationError('IDENTITY', 'identity verification failed: controllerDigest');
    }
    return p;
  }

  readSuitcase(passport) {
    if (!passport.suitcase) return undefined;
    let bundle;
    try {
      const file = this.file('suitcase.json');
      if (fs.statSync(file).size > 128 * 1024) throw new Error('size');
      bundle = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      throw new StationError('SUITCASE', 'the approved suitcase is unavailable');
    }
    screenSuitcase(passport.suitcase, passport.job, bundle);
    return bundle;
  }

  // --- grants ---

  folderReal() {
    try {
      return fs.realpathSync(this.folder);
    } catch {
      throw new StationError('CONFIG', 'approved folder does not exist');
    }
  }

  ensureGrant(name, type, passport, code, extra) {
    if (this.has(name)) return this.loadGrant(name, type, passport, code);
    const grant = this.sign({
      type,
      agentId: passport.agentId,
      stationId: this.stationId,
      issuedAt: new Date().toISOString(),
      expiresAt: null,
      ...extra,
    });
    writeAtomic(this.file(name), JSON.stringify(grant, null, 2));
    return grant.payload;
  }

  loadGrant(name, type, passport, code) {
    const env = this.readEnvelope(name, code, `${type} grant`);
    const g = env.payload;
    if (!this.verifies(env)) throw new StationError(code, `${type} grant signature invalid`);
    if (g.type !== type) throw new StationError(code, `${type} grant has the wrong type`);
    if (g.agentId !== passport.agentId) throw new StationError(code, `${type} grant agentId mismatch`);
    if (g.stationId !== this.stationId) throw new StationError(code, `${type} grant station mismatch`);
    if (g.expiresAt !== null && g.expiresAt !== undefined && Date.parse(g.expiresAt) <= Date.now()) {
      throw new StationError(code, `${type} grant expired`);
    }
    return g;
  }

  // --- checkpoint ---

  signCheckpoint(cp) {
    const { integrity: _ignored, ...body } = cp;
    return { ...body, integrity: this.sign(body).signature };
  }

  writeCheckpoint(cp) {
    const signed = this.signCheckpoint(cp);
    writeAtomic(this.file('checkpoint.json'), JSON.stringify(signed, null, 2), 0o600);
    return signed;
  }

  readCheckpoint() {
    if (!this.has('checkpoint.json')) return undefined;
    let cp;
    try {
      cp = JSON.parse(fs.readFileSync(this.file('checkpoint.json'), 'utf8'));
    } catch {
      throw new StationError('CHECKPOINT', 'checkpoint unreadable or unparseable');
    }
    if (!cp || typeof cp !== 'object' || typeof cp.integrity !== 'string') {
      throw new StationError('CHECKPOINT', 'checkpoint malformed');
    }
    const { integrity, ...body } = cp;
    if (!this.verifies({ payload: body, signature: integrity })) {
      throw new StationError('CHECKPOINT', 'checkpoint integrity check failed');
    }
    if (
      !Array.isArray(cp.notes) ||
      !Array.isArray(cp.steps) ||
      !Number.isInteger(cp.nextStep) ||
      cp.nextStep < 0 ||
      cp.nextStep > cp.notes.length
    ) {
      throw new StationError('CHECKPOINT', 'checkpoint malformed');
    }
    return cp;
  }

  requireCheckpoint(passport) {
    const cp = this.readCheckpoint();
    if (!cp) throw new StationError('CHECKPOINT', 'no checkpoint found');
    if (cp.agentId !== passport.agentId || cp.controllerDigest !== passport.controllerDigest) {
      throw new StationError('IDENTITY', 'identity verification failed: checkpoint does not match passport');
    }
    if (cp.job !== passport.job) throw new StationError('CHECKPOINT', 'checkpoint job differs from the passport');
    return cp;
  }

  summary(cp, status) {
    return {
      status,
      stationId: this.stationId,
      agentId: cp.agentId,
      controllerDigest: cp.controllerDigest,
      missionId: cp.missionId,
      nextStep: cp.nextStep,
      totalSteps: cp.notes.length,
      completedSteps: cp.steps.length,
      pastMissions: cp.history?.length ?? 0,
      complete: cp.complete,
      ...(cp.job === undefined ? {} : { job: cp.job, receipt: cp.steps.at(-1)?.section ?? '' }),
      ...(cp.job === 'log-guard' ? { securityAlerts: cp.alerts?.length ?? 0 } : {}),
    };
  }

  // --- commands ---

  async loadController(passport) {
    const bytes = readController(this.controllerFile(passport.job));
    screenController(bytes, passport);
    const mod = await import('data:text/javascript;base64,' + bytes.toString('base64'));
    if (jobPolicy(passport.job).capability) {
      if (typeof mod.nextCapability !== 'function') throw new StationError('IDENTITY', 'capability controller is incompatible');
      return mod;
    }
    if (jobPolicy(passport.job).backup) {
      if (typeof mod.nextStation !== 'function' || typeof mod.visitOperation !== 'function') {
        throw new StationError('IDENTITY', 'backup controller is incompatible');
      }
      return mod;
    }
    if (jobPolicy(passport.job).program) {
      if (typeof mod.nextAction !== 'function' || typeof mod.receipt !== 'function') {
        throw new StationError('IDENTITY', 'program controller is incompatible');
      }
      return mod;
    }
    if (passport.job === 'log-guard') {
      if (typeof mod.watchRequest !== 'function' || typeof mod.receipt !== 'function') {
        throw new StationError('IDENTITY', 'log guard controller is incompatible');
      }
      return mod;
    }
    if (passport.job === 'server-setup') {
      if (typeof mod.setupRequest !== 'function' || typeof mod.receipt !== 'function') {
        throw new StationError('IDENTITY', 'server setup controller is incompatible');
      }
      return mod;
    }
    if (passport.job === 'librarian') {
      if (typeof mod.catalogueRequest !== 'function' || typeof mod.receipt !== 'function') {
        throw new StationError('IDENTITY', 'librarian controller is incompatible');
      }
      return mod;
    }
    if (jobPolicy(passport.job).target) {
      if (typeof mod.requests !== 'function' || typeof mod.receipt !== 'function') {
        throw new StationError('IDENTITY', 'field job controller is incompatible');
      }
      return mod;
    }
    if (typeof mod.createAdapter !== 'function' || typeof mod.buildSection !== 'function' || typeof mod.REPORT_FILE !== 'string') {
      throw new StationError('IDENTITY', 'controller package is incompatible');
    }
    return mod;
  }

  async start({ maxSteps, job, suitcase, recovery, missionId = crypto.randomUUID(), agentId, capabilityState, agentPackage } = {}) {
    this.assertNotDeparted();
    if (typeof missionId !== 'string' || !UUID_RE.test(missionId)) throw new StationError('IDENTITY', 'invalid mission identifier');
    const settled = this.settlement();
    const recovered = this.visit()?.recovered;
    if ((!settled && !recovered && (this.has('arrival.json') || this.has('offer.json'))) ||
        (this.has('standby.json') && !recovered)) {
      throw new StationError('VISA', 'this Station is reserved for a visiting mission');
    }
    const hadPassport = Boolean(settled || recovered) || this.has('passport.json');
    const passport = hadPassport ? this.loadPassport() : null;
    if (!jobPolicy(job) || (passport && job !== undefined && passport.job !== job)) {
      throw new StationError('CONFIG', 'choose a supported job matching the existing passport');
    }
    if (passport && suitcase !== undefined && suitcase !== passport.suitcase?.id) {
      throw new StationError('SUITCASE', 'the existing Passport binds a different suitcase');
    }
    if (passport && recovery !== undefined && canonical(recovery) !== canonical(passport.recovery)) {
      throw new StationError('RECOVERY', 'the existing Passport binds a different recovery policy');
    }
    if (passport && agentPackage !== undefined && canonical(agentPackage) !== canonical(passport.agentPackage)) {
      throw new StationError('IDENTITY', 'The existing Passport binds a different portable package.');
    }
    if (passport) this.assertModel(passport);
    let existing = hadPassport ? this.readCheckpoint() : undefined;
    let managed = existing && passport.recovery ? await connectRecovery(this, passport, existing) : undefined;
    if (managed) existing = managed.checkpoint;
    if (existing) {
      if (existing.agentId !== passport.agentId || existing.controllerDigest !== passport.controllerDigest) {
        throw new StationError('IDENTITY', 'identity verification failed: checkpoint does not match passport');
      }
      if (!existing.complete) return this.summary(existing, 'exists');
    } else if (!hadPassport && this.has('checkpoint.json')) {
      throw new StationError('IDENTITY', 'identity verification failed: checkpoint without passport');
    }

    const folderReal = this.folderReal();
    const identity = passport ?? this.createPassport(job, { suitcase, recovery, agentId, agentPackage });
    const policy = jobPolicy(identity.job);
    this.ensureGrant('residence-grant.json', 'residence', identity, 'RESIDENCE', {});
    this.ensureGrant('governor-grant.json', 'governor', identity, 'GOVERNOR', {
      folder: folderReal,
      ops: policy.ops,
      ...(identity.suitcase ? { suitcase: identity.suitcase } : {}),
    });

    const controller = await this.loadController(identity);
    const gate = new Gate({ station: this, passport: identity, folderReal, missionId, preparing: !existing });
    const createMission = () => {
      const notes = policy.target ? [policy.target.path]
        : identity.job === 'librarian' ? ['lookup.txt']
        : identity.job === 'server-setup' ? ['setup.txt']
        : identity.job === 'log-guard' ? ['security.jsonl.txt']
        : policy.backup ? ['backup-mission.txt']
        : policy.capability ? ['capability-mission.txt']
        : policy.program ? ['program.txt']
        : gate.run({ op: 'list', path: '.' }).data.filter((n) => n.endsWith('.txt'));
      if (notes.length < 1 || notes.length > MAX_NOTES) {
        throw new StationError('VALIDATION', `fixture folder must hold 1 to ${MAX_NOTES} .txt notes`);
      }
      return {
        version: 1,
        agentId: identity.agentId,
        controllerDigest: identity.controllerDigest,
        missionId,
        ...(identity.job === undefined ? {} : { job: identity.job }),
        notes,
        nextStep: 0,
        complete: false,
        steps: [],
        ...(existing?.workPlan ? { workPlan: existing.workPlan } : {}),
        ...(existing?.workResult ? { workResult: existing.workResult } : {}),
        ...(policy.capability && capabilityState ? { capability: capabilityState } : {}),
        ...(existing ? { history: [
          ...(existing.history ?? []),
          { missionId: existing.missionId, notes: existing.notes, steps: existing.steps },
        ] } : {}),
      };
    };
    const cp = managed
      ? await managed.work(existing, 'new-mission', 'compute', createMission)
      : this.writeCheckpoint(createMission());
    if (!managed && identity.recovery) managed = await connectRecovery(this, identity, cp);
    return this.run(cp, { gate, controller, passport: identity, managed }, maxSteps);
  }

  async resume({ maxSteps } = {}) {
    this.assertNotDeparted();
    const passport = this.loadPassport();
    this.executionGrant(passport);
    const cp = this.requireCheckpoint(passport);
    const folderReal = this.folderReal();
    const controller = await this.loadController(passport);
    const gate = new Gate({ station: this, passport, folderReal, missionId: cp.missionId });
    const managed = passport.recovery ? await connectRecovery(this, passport, cp) : undefined;
    return this.run(managed?.checkpoint ?? cp, { gate, controller, passport, managed }, maxSteps);
  }

  // Returns the gated file-operation layer for the current mission.
  openGate() {
    const passport = this.loadPassport();
    const cp = this.requireCheckpoint(passport);
    return new Gate({ station: this, passport, folderReal: this.folderReal(), missionId: cp.missionId });
  }

  async catalogueSession(passport, cp) {
    const gate = new Gate({ station: this, passport, folderReal: this.folderReal(), missionId: cp.missionId });
    const controller = await this.loadController(passport);
    const find = await loadFileFinder(passport.suitcase, passport.job, this.readSuitcase(passport));
    return {
      gate, controller,
      search(query, needsExport = false) {
        const { documents, skipped, partial } = gate.run(controller.catalogueRequest()).data;
        const matches = searchCatalogue(find, query, documents);
        if (needsExport && (partial || !matches.length || matches[0].score === matches[1]?.score)) {
          throw new StationError('CATALOGUE', 'export requires a single best match from a complete search');
        }
        return {
          matches, scannedFiles: documents.length, skippedFiles: skipped, partial,
          ...(needsExport ? { digest: documents.find((document) => document.path === matches[0].path).digest } : {}),
        };
      },
    };
  }

  async readWorkFinding(passport, cp, input) {
    this.executionGrant(passport);
    if (passport.job === 'librarian') {
      const { search } = await this.catalogueSession(passport, cp);
      const { matches, ...stats } = search(input.query);
      return { ...stats, matches: matches.map(({ path }) => path) };
    }
    if (passport.job === 'log-guard') {
      const gate = new Gate({ station: this, passport, folderReal: this.folderReal(), missionId: cp.missionId });
      const controller = await this.loadController(passport);
      const evaluate = await loadLogDetector(passport.suitcase, passport.job, this.readSuitcase(passport));
      const { alerts, invalidLines } = evaluate(gate.run(controller.watchRequest()).data);
      const since = Date.parse(input.since);
      const until = Date.parse(input.until);
      const relevant = alerts.filter(({ eventAt }) => Date.parse(eventAt) >= since && Date.parse(eventAt) < until);
      const incidents = relevant.slice(-20).map(({ rule, severity, eventAt }) => ({
        rule, severity, eventAt: new Date(eventAt).toISOString(),
      }));
      return { incidents, invalidLines, truncated: relevant.length > incidents.length };
    }
    throw new StationError('WORK_ORDER', 'this Passport has no delegated read-only job');
  }

  async findFile({ query, out }) {
    const passport = this.loadPassport();
    this.executionGrant(passport);
    if (passport.job !== 'librarian' || typeof query !== 'string' || !query.trim() || query.length > 512) {
      throw new StationError('CATALOGUE', 'provide a search query of up to 512 characters to a librarian');
    }
    const initial = this.requireCheckpoint(passport);
    const managed = passport.recovery ? await connectRecovery(this, passport, initial) : undefined;
    const cp = managed?.checkpoint ?? initial;
    const { gate, controller, search: searchCatalogue } = await this.catalogueSession(passport, cp);
    const output = out ? realResolve(out) : undefined;
    if (output && isInside(realResolve(this.dir), output)) {
      throw new StationError('CATALOGUE', 'export requires a new file outside Station state');
    }
    const operation = digestFile(Buffer.from(canonical([query, output ?? null])));
    const search = () => searchCatalogue(query, Boolean(output));
    const writeResult = (result) => {
      const bytes = readCatalogueFile(gate.check({ op: 'read', path: result.matches[0].path }));
      if (digestFile(bytes) !== result.digest) {
        throw new StationError('CATALOGUE', 'the matching file changed after the search');
      }
      // An interrupted export can be retried under this exact operation ID.
      if (managed && fs.existsSync(output) && !fs.lstatSync(output).isSymbolicLink() &&
          digestFile(readCatalogueFile(output)) === result.digest) {
        return;
      }
      writeAtomic(output, bytes, 0o644, { exclusive: true });
    };
    const checkpoint = (result) => ({
      ...cp,
      ...(cp.complete ? {
        missionId: crypto.randomUUID(),
        history: [...(cp.history ?? []), { missionId: cp.missionId, notes: cp.notes, steps: cp.steps }],
      } : {}),
      nextStep: 1,
      complete: true,
      steps: [{ index: 0, note: cp.notes[0], section: controller.receipt(result.matches).slice(0, 4096) }],
    });

    let result;
    let saved;
    if (!managed) {
      result = search();
      if (output) writeResult(result);
      saved = this.writeCheckpoint(checkpoint(result));
    } else if (!output) {
      saved = await managed.work(cp, operation, 'compute', () => {
        result = search();
        return checkpoint(result);
      });
    } else {
      const prior = digestFile(Buffer.from(canonical(cp)));
      if (this.has('export-intent.json')) {
        const record = this.readEnvelope('export-intent.json', 'CATALOGUE', 'export intent');
        if (!this.verifies(record)) throw new StationError('CATALOGUE', 'invalid signed export intent');
        if (record.payload.prior === prior && record.payload.operation === operation) result = record.payload.result;
      }
      if (!result) {
        result = await managed.work(cp, operation, 'compute', search, { checkpoint: false });
        writeAtomic(this.file('export-intent.json'), JSON.stringify(this.sign({ prior, operation, result })), 0o600);
      }
      saved = await managed.work(cp, operation, 'effect', () => {
        writeResult(result);
        return checkpoint(result);
      });
    }
    return {
      ...this.summary(saved, 'complete'),
      scannedFiles: result.scannedFiles,
      skippedFiles: result.skippedFiles,
      partial: result.partial,
      matches: result.matches.map((item) => item.path),
      ...(output ? { file: output } : {}),
    };
  }

  async monitorLogs({ seconds = 20, pollMs = 100, notify } = {}) {
    const passport = this.loadPassport();
    this.executionGrant(passport);
    if (passport.job !== 'log-guard') throw new StationError('LOG_WATCH', 'use the approved log guard job');
    const initial = this.requireCheckpoint(passport);
    const managed = passport.recovery ? await connectRecovery(this, passport, initial) : undefined;
    const cp = managed?.checkpoint ?? initial;
    const controller = await this.loadController(passport);
    const gate = new Gate({ station: this, passport, folderReal: this.folderReal(), missionId: cp.missionId });
    const evaluate = await loadLogDetector(passport.suitcase, passport.job, this.readSuitcase(passport));
    const read = () => gate.run(controller.watchRequest()).data;
    const stats = await watchLogs({
      station: this, passport, evaluate, seconds, pollMs, notify,
      read: managed ? () => managed.work(cp, 'read-logs', 'compute', read, { checkpoint: false }) : read,
    });
    const alerts = readAlertLedger(this, passport);
    if (cp.complete && alerts.length === (cp.alerts?.length ?? 0)) {
      return { ...this.summary(cp, 'complete'), ...stats };
    }
    const change = () => ({
      ...cp,
      ...(cp.complete ? {
        missionId: crypto.randomUUID(),
        history: [...(cp.history ?? []), { missionId: cp.missionId, notes: cp.notes, steps: cp.steps }],
      } : {}),
      nextStep: 1,
      complete: true,
      steps: [{ index: 0, note: cp.notes[0], section: controller.receipt(stats.totalAlerts) }],
      alerts,
    });
    const saved = managed
      ? await managed.work(cp, 'save-alerts', 'compute', change)
      : this.writeCheckpoint(change());
    return { ...this.summary(saved, 'complete'), ...stats };
  }

  inspect() {
    const passport = this.loadPassport();
    const cp = this.requireCheckpoint(passport);
    const visit = this.visit();
    const admission = this.admissionStatus();
    const settled = this.settlement();
    const status = this.has('retired.json') ? 'retired' : this.departure() ? 'departed'
      : visit && !visit.recovered && !settled && Date.parse(visit.expiresAt) <= Date.now() ? 'expired'
      : admission === 'unsafe' || (visit && !visit.recovered && !settled &&
          (admission === 'occupied' || visit.programUnavailable)) ? 'paused'
      : cp.complete ? 'complete' : 'in-progress';
    return {
      ...this.summary(cp, status),
      notes: cp.notes,
      admission,
      ...(cp.workPlan ? { workPlanId: cp.workPlan.id } : {}),
      ...(passport.suitcase ? { suitcase: passport.suitcase.id } : {}),
      ...(passport.recovery ? { lighthouse: passport.recovery.endpoint } : {}),
      ...(visit?.recovered ? { residence: 'standby', recoveryEpoch: visit.epoch } : {}),
      ...(settled ? { residence: 'standing', citizenshipStation: settled.stationId } : {}),
      ...(visit?.shield ? { platform: visit.shield.platform, architecture: visit.shield.architecture } : {}),
      ...(visit?.screening ? { airportScreening: visit.screening.policy } : {}),
      ...(visit?.program ? { program: visit.program.id, programInstance: visit.program.instance } : {}),
    };
  }

  async run(startCp, { gate, controller, passport, managed }, maxSteps) {
    if (jobPolicy(passport.job).capability) return this.summary(startCp, startCp.complete ? 'complete' : 'awaiting-capability');
    if (jobPolicy(passport.job).backup) return this.summary(startCp, startCp.complete ? 'complete' : 'awaiting-backup-route');
    if (jobPolicy(passport.job).program) return this.summary(startCp, startCp.complete ? 'complete' : 'awaiting-program');
    if (startCp.job === 'librarian') {
      return this.summary(startCp, startCp.complete ? 'complete' : 'awaiting-query');
    }
    if (startCp.job === 'log-guard') {
      return this.summary(startCp, startCp.complete ? 'complete' : 'awaiting-monitor');
    }
    const commit = async (cp, name, kind, work) =>
      managed ? managed.work(cp, name, kind, work) : this.writeCheckpoint(await work());
    if (startCp.job === 'server-setup') {
      if (maxSteps === 0 || (startCp.complete && !this.has('service-plan.json'))) {
        return this.summary(startCp, startCp.complete ? 'complete' : 'in-progress');
      }
      const verify = async () => {
        const approved = gate.check(controller.setupRequest());
        if (approved !== gate.folderReal) throw new StationError('OUT_OF_SCOPE', 'installation requires the approved root');
        return setupService(this, passport, approved);
      };
      if (startCp.complete) {
        if (managed) await managed.work(startCp, 'verify-service', 'effect', verify, { checkpoint: false });
        else await verify();
        return this.summary(startCp, 'complete');
      }
      this.executionGrant(passport);
      const cp = await commit(startCp, 'setup-service', 'effect', async () => {
        const result = await verify();
        return {
          ...startCp, nextStep: 1, complete: true,
          steps: [{ index: 0, note: startCp.notes[0], section: controller.receipt(result) }],
        };
      });
      return this.summary(cp, 'complete');
    }
    if (jobPolicy(startCp.job).target) {
      if (startCp.complete || maxSteps === 0) return this.summary(startCp, startCp.complete ? 'complete' : 'in-progress');
      const request = controller.requests(startCp.job, { ...startCp, stationId: this.stationId });
      const tool = passport.suitcase
        ? await loadGuardTool(passport.suitcase, passport.job, this.readSuitcase(passport))
        : undefined;
      const cp = await commit(startCp, 'field-job', request.op === 'read' ? 'compute' : 'effect', () => {
        const result = gate.run(request);
        return {
          ...startCp,
          steps: [{
            index: 0, note: request.path,
            section: tool ? tool(result.data) : controller.receipt(startCp.job, request, result),
          }],
          nextStep: 1,
          complete: true,
        };
      });
      return this.summary(cp, 'complete');
    }
    let cp = startCp;
    const adapter = controller.createAdapter();
    const report = controller.REPORT_FILE;
    const readReport = () => {
      try {
        return gate.run({ op: 'read', path: report }).data;
      } catch (e) {
        if (e.code === 'NOT_FOUND') return '';
        throw e;
      }
    };

    // The report is an idempotent projection of the committed history.
    const project = async () => {
      if (!cp.steps.length) return;
      const materialize = () => {
        const seen = new Set(readReport().split(/\r?\n/));
        for (const step of cp.steps) {
          const marker = stepMarker(cp.missionId, step.index);
          if (!seen.has(marker)) gate.run({ op: 'append', path: report, data: `${marker}\n${step.section}\n` });
        }
      };
      if (managed) await managed.work(cp, 'project-report', 'effect', materialize, { checkpoint: false });
      else materialize();
    };
    await project();

    let done = 0;
    while (cp.nextStep < cp.notes.length) {
      if (maxSteps !== undefined && done >= maxSteps) break;
      const index = cp.nextStep;
      const note = cp.notes[index];
      cp = await commit(cp, 'summarize', 'compute', async () => {
        const content = gate.run(adapter.next({ phase: 'read', index, note })).data;
        let section = controller.buildSection({ index, note, content });
        if (this.model.summarize) {
          const summary = await summarizeWithRuntime(this, passport, content);
          section += '\n- Model summary: ' + JSON.stringify(summary);
        }
        const appendReq = adapter.next({ phase: 'append', index, section });
        const marker = stepMarker(cp.missionId, index);
        gate.check({ ...appendReq, data: `${marker}\n${appendReq.data}\n` });
        return {
          ...cp,
          steps: [...cp.steps, { index, note, section: appendReq.data }],
          nextStep: index + 1,
          complete: index + 1 === cp.notes.length,
        };
      });
      await project();
      done += 1;
    }
    return this.summary(cp, cp.complete ? 'complete' : 'in-progress');
  }
}
