import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keysAre } from '../backup-records.js';
import { keyFingerprint } from '../bridge-crypto.js';
import { recordDigest } from '../custody.js';
import { openStation, publicKeyFromWire, writeAtomic } from '../station.js';
import { readRecord } from '../travel.js';
import { defaultBudget, isDigest, isFieldName, isSlug, listOf, platformError, projectedSchema, same, validateAgentRequest } from './contracts.js';
import { isPackageRef, PLANNER_RUNTIME, verifyAgentPackage } from './packages.js';
import { validateValue } from './schemas.js';

const empty = Object.freeze({ policies: [], data: [], capacity: 4 });
export const platformConfig = (cfg) => cfg.platform ?? empty;
const packagePath = (op, digest) => path.join(op.storage, 'packages', digest + '.json');

export function installedPackage(op, ref, { optional = false } = {}) {
  if (!isPackageRef(ref)) throw platformError('PACKAGE', 'Provide an exact package reference.');
  const file = packagePath(op, ref.digest);
  if (optional && !fs.existsSync(file)) return undefined;
  const record = readRecord(file);
  const verified = verifyAgentPackage(record);
  if (!same(verified.ref, ref)) throw platformError('PACKAGE', 'The installed package does not match its approved digest.');
  return { ...verified, record };
}

export function installPackage(op, record, publisherPin) {
  if (!isDigest(publisherPin)) throw platformError('TRUST', 'Verify the publisher fingerprint and pass it when installing.');
  const result = verifyAgentPackage(record, publisherPin);
  const filename = packagePath(op, result.ref.digest);
  if (fs.existsSync(filename)) {
    installedPackage(op, result.ref);
    return { ref: result.ref, publisherPin: result.publisherPin, cached: true };
  }
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  try {
    writeAtomic(filename, JSON.stringify(record), 0o600, { exclusive: true });
  } catch (error) {
    if (!fs.existsSync(filename)) throw error;
    installedPackage(op, result.ref);
  }
  return { ref: result.ref, publisherPin: result.publisherPin, cached: false };
}

export function packageInventory(op) {
  const root = path.join(op.storage, 'packages');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).filter((name) => /^[a-f0-9]{64}\.json$/.test(name)).map((name) => {
    const { ref, publisherPin, manifest } = verifyAgentPackage(readRecord(path.join(root, name)));
    if (ref.digest + '.json' !== name) throw platformError('PACKAGE', 'The package store contains a mismatched record.');
    return { ref, publisherPin, manifest };
  });
}

function validatePolicy(cfg, policy, self) {
  if (!keysAre(policy, ['ref', 'publisherPin', 'project', 'owners', 'operations', 'commands', 'delegates', 'model', 'returns', 'snapshots', 'holdAfter']) ||
      !isPackageRef(policy.ref) || !isDigest(policy.publisherPin) || !isSlug(policy.project) ||
      !listOf(policy.owners, (pin) => pin === self || cfg.peers.some((peer) => pin === peer.pin), 12) || !policy.owners.length ||
      !listOf(policy.operations, isSlug) || !policy.operations.length || !listOf(policy.commands, isSlug) || !listOf(policy.delegates, isSlug) ||
      !(policy.model === null || isSlug(policy.model)) || !(policy.returns === null || listOf(policy.returns, isFieldName, 32)) ||
      typeof policy.snapshots !== 'boolean' || !Number.isInteger(policy.holdAfter) || policy.holdAfter < 0 || policy.holdAfter > 24) {
    throw platformError('APPROVAL_REQUIRED', 'Approve a verified publisher, package digest, project, paired owners, and exact commands and outputs.');
  }
  return policy;
}

export function requirePolicy(op, cfg, request, owner, caller = owner) {
  const policy = platformConfig(cfg).policies.find((entry) => same(entry.ref, request.ref) && entry.project === request.project &&
    entry.operations.includes(request.operation) && entry.owners.includes(owner) && entry.owners.includes(caller));
  if (!policy) throw platformError('APPROVAL_REQUIRED', 'This Station owner must approve the package, project, operation and current holder.');
  return policy;
}

