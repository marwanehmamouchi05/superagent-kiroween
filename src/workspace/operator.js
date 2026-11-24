import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { verifySignedRecord } from '../bridge-crypto.js';
import { recordDigest } from '../custody.js';
import { readOperatorRunRecord } from '../operator-run.js';
import { configuredMission, editOperator, openOperator, openSlot, queueRun, readSlot } from '../operator-store.js';
import { procedure, saveProcedure } from '../operator-procedures.js';
import { isFieldName, isId, isSlug, same } from '../platform/contracts.js';
import { installedPackage } from '../platform/store.js';
import { verifyMissionRecord } from '../run-record.js';
import { StationError, writeAtomic } from '../station.js';
import { withStationLock } from '../station-lock.js';

const limit = 1024 * 1024;
const projectDirectory = (op) => path.join(op.storage, 'projects');
const fail = (message) => { throw new StationError('WORKSPACE', message); };

function checkedId(id) {
  if (!isSlug(id) || Object.hasOwn(Object.prototype, id)) fail('Use a lowercase project or Dot ID.');
  return id;
}

function projectFile(op, id) {
  return path.join(projectDirectory(op), checkedId(id) + '.json');
}

function readProject(op, id) {
  const file = projectFile(op, id);
  if (!fs.existsSync(file)) fail('Open an existing project first.');
  if (fs.statSync(file).size > limit) fail('The project record exceeds the local storage limit.');
  let record;
  try { record = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { fail('The project record could not be read.'); }
  if (!op.identity.verifies(record) || record.payload.id !== id || record.payload.format !== 1) {
    fail('The project record signature or format is invalid.');
  }
  return record.payload;
}

function persistProject(op, file, project, exclusive = false) {
  const signed = JSON.stringify(op.identity.sign(project));
  if (Buffer.byteLength(signed) > limit) fail('This project exceeds the local context storage limit.');
  fs.mkdirSync(projectDirectory(op), { recursive: true, mode: 0o700 });
  writeAtomic(file, signed, 0o600, { exclusive });
}


export function requireChat(project, chatId) {
  if (typeof chatId !== 'string' || !/^(chat|session)-/.test(chatId) || !isId(chatId.slice(chatId.indexOf('-') + 1)) ||
      !project.entries.some(({ id, kind, scope, source }) =>
        id === chatId && kind === 'task' && scope.kind === 'project' && source.kind === 'owner')) {
    fail('Open an existing chat in this project.');
  }
}

function savedConsultation(index, { id, chatId, question, model }) {
  const asked = index.get('question-' + id);
  const answer = index.get('answer-' + id);
  if (!asked && !answer) return;
  if (asked?.text !== question || asked.source.kind !== 'owner' || answer?.source.kind !== 'tool' ||
      answer.source.ref !== 'model:' + model || answer.links?.[0] !== asked.id ||
      (chatId ? !asked.links?.includes(chatId) : asked.links?.length)) {
    fail('This consultation ID belongs to another question or chat.');
  }
  return answer;
}

export function workspaceChatHistory(project, request) {
  const { chatId } = request;
  requireChat(project, chatId);
  const index = new Map(project.entries.map((entry) => [entry.id, entry]));
  const saved = savedConsultation(index, request);
  if (saved) return { saved: { id: saved.id, revision: project.revision }, output: saved.text };

  const turns = [];
  for (const answer of [...project.entries].reverse()) {
    if (answer.kind !== 'evidence' || !answer.id.startsWith('answer-') || answer.scope.kind !== 'project' ||
        answer.source.kind !== 'tool' || !answer.source.ref.startsWith('model:') || !answer.links?.includes(chatId)) continue;
    const question = index.get(answer.links[0]);
    if (question?.kind !== 'evidence' || question.scope.kind !== 'project' || question.source.kind !== 'owner' ||
        !question.links?.includes(chatId)) continue;
    turns.unshift({ question: question.text.slice(0, 1000), answer: answer.text.slice(0, 1000) });
    if (turns.length === 3) break;
  }
  return { turns };
}

export async function rememberConsultation(op, { projectId, id, chatId, question, model, answer }) {
  const context = await import('./context.js');
  const file = projectFile(op, projectId);
  return withStationLock(file, () => {
    const initial = readProject(op, projectId);
    const questionId = 'question-' + id;
    const answerId = 'answer-' + id;
    if (chatId !== undefined) requireChat(initial, chatId);
    const previous = savedConsultation(new Map(initial.entries.map((entry) => [entry.id, entry])), { id, chatId, question, model });
    if (previous) return { id: answerId, revision: initial.revision };
    const scoped = { scope: { kind: 'project' } };
    const afterQuestion = context.recordProjectEntry(initial, {
      expectedRevision: initial.revision, entry: { ...scoped, id: questionId, kind: 'evidence', text: question,
        source: { kind: 'owner', ref: op.pin }, ...(chatId ? { links: [chatId] } : {}) },
    }).project;
    const text = (typeof answer === 'string' ? answer : JSON.stringify(answer)).slice(0, context.LIMITS.textLength);
    const added = context.recordProjectEntry(afterQuestion, {
      expectedRevision: afterQuestion.revision,
      entry: { ...scoped, id: answerId, kind: 'evidence', text, source: { kind: 'tool', ref: 'model:' + model },
        links: [questionId, ...(chatId ? [chatId] : [])] },
    });
    persistProject(op, file, added.project);
    return { id: answerId, revision: added.project.revision };
  });
}

export function workspaceSummary(op, config = op.config()) {
  const dir = projectDirectory(op);
  const projects = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true })
    .filter((item) => item.isFile() && item.name.endsWith('.json') && isSlug(item.name.slice(0, -5)))
    .map((item) => {
      const { id, title, revision } = readProject(op, item.name.slice(0, -5));
      return { id, title, revision };
    }) : [];
  const dots = Object.keys(config.dots ?? {}).flatMap((id) => {
    const revisions = config.procedures?.[id] ?? [];
    return [...revisions].reverse().map(({ title, revision, request, event }) => ({
      id, title, revision, request, event, dotId: config.dots[id].dotId,
    }));
  });
  const skills = Object.entries(config.skills ?? {}).map(([id, revisions]) => {
    const approved = procedure(config, id);
    return { id, title: approved.title, revision: approved.revision, evidence: revisions[approved.revision] };
  });
  return { projects, dots, skills };
}

