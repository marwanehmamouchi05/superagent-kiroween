import fs from 'node:fs';
import path from 'node:path';
import { keysAre } from '../backup-records.js';
import { keyFingerprint, verifySignedRecord } from '../bridge-crypto.js';
import { requireApprovedRelease } from '../airport.js';
import { recordDigest, verifyCustody } from '../custody.js';
import { lighthouseRequest } from '../lighthouse-wire.js';
import { requestOperator } from '../operator-peer.js';
import { peerRecord } from '../operator-store.js';
import { verifyRecoveryPlan } from '../recovery-policy.js';
import { publicKeyFromWire, writeAtomic } from '../station.js';
import { withStationLock } from '../station-lock.js';
import { localTravel, readRecord } from '../travel.js';
import { applicationFor, validateAction } from './actions.js';
import { boundedJson, commandId, isDigest, isId, isSlug, platformError, projectOutput, projectedSchema, same } from './contracts.js';
import { isPackageRef, verifyAgentPackage } from './packages.js';
import { evaluateController } from './sandbox.js';
import { validateValue } from './schemas.js';
import { checkPackagePolicy, installPackage, installedPackage, liveResources, ownerPin, requirePolicy, resourceMatch, workerPassport } from './store.js';

const offerSeconds = 30;
const workSeconds = 45;

function validQuery(query) {
  return keysAre(query, ['ref', 'project', 'operation', 'owner', 'role']) && isPackageRef(query.ref) &&
    isSlug(query.project) && isSlug(query.operation) && isDigest(query.owner) && ['agent', 'worker'].includes(query.role);
}

export async function platformOffer(op, cfg, caller, query) {
  if (!validQuery(query)) throw platformError('RESOURCE', 'Request a package operation and project.');
  const policy = requirePolicy(op, cfg, query, query.owner, caller);
  const pkg = installedPackage(op, query.ref, { optional: true });
  const resources = await liveResources(op);
  if (pkg && (pkg.manifest.role !== query.role || !resourceMatch(pkg.manifest.hosts, resources, query.project))) {
    const busy = pkg.manifest.role === query.role && resources.capacity === 0 &&
      resourceMatch(pkg.manifest.hosts, { ...resources, capacity: 1 }, query.project);
    throw platformError(busy ? 'RESOURCE_BUSY' : 'RESOURCE',
      busy ? 'The approved Station has no free execution capacity.' : 'The approved package does not fit the live host.');
  }
  if (pkg) checkPackagePolicy(pkg, policy);
  const worker = query.role === 'worker' ? workerPassport(op, query.ref, query.project) : null;
  if (query.role === 'worker' && (!pkg || !worker)) throw platformError('APPROVAL_REQUIRED', 'Register a worker Residence before delegating.');
  return op.identity.sign({ type: 'platform-offer', version: 1, station: op.identity.publicKeyB64, requester: caller,
    query, cached: Boolean(pkg), resources, worker, expiresAt: new Date(Date.now() + offerSeconds * 1000).toISOString() });
}

export function verifyPlatformOffer(record, key, caller, query) {
  const proof = verifySignedRecord(record, key);
  const { resources } = proof;
  if (proof.type !== 'platform-offer' || proof.version !== 1 || proof.requester !== caller ||
      proof.station !== key.export({ type: 'spki', format: 'der' }).toString('base64') ||
      !same(proof.query, query) || !(Date.parse(proof.expiresAt) > Date.now()) || typeof proof.cached !== 'boolean' ||
      !boundedJson(resources, 8192) || !Array.isArray(resources.apps) || !Array.isArray(resources.data) ||
      !Array.isArray(resources.models) || !Number.isInteger(resources.capacity) || !Number.isInteger(resources.cpu)) {
    throw platformError('RESOURCE', 'The signed Station offer is invalid or has expired.');
  }
  return proof;
}

async function discoverLocal(op, query) {
  if (!op.platform && op.identity.has('operator-bridge.txt')) {
    try {
      return (await requestOperator(op, peerRecord(op), 'platform-discover', query)).offer;
    } catch (error) {
      if (error.code !== 'BRIDGE_OFFLINE') throw error;
    }
  }
  return platformOffer(op, op.config(), op.pin, query);
}

