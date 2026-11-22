import { createHash, randomBytes } from 'node:crypto';
import { keysAre } from './backup-records.js';
import { recordDigest } from './custody.js';
import { isDigest, isSlug, platformError } from './platform/contracts.js';

export function procedure(config, id, revision) {
  const revisions = config.procedures?.[id];
  if (!isSlug(id) || !Object.hasOwn(config.procedures ?? {}, id) || !Array.isArray(revisions)) {
    throw platformError('PROCEDURE', 'choose a saved procedure');
  }
  const entry = revision === undefined ? revisions.at(-1) : revisions.find((item) => item.revision === revision);
  if (!entry) throw platformError('PROCEDURE', 'the approved procedure revision was not found');
  return entry;
}

function eventRule(value) {
  if (value === null || value === undefined) return null;
  if (!keysAre(value, ['app', 'version', 'project', 'name']) || !isSlug(value.app) || !isSlug(value.project) ||
      !isSlug(value.name) || typeof value.version !== 'string' || !/^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(value.version)) {
    throw platformError('PROCEDURE', 'approve the event by exact application, version, project and event name');
  }
  return value;
}

export function saveProcedure(config, { id, title, revision, request, event }) {
  if (!isSlug(id) || Object.hasOwn(Object.prototype, id) || typeof title !== 'string' ||
      !title.trim() || title.length > 80 || /[\p{Cc}]/u.test(title)) {
    throw platformError('PROCEDURE', 'choose a procedure ID and a short title');
  }
  const storage = config.procedures ?? {};
  const revisions = Object.hasOwn(storage, id) ? storage[id] : [];
  if ((revisions.at(-1)?.revision ?? 0) !== (revision ?? 0)) {
    throw platformError('STALE', 'the procedure changed. Inspect the current revision and save again.');
  }
  const next = { id, title: title.trim(), revision: revisions.length + 1, request, event: eventRule(event) };
  const updated = { ...storage, [id]: [...revisions, next] };
  if (Buffer.byteLength(JSON.stringify(updated)) > 512 * 1024) {
    throw platformError('PROCEDURE', 'the procedure history exceeds the Station storage allowance');
  }
  config.procedures = updated;
  return next;
}

export function approvedEvent(config, event) {
  if (!keysAre(event, ['app', 'version', 'project', 'name', 'id']) || !isDigest(event.id)) {
    throw platformError('PROCEDURE', 'use an application event with a durable SHA-256 ID');
  }
  const { id, ...rule } = event;
  eventRule(rule);
  return Object.values(config.procedures ?? {}).flatMap((versions) => {
    const entry = versions.at(-1);
    if (!entry.event || recordDigest(entry.event) !== recordDigest(rule)) return [];
    const hash = recordDigest(['app-event', id, entry.id, rule]);
    const runId = [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-');
    return [{ request: entry.request, runId }];
  });
}

const tokenHash = (value) => createHash('sha256').update(value).digest('hex');

export function grantAssistant(config, { id, procedures }) {
  if (!isSlug(id) || Object.hasOwn(Object.prototype, id) || !Array.isArray(procedures) || !procedures.length ||
      procedures.length > 16 || new Set(procedures.map((entry) => entry?.id)).size !== procedures.length) {
    throw platformError('ASSISTANT', 'choose a profile ID and one to sixteen distinct approved procedures');
  }
  const approved = procedures.map((entry) => {
    if (!keysAre(entry, ['id', 'revision']) || !Number.isInteger(entry.revision)) {
      throw platformError('ASSISTANT', 'pin each approved procedure to a revision');
    }
    const { id: procedureId, revision } = procedure(config, entry.id, entry.revision);
    return { id: procedureId, revision };
  });
  const token = randomBytes(32).toString('hex');
  const fingerprint = tokenHash(token);
  config.assistants = { ...config.assistants, [id]: { id, fingerprint, procedures: approved } };
  return { id, token, procedures: approved };
}

export function findAssistant(config, token) {
  if (!isDigest(token)) return null;
  const hash = tokenHash(token);
  return Object.values(config.assistants ?? {}).find((item) => item.fingerprint === hash) ?? null;
}

export function assistantProcedure(config, assistant, id) {
  const approval = assistant.procedures.find((item) => item.id === id);
  if (!approval) throw platformError('ASSISTANT', 'the owner has not approved that procedure for this profile');
  return procedure(config, approval.id, approval.revision);
}
