import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { keysAre } from '../backup-records.js';
import { recordDigest } from '../custody.js';
import { openOperator } from '../operator-store.js';
import { isDigest, isSlug } from '../platform/contracts.js';
import { createDurableApplicationHost } from '../platform/durable-application-host.js';
import { signAgentPackage, verifyAgentPackage } from '../platform/packages.js';
import { installPackage } from '../platform/store.js';
import { validateValue } from '../platform/schemas.js';
import { StationError, writeAtomic } from '../station.js';
import { withStationLock } from '../station-lock.js';

const FILE = 'plugin-profiles.json';
const VERSION = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;
const RELATIVE_SOURCE = /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const SOURCE_LIMIT = 64 * 1024;
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const string = (maxLength) => ({ type: 'string', maxLength });
const integer = (max) => ({ type: 'integer', min: 0, max });
const lintInput = object({ file: string(64) });
const lintOutput = object({ file: string(64), sourceDigest: string(64), total: integer(10000),
  diagnostics: { type: 'array', maxItems: 32, items: object({ code: string(16), line: integer(1000000), column: integer(1000000) }) } });
const TOOLS = new Map([
  ['ruff', { source: 'https://github.com/astral-sh/ruff/releases/tag/', binary: /^ruff(?:\.exe)?$/i,
    extensions: /\.py$/, operation: 'lint', title: 'Python review', extras: [],
    args: () => ['check', '--isolated', '--no-cache', '--output-format=json', '--stdin-filename', 'approved.py', '-'],
    finding: ({ code, location }) => ({ code: code ?? 'syntax', line: location.row, column: location.column }) }],
  ['ast-grep', { source: 'https://github.com/ast-grep/ast-grep/releases/tag/', binary: /^(?:ast-grep|sg)(?:\.exe)?$/i,
    extensions: /\.(?:(?:[cm])?js|jsx|(?:[cm])?ts|tsx)$/, operation: 'search', title: 'Structural source review', extras: ['language', 'pattern'],
    args: (profile, config) => ['run', '--stdin', `--config=${config}`, '--custom-languages=ignore',
      `--lang=${profile.language}`, `--pattern=${profile.pattern}`, '--json=compact'],
    finding: ({ range }) => ({ code: 'AST_MATCH', line: range.start.line + 1, column: range.start.column + 1 }) }],
]);

function fail(message, code = 'PLUGIN') { throw new StationError(code, message); }

function read(op) {
  if (!op.identity.has(FILE)) return { format: 1, profiles: {}, active: {} };
  const record = op.identity.readEnvelope(FILE, 'PLUGIN', 'approved plugin profiles');
  if (!op.identity.verifies(record) || record.payload.format !== 1) fail('Restore the signed plugin profiles.');
  return record.payload;
}

function pluginId(value) {
  if (!isSlug(value) || value.length > 40 || value in Object.prototype) fail('Choose a lowercase plugin ID up to 40 characters.');
  return value;
}

function approvedFile(root, relative, tool) {
  if (typeof relative !== 'string' || relative.length > 300 || !RELATIVE_SOURCE.test(relative) || !tool.extensions.test(relative)) {
    fail('Choose an approved relative source file for this plugin.');
  }
  try {
    const resolved = fs.realpathSync(path.join(root, relative));
    const within = path.relative(root, resolved);
    if (!within || within.startsWith('..' + path.sep) || within === '..' || path.isAbsolute(within)) throw Error('scope');
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size > SOURCE_LIMIT) throw Error('size');
    return resolved;
  } catch { fail('The approved source file is missing, too large, or outside the project.', 'PLUGIN_SCOPE'); }
}

async function verifyBinary(profile) {
  const hash = createHash('sha256');
  try {
    const stat = fs.statSync(profile.executable);
    if (!stat.isFile() || stat.size > 100 * 1024 * 1024) throw Error('size');
    for await (const chunk of fs.createReadStream(profile.executable)) hash.update(chunk);
  } catch { fail('Install the pinned plugin binary in its approved location.', 'PLUGIN_BINARY'); }
  if (hash.digest('hex') !== profile.sha256) fail('The plugin binary differs from the approved checksum.', 'PLUGIN_BINARY');
}