export async function collectPlatformOffers(op, peers, query, { local = false } = {}) {
  const calls = peers.map(async (peer) => {
    try {
      const { key, offer } = await requestOperator(op, peer, 'platform-discover', query);
      return { peer, offer, ...verifyPlatformOffer(offer, key, op.pin, query) };
    } catch (error) {
      return { peer, declined: error.code ?? 'RESOURCE' };
    }
  });
  if (local) calls.push((async () => {
    const peer = { pin: op.pin, label: op.config().name, local: true };
    try {
      const offer = await discoverLocal(op, query);
      return { peer, offer, ...verifyPlatformOffer(offer, op.identity.publicKey, op.pin, query) };
    } catch (error) {
      return { peer, declined: error.code ?? 'RESOURCE' };
    }
  })());
  return Promise.all(calls);
}

export function chooseOffer(candidates, requirements, project) {
  return candidates.filter((item) => !item.declined && resourceMatch(requirements, item.resources, project)).sort((a, b) =>
    Number(Boolean(b.peer.local)) - Number(Boolean(a.peer.local)) || Number(b.cached) - Number(a.cached) ||
    b.resources.capacity - a.resources.capacity || b.resources.cpu - a.resources.cpu || a.peer.pin.localeCompare(b.peer.pin))[0];
}

function activeRequester(travel, caller, expectedRef) {
  const result = verifyCustody(travel?.passport, travel?.hops);
  if (result.holder !== caller || result.passport.job !== 'capability-mission' || !same(result.passport.agentPackage, expectedRef)) {
    throw platformError('TRUST', 'The requester does not hold the portable Passport.');
  }
  requireApprovedRelease(result.passport);
  verifyRecoveryPlan(result.passport);
  return result.passport;
}

export function approveIncomingPackage(op, { body, pin, config }) {
  const { record, travel, operation, project } = body.data;
  const pkg = verifyAgentPackage(record);
  const passport = activeRequester(travel, body.caller, pkg.ref);
  const policy = requirePolicy(op, config, { ref: pkg.ref, operation, project }, ownerPin(passport), pin);
  checkPackagePolicy(pkg, policy);
  return { status: 'cached', ...installPackage(op, record, policy.publisherPin) };
}

export async function platformVisaScope(op, { body, pin, config }, passport) {
  const { input, offer } = body.data;
  const query = { ref: input.ref, project: input.project, operation: input.operation, owner: ownerPin(passport), role: 'agent' };
  const { resources } = verifyPlatformOffer(offer, op.identity.publicKey, pin, query);
  if (!same(passport.agentPackage, input.ref)) throw platformError('VISA', 'The Passport does not bind this package.');
  const policy = requirePolicy(op, config, input, query.owner, pin);
  const pkg = checkPackagePolicy(installedPackage(op, input.ref), policy);
  if (pkg.manifest.role !== 'agent' || !resourceMatch(pkg.manifest.hosts, resources, input.project) ||
      !resourceMatch(pkg.manifest.hosts, await liveResources(op), input.project)) {
    throw platformError('RESOURCE', 'The current host cannot run this package.');
  }
  applicationFor(op, pkg.manifest, input.project, policy);
  return { scope: { ...input, commands: policy.commands, delegates: policy.delegates, model: policy.model,
    snapshots: policy.snapshots, returns: policy.returns }, folder: config.folder };
}

function proofForOrder(attestation, passport, order, record, { historical = false } = {}) {
  if (!passport.recovery) {
    if (attestation !== null) throw platformError('WORK_ORDER', 'An unprotected order has no Lighthouse authority.');
    return;
  }
  const key = publicKeyFromWire(attestation?.payload?.lighthouse, 'ed25519');
  const proof = verifySignedRecord(attestation, key);
  if (keyFingerprint(key) !== passport.recovery.pin || proof.type !== 'lighthouse-platform-order' || proof.version !== 1 ||
      proof.passport !== order.passport || proof.agentId !== order.agentId || proof.holder !== order.sender ||
      proof.order !== recordDigest(record) || !(Date.parse(proof.issuedAt) < Date.parse(proof.expiresAt)) ||
      (!historical && !(Date.parse(proof.expiresAt) > Date.now()))) throw platformError('FENCED', 'This order lacks live, scoped Lighthouse authority.');
}

