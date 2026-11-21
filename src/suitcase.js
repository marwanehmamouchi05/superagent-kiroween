import crypto from 'node:crypto';
import fs from 'node:fs';
import { canonical, StationError } from './station.js';
import { jobPolicy } from './job-policy.js';

const MAX_FILE_BYTES = 32 * 1024;
const releases = new Map([
  ['guard-audit', {
    job: 'guard',
    version: 1,
    files: ['audit.mjs', 'policy.json'],
    digest: 'd52bd84109e660936c9c6252ab68cf2b84bd6ea962574a8708a52d23461c5762',
  }],
  ['file-finder', {
    job: 'librarian',
    version: 1,
    files: ['search.mjs', 'words.json'],
    digest: '6f61f6be0dff08ca2942043e41171527a42465bc58f2d91b0d0b6bfeec236eab',
  }],
  ['service-setup', {
    job: 'server-setup',
    version: 1,
    files: ['service.mjs', 'settings.json'],
    digest: 'afc8198bb3f65a42e4842d840ec31e4c0d9181af38060c992e372e49d23e73ff',
  }],
  ['log-watch', {
    job: 'log-guard',
    version: 1,
    files: ['detect.mjs', 'policy.json'],
    digest: '07691bb490436e9356680c3aba831fa5c99cf4c8afadcf381814d81d85e20cae',
  }],
  ['program-kit', {
    jobs: ['interface-designer', 'game-rival', 'studio-governor'],
    version: 1,
    files: ['plan.mjs', 'policy.json'],
    digest: 'bcd18113f89d1259b29efd9bed22d323fea2ce5f045588bb016a4fc6c0cf4484',
  }],
]);

export function suitcaseDigest(bundle) {
  return crypto.createHash('sha256').update(canonical(bundle)).digest('hex');
}

export function requireApprovedSuitcase(descriptor, job) {
  if (descriptor === undefined && !jobPolicy(job)?.suitcase) return;
  const release = releases.get(descriptor?.id);
  if (!acceptsJob(release, job) || descriptor.version !== release.version ||
      descriptor.digest !== release.digest || Object.keys(descriptor).length !== 3) {
    throw new StationError('SUITCASE', 'the suitcase is outside the approved release or job');
  }
  return release;
}

export function makeSuitcase(id, job) {
  const release = releases.get(id);
  if (!acceptsJob(release, job)) throw new StationError('SUITCASE', 'choose a suitcase approved for the job');
  const entries = release.files.map((name) => {
    const file = new URL('../suitcases/' + id + '/' + name, import.meta.url);
    const content = fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
    return { name, content: Buffer.from(content).toString('base64') };
  });
  const descriptor = { id, version: release.version, digest: release.digest };
  const bundle = { id, version: release.version, entries };
  screenSuitcase(descriptor, job, bundle);
  return { descriptor, bundle };
}

function acceptsJob(release, job) {
  return Boolean(release && (release.jobs ? release.jobs.includes(job) : release.job === job));
}

export function screenSuitcase(descriptor, job, bundle) {
  const release = requireApprovedSuitcase(descriptor, job);
  if (!release) {
    if (bundle !== undefined) throw new StationError('SUITCASE', 'the Passport does not declare a suitcase');
    return;
  }
  if (!bundle || bundle.id !== descriptor.id || bundle.version !== descriptor.version ||
      !Array.isArray(bundle.entries) || bundle.entries.length !== release.files.length) {
    throw new StationError('SUITCASE', 'the suitcase is missing or malformed');
  }
  const files = {};
  for (const [index, name] of release.files.entries()) {
    const entry = bundle.entries[index];
    if (!entry || entry.name !== name || typeof entry.content !== 'string' ||
        entry.content.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) {
      throw new StationError('SUITCASE', 'an unexpected or oversized file is in the suitcase');
    }
    const bytes = Buffer.from(entry.content, 'base64');
    if (bytes.length === 0 || bytes.length > MAX_FILE_BYTES || bytes.toString('base64') !== entry.content) {
      throw new StationError('SUITCASE', 'a suitcase file has invalid encoding');
    }
    files[name] = bytes;
  }
  if (suitcaseDigest(bundle) !== descriptor.digest) {
    throw new StationError('SUITCASE', 'the suitcase does not match the approved release fingerprint');
  }
  return files;
}

async function loadTool(descriptor, job, bundle, entryPoint) {
  const files = screenSuitcase(descriptor, job, bundle);
  const [source, data] = Object.values(files);
  const tool = await import('data:text/javascript;base64,' + source.toString('base64'));
  const policy = JSON.parse(data.toString('utf8'));
  if (typeof tool[entryPoint] !== 'function') {
    throw new StationError('SUITCASE', 'the approved tool has an incompatible entry point');
  }
  return { execute: tool[entryPoint], policy };
}

export async function loadGuardTool(descriptor, job, bundle) {
  const { execute, policy } = await loadTool(descriptor, job, bundle, 'inspectConfiguration');
  return (approvedText) => {
    const result = execute(approvedText, policy);
    if (result.status === 'clear') return 'Suitcase Guard verified the carried policy.';
    const findings = result.findings.join(' ');
    return 'Suitcase Guard alert. ' + (findings.length > 3600 ? findings.slice(0, 3600) + '…' : findings);
  };
}

export async function loadFileFinder(descriptor, job, bundle) {
  const { execute, policy } = await loadTool(descriptor, job, bundle, 'findFiles');
  return (query, documents) => execute(query, documents, policy);
}

export async function loadLogDetector(descriptor, job, bundle) {
  const { execute, policy } = await loadTool(descriptor, job, bundle, 'evaluateLogs');
  return (snapshot) => execute(snapshot, policy);
}

export async function loadProgramPlanner(descriptor, job, bundle) {
  const { execute, policy } = await loadTool(descriptor, job, bundle, 'planProgram');
  return (role, snapshot) => execute(role, snapshot, policy);
}
