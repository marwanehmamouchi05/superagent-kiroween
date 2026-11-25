import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { adviseAgentBuild, exportRun, openStationProfile, startStation, stationHistory, verifyRun } from '../sdk/index.js';

const goal = 'Calculate total hours from days and hours per day.';
const integer = { type: 'integer', min: 0, max: 1000 };
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const recipe = { kind: 'program', source: 'function compute({days, hours}) { return {total: days * hours}; }',
  input: object({ days: integer, hours: integer }), output: object({ total: integer }) };
const examples = [{ input: { days: 3, hours: 5 }, expected: { total: 15 } }, { input: { days: 0, hours: 5 }, expected: { total: 0 } }];

test('Creator advises different authors from the task and escalates ambiguous goals', () => {
  const search = adviseAgentBuild({ goal: 'Search the approved manuals.', memory: true });
  assert.deepEqual([search.profile, search.alternative, search.memory.profile],
    ['bm25-v1', 'overlap-v1', 'workspace-lexical-v1']);
  assert.equal(adviseAgentBuild({ goal: 'Find a usable backup and replan when a Station is unavailable.' }).sdk, 'compileAgentPlan');
  assert.equal(adviseAgentBuild({ goal: 'Make an application resident.', workload: 'application' }).sdk, 'createDurableApplicationHost');
  assert.equal(adviseAgentBuild({ goal: 'Decompose this mission into subtasks.' }).sdk, 'compileHierarchicalPlan');
  assert.equal(adviseAgentBuild({ goal: 'Schedule agents and replan.' }).state, 'clarification');
  assert.equal(adviseAgentBuild({ goal: 'Fix everything.' }).state, 'clarification');
  assert.throws(() => adviseAgentBuild({ goal, workload: 'toString' }), { code: 'CREATOR_ADVICE' });
});

test('standalone console builds a custom agent, runs it model-free, and retains its signed finding', async (t) => {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(parent, 'superagent-core-test-')));
  const station = openStationProfile(root, { init: 'Standalone Creator' });
  let service;
  t.after(async () => {
    await service?.close();
    assert.equal(path.dirname(root), parent);
    assert.match(path.basename(root), /^superagent-core-test-/);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  let calls = 0;
  const model = {
    id: 'draft-model', digest: '2'.repeat(64), bytes: 0, countTokens: async () => 400,
    probe: async () => ({ loaded: true, digest: '2'.repeat(64) }),
    async invoke({ prompt, maxOutputTokens }) {
      assert.ok(prompt.includes(goal));
      assert.ok(prompt.includes(JSON.stringify(examples)));
      assert.equal(maxOutputTokens, 1500);
      calls++;
      return { output: recipe, inputTokens: 400, outputTokens: 90 };
    },
  };
  service = await startStation(root, { port: 0, creator: true, models: [model] });
  const link = new URL(fs.readFileSync(station.identity.file('operator-link.txt'), 'utf8').trim());
  const authorization = 'Bearer ' + link.hash.slice(1);
  async function request(action, data, status = 200) {
    const response = await fetch(new URL('/api/action', link), { method: 'POST',
      headers: { authorization, origin: link.origin, 'content-type': 'application/json' }, body: JSON.stringify({ action, data }) });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }
  async function complete(id) {
    for (let attempt = 0; attempt < 240; attempt++) {
      const [run] = stationHistory(station, id);
      if (run.state === 'completed') return run;
      assert.ok(!['paused', 'cancelled', 'unverified'].includes(run.state), run.error?.message);
      await wait(50);
    }
    assert.fail('The Station did not settle the mission.');
  }
  const page = await (await fetch(new URL('/', link))).text();
  assert.match(page, /SuperAgent Station/);
  assert.match(page, /id="creator-advice"/);
  assert.doesNotMatch(page, /conversation-composer/);
  assert.equal((await fetch(new URL('/conversation.js', link), { headers: { authorization } })).status, 404);
  const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal((await fetch(new URL('/api/state', link), { headers: { authorization } }).then((value) => value.json())).release, version);
  const advice = await request('creator-advise', { goal });
  assert.equal(advice.sdk, 'compileCreatorRecipe');
  assert.equal(calls, 0);
  const spec = { id: 'shift-hours', goal, cases: examples, kind: 'program' };
  await request('creator-draft', { ...spec, model: 'unknown', requestId: randomUUID() }, 400);
  assert.equal(calls, 0);
  const draft = await request('creator-draft', { ...spec, model: model.id, requestId: randomUUID() });
  assert.deepEqual(draft.recipe, recipe);
  assert.equal(calls, 1);
  await request('creator-setup', {});
  const project = 'work-hours';
  await request('project-create', { id: project, title: 'Work hours' });
  const proposed = await request('creator-preview', { ...spec, recipe: draft.recipe });
  const queued = await request('creator-launch', { preview: proposed.preview });
  const built = await complete(queued.id);
  const review = await request('creator-review', { id: built.id });
  assert.deepEqual(review.package.payload.manifest.commands, {});
  const installed = await request('creator-install', { id: built.id, artifact: review.artifact, project });
  const launched = await request('launch', { kind: 'agent', input: { ref: installed.ref, project, operation: 'run',
    input: { days: 8, hours: 6 }, initialState: {} } });
  const result = await complete(launched.id);
  assert.deepEqual(result.platform.output, { total: 48 });
  assert.equal(calls, 1);
  const evidence = verifyRun(exportRun(station, result.id), { stations: [station.pin], lighthouses: [] });
  assert.equal(evidence.metrics.modelCalls, 0);
  const finding = await request('project-finding-preview', { projectId: project, sourceRun: result.id, fields: ['total'], scope: 'project' });
  await request('project-finding-approve', { projectId: project, preview: finding });
  const memory = await request('project-context', { projectId: project, selection: { query: 'total' } });
  assert.match(JSON.stringify(memory.entries), /48/);
});