function signedPreview(op, kind, data) {
  return op.identity.sign({ format: 1, kind, ...data });
}

// Formats the first 128 bits of a SHA-256 hex digest as an RFC 9562 version 8
// UUID, which keeps derived session IDs in the shape requireChat accepts.
function continuationId(digest) {
  const hex = digest.slice(0, 12) + '8' + digest.slice(13, 16) +
    ((parseInt(digest[16], 16) & 0x3) | 0x8).toString(16) + digest.slice(17, 32);
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-');
}

function approvedPreview(op, kind, record) {
  const value = verifySignedRecord(record, op.identity.publicKey);
  if (value.format !== 1 || value.kind !== kind) fail('Approve the current preview of this operation.');
  return value;
}

async function projectAction(op, action, data, { semanticRanker } = {}) {
  const context = await import('./context.js');
  if (action === 'project-create') {
    const file = projectFile(op, data.id);
    return withStationLock(file, () => {
      if (fs.existsSync(file)) fail('A project already uses that ID.');
      const project = context.createProject({ id: data.id, title: data.title });
      persistProject(op, file, project, true);
      return project;
    });
  }
  if (action === 'intent-approve') {
    const preview = approvedPreview(op, 'workspace-intent', data.preview);
    const file = projectFile(op, preview.projectId);
    return withStationLock(file, () => {
      const project = readProject(op, preview.projectId);
      if (preview.chatId !== undefined) requireChat(project, preview.chatId);
      const update = context.recordProjectEntry(project, {
        expectedRevision: preview.baseRevision,
        entry: {
          id: preview.entryId, kind: 'intent', text: preview.brief.objective.slice(0, context.LIMITS.textLength), brief: preview.brief,
          source: { kind: 'owner', ref: op.pin }, scope: { kind: 'project' },
          ...(preview.supersedes ? { supersedes: preview.supersedes } : {}),
          ...(preview.chatId ? { links: [preview.chatId] } : {}),
        },
      });
      persistProject(op, file, update.project);
      return update.entry;
    });
  }
  const project = readProject(op, data.projectId);
  if (action === 'project-read') return project;
  if (action === 'project-finding-preview') {
    const { sourceRun, fields, scope: kind } = data;
    if (!isId(sourceRun) || !Array.isArray(fields) || !fields.length || fields.length > 32 ||
        new Set(fields).size !== fields.length || !fields.every(isFieldName) || !['project', 'agent', 'mission'].includes(kind)) {
      fail('Choose a completed mission, exact returned fields, and a visibility scope.');
    }
    const slot = openSlot(op, 'runs', sourceRun, op.config().folder);
    const run = readSlot(slot, 'run');
    if (run.kind !== 'agent' || run.input.project !== project.id) fail('Choose a completed agent mission from this project.');
    const receipt = readOperatorRunRecord(op, sourceRun);
    const verified = verifyMissionRecord(receipt, { stations: [...new Set([op.pin, ...run.peers.map(({ pin }) => pin)])],
      lighthouses: run.recovery ? [run.recovery.lighthouse, ...(run.recovery.alternates ?? []).map(({ pin }) => pin)] : [] });
    const sealed = receipt.payload.run;
    const output = sealed.result?.output;
    if (verified.outcome !== 'completed' || verified.missionId !== sourceRun || verified.agentId !== run.agentId || !output ||
        sealed.request?.digest !== recordDigest(run.input) || sealed.passport?.payload?.issuerPublicKey !== op.identity.publicKeyB64 ||
        fields.some((field) => !Object.hasOwn(output, field))) fail('Select only fields from this mission’s verified returned result.');
    const digest = recordDigest(receipt);
    const scope = kind === 'project' ? { kind } : { kind, id: kind === 'agent' ? verified.agentId : verified.missionId };
    const selected = Object.fromEntries([...fields].sort().map((field) => [field, output[field]]));
    const entry = { id: 'finding-' + recordDigest([digest, scope, selected]).slice(0, 56), kind: 'evidence', scope,
      text: JSON.stringify(selected), source: { kind: 'mission', ref: `${sourceRun}/${digest}` } };
    const prior = project.entries.find(({ id }) => id === entry.id);
    if (prior && !same(prior, { ...entry, revision: prior.revision })) fail('This finding conflicts with a saved entry.');
    if (!prior) context.recordProjectEntry(project, { entry, expectedRevision: project.revision });
    return signedPreview(op, 'workspace-finding', { projectId: project.id, revision: project.revision, entry });
  }
  if (action === 'project-finding-approve') {
    const { projectId, revision, entry } = approvedPreview(op, 'workspace-finding', data.preview);
    if (projectId !== project.id) fail('Open the project that owns this verified finding.');
    const file = projectFile(op, project.id);
    return withStationLock(file, () => {
      const current = readProject(op, project.id);
      const prior = current.entries.find(({ id }) => id === entry.id);
      if (prior) {
        if (!same(prior, { ...entry, revision: prior.revision })) fail('This finding conflicts with a saved entry.');
        return prior;
      }
      const update = context.recordProjectEntry(current, { expectedRevision: revision, entry });
      persistProject(op, file, update.project);
      return update.entry;
    }, { waitMs: 1000 });
  }
  if (action === 'project-context') return context.retrieveProjectContext(project, data.selection, { semanticRanker });
  if (action === 'project-handoff') {
    const handoff = await context.prepareProjectHandoff(project, data.selection, { semanticRanker });
    return { ...handoff, record: signedPreview(op, 'workspace-handoff', { handoff }) };
  }
  if (action === 'project-continue') {
    const preview = approvedPreview(op, 'workspace-handoff', data.record);
    const { handoff } = preview;
    if (handoff.projectId !== project.id) fail('Open the project that owns this continuation.');
    // One signed preview denotes one continuation. The session ID comes only from
    // the verified payload digest, so a retry or restart finds the same entry.
    const sessionId = 'session-' + continuationId(recordDigest(preview));
    const entry = { id: sessionId, kind: 'task', text: handoff.task, source: { kind: 'owner', ref: op.pin },
      scope: { kind: 'project' }, links: [handoff.intent.id] };
    const result = { sessionId, intentId: handoff.intent.id, projectId: project.id, fromRevision: handoff.revision, task: handoff.task };
    const file = projectFile(op, project.id);
    return withStationLock(file, () => {
      const current = readProject(op, project.id);
      const saved = current.entries.find(({ id }) => id === sessionId);
      if (saved) {
        if (!same(saved, { ...entry, revision: handoff.revision + 1 })) {
          fail('This continuation ID belongs to another saved entry.');
        }
        return result;
      }
      const update = context.recordProjectEntry(current, { expectedRevision: handoff.revision, entry });
      persistProject(op, file, update.project);
      return result;
    });
  }
  if (action === 'intent-preview') {
    const brief = context.draftIntent(data.intent);
    if (data.chatId !== undefined) requireChat(project, data.chatId);
    if (data.supersedes && !project.entries.some(({ id, kind }) => kind === 'intent' && id === data.supersedes)) {
      fail('Choose an existing approved intent revision to correct.');
    }
    return signedPreview(op, 'workspace-intent', {
      projectId: project.id, baseRevision: project.revision, entryId: 'intent-' + randomUUID(),
      brief, supersedes: data.supersedes ?? null, ...(data.chatId ? { chatId: data.chatId } : {}),
    });
  }
  if (action !== 'project-entry') fail('Choose a workspace project operation.');
  if (data.entry?.kind === 'intent') fail('Review and approve an intent preview before storing it.');
  const file = projectFile(op, project.id);
  return withStationLock(file, () => {
    const update = context.recordProjectEntry(readProject(op, project.id), {
      expectedRevision: data.expectedRevision,
      entry: { ...data.entry, source: { kind: 'owner', ref: op.pin } },
    });
    persistProject(op, file, update.project);
    return update.entry;
  });
}

