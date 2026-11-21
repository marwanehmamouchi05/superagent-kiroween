import { fileURLToPath } from 'node:url';

const fieldController = fileURLToPath(new URL('../controller/field-jobs.js', import.meta.url));
const reportController = fileURLToPath(new URL('../controller/controller.js', import.meta.url));
const reportDigest = 'a363f34880d88d7cb4eb90b048c7ef7666e1fdf634f5d0df8ee7ee75f1eb96a3';
const fieldDigest = 'fcf31c453ed0add069a5271d1de20ae004859d8b2a580f02c322cde9df7882c0';
const report = Object.freeze({
  controller: reportController,
  digest: reportDigest,
  ops: Object.freeze(['list', 'read', 'append']),
});
const librarian = Object.freeze({
  controller: fileURLToPath(new URL('../controller/librarian.js', import.meta.url)),
  digest: 'e5fdfbb416f1e2b0d097563a3a1ba8751f0f26948d8e321ee81d4e194a25c034',
  ops: Object.freeze(['catalogue', 'read']),
  suitcase: 'file-finder',
});
const serverSetup = Object.freeze({
  controller: fileURLToPath(new URL('../controller/server-setup.js', import.meta.url)),
  digest: '2d1b3a689b19e6f834f8f392d35728c7edfdf730d87d5d520ab453dfe420fe3b',
  ops: Object.freeze(['provision']),
  suitcase: 'service-setup',
});
const logGuard = Object.freeze({
  controller: fileURLToPath(new URL('../controller/log-guard.js', import.meta.url)),
  digest: '0e3cd7eba27cbbc501c372708666bde7572b91f6c1edffcc7319856d6a4f1354',
  ops: Object.freeze(['log-snapshot']),
  suitcase: 'log-watch',
});
const programJob = Object.freeze({
  controller: fileURLToPath(new URL('../controller/program.js', import.meta.url)),
  digest: 'f3d13dde261855b347ccf0a575738c68fd799837fee2810fe5d80f9a98f1b675',
  ops: Object.freeze(['program']),
  suitcase: 'program-kit',
  program: true,
});
const programJobs = new Set(['interface-designer', 'game-rival', 'studio-governor']);
const backupFinder = Object.freeze({
  controller: fileURLToPath(new URL('../controller/backup-finder.js', import.meta.url)),
  digest: '4feb1acfe8d863a0a522a261baa178ecb0d9f010dbb7ddddb8bb38f7fd4f8edc',
  ops: Object.freeze(['backup-catalog', 'backup-verify']),
  backup: true,
});
const capabilityMission = Object.freeze({
  controller: fileURLToPath(new URL('../controller/capability-mission.js', import.meta.url)),
  digest: 'f21c1bab2cf338734ff4a85985039b76f6eccf7b18a9c65f8b52d438d478ce80',
  ops: Object.freeze(['backup.catalog.v1', 'backup.restore.sqlite.v1', 'library.search.v1']),
  capability: true,
});

const fieldJobs = {
  delivery: Object.freeze({ op: 'create', path: 'First SuperAgent Journey.txt' }),
  guard: Object.freeze({ op: 'read', path: 'approved-config.txt' }),
  appearance: Object.freeze({ op: 'replace', path: 'window-theme.json' }),
  code: Object.freeze({ op: 'replace', path: 'sample.js' }),
};

export function jobPolicy(job) {
  if (job === undefined || job === 'report') return report;
  if (job === 'librarian') return librarian;
  if (job === 'server-setup') return serverSetup;
  if (job === 'log-guard') return logGuard;
  if (job === 'backup-finder') return backupFinder;
  if (job === 'capability-mission') return capabilityMission;
  if (programJobs.has(job)) return programJob;
  if (!Object.hasOwn(fieldJobs, job)) return undefined;
  const target = fieldJobs[job];
  return { controller: fieldController, digest: fieldDigest, target, ops: [target.op] };
}