function runTool(profile, args, input, allowed = [0]) {
  const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'LANG'].flatMap((key) =>
    process.env[key] ? [[key, process.env[key]]] : []));
  return new Promise((resolve, reject) => {
    const child = execFile(profile.executable, args, { cwd: profile.directory, timeout: 5000, maxBuffer: 256 * 1024,
      env, windowsHide: true, encoding: 'utf8' }, (error, stdout) => {
      if (allowed.includes(error?.code ?? 0)) resolve(stdout);
      else reject(new StationError('PLUGIN_TOOL', 'The plugin did not complete the approved check.'));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function normalize(input) {
  const tool = TOOLS.get(input?.provider);
  if (!tool || !keysAre(input, ['id', 'version', 'provider', 'source', 'license', 'executable', 'sha256', 'directory', 'project', 'files', ...tool.extras]) ||
      typeof input.version !== 'string' || !VERSION.test(input.version) ||
      input.source !== tool.source + input.version || input.license !== 'MIT' || !isDigest(input.sha256) ||
      typeof input.executable !== 'string' || !path.isAbsolute(input.executable) || !tool.binary.test(path.basename(input.executable)) ||
      typeof input.directory !== 'string' || !path.isAbsolute(input.directory) || !isSlug(input.project) ||
      !input.files || Array.isArray(input.files) || typeof input.files !== 'object') {
    fail('Approve an exact supported release, binary checksum, project and named source files.');
  }
  pluginId(input.id);
  if (input.provider === 'ast-grep' && (!['js', 'ts', 'tsx'].includes(input.language) || typeof input.pattern !== 'string' ||
      !input.pattern.trim() || input.pattern.length > 512 || input.pattern.includes('\0'))) fail('Approve a language and exact structural pattern.');
  if (!Object.keys(input.files).length || Object.keys(input.files).length > 64) fail('Approve one to 64 named source files.');
  let directory;
  try { directory = fs.realpathSync(input.directory); } catch { fail('Choose an existing local project directory.'); }
  for (const [id, relative] of Object.entries(input.files)) { pluginId(id); approvedFile(directory, relative, tool); }
  const profile = { ...input, directory };
  await verifyBinary(profile);
  if ((await runTool(profile, ['--version'])).trim().split(/\s+/).slice(0, 2).join(' ') !== profile.provider + ' ' + profile.version) {
    fail('The binary version differs from the approved release.', 'PLUGIN_BINARY');
  }
  return profile;
}

function revision(state, id, version) {
  pluginId(id);
  const value = state.profiles[id]?.find((candidate) => candidate.version === version);
  if (!value) fail('Choose an approved plugin and exact version.');
  return value;
}

function hostId(profile) {
  const digest = recordDigest([profile.provider, profile.version, profile.language ?? null, profile.pattern ?? null]);
  return `${profile.provider}-${profile.id}-${digest.slice(0, 10)}`;
}

function createSpecialist(profile, privateKey) {
  const tool = TOOLS.get(profile.provider);
  const { operation } = tool;
  const manifest = { id: 'review-' + profile.id, version: profile.version, title: tool.title, role: 'agent',
    runtime: 'quickjs-v1', checkpoint: 1, operations: { [operation]: { input: lintInput, output: lintOutput } },
    state: object({ checked: { type: 'boolean' } }), hosts: { app: { id: hostId(profile), version: profile.version },
      data: [], cpu: 1, memoryMiB: 32, gpu: false, model: null },
    commands: { [operation]: { mode: 'read', input: lintInput, output: lintOutput } }, delegates: {}, limits: { turns: 4, scriptMs: 150 } };
  const source = `function main({input, state, last}) {
    if (state.checked) return {type:'finish', output:last.output, state};
    return {type:'command', name:${JSON.stringify(operation)}, input, state:{checked:true}};
  }`;
  return signAgentPackage({ manifest, source, privateKey });
}

export async function pluginAction(root, action, data) {
  const op = openOperator(root);
  if (action === 'plugin-list') {
    const state = read(op);
    return Object.values(state.profiles).flatMap((versions) => versions.map((profile) => ({ id: profile.id, version: profile.version,
      provider: profile.provider, source: profile.source, license: profile.license, project: profile.project, fields: Object.keys(profile.files),
      enabled: state.active[profile.id] === profile.version, digest: recordDigest(profile) })));
  }
  return withStationLock(op.identity.file(FILE), async () => {
    const state = read(op);
    let value;
    if (action === 'plugin-install') {
      const profile = await normalize(data);
      const versions = state.profiles[profile.id] ??= [];
      const prior = versions.find(({ version }) => version === profile.version);
      if (prior && recordDigest(prior) !== recordDigest(profile)) fail('The approved profile version is immutable.');
      if (!prior) versions.push(profile);
      value = { id: profile.id, version: profile.version, digest: recordDigest(profile), enabled: state.active[profile.id] === profile.version };
    } else {
      const profile = revision(state, data.id, data.version);
      if (action === 'plugin-specialist') {
        const record = createSpecialist(profile, op.identity.privateKey);
        const verified = verifyAgentPackage(record, op.pin);
        installPackage(op, record, op.pin);
        return { ref: verified.ref, publisherPin: op.pin, operation: TOOLS.get(profile.provider).operation,
          project: profile.project, initialState: { checked: false } };
      }
      if (action === 'plugin-enable') {
        if (!state.active[profile.id] && Object.keys(state.active).length >= 8) fail('Disable a plugin before enabling another.');
        await verifyBinary(profile);
        state.active[profile.id] = profile.version;
      } else if (action === 'plugin-disable') {
        if (state.active[profile.id] === profile.version) delete state.active[profile.id];
      } else fail('Choose a supported plugin operation.');
      value = { id: profile.id, version: profile.version, enabled: state.active[profile.id] === profile.version };
    }
    const serialized = JSON.stringify(op.identity.sign(state));
    if (Buffer.byteLength(serialized) > 512 * 1024) fail('The approved plugin index reached its storage limit.');
    writeAtomic(op.identity.file(FILE), serialized, 0o600);
    return value;
  }, { waitMs: 2000 });
}

function pluginHost(op, profile) {
  const tool = TOOLS.get(profile.provider);
  const stateDir = path.join(op.storage, 'plugin-hosts', profile.id, profile.version);
  let toolConfig;
  if (profile.provider === 'ast-grep') {
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    toolConfig = path.join(stateDir, 'sgconfig.yml');
    writeAtomic(toolConfig, 'ruleDirs: []\n', 0o600);
  }
  const execution = new AsyncLocalStorage();
  const empty = object({});
  const base = createDurableApplicationHost({ id: hostId(profile), version: profile.version,
    stateDir, dataSchema: empty, projects: { [profile.project]: {} },
    commands: { [tool.operation]: { mode: 'read', input: lintInput, output: lintOutput,
      apply({ data }) { return { data, output: execution.getStore(), event: 'Checked the approved source file' }; } } },
  });
  return { ...base, available: () => read(op).active[profile.id] === profile.version, async execute(request) {
    if (read(op).active[profile.id] !== profile.version) fail('Enable the exact approved plugin.', 'PLUGIN_DISABLED');
    if (request.project !== profile.project || request.command !== tool.operation || !isDigest(request.key)) fail('Choose the approved analysis command.');
    validateValue(lintInput, request.input);
    const { file } = request.input;
    if (!Object.hasOwn(profile.files, file)) fail('Approve this file in the Station’s plugin profile.', 'PLUGIN_SCOPE');
    if (base.receipt(request.project, request.key)) return base.execute(request);
    const input = fs.readFileSync(approvedFile(profile.directory, profile.files[file], tool));
    if (input.length > SOURCE_LIMIT) fail('The approved source exceeds the lint input limit.', 'PLUGIN_SCOPE');
    await verifyBinary(profile);
    const raw = await runTool(profile, tool.args(profile, toolConfig), input, [0, 1]);
    let reports;
    try { reports = JSON.parse(raw || '[]'); } catch { fail('The plugin result could not be read.', 'PLUGIN_TOOL'); }
    if (!Array.isArray(reports)) fail('The plugin result has an invalid structure.', 'PLUGIN_TOOL');
    const result = { file, sourceDigest: createHash('sha256').update(input).digest('hex'), total: reports.length,
      diagnostics: reports.slice(0, 32).map(tool.finding) };
    validateValue(lintOutput, result);
    return execution.run(result, () => base.execute(request));
  } };
}

export function createPluginHosts(op) {
  const state = read(op);
  const hosts = [];
  try {
    for (const [id, version] of Object.entries(state.active)) hosts.push(pluginHost(op, revision(state, id, version)));
    return hosts;
  } catch (error) { for (const host of hosts) host.close(); throw error; }
}
