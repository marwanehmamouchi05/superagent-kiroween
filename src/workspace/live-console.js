import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { recordDigest } from '../custody.js';
import { keysAre } from '../backup-records.js';
import { readOperatorRunRecord } from '../operator-run.js';
import { editOperator, queueRun } from '../operator-store.js';
import { verifyMissionRecord } from '../run-record.js';
import { isDigest, isId, same } from '../platform/contracts.js';
import { createDurableApplicationHost } from '../platform/durable-application-host.js';
import { signAgentPackage } from '../platform/packages.js';
import { configurePlatform } from '../platform/store.js';
import { StationError, writeAtomic } from '../station.js';
import { withStationLock } from '../station-lock.js';

const app = { id: 'superagent-live-console', version: '1.0.0' };
const project = 'workspace-live-console';
const text = (maxLength) => ({ type: 'string', maxLength });
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const input = object({ job: text(36) });
const output = object({ revision: text(64), files: { type: 'integer', min: 1, max: 4 },
  checks: { type: 'array', maxItems: 4, items: text(96) } });
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fail = (message) => { throw new StationError('WORKSPACE_RELEASE', message); };
const skip = new Set(['about', 'change', 'could', 'make', 'please', 'station', 'superagent', 'that', 'this', 'update', 'want', 'with', 'workstation', 'workspace']);
const words = (value) => [...new Set((value.toLowerCase().match(/[a-z][a-z0-9-]{2,}/g) ?? []).filter((word) => !skip.has(word)))];
const components = [
  [/\b(?:empty (?:chat|conversation)|welcome|headline)\b/i, 'conversation-welcome'],
  [/\b(?:composer|text bar|message box)\b/i, 'composer'],
  [/\b(?:sidebar|navigation)\b/i, 'navigation'],
  [/\b(?:inspector|right panel)\b/i, 'inspector'],
];

function editor(op) {
  return signAgentPackage({ privateKey: op.identity.privateKey, manifest: {
    id: 'workspace-maintainer', version: '1.0.0', title: 'Workspace Maintainer', role: 'agent', runtime: 'quickjs-v1', checkpoint: 1,
    operations: { develop: { input, output } }, state: object({ staged: { type: 'boolean' } }),
    hosts: { app, data: [], cpu: 1, memoryMiB: 32, gpu: false, model: null },
    commands: { stage: { mode: 'write', input, output } }, delegates: {}, limits: { turns: 3, scriptMs: 120 },
  }, source: `function main({input,state,last}) {
    if (state.staged) return {type:"finish",state,output:last.output};
    return {type:"command",name:"stage",input,state:{staged:true}};
  }` });
}

function check(file, source, names) {
  if (file.endsWith('.js')) {
    if (spawnSync(process.execPath, ['--check', '--input-type=module'], { input: source, env: {}, timeout: 5000,
      windowsHide: true }).status !== 0) fail('The proposed JavaScript contains a syntax error in ' + file + '.');
    for (const match of source.matchAll(/(?:\bfrom\s+|\bimport\s*)['"](\.\/[^'"]+)['"]/g)) {
      if (!names.has(match[1].slice(2))) fail('A module is missing from the workspace update: ' + match[1]);
    }
    return file + ' · syntax and local module references';
  }
  if (file === 'index.html') {
    for (const id of ['workbench', 'conversation-composer', 'transcript', 'notice', 'inspector']) {
      if (!source.includes('id="' + id + '"')) fail('The proposed workspace is missing its ' + id + ' control.');
    }
    for (const script of ['/console.js', '/console.css']) {
      if (!(source.includes('"' + script + '"'))) fail('The workspace must load ' + script + '.');
    }
    return file + ' · required controls and entry assets';
  }
  return file + ' · approved fragment and revision';
}

