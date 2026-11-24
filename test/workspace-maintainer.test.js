import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { openStationProfile, startStation, stationAction, stationHistory } from '../sdk/index.js';
import { verifyMissionRecord } from '../src/run-record.js';

const original = 'What would you like to work on?';
const updated = 'What are we building today?';
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const integer = { type: 'integer', min: -10000, max: 10000 };

test('workspace chat stages a local update with a Passport and builds a custom tested Dot', async (t) => {
  const home = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(home, 'superagent-live-workspace-')));
  const station = openStationProfile(root, { init: 'Workspace verification' });
  let service;
  t.after(async () => {
    await service?.close();
    assert.equal(path.dirname(root), home);
    assert.match(path.basename(root), /^superagent-live-workspace-/);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const projectId = 'release-work';
  const project = await stationAction(root, 'project-create', { id: projectId, title: 'Release work' });
  const chatId = 'chat-' + randomUUID();
  await stationAction(root, 'project-entry', { projectId, expectedRevision: project.revision,
    entry: { id: chatId, kind: 'task', text: 'Workspace work', scope: { kind: 'project' } } });
  let lastPrompt;
  const model = {
    id: 'test-model', digest: '2'.repeat(64), bytes: 0, countTokens: async () => 400,
    probe: async () => ({ loaded: true, digest: '2'.repeat(64) }),
    async invoke({ prompt }) {
      lastPrompt = prompt;
      if (prompt.includes('Inspected workspace source')) {
        assert.ok(prompt.includes(original));
        return { output: { message: 'Review the new conversation heading.', action: { kind: 'update-workspace',
          edits: [{ file: 'index.html', find: original, replace: updated }] } } };
      }
      return { output: { message: 'Review a local multiplication agent.', action: { kind: 'create-agent', id: 'multiply-hours',
        title: 'Multiply hours', goal: 'Calculate the total hours across identical tasks.', recipe: { kind: 'program',
          source: 'function compute({ days, hours }) { return { total: days * hours }; }',
          input: object({ days: integer, hours: integer }), output: object({ total: integer }) },
        cases: [{ input: { days: 3, hours: 5 }, expected: { total: 15 } }, { input: { days: 7, hours: 0 }, expected: { total: 0 } }],
      } } };
    },
  };
  service = await startStation(root, { port: 0, creator: true, models: [model] });
  const origin = new URL(fs.readFileSync(station.identity.file('operator-link.txt'), 'utf8').trim());
  const auth = { authorization: 'Bearer ' + origin.hash.slice(1) };
  async function request(action, data, status = 200) {
    const response = await fetch(new URL('/api/action', origin), { method: 'POST',
      headers: { ...auth, origin: origin.origin, 'content-type': 'application/json' }, body: JSON.stringify({ action, data }) });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }
  async function ask(question, changes = {}) {
    const { revision } = await stationAction(root, 'project-read', { projectId });
    const scope = { projectId, chatId, id: randomUUID() };
    await request('workspace-consult', { ...scope, question, projectRevision: revision, model: model.id, ...changes });
    const proposals = await request('workspace-chat-actions', { projectId, chatId });
    return [scope, proposals.find(({ id }) => id === scope.id)];
  }
  async function complete(id) {
    for (let attempt = 0; attempt < 240; attempt += 1) {
      const [run] = stationHistory(station, id);
      if (['completed', 'paused', 'cancelled', 'unverified'].includes(run.state)) {
        assert.equal(run.state, 'completed', run.error?.message ?? JSON.stringify(run));
        return run;
      }
      await wait(50);
    }
    assert.fail('The Station did not settle the mission.');
  }
  async function get(route) { return fetch(new URL(route, origin), { headers: auth }); }
  async function upload(name, bytes) {
    const id = randomUUID();
    const route = ['/api/attachments', projectId, chatId, id].join('/');
    const response = await fetch(new URL(route, origin), { method: 'POST',
      headers: { ...auth, origin: origin.origin, 'x-superagent-filename': encodeURIComponent(name) }, body: bytes });
    assert.equal(response.status, 200, await response.text());
    return { id, route };
  }

  const binaryBytes = Buffer.from([0, 137, 240, 3, 255, 7]);
  const binary = await upload('scene.unrecognized', binaryBytes);
  const note = await upload('schedule.txt', Buffer.from('The team has a four-day schedule.'));
  assert.deepEqual(Buffer.from(await (await get(binary.route)).arrayBuffer()), binaryBytes);
  assert.equal((await get(binary.route.replace(chatId, 'chat-' + randomUUID()))).status, 400);
  assert.equal((await request('workspace-files', { projectId, chatId })).length, 2);

  const [scope, proposal] = await ask('Change the empty chat heading to “' + updated + '” in the workspace interface.');
  assert.equal(proposal?.kind, 'update-workspace');
  assert.equal(proposal.details.edits[0].before, original);
  await request('workspace-chat-activate', scope, 400);
  assert.match(await (await get('/')).text(), new RegExp(original.slice(0, -1)));
  const approved = await request('workspace-chat-confirm', scope);
  assert.deepEqual((await request('workspace-chat-confirm', scope)).result, approved.result);
  const staged = await complete(approved.result.missionId);
  assert.equal(staged.agentId, approved.result.passport);
  assert.equal(staged.platform.metrics.modelCalls, 0);
  const record = await (await get('/api/run-record/' + staged.id)).json();
  assert.equal(verifyMissionRecord(record, { stations: [station.pin], lighthouses: [] }).package.id, 'workspace-maintainer');
  assert.match(staged.platform.output.checks[0], /required controls/);
  assert.match(await (await get('/')).text(), new RegExp(original.slice(0, -1)));
  const activated = await request('workspace-chat-activate', scope);
  assert.equal(activated.active, staged.platform.output.revision);
  const page = await (await get('/')).text();
  assert.ok(page.includes(updated));
  assert.ok(page.includes('/workspace-release/' + activated.active + '/console.js'));
  assert.equal((await get('/workspace-release/' + activated.active + '/conversation.js')).status, 200);
  assert.ok((await (await get('/?safe=1')).text()).includes(original));
  await request('workspace-live-rollback', { expected: 'base' }, 400);
  await request('workspace-live-rollback', { expected: activated.active });
  assert.ok((await (await get('/')).text()).includes(original));

  const [buildScope, build] = await ask('Create an agent to compute total hours from the number of days and hours each day.',
    { attachments: [binary.id, note.id], shareFileText: true });
  assert.match(lastPrompt, /The team has a four-day schedule/);
  assert.match(lastPrompt, /scene\.unrecognized/);
  assert.doesNotMatch(lastPrompt, /AAiJ8AP\/Bw==/);
  assert.equal(build?.details.recipe.kind, 'program');
  const queued = await request('workspace-chat-confirm', buildScope);
  const built = await complete(queued.result.missionId);
  const reviewed = await request('creator-review', { id: built.id });
  assert.deepEqual(reviewed.package.payload.manifest.commands, {});
  const installed = await request('creator-install', { id: built.id, artifact: reviewed.artifact, project: projectId });
  const preview = await request('dot-preview', { id: 'compute-hours', title: 'Compute hours', revision: 0, request: {
    kind: 'agent', input: { ref: installed.ref, project: projectId, operation: 'run', input: { days: 8, hours: 6 }, initialState: {} },
  } });
  const dot = await request('dot-approve', { preview });
  const launched = await request('dot-launch', { id: dot.id, revision: dot.revision });
  const result = await complete(launched.id);
  assert.deepEqual(result.platform.output, { total: 48 });
  assert.equal(result.platform.metrics.modelCalls, 0);
  assert.equal(result.workspace.dotId, dot.dotId);
});
