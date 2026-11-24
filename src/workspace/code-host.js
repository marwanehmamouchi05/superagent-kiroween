import { AsyncLocalStorage } from 'node:async_hooks';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { recordDigest } from '../custody.js';
import { editOperator, openOperator, queueRun } from '../operator-store.js';
import { createDurableApplicationHost } from '../platform/durable-application-host.js';
import { isActor } from '../platform/application-host.js';
import { isDigest, isId, same } from '../platform/contracts.js';
import { signAgentPackage } from '../platform/packages.js';
import { configurePlatform } from '../platform/store.js';
import { StationError, writeAtomic } from '../station.js';
import { withStationLock } from '../station-lock.js';

const app = { id: 'superagent-code-workbench', version: '1.0.0' };
const project = 'workspace-development';
const text = (maxLength) => ({ type: 'string', maxLength });
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const input = object({ job: text(36) });
const output = object({ file: text(160), sha256: text(64), check: text(40) });
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fail = (message) => { throw new StationError('WORKSPACE_CODE', message); };
const maxSourceBytes = 6400;

function editorPackage(op) {
  return signAgentPackage({ privateKey: op.identity.privateKey, manifest: {
    id: 'workspace-code-editor', version: '1.0.0', title: 'Workspace Code Editor', role: 'agent',
    runtime: 'quickjs-v1', checkpoint: 1, operations: { edit: { input, output } },
    state: object({ applied: { type: 'boolean' } }),
    hosts: { app, data: [], cpu: 1, memoryMiB: 32, gpu: false, model: null },
    commands: { apply: { mode: 'write', input, output } }, delegates: {}, limits: { turns: 3, scriptMs: 120 },
  }, source: `function main({input,state,last}) {
    if (state.applied) return {type:"finish",state,output:last.output};
    return {type:"command",name:"apply",input,state:{applied:true}};
  }` });
}