function verifyOrder(record, sender, passport, worker) {
  const order = verifySignedRecord(record, sender);
  if (!keysAre(order, ['type', 'version', 'id', 'missionId', 'agentId', 'passport', 'sender', 'turn', 'alias', 'worker', 'workerPassport',
    'receiver', 'ref', 'operation', 'project', 'inputDigest', 'expiresAt']) || order.type !== 'platform-work-order' || order.version !== 1 ||
    !isId(order.missionId) || order.agentId !== passport.payload.agentId || order.passport !== recordDigest(passport) ||
    order.sender !== sender.export({ type: 'spki', format: 'der' }).toString('base64') || !Number.isInteger(order.turn) || order.turn < 0 || order.turn > 23 ||
    !isSlug(order.alias) || order.id !== commandId(order.missionId, order.passport, order.turn, 'delegate') ||
    order.worker !== worker.payload.agentId || order.workerPassport !== recordDigest(worker) ||
    order.receiver !== worker.payload.issuerPublicKey || !same(order.ref, worker.payload.agentPackage) ||
    !isSlug(order.operation) || !isSlug(order.project) || !isDigest(order.inputDigest) || !Number.isFinite(Date.parse(order.expiresAt))) {
    throw platformError('WORK_ORDER', 'The signed order links a different mission, worker, package or input.');
  }
  return order;
}

export function verifyPlatformWork(bundle, passport, expected) {
  if (!keysAre(bundle, ['order', 'workerPassport', 'attestation', 'finding'])) throw platformError('WORK_ORDER', 'Provide the complete signed work evidence.');
  const { order: signed, workerPassport: worker, attestation, finding } = bundle;
  const sender = publicKeyFromWire(signed?.payload?.sender, 'ed25519');
  const workerKey = publicKeyFromWire(worker?.payload?.issuerPublicKey, 'ed25519');
  const identity = verifySignedRecord(worker, workerKey);
  if (identity.type !== 'passport' || identity.job !== 'capability-mission' || identity.recovery || !isPackageRef(identity.agentPackage)) {
    throw platformError('WORK_ORDER', 'The worker Residence must bind its portable package.');
  }
  requireApprovedRelease(identity);
  const order = verifyOrder(signed, sender, passport, worker);
  proofForOrder(attestation, passport.payload, order, signed, { historical: true });
  const result = verifySignedRecord(finding, workerKey);
  if (!keysAre(result, ['type', 'version', 'order', 'id', 'missionId', 'agentId', 'worker', 'workerPassport', 'ref', 'operation',
    'output', 'schema', 'usage', 'completedAt']) || result.type !== 'platform-work-finding' || result.version !== 1 ||
    result.order !== recordDigest(signed) || ['id', 'missionId', 'agentId', 'worker', 'workerPassport', 'operation'].some((field) => result[field] !== order[field]) ||
    !same(result.ref, order.ref) || !boundedJson(result.output) || !Number.isFinite(Date.parse(result.completedAt)) ||
    !(Date.parse(result.completedAt) < Date.parse(order.expiresAt)) ||
    (attestation && !(Date.parse(result.completedAt) < Date.parse(attestation.payload.expiresAt))) ||
    !keysAre(result.usage, ['cpuMicros', 'wallMicros']) || Object.values(result.usage).some((n) => !Number.isSafeInteger(n) || n < 0)) {
    throw platformError('WORK_ORDER', 'The signed worker finding does not match its work order.');
  }
  if (expected && (expected.missionId !== order.missionId || expected.sender !== order.sender || expected.alias !== order.alias ||
      expected.turn !== order.turn || !same(expected.ref, order.ref) || expected.operation !== order.operation)) {
    throw platformError('WORK_ORDER', 'The finding belongs to another delegation.');
  }
  validateValue(result.schema, result.output, 'worker-approved output');
  if (expected?.output) validateValue(expected.output, result.output, 'delegated output contract');
  return result;
}

