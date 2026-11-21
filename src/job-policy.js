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

const fieldJobs = {
  delivery: Object.freeze({ op: 'create', path: 'First SuperAgent Journey.txt' }),
  guard: Object.freeze({ op: 'read', path: 'approved-config.txt' }),
  appearance: Object.freeze({ op: 'replace', path: 'window-theme.json' }),
  code: Object.freeze({ op: 'replace', path: 'sample.js' }),
};

export function jobPolicy(job) {
  if (job === undefined || job === 'report') return report;
  if (!Object.hasOwn(fieldJobs, job)) return undefined;
  const target = fieldJobs[job];
  return { controller: fieldController, digest: fieldDigest, target, ops: [target.op] };
}