function approvedCheckout(profile) {
  if (typeof profile.directory !== 'string' || !path.isAbsolute(profile.directory) ||
      typeof profile.title !== 'string' || !profile.title.trim() || profile.title.length > 80 ||
      !Array.isArray(profile.files) || !profile.files.length || profile.files.length > 32 ||
      new Set(profile.files).size !== profile.files.length || profile.files.some((name) => typeof name !== 'string' ||
        name.length > 160 || !/^[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/.test(name))) {
    fail('Configure a named checkout with an absolute directory and approved file paths.');
  }
  const directory = fs.realpathSync(profile.directory);
  if (!fs.statSync(directory).isDirectory()) fail('Open the approved development checkout.');
  return { directory, title: profile.title.trim(), files: [...profile.files] };
}

function readSource(checkout, file) {
  if (!checkout.files.includes(file)) fail('Choose a file approved for this development checkout.');
  const target = path.join(checkout.directory, file);
  let stat;
  try {
    if (fs.realpathSync(checkout.directory) !== checkout.directory ||
        path.relative(checkout.directory, fs.realpathSync(target)) !== file.split('/').join(path.sep)) {
      fail('Use a regular file directly inside the approved checkout.');
    }
    stat = fs.lstatSync(target);
  } catch (error) {
    if (error instanceof StationError) throw error;
    fail('The approved source file is unavailable.');
  }
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxSourceBytes) fail('Choose an approved small, regular source file.');
  const bytes = fs.readFileSync(target);
  let source;
  try { source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { fail('Choose a UTF-8 source file.'); }
  if (source.includes('\u0000') || bytes.length > maxSourceBytes) fail('Choose a bounded text source file.');
  return { file, source, digest: digest(bytes), target, mode: stat.mode & 0o777 };
}

function checkEdit(file, source) {
  const extension = path.extname(file).toLowerCase();
  if (!['.js', '.mjs', '.cjs'].includes(extension)) return 'Exact file read-back';
  const modes = extension === '.js' ? ['module', 'commonjs'] : [extension === '.mjs' ? 'module' : 'commonjs'];
  const valid = modes.some((mode) => spawnSync(process.execPath, ['--check', '--input-type=' + mode],
    { input: source, env: {}, timeout: 5000, windowsHide: true }).status === 0);
  if (!valid) fail('The proposed replacement did not pass the JavaScript syntax check.');
  return 'JavaScript syntax and read-back';
}

export function createWorkspaceCode(root, profile) {
  const op = openOperator(root);
  const checkout = approvedCheckout(profile);
  const checkoutDigest = recordDigest(checkout);
  const stateDir = path.join(op.storage, 'workspace-code');
  const approvedFile = (id) => path.join(stateDir, 'approved', id + '.json');
  const receiptFile = (key) => path.join(stateDir, 'writes', key + '.json');
  const execution = new AsyncLocalStorage();
  const base = createDurableApplicationHost({ ...app, stateDir, dataSchema: object({ sha256: text(64) }),
    projects: { [project]: { sha256: '' } }, commands: { apply: { mode: 'write', input, output, apply() {
      const change = execution.getStore();
      if (!change) fail('Reopen the Station-approved code edit.');
      return { data: { sha256: change.sha256 }, output: change, event: 'Verified the approved source edit' };
    } } } });

  function readSigned(file) {
    const record = op.identity.readEnvelope(path.relative(op.identity.dir, file), 'WORKSPACE_CODE', 'Code edit record');
    if (!op.identity.verifies(record)) fail('Restore the signed code edit record.');
    return record.payload;
  }

  const host = { ...base, async execute(request) {
    const job = request?.input?.job;
    const actor = request?.actor;
    if (request?.project !== project || request.command !== 'apply' || !isId(job) || !isDigest(request.key) ||
        !isActor(actor) || actor.missionId !== job) fail('Use the original approved edit mission.');
    const saved = readSigned(approvedFile(job));
    if (saved.type !== 'workspace-code-approval' || saved.id !== job || saved.ref.digest !== actor.packageDigest ||
        saved.plan.checkout !== checkoutDigest) fail('This change belongs to a different package or checkout.');
    return withStationLock(path.join(checkout.directory, saved.plan.file), () => {
      if (base.receipt(project, request.key)) return base.execute(request);
      const { plan } = saved;
      const binding = recordDigest([actor, request.key, plan]);
      const file = receiptFile(request.key);
      const source = readSource(checkout, plan.file);
      const previous = fs.existsSync(file) ? readSigned(file) : null;
      if (previous && previous.binding !== binding) fail('The write receipt belongs to another edit.');
      if (source.digest !== plan.before && !(previous && source.digest === plan.after)) {
        fail('The source changed since review. Ask for a new edit.');
      }
      if (!previous) {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        writeAtomic(file, JSON.stringify(op.identity.sign({ binding })), 0o600, { exclusive: true });
      }
      if (source.digest === plan.before) writeAtomic(source.target, plan.source, source.mode);
      if (readSource(checkout, plan.file).digest !== plan.after) fail('The edited file did not match the approved result.');
      return execution.run({ file: plan.file, sha256: plan.after, check: plan.check }, () => base.execute(request));
    }, { waitMs: 2500 });
  } };

  return { host, title: checkout.title, files: checkout.files, capture(file) { return readSource(checkout, file); },
    preview(before, { find, replace }) {
      if (typeof find !== 'string' || !find || typeof replace !== 'string' || find.length + replace.length > 9000 ||
          replace.includes('\u0000') || !replace.isWellFormed()) fail('Propose one exact source replacement.');
      const eol = before.source.includes('\r\n') && !before.source.replaceAll('\r\n', '').includes('\n') ? '\r\n' : '\n';
      const original = find.replace(/\r?\n/g, eol);
      const replacement = replace.replace(/\r?\n/g, eol);
      const start = before.source.indexOf(original);
      if (start < 0 || before.source.indexOf(original, start + 1) !== -1 || original === replacement) {
        fail('Select a unique unchanged source fragment and a different replacement.');
      }
      const source = before.source.slice(0, start) + replacement + before.source.slice(start + original.length);
      if (Buffer.byteLength(source) > maxSourceBytes) fail('Keep the result within the approved source file size.');
      return { checkout: checkoutDigest, file: before.file, before: before.digest, after: digest(source), source,
        find: original, replace: replacement, check: checkEdit(before.file, source) };
    },
    launch(plan, id) {
      if (!isId(id) || plan?.checkout !== checkoutDigest || digest(plan.source) !== plan.after) fail('Review the exact code edit.');
      return editOperator(root, (local, config) => {
        const file = approvedFile(id);
        const installed = configurePlatform(local, config, 'package-install', { record: editorPackage(local), publisherPin: local.pin });
        const approval = { type: 'workspace-code-approval', id, ref: installed.ref, plan };
        if (fs.existsSync(file)) {
          if (!same(readSigned(file), approval)) fail('This mission is already bound to another edit.');
        } else {
          if (readSource(checkout, plan.file).digest !== plan.before) fail('The source changed since review. Ask for a new edit.');
          fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
          writeAtomic(file, JSON.stringify(local.identity.sign(approval)), 0o600, { exclusive: true });
        }
        configurePlatform(local, config, 'package-approve', { ref: installed.ref, publisherPin: local.pin, project, owners: [local.pin],
          operations: ['edit'], commands: ['apply'], delegates: [], model: null, returns: null, snapshots: false, holdAfter: 0 });
        const run = queueRun(local, config, { kind: 'agent', input: { ref: installed.ref, project, operation: 'edit',
          input: { job: id }, initialState: { applied: false }, budget: { turns: 3 } } }, id);
        if (run.input?.input?.job !== id || !same(run.input.ref, installed.ref)) fail('Choose an unused edit mission ID.');
        return run;
      });
    } };
}