async function runWorker(op, pkg, scope, order, input) {
  const { manifest } = pkg;
  const host = applicationFor(op, manifest, order.project, scope);
  const actor = { agentId: order.worker, missionId: order.missionId, packageDigest: order.ref.digest };
  let state = {};
  let last = null;
  let cpuMicros = 0;
  let wallMicros = 0;
  validateValue(manifest.state, state, 'worker checkpoint schema');
  for (let turn = 0; turn < manifest.limits.turns; turn++) {
    const measured = await evaluateController(pkg.source, { operation: order.operation, input, state, last, turn,
      host: { app: manifest.hosts.app, project: order.project } }, manifest.limits.scriptMs);
    const action = validateAction(measured.action, manifest, order.operation, scope);
    cpuMicros += measured.cpuMicros;
    wallMicros += measured.wallMicros;
    if (action.type === 'finish') return { output: action.output, usage: { cpuMicros, wallMicros } };
    if (action.type !== 'command' || !host || manifest.commands[action.name].mode !== 'read') {
      throw platformError('WORK_ORDER', 'A worker may perform approved reads or return its result.');
    }
    const result = await host.execute({ project: order.project, command: action.name,
      key: recordDigest([order.id, order.workerPassport, turn]), input: action.input, actor });
    validateValue(manifest.commands[action.name].output, result.output, 'worker command output');
    last = { type: 'command', name: action.name, output: result.output };
    state = action.state;
  }
  throw platformError('AGENT_BUDGET', 'The worker exceeded its declared turn budget.');
}

export async function receivePlatformOrder(op, { body, pin, config }) {
  const { travel, attestation, order: signed, input } = body.data;
  const passport = activeRequester(travel, body.caller, travel?.passport?.payload?.agentPackage);
  const proposed = signed?.payload;
  if (!isSlug(proposed?.project) || !isPackageRef(proposed?.ref) || !isSlug(proposed?.operation)) {
    throw platformError('WORK_ORDER', 'Choose an approved worker and operation.');
  }
  const policy = requirePolicy(op, config, proposed, ownerPin(passport), pin);
  const pkg = checkPackagePolicy(installedPackage(op, proposed.ref), policy);
  const worker = workerPassport(op, proposed.ref, proposed.project);
  if (!worker || pkg.manifest.role !== 'worker') throw platformError('WORK_ORDER', 'This Station has no approved worker Residence.');
  const order = verifyOrder(signed, publicKeyFromWire(body.caller, 'ed25519'), travel.passport, worker);
  if (order.receiver !== op.identity.publicKeyB64 || !boundedJson(input) || order.inputDigest !== recordDigest(input)) {
    throw platformError('WORK_ORDER', 'The submitted input is outside the signed work order.');
  }
  const folder = path.join(op.storage, 'platform-work');
  const key = recordDigest([order.id, order.workerPassport]);
  const filename = path.join(folder, key + '.json');
  return withStationLock(filename, async () => {
    const orderDigest = recordDigest(signed);
    if (fs.existsSync(filename)) {
      const record = readRecord(filename);
      if (!op.identity.verifies(record) || record.payload.order !== orderDigest) throw platformError('WORK_ORDER', 'This work ID already binds another order.');
      return { status: 'complete', finding: record };
    }
    proofForOrder(attestation, passport, order, signed);
    if (!(Date.parse(order.expiresAt) > Date.now())) throw platformError('WORK_ORDER', 'The work order expired.');
    if (!(await liveResources(op)).capacity) throw platformError('BUSY', 'The worker is at its approved capacity.');
    validateValue(pkg.manifest.operations[order.operation].input, input, 'worker input');
    op.platform.active++;
    try {
      const { output, usage } = await runWorker(op, pkg, policy, order, input);
      const outputSchema = pkg.manifest.operations[order.operation].output;
      const schema = projectedSchema(outputSchema, policy.returns);
      const scoped = projectOutput(outputSchema, output, policy.returns);
      const finding = op.identity.sign({ type: 'platform-work-finding', version: 1, order: orderDigest, id: order.id,
        missionId: order.missionId, agentId: order.agentId, worker: order.worker, workerPassport: order.workerPassport,
        ref: order.ref, operation: order.operation, output: scoped, schema, usage, completedAt: new Date().toISOString() });
      verifyPlatformWork({ order: signed, workerPassport: worker, attestation, finding }, travel.passport);
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeAtomic(filename, JSON.stringify(finding), 0o600, { exclusive: true });
      return { status: 'complete', finding };
    } finally {
      op.platform.active--;
    }
  });
}

