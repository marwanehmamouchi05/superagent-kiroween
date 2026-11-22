import fs from 'node:fs';
import { createDurableApplicationHost } from 'superagent-station/sdk';
import { approvedOutput, input as lookupInput, object } from '../reference-library/library.mjs';

const id = { type: 'string', maxLength: 64 };
const title = { type: 'string', maxLength: 160 };
const checklist = { type: 'string', maxLength: 480 };
const start = object({ id, title });
const save = object({ id, backupId: id, checklist });
const result = object({ id, backupId: id, status: id });
const state = object({ phase: { type: 'integer', min: 0, max: 3 } });
const source = fs.readFileSync(new URL('./controller.js', import.meta.url), 'utf8');
const commands = { 'start-note': { mode: 'write', input: start, output: object({ id, status: id }) },
  'save-note': { mode: 'write', input: save, output: result } };

export function notebookDefinition(worker) {
  return { source, manifest: {
    id: 'reference.project-editor', version: '1.0.0', title: 'Project notebook agent', role: 'agent', runtime: 'quickjs-v1', checkpoint: 1,
    operations: { 'prepare-recovery': { input: object({ goal: title, project: id }), output: result } }, state,
    hosts: { app: { id: 'reference.project-notebook', version: '1.0.0' }, data: ['project-notebook'], cpu: 1, memoryMiB: 16, gpu: false, model: null },
    commands, delegates: { backup: { ref: worker, operation: 'find-backup', input: lookupInput, output: approvedOutput } },
    limits: { turns: 8, scriptMs: 140 },
  } };
}

export function nativeAdapter() {
  const note = object({ id, title, backupId: id, checklist, status: id });
  const dataSchema = object({ title, notes: { type: 'array', items: note, maxItems: 16 } });
  return { id: 'reference.project-notebook', version: '1.0.0', dataSchema,
    projects: { apollo: { title: 'Apollo release workspace', notes: [] } },
    commands: {
      'start-note': { ...commands['start-note'], apply({ data, input }) {
        if (!/^[-a-z0-9]+$/.test(input.id) || !input.title.trim()) throw new Error('Choose a valid note ID and title.');
        const draft = { ...input, backupId: '', checklist: '', status: 'draft' };
        const notes = data.notes.some(({ id }) => id === input.id)
          ? data.notes.map((note) => note.id === input.id ? draft : note) : [...data.notes, draft];
        return { data: { ...data, notes },
          output: { id: input.id, status: 'draft' }, event: 'Created a native notebook draft' };
      } },
      'save-note': { ...commands['save-note'], apply({ data, input }) {
        if (!data.notes.some(({ id }) => id === input.id)) throw new Error('Open the matching notebook draft before editing it.');
        const { id, backupId } = input;
        const notes = data.notes.map((note) => note.id === id ? { ...note, ...input, status: 'ready' } : note);
        return { data: { ...data, notes }, output: { id, backupId, status: 'ready' }, event: 'Saved the recovery instructions in the native note' };
      } },
      'rename-note': { ...commands['start-note'], apply({ data, input }) {
        if (!data.notes.some(({ id }) => id === input.id) || !input.title.trim()) throw new Error('Select an existing note and enter a title.');
        return { data: { ...data, notes: data.notes.map((note) => note.id === input.id ? { ...note, title: input.title } : note) },
          output: { id: input.id, status: 'renamed' }, event: 'Renamed a note in the editor' };
      } },
    },
  };
}

export function createNotebook(stateDir) {
  return createDurableApplicationHost({ ...nativeAdapter(), stateDir });
}
