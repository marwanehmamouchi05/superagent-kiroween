import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createApplicationHost } from 'superagent-station/sdk';

const word = { type: 'string', maxLength: 64 };
const line = { type: 'string', maxLength: 480 };
export const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
export const input = object({ project: word });
export const approvedOutput = object({ backupId: word, checklist: line });
const completeOutput = object({ backupId: word, checklist: line, auditTag: word });
const source = fs.readFileSync(new URL('./controller.js', import.meta.url), 'utf8');

export function libraryDefinition() {
  return { source, manifest: {
    id: 'reference.storage-index', version: '1.0.0', title: 'Storage index agent', role: 'worker', runtime: 'quickjs-v1', checkpoint: 1,
    operations: { 'find-backup': { input, output: completeOutput } }, state: object({}),
    hosts: { app: { id: 'reference.storage-library', version: '1.0.0' }, data: ['recovery-library'], cpu: 1, memoryMiB: 16, gpu: false, model: null },
    commands: { 'usable-backup': { mode: 'read', input, output: completeOutput } }, delegates: {}, limits: { turns: 3, scriptMs: 120 },
  } };
}

export function createLibrary(stateDir) {
  const inventory = path.join(stateDir, 'archives');
  fs.mkdirSync(inventory, { recursive: true, mode: 0o700 });
  const oldFile = path.join(inventory, 'apollo-r17.txt');
  const newFile = path.join(inventory, 'apollo-r18.txt');
  const older = 'Apollo release 17\nReviewed configuration snapshot\n';
  const newest = 'Apollo release 18\nReviewed configuration snapshot\n';
  if (!fs.existsSync(oldFile)) fs.writeFileSync(oldFile, older, { mode: 0o600 });
  if (!fs.existsSync(newFile)) fs.writeFileSync(newFile, 'Incomplete snapshot', { mode: 0o600 });
  const digest = (value) => createHash('sha256').update(value).digest('hex');
  const candidates = [{ backupId: 'apollo-r18', file: newFile, digest: digest(newest) }, { backupId: 'apollo-r17', file: oldFile, digest: digest(older) }];
  const dataSchema = object({ project: word, checklist: line });
  return createApplicationHost({ id: 'reference.storage-library', version: '1.0.0', stateDir: path.join(stateDir, 'projects'),
    dataSchema, projects: { apollo: { project: 'apollo', checklist: 'Restore the checked snapshot. Open the project, review the build configuration, and run the smoke checks.' } },
    commands: { 'usable-backup': { mode: 'read', input, output: completeOutput, apply({ data, input: requested }) {
      if (requested.project !== data.project) throw new Error('This library owner approved only the Apollo inventory.');
      const copy = candidates.find((entry) => fs.existsSync(entry.file) && digest(fs.readFileSync(entry.file)) === entry.digest);
      if (!copy) throw new Error('No approved snapshot matched its checksum.');
      return { data, output: { backupId: copy.backupId, checklist: data.checklist, auditTag: 'archive-local-only' }, event: 'Verified the latest usable approved snapshot' };
    } } },
  });
}