export function receivePlatformOrderStatus(op, { body, pin, config }) {
  const { travel, order: signed, authority } = body.data;
  const passport = activeRequester(travel, body.caller, travel?.passport?.payload?.agentPackage);
  const original = signed?.payload;
  if (!passport.recovery || !isSlug(original?.project) || !isPackageRef(original?.ref) || !isSlug(original?.operation)) {
    throw platformError('WORK_ORDER', 'Use a recovered Passport and the original signed work order.');
  }
  requirePolicy(op, config, original, ownerPin(passport), pin);
  const worker = workerPassport(op, original.ref, original.project);
  if (!worker) throw platformError('WORK_ORDER', 'This worker Residence is unavailable.');
  const order = verifyOrder(signed, publicKeyFromWire(original.sender, 'ed25519'), travel.passport, worker);
  proofForOrder(authority, passport, { ...order, sender: body.caller }, signed);
  const key = recordDigest([order.id, order.workerPassport]);
  const file = path.join(op.storage, 'platform-work', key + '.json');
  if (!fs.existsSync(file)) throw platformError('UNCERTAIN', 'The original worker has not recorded a finding. Reconcile that order before retrying.');
  const finding = readRecord(file);
  if (!op.identity.verifies(finding) || finding.payload.order !== recordDigest(signed)) throw platformError('WORK_ORDER', 'This worker has a different order.');
  return { status: 'complete', finding };
}

export async function prepareDelegation(op, station, context, request, action, contract, pins, { allowMissing = false } = {}) {
  const owner = ownerPin(context.passport);
  const query = { ref: contract.ref, operation: contract.operation, project: request.project, role: 'worker', owner };
  const peers = op.config().peers.filter(({ pin }) => pins.includes(pin));
  const offers = await collectPlatformOffers(op, peers, query);
  const chosen = offers.filter((candidate) => candidate.cached && candidate.worker && candidate.resources.capacity > 0)
    .sort((a, b) => b.resources.capacity - a.resources.capacity || a.peer.pin.localeCompare(b.peer.pin))[0];
  if (!chosen) {
    if (allowMissing) return null;
    throw platformError('APPROVAL_REQUIRED', 'Pair a live worker that approved the package, project and owner.');
  }
  const { checkpoint: cp, passport } = context;
  const travel = localTravel(station);
  const worker = chosen.worker;
  const workerKey = publicKeyFromWire(worker.payload.issuerPublicKey, 'ed25519');
  if (keyFingerprint(workerKey) !== chosen.peer.pin) throw platformError('TRUST', 'The worker identity does not match its offer.');
  verifySignedRecord(worker, workerKey);
  const permit = { agentId: cp.agentId, passport: recordDigest(travel.passport), missionId: cp.missionId };
  const turn = cp.capability.platform.turn;
  const order = station.sign({ type: 'platform-work-order', version: 1, id: commandId(cp.missionId, permit.passport, turn, 'delegate'),
    ...permit, sender: station.publicKeyB64, turn, alias: action.name, worker: worker.payload.agentId, workerPassport: recordDigest(worker),
    receiver: worker.payload.issuerPublicKey, ref: contract.ref, operation: contract.operation, project: request.project,
    inputDigest: recordDigest(action.input), expiresAt: new Date(Date.now() + workSeconds * 1000).toISOString() });
  verifyOrder(order, station.publicKey, travel.passport, worker);
  const attestation = passport.recovery ? await lighthouseRequest(station, passport.recovery, cp.agentId, 'platform-order', { order: recordDigest(order) }) : null;
  return { target: chosen.peer.pin, data: { travel, attestation, order, input: action.input }, workerPassport: worker };
}

export async function dispatchDelegation(op, station, context, prepared) {
  const peer = op.config().peers.find(({ pin }) => pin === prepared.target);
  if (!peer) throw platformError('TRUST', 'Pair the approved worker before retrying this order.');
  const { order, attestation } = prepared.data;
  let finding;
  if (order.payload.sender === station.publicKeyB64) ({ finding } = await requestOperator(op, peer, 'platform-work', prepared.data));
  else {
    const authority = await lighthouseRequest(station, context.passport.recovery, context.checkpoint.agentId, 'platform-order', { order: recordDigest(order) });
    ({ finding } = await requestOperator(op, peer, 'platform-work-status', { travel: localTravel(station), authority, order }));
  }
  return { order, attestation, workerPassport: prepared.workerPassport, finding };
}
