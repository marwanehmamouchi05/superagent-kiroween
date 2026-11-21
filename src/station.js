// Local resident Station: key custody, signed passport, residence and Governor
// grants, gated file operations, and durable atomic checkpoints.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURE_MODEL, FIXTURE_PROFILE } from './model.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_FOLDER = path.join(REPO_ROOT, 'fixtures', 'project-notes');
export const DEFAULT_CONTROLLER = path.join(REPO_ROOT, 'controller', 'controller.js');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_NOTES = 20;
const MAX_TEXT = 10000;
const DENIAL_CODES = new Set(['VALIDATION', 'RESIDENCE', 'GOVERNOR', 'OUT_OF_SCOPE', 'VISA', 'DEPARTED']);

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

export function writeAtomic(file, data, mode = 0o644) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx', mode);
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, file);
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
  constructor({ station, passport, folderReal, missionId }) {
    this.station = station;
    this.passport = passport;
    this.folderReal = folderReal;
    this.missionId = missionId;
  }

  run(req) {
    try {
      const real = this.check(req);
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
    if (!['list', 'read', 'append'].includes(req.op)) {
      throw new StationError('VALIDATION', `unknown operation: ${req.op.slice(0, 20)}`);
    }
    if (typeof req.path !== 'string' || req.path === '' || req.path.includes('\0')) {
      throw new StationError('VALIDATION', 'invalid tool request schema: path');
    }
    if (req.op === 'append' && (typeof req.data !== 'string' || req.data.length > MAX_TEXT)) {
      throw new StationError('VALIDATION', 'invalid tool request schema: data');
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
    return real;
  }

  exec(req, real) {
    try {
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
}

// ---------- Station ----------

export function openStation({
  stateDir,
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
    if (this.has('departure.json')) {
      throw new StationError('DEPARTED', 'this Station handed off execution authority');
    }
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

  executionGrant(passport) {
    this.assertNotDeparted();
    this.assertModel(passport);
    const visit = this.visit();
    if (visit) {
      if (visit.passport.payload.agentId !== passport.agentId || Date.parse(visit.expiresAt) <= Date.now()) {
        throw new StationError('VISA', 'visa expired or issued for another agent');
      }
      return visit;
    }
    this.loadGrant('residence-grant.json', 'residence', passport, 'RESIDENCE');
    const governor = this.loadGrant('governor-grant.json', 'governor', passport, 'GOVERNOR');
    if (!Array.isArray(governor.ops)) throw new StationError('GOVERNOR', 'invalid Governor operations');
    return governor;
  }

  controllerFile() {
    return this.has('arrival.json') ? this.file('visiting-controller.mjs') : this.controllerPath;
  }

  assertModel(passport) {
    if ((passport.modelProfile ?? FIXTURE_PROFILE) !== this.model.profile) {
      throw new StationError('MODEL', 'the approved model profile is unavailable at this Station');
    }
  }

  // --- passport ---

  createPassport() {
    const passport = this.sign({
      type: 'passport',
      agentId: crypto.randomUUID(),
      issuerPublicKey: this.publicKeyB64,
      controllerDigest: controllerDigest(this.controllerPath),
      modelProfile: this.model.profile,
      issuedAt: new Date().toISOString(),
    });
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
    if (controllerDigest(this.controllerFile()) !== p.controllerDigest) {
      throw new StationError('IDENTITY', 'identity verification failed: controllerDigest');
    }
    return p;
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

  writeCheckpoint(cp) {
    const { integrity: _ignored, ...body } = cp;
    const signed = { ...body, integrity: this.sign(body).signature };
    writeAtomic(this.file('checkpoint.json'), JSON.stringify(signed, null, 2));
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
      complete: cp.complete,
    };
  }

  // --- commands ---

  async loadController(passport) {
    const bytes = readController(this.controllerFile());
    if (controllerBytesDigest(bytes) !== passport.controllerDigest) {
      throw new StationError('IDENTITY', 'identity verification failed: controllerDigest');
    }
    const mod = await import('data:text/javascript;base64,' + bytes.toString('base64'));
    if (typeof mod.createAdapter !== 'function' || typeof mod.buildSection !== 'function' || typeof mod.REPORT_FILE !== 'string') {
      throw new StationError('IDENTITY', 'controller package is incompatible');
    }
    return mod;
  }

  async start({ maxSteps } = {}) {
    this.assertNotDeparted();
    if (this.has('arrival.json') || this.has('offer.json')) {
      throw new StationError('VISA', 'this Station is reserved for a visiting mission');
    }
    const hadPassport = this.has('passport.json');
    const passport = hadPassport ? this.loadPassport() : null;
    if (passport) this.assertModel(passport);
    const existing = hadPassport ? this.readCheckpoint() : undefined;
    if (existing) {
      if (existing.agentId !== passport.agentId || existing.controllerDigest !== passport.controllerDigest) {
        throw new StationError('IDENTITY', 'identity verification failed: checkpoint does not match passport');
      }
      if (!existing.complete) return this.summary(existing, 'exists');
    } else if (!hadPassport && this.has('checkpoint.json')) {
      throw new StationError('IDENTITY', 'identity verification failed: checkpoint without passport');
    }

    const folderReal = this.folderReal();
    const identity = passport ?? this.createPassport();
    this.ensureGrant('residence-grant.json', 'residence', identity, 'RESIDENCE', {});
    this.ensureGrant('governor-grant.json', 'governor', identity, 'GOVERNOR', {
      folder: folderReal,
      ops: ['list', 'read', 'append'],
    });

    const controller = await this.loadController(identity);
    const missionId = crypto.randomUUID();
    const gate = new Gate({ station: this, passport: identity, folderReal, missionId });
    const notes = gate
      .run({ op: 'list', path: '.' })
      .data.filter((n) => n.endsWith('.txt'));
    if (notes.length < 1 || notes.length > MAX_NOTES) {
      throw new StationError('VALIDATION', `fixture folder must hold 1 to ${MAX_NOTES} .txt notes`);
    }
    const cp = this.writeCheckpoint({
      version: 1,
      agentId: identity.agentId,
      controllerDigest: identity.controllerDigest,
      missionId,
      notes,
      nextStep: 0,
      complete: false,
      steps: [],
    });
    return this.run(cp, { gate, controller }, maxSteps);
  }

  async resume({ maxSteps } = {}) {
    this.assertNotDeparted();
    const passport = this.loadPassport();
    this.executionGrant(passport);
    const cp = this.requireCheckpoint(passport);
    const folderReal = this.folderReal();
    const controller = await this.loadController(passport);
    const gate = new Gate({ station: this, passport, folderReal, missionId: cp.missionId });
    return this.run(cp, { gate, controller }, maxSteps);
  }

  // Returns the gated file-operation layer for the current mission.
  openGate() {
    const passport = this.loadPassport();
    const cp = this.requireCheckpoint(passport);
    return new Gate({ station: this, passport, folderReal: this.folderReal(), missionId: cp.missionId });
  }

  inspect() {
    const passport = this.loadPassport();
    const cp = this.requireCheckpoint(passport);
    const status = this.has('departure.json') ? 'departed' : cp.complete ? 'complete' : 'in-progress';
    return { ...this.summary(cp, status), notes: cp.notes };
  }

  async run(startCp, { gate, controller }, maxSteps) {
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

    // Rebuild any saved section that is missing from the report.
    for (const step of cp.steps) {
      const marker = stepMarker(cp.missionId, step.index);
      if (!readReport().split(/\r?\n/).includes(marker)) {
        gate.run({ op: 'append', path: report, data: `${marker}\n${step.section}\n` });
      }
    }

    let done = 0;
    while (cp.nextStep < cp.notes.length) {
      if (maxSteps !== undefined && done >= maxSteps) break;
      const index = cp.nextStep;
      const note = cp.notes[index];
      const content = gate.run(adapter.next({ phase: 'read', index, note })).data;
      let section = controller.buildSection({ index, note, content });
      if (this.model.summarize) {
        const summary = await this.model.summarize(content);
        section += '\n- Model summary: ' + JSON.stringify(summary);
      }
      const appendReq = adapter.next({ phase: 'append', index, section });
      const marker = stepMarker(cp.missionId, index);
      const markedRequest = { ...appendReq, data: `${marker}\n${appendReq.data}\n` };
      gate.check(markedRequest);
      // Commit results first so report reconstruction never repeats inference.
      cp = this.writeCheckpoint({
        ...cp,
        steps: [...cp.steps, { index, note, section: appendReq.data }],
        nextStep: index + 1,
        complete: index + 1 === cp.notes.length,
      });
      if (!readReport().split(/\r?\n/).includes(marker)) gate.run(markedRequest);
      done += 1;
    }
    return this.summary(cp, cp.complete ? 'complete' : 'in-progress');
  }
}