export function checkPackagePolicy(pkg, policy) {
  const { manifest } = pkg;
  if (!same(pkg.ref, policy.ref) || pkg.publisherPin !== policy.publisherPin ||
      policy.operations.some((op) => !Object.hasOwn(manifest.operations, op)) ||
      policy.commands.some((op) => !Object.hasOwn(manifest.commands, op)) ||
      policy.delegates.some((op) => !Object.hasOwn(manifest.delegates, op)) ||
      policy.model !== manifest.hosts.model || (!manifest.hosts.app && Object.keys(manifest.commands).length > 0) ||
      (manifest.role === 'worker' && (policy.holdAfter || policy.snapshots || policy.model))) {
    throw platformError('APPROVAL_REQUIRED', 'The approved scope does not match the installed package contract.');
  }
  for (const operation of policy.operations) projectedSchema(manifest.operations[operation].output, policy.returns);
  return pkg;
}

function workerSlot(op, ref, project, create = false) {
  const cfg = op.config();
  const name = recordDigest([ref, project]);
  const root = path.join(op.storage, 'workers', name);
  if (!create && !fs.existsSync(root)) return undefined;
  return openStation({ stateDir: root, identityDir: op.identity.dir, folder: cfg.folder, create });
}

export function workerPassport(op, ref, project) {
  const slot = workerSlot(op, ref, project);
  if (!slot?.has('passport.json')) return null;
  const passport = slot.readEnvelope('passport.json', 'IDENTITY', 'worker passport');
  if (!slot.verifies(passport) || !same(passport.payload.agentPackage, ref)) throw platformError('IDENTITY', 'The worker Passport does not match the package.');
  return passport;
}

export function configurePlatform(op, cfg, action, data) {
  if (action === 'package-install') return installPackage(op, data.record, data.publisherPin);
  const settings = cfg.platform ??= { policies: [], data: [], capacity: empty.capacity };
  if (action === 'package-approve') {
    const policy = validatePolicy(cfg, data, op.pin);
    const pkg = installedPackage(op, policy.ref, { optional: true });
    if (pkg) checkPackagePolicy(pkg, policy);
    const sameScope = (entry) => entry.ref.digest === policy.ref.digest && entry.project === policy.project;
    if (settings.policies.length >= 64 && !settings.policies.some(sameScope)) throw platformError('APPROVAL_REQUIRED', 'This Station has reached its 64 package approvals.');
    settings.policies = settings.policies.filter((entry) => !sameScope(entry)).concat(policy);
    return policy;
  }
  if (action === 'package-revoke') {
    if (!isDigest(data.digest) || !isSlug(data.project)) throw platformError('PACKAGE', 'Choose the approved package digest and project.');
    settings.policies = settings.policies.filter((entry) => entry.ref.digest !== data.digest || entry.project !== data.project);
    return { revoked: data.digest, project: data.project };
  }
  if (action === 'resource-policy') {
    if (!keysAre(data, ['data', 'capacity']) || !listOf(data.data, isSlug, 16) ||
        !Number.isInteger(data.capacity) || data.capacity < 1 || data.capacity > 32) throw platformError('RESOURCE', 'Set approved data labels and capacity from 1 to 32.');
    settings.data = data.data;
    settings.capacity = data.capacity;
    return { ...data };
  }
  if (action === 'worker-reside') {
    if (!isSlug(data.project) || !isPackageRef(data.ref)) throw platformError('PACKAGE', 'Choose the exact worker package and local project.');
    const pkg = installedPackage(op, data.ref);
    const policy = settings.policies.find((item) => same(item.ref, data.ref) && item.project === data.project);
    if (!policy || pkg.manifest.role !== 'worker') throw platformError('APPROVAL_REQUIRED', 'Approve the worker package before granting Residence.');
    checkPackagePolicy(pkg, policy);
    const slot = workerSlot(op, data.ref, data.project, true);
    if (!slot.has('passport.json')) slot.createPassport('capability-mission', { agentPackage: data.ref });
    return { passport: workerPassport(op, data.ref, data.project), project: data.project };
  }
  throw platformError('PACKAGE', 'Choose a supported package operation.');
}