export async function workspaceAction(root, action, data, options) {
  const op = openOperator(root);
  if (action === 'workspace-list') return workspaceSummary(op);
  if (action.startsWith('project-') || action.startsWith('intent-')) {
    try { return await projectAction(op, action, data, options); }
    catch (error) {
      if (error instanceof StationError) throw error;
      throw new StationError(error.code === 'REVISION_CONFLICT' ? 'STALE' : 'WORKSPACE', error.message);
    }
  }
  if (action === 'dot-preview') {
    const id = checkedId(data.id);
    const config = op.config();
    if (Object.hasOwn(config.procedures ?? {}, id) && !Object.hasOwn(config.dots ?? {}, id)) {
      fail('This ID already belongs to a saved procedure.');
    }
    if (data.request?.kind !== 'agent') fail('Choose an installed agent package for this Dot.');
    const request = configuredMission(op, config, data.request);
    const { manifest } = installedPackage(op, request.input.ref);
    const copy = { ...config };
    const definition = saveProcedure(copy, {
      id, title: data.title, revision: data.revision,
      request: { ...request, protected: data.request.protected === true }, event: data.event,
    });
    const { output } = manifest.operations[request.input.operation];
    return signedPreview(op, 'workspace-dot', { definition, access: {
      host: manifest.hosts, commands: Object.keys(manifest.commands),
      delegates: Object.keys(manifest.delegates), output, budget: request.input.budget,
    } });
  }
  if (action === 'dot-approve') {
    const { definition } = approvedPreview(op, 'workspace-dot', data.preview);
    return editOperator(root, (station, config) => {
      if (Object.hasOwn(config.procedures ?? {}, definition.id) && !Object.hasOwn(config.dots ?? {}, definition.id)) {
        fail('This ID already belongs to a saved procedure.');
      }
      configuredMission(station, config, definition.request);
      const approved = saveProcedure(config, { ...definition, revision: definition.revision - 1 });
      const dotId = config.dots?.[approved.id]?.dotId ?? randomUUID();
      config.dots = { ...config.dots, [approved.id]: { dotId } };
      return { ...approved, dotId };
    });
  }
  if (action === 'dot-launch') {
    return editOperator(root, (station, config) => {
      if (!Object.hasOwn(config.dots ?? {}, data.id)) fail('Approve this Dot before launching it.');
      if (!Number.isSafeInteger(data.revision)) fail('Choose an approved Dot revision.');
      const approved = procedure(config, data.id, data.revision);
      let intent;
      if (data.intentId) {
        const project = readProject(station, approved.request.input.project);
        intent = project.entries.find(({ id, kind }) => kind === 'intent' && id === data.intentId);
        if (!intent || intent.brief.mode !== 'build') fail('Approve a build intent before linking this product run.');
      }
      const run = queueRun(station, config, approved.request, options?.missionId, undefined, {
        dotId: config.dots[data.id].dotId, dot: data.id, revision: approved.revision, ...(intent ? { intent } : {}),
      });
      if (options?.missionId && (run.workspace?.dotId !== config.dots[data.id].dotId || run.workspace.revision !== approved.revision)) {
        fail('Choose an unused mission ID for this Dot.');
      }
      return run;
    });
  }
  if (action === 'skill-preview') {
    const id = checkedId(data.id);
    const config = op.config();
    if (Object.hasOwn(config.procedures ?? {}, id) && !Object.hasOwn(config.skills ?? {}, id)) {
      fail('This ID already belongs to an approved Dot or procedure.');
    }
    const station = openSlot(op, 'runs', data.sourceRun, config.folder);
    const run = readSlot(station, 'run');
    if (run.kind !== 'agent' || !station.has('status.json') || readSlot(station, 'status').state !== 'completed') {
      fail('Select a completed agent run with signed model-free work.');
    }
    const { verifySkillEvidence } = await import('./skill-evidence.js');
    const record = readOperatorRunRecord(op, data.sourceRun);
    const evidence = verifySkillEvidence({ record, ownerPin: op.pin, request: run.input,
      trust: { stations: [...new Set([op.pin, ...run.peers.map(({ pin }) => pin)])],
        lighthouses: run.recovery ? [run.recovery.lighthouse] : [] } });
    const request = configuredMission(op, config, { kind: 'agent', input: run.input, protected: run.protected });
    const definition = saveProcedure({ ...config }, { id, title: data.title, revision: data.revision,
      request: { ...request, protected: run.protected } });
    return signedPreview(op, 'workspace-skill', { definition, evidence });
  }
  if (action === 'skill-approve') {
    const { definition, evidence } = approvedPreview(op, 'workspace-skill', data.preview);
    return editOperator(root, (station, config) => {
      if (Object.hasOwn(config.procedures ?? {}, definition.id) && !Object.hasOwn(config.skills ?? {}, definition.id)) {
        fail('This ID already belongs to an approved Dot or procedure.');
      }
      configuredMission(station, config, definition.request);
      const approved = saveProcedure(config, { ...definition, revision: definition.revision - 1 });
      config.skills = { ...config.skills, [approved.id]: { ...config.skills?.[approved.id], [approved.revision]: evidence } };
      return { ...approved, evidence };
    });
  }
  if (action === 'skill-launch') {
    return editOperator(root, (station, config) => {
      if (!Object.hasOwn(config.skills ?? {}, data.id)) fail('Approve this verified skill before launching it.');
      if (!Number.isSafeInteger(data.revision)) fail('Choose an approved skill revision.');
      const approved = procedure(config, data.id, data.revision);
      const evidence = config.skills[data.id][approved.revision];
      if (!evidence) fail('Choose a skill revision with verified completion evidence.');
      const request = data.input === undefined ? approved.request : {
        ...approved.request, input: { ...approved.request.input, input: data.input },
      };
      return queueRun(station, config, request, undefined, undefined, {
        skill: approved.id, revision: approved.revision, origin: evidence,
      });
    });
  }
  fail('Choose a supported workspace action.');
}