export function createLiveConsole(root, op, assets) {
  const base = new Map([...assets.values()].map(([file]) => [file, fs.readFileSync(new URL('../../operator-console/' + file, import.meta.url))]));
  const baseId = recordDigest([...base].map(([file, bytes]) => [file, digest(bytes)]));
  const dir = path.join(op.storage, 'live-console');
  const pointerPath = path.join(dir, 'current.json');
  const draftPath = (id) => path.join(dir, 'drafts', id + '.json');
  const revisionPath = (id) => path.join(dir, 'revisions', id + '.json');
  const read = (file) => {
    const signed = op.identity.readEnvelope(path.relative(op.identity.dir, file), 'WORKSPACE_RELEASE', 'Workspace release record');
    if (!op.identity.verifies(signed)) fail('The workspace release signature did not verify.');
    return signed.payload;
  };
  const save = (file, payload, exclusive = false) => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeAtomic(file, JSON.stringify(op.identity.sign(payload)), 0o600, { exclusive });
  };
  const current = () => {
    if (fs.existsSync(pointerPath)) {
      const pointer = read(pointerPath);
      if (pointer.type === 'live-console-pointer' && pointer.base === baseId) return pointer;
    }
    return { type: 'live-console-pointer', base: baseId, active: 'base', previous: null };
  };
  function revision(id) {
    if (!isDigest(id)) fail('Choose a verified workspace revision.');
    const saved = read(revisionPath(id));
    if (saved.type !== 'live-console-revision' || saved.base !== baseId || saved.id !== id ||
        recordDigest([saved.base, saved.parent, saved.mission, saved.files]) !== id) fail('The workspace revision does not match this build.');
    return saved;
  }
  function fileVersion(file, id) {
    if (!base.has(file)) return null;
    if (id === 'base') return base.get(file);
    const saved = revision(id);
    return Object.hasOwn(saved.files, file) ? Buffer.from(saved.files[file], 'utf8') : base.get(file);
  }
  function stage(id, actor) {
    if (!isId(id) || actor?.missionId !== id) fail('Use the approved workspace maintenance mission.');
    const plan = read(draftPath(id));
    if (plan.type !== 'live-console-draft' || plan.mission !== id || plan.ref !== actor.packageDigest ||
        plan.base !== baseId || current().active !== plan.parent) fail('The live workspace changed. Plan the edit again.');
    const files = plan.parent === 'base' ? {} : { ...revision(plan.parent).files };
    const checks = [];
    for (const { file, before, source } of plan.edits) {
      if (!base.has(file) || digest(fileVersion(file, plan.parent)) !== before) fail('The approved source revision changed.');
      checks.push(check(file, source, base));
      files[file] = source;
    }
    const key = recordDigest([baseId, plan.parent, id, files]);
    if (!fs.existsSync(revisionPath(key))) save(revisionPath(key), { type: 'live-console-revision', base: baseId, id: key,
      parent: plan.parent, mission: id, files }, true);
    revision(key);
    return { revision: key, files: plan.edits.length, checks };
  }
  const host = createDurableApplicationHost({ ...app, stateDir: path.join(dir, 'host'), dataSchema: object({ revision: text(64) }),
    projects: { [project]: { revision: '' } }, commands: { stage: { mode: 'write', input, output, apply({ input, actor }) {
      const result = stage(input.job, actor);
      return { data: { revision: result.revision }, output: result, event: 'Staged a checked workspace update' };
    } } } });

  return { host, status: current,
    inspect(goal) {
      const { active } = current();
      const terms = words(goal);
      const component = components.find(([pattern]) => pattern.test(goal))?.[1];
      const quoted = [...goal.matchAll(/["“]([^"”\n]{5,120})["”]/g)].map((match) => match[1].toLowerCase());
      const visual = /\b(?:accent|border|button|charcoal|colou?r|dark|font|palette|size|spacing|theme)\b/i.test(goal);
      const wording = /\b(?:caption|heading|headline|label|placeholder|rename|title|wording)\b/i.test(goal);
      const ranked = [];
      for (const file of base.keys()) {
        const source = fileVersion(file, active).toString('utf8');
        const lines = source.split(/\r?\n/);
        let closest = 0;
        let found = 0;
        for (let i = 0; i < lines.length; i++) {
          const lower = lines[i].toLowerCase();
          const score = terms.reduce((sum, term) => sum + Number(lower.includes(term)), 0) +
            (component && lower.includes(component) ? 5 : 0) + (quoted.some((s) => lower.includes(s)) ? 12 : 0);
          if (score > found) { closest = i; found = score; }
        }
        const score = found * 2 + terms.reduce((sum, term) => sum + (file.includes(term) ? 3 : 0), 0) +
          (visual && file === 'workspace-theme.css' ? 12 : 0) + (wording && file === 'index.html' ? 18 : 0);
        if (score === 0) continue;
        const excerpt = lines.slice(Math.max(0, closest - 7), closest + 23).join('\n').slice(0, 2200);
        ranked.push({ file, score, excerpt });
      }
      const choices = ranked.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file)).slice(0, 3);
      if (!choices.length && base.has('index.html')) choices.push({ file: 'index.html', excerpt: fileVersion('index.html', active).toString('utf8').slice(0, 2000) });
      return { active, sources: choices.map(({ file, excerpt }) => ({ file, excerpt })) };
    },
    preview(inspection, edits) {
      if (!inspection || inspection.active !== current().active) fail('Read the current workspace source before editing.');
      if (!Array.isArray(edits) || !edits.length || edits.length > 4 ||
          edits.some((edit) => !keysAre(edit, ['file', 'find', 'replace'])) ||
          new Set(edits.map(({ file }) => file)).size !== edits.length) {
        fail('Propose one bounded replacement per inspected file.');
      }
      const changes = edits.map(({ file, find, replace }) => {
        const viewed = inspection.sources.find((item) => item.file === file);
        const original = typeof find === 'string' && find.replaceAll('\r\n', '\n');
        if (!viewed || !original || !viewed.excerpt.replaceAll('\r\n', '\n').includes(original) ||
            typeof replace !== 'string' || !replace.isWellFormed() || replace.includes('\u0000') ||
            Buffer.byteLength(original + replace) > 5400) fail('Use an exact source fragment from the inspected file.');
        const bytes = fileVersion(file, inspection.active);
        const source = bytes.toString('utf8').replaceAll('\r\n', '\n');
        const start = source.indexOf(original);
        const next = replace.replaceAll('\r\n', '\n');
        if (start < 0 || source.indexOf(original, start + 1) >= 0 || original === next) {
          fail('Choose one unique source fragment and a different replacement.');
        }
        const changed = source.slice(0, start) + next + source.slice(start + original.length);
        check(file, changed, base);
        return { file, before: digest(bytes), original, replace: next, source: changed };
      });
      return { base: baseId, parent: inspection.active, edits: changes };
    },
    launch(plan, id) {
      if (!isId(id) || plan.base !== baseId) fail('Choose a workspace change from this release.');
      return editOperator(root, (station, config) => {
        const installed = configurePlatform(station, config, 'package-install', { record: editor(station), publisherPin: station.pin });
        const draft = { type: 'live-console-draft', ...plan, mission: id, ref: installed.ref.digest };
        const file = draftPath(id);
        if (fs.existsSync(file)) {
          if (!same(read(file), draft)) fail('The maintenance mission is already bound to another update.');
        } else {
          if (current().active !== plan.parent) fail('The live workspace changed. Plan the edit again.');
          save(file, draft, true);
        }
        configurePlatform(station, config, 'package-approve', { ref: installed.ref, publisherPin: station.pin, project,
          owners: [station.pin], operations: ['develop'], commands: ['stage'], delegates: [], model: null, returns: null,
          snapshots: false, holdAfter: 0 });
        const run = queueRun(station, config, { kind: 'agent', input: { ref: installed.ref, project, operation: 'develop',
          input: { job: id }, initialState: { staged: false }, budget: { turns: 3 } } }, id);
        if (run.input?.input?.job !== id || !same(run.input.ref, installed.ref)) fail('Choose an unused maintenance mission.');
        return run;
      });
    },
    activate(missionId) {
      return withStationLock(pointerPath, () => {
        if (!isId(missionId)) fail('Choose a workspace maintenance mission.');
        const record = readOperatorRunRecord(op, missionId);
        const verified = verifyMissionRecord(record, { stations: [op.pin], lighthouses: [] });
        if (verified.outcome !== 'completed' || verified.missionId !== missionId || verified.package?.id !== 'workspace-maintainer') {
          fail('A completed signed workspace maintenance mission is required.');
        }
        const candidate = revision(record.payload.run.result.output.revision);
        const pointer = current();
        if (candidate.mission !== missionId) fail('The signed build belongs to a different maintenance mission.');
        if (pointer.active === candidate.id) return pointer;
        if (pointer.active !== candidate.parent) fail('The live workspace has a newer version. Plan the change again.');
        const next = { ...pointer, active: candidate.id, previous: pointer.active };
        save(pointerPath, next);
        return next;
      }, { waitMs: 2500 });
    },
    rollback(expected) {
      return withStationLock(pointerPath, () => {
        const pointer = current();
        if (pointer.active !== expected || !pointer.previous) fail('Choose the current workspace version with a rollback.');
        const previous = pointer.previous === 'base' ? null : revision(pointer.previous).parent;
        const next = { ...pointer, active: pointer.previous, previous };
        save(pointerPath, next);
        return next;
      }, { waitMs: 2500 });
    },
    asset(key, version = 'base') {
      const safe = key === '/?safe=1';
      const entry = assets.get(safe ? '/' : key);
      if (!entry) return null;
      const [file, type] = entry;
      const id = key === '/' ? current().active : version;
      const bytes = fileVersion(file, id);
      if (key !== '/' || id === 'base') return { bytes, type };
      const html = bytes.toString('utf8').replace(/\b(href|src)="\/([^"]+)"/g, (match, attr, name) =>
        base.has(name) ? attr + '="/workspace-release/' + id + '/' + name + '"' : match);
      return { bytes: Buffer.from(html), type };
    },
  };
}