export function makeAgentRequest(op, data) {
  const { ref, operation, project, input, initialState } = data.input ?? {};
  const request = validateAgentRequest({ ref, operation, project, input, initialState, budget: { ...defaultBudget, ...data.input?.budget } });
  const { manifest } = installedPackage(op, request.ref);
  const contract = Object.hasOwn(manifest.operations, operation) && manifest.operations[operation];
  if (manifest.role !== 'agent' || !contract) throw platformError('PACKAGE', 'That installed package does not expose this launch operation.');
  validateValue(contract.input, input, 'mission input');
  validateValue(manifest.state, initialState, 'initial checkpoint state');
  if (manifest.runtime === PLANNER_RUNTIME && !same(initialState, {})) {
    throw platformError('PLAN_DEFINITION', 'Start a new planner mission with an empty checkpoint.');
  }
  return request;
}

export function createHostRuntime({ applications = [], models = [] } = {}) {
  if (!Array.isArray(applications) || applications.length > 16 || !Array.isArray(models) || models.length > 8) {
    throw platformError('RESOURCE', 'Register a bounded list of application and model adapters.');
  }
  const hosts = new Map();
  for (const host of applications) {
    const info = host.describe();
    if (host.id !== info.id || host.version !== info.version || typeof host.execute !== 'function' ||
        typeof host.restore !== 'function' || typeof host.snapshot !== 'function') throw platformError('APPLICATION', 'Register an SDK application host.');
    const key = host.id + '@' + host.version;
    if (hosts.has(key)) throw platformError('APPLICATION', 'Register each application version only once.');
    hosts.set(key, host);
  }
  const providers = new Map();
  for (const model of models) {
    if (!isSlug(model.id) || !isDigest(model.digest) || !Number.isSafeInteger(model.bytes) || model.bytes < 0 ||
        typeof model.probe !== 'function' || typeof model.invoke !== 'function' || providers.has(model.id)) {
      throw platformError('RESOURCE', 'Register each approved model with its digest, size, probe, and executor.');
    }
    providers.set(model.id, model);
  }
  return { hosts, models: providers, active: 0 };
}

export async function liveResources(op) {
  const config = platformConfig(op.config());
  const models = [];
  for (const [id, provider] of op.platform?.models ?? []) {
    const evidence = await provider.probe();
    if (evidence?.loaded === true && evidence.digest === provider.digest) {
      models.push({ id, digest: provider.digest, bytes: provider.bytes,
        accelerator: evidence.accelerator === 'remote' ? 'remote' : evidence.accelerator === 'gpu' && evidence.verified === true ? 'gpu' : 'cpu' });
    }
  }
  const apps = [...(op.platform?.hosts.values() ?? [])].filter((host) => typeof host.available !== 'function' || host.available()).map((host) => {
    const { id, version, projects } = host.describe();
    return { id, version, projects };
  });
  return { platform: process.platform, arch: process.arch, cpu: os.availableParallelism(),
    memoryMiB: Math.floor(os.freemem() / 1048576), gpu: models.some(({ accelerator }) => accelerator === 'gpu'),
    apps, data: config.data, models, capacity: Math.max(0, config.capacity - (op.platform?.active ?? 0)) };
}

export function resourceMatch(requirements, resources, project) {
  const { app, data, cpu, memoryMiB, gpu, model } = requirements;
  return resources.capacity > 0 && resources.cpu >= cpu && resources.memoryMiB >= memoryMiB &&
    (!app || resources.apps.some((entry) => entry.id === app.id && entry.version === app.version && entry.projects.includes(project))) &&
    data.every((label) => resources.data.includes(label)) && (!gpu || resources.gpu) &&
    (!model || resources.models.some(({ id, accelerator }) => id === model && (!gpu || accelerator === 'gpu')));
}

export function ownerPin(passport) {
  return keyFingerprint(publicKeyFromWire(passport.issuerPublicKey, 'ed25519'));
}
