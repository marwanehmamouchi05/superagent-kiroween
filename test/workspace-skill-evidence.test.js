import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { waitFor } from '../scripts/platform-demo.mjs';
import { createModelProvider, defaultBudget, exportRun, openStationProfile, signAgentPackage, startStation,
  stationAction, stationHistory, verifyAgentPackage, verifyRun } from '../sdk/index.js';
import { recordDigest } from '../src/custody.js';
import { verifySkillEvidence } from '../src/workspace/skill-evidence.js';

const word = { type: 'string', maxLength: 40 };
const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });

function agentPackage(id, source, model) {
  const record = signAgentPackage({ privateKey: generateKeyPairSync('ed25519').privateKey, source, manifest: {
    id, version: '1.0.0', title: 'Skill evidence check', role: 'agent', runtime: 'quickjs-v1', checkpoint: 1,
    operations: { prepare: { input: obj({ note: word }), output: obj({ status: word }) } },
    state: obj({ step: { type: 'integer', min: 0, max: 1 } }),
    hosts: { app: null, data: [], cpu: 1, memoryMiB: 16, gpu: false, model },
    commands: {}, delegates: {}, limits: { turns: 4, scriptMs: 120 },
  } });
  return { record, ...verifyAgentPackage(record) };
}

const procedure = agentPackage('reference.skill-procedure',
  'function main({state}) { return {type:\'finish\',output:{status:\'ready\'},state}; }', null);
const inferring = agentPackage('reference.skill-local-model', `function main({state,last}) {
  if (state.step === 0) return {type:'infer',prompt:'Report the checklist status in one word.',state:{step:1}};
  return {type:'finish',output:{status:String(last.output).trim()},state};
}`, 'local-check');

// A loopback llama-server stand-in: local inference reports zero paid tokens but still counts model calls.
const localModel = createModelProvider({ id: 'local-check', provider: 'llama', model: 'fixture-local',
  endpoint: 'http://127.0.0.1:9/', weights: 'a'.repeat(64) }, { fetchImpl: async (url) => {
  const route = new URL(url).pathname;
  if (route === '/health') return Response.json({ status: 'ok' });
  if (route === '/tokenize') return Response.json({ tokens: [1, 2, 3, 4] });
  if (route === '/completion') return Response.json({ content: 'ready', tokens_evaluated: 4, tokens_predicted: 1 });
  return new Response(null, { status: 404 });
} });

const fixture = {};

before(async () => {
  const base = fs.realpathSync(os.tmpdir());
  fixture.root = fs.realpathSync(fs.mkdtempSync(path.join(base, 'superagent-skill-evidence-')));
  const folder = path.join(fixture.root, 'owner');
  const station = openStationProfile(folder, { init: 'skill-owner' });
  fixture.other = openStationProfile(path.join(fixture.root, 'other'), { init: 'other-owner' }).pin;
  for (const pkg of [procedure, inferring]) {
    await stationAction(folder, 'package-install', { record: pkg.record, publisherPin: pkg.publisherPin });
    await stationAction(folder, 'package-approve', { ref: pkg.ref, publisherPin: pkg.publisherPin, project: 'apollo', owners: [station.pin],
      operations: ['prepare'], commands: [], delegates: [], model: pkg === inferring ? 'local-check' : null,
      snapshots: false, returns: null, holdAfter: 0 });
  }
  const service = await startStation(folder, { port: 0, models: [localModel] });
  async function complete(pkg, budget) {
    const launch = await stationAction(folder, 'launch', { kind: 'agent', input: { ref: pkg.ref, operation: 'prepare', project: 'apollo',
      input: { note: 'apollo' }, initialState: { step: 0 }, budget } });
    await waitFor(() => {
      const [row] = stationHistory(station, launch.id);
      if (row?.state === 'paused') throw new Error(row.error.code + ' ' + row.error.message);
      return row?.state === 'completed';
    }, 'the skill evidence run');
    return { launch, record: exportRun(station, launch.id), request: launch.input };
  }
  try {
    fixture.free = await complete(procedure, defaultBudget);
    fixture.model = await complete(inferring, { ...defaultBudget, modelCalls: 1, inputTokens: 1024, outputTokens: 64 });
  } finally { await service.close(); }
  fixture.owner = station.pin;
  fixture.trust = { stations: [station.pin, fixture.other], lighthouses: [] };
});

after(() => {
  if (fixture.root) fs.rmSync(fixture.root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
});

test('a signed model-free run yields provenance for its approved package and grants nothing else', () => {
  const { launch, record, request } = fixture.free;
  const verified = verifyRun(record, fixture.trust);
  assert.equal(verified.outcome, 'completed');
  assert.equal(verified.metrics.modelCalls, 0);
  const evidence = verifySkillEvidence({ record, trust: fixture.trust, request, ownerPin: fixture.owner });
  assert.deepEqual(evidence, { missionId: verified.missionId, agentId: launch.agentId, recordDigest: recordDigest(record),
    packageRef: procedure.ref, project: 'apollo', operation: 'prepare' });
});

test('skill evidence rejects a mismatched or malformed agent request', () => {
  const { record, request } = fixture.free;
  const check = (changed) => verifySkillEvidence({ record, trust: fixture.trust, request: changed, ownerPin: fixture.owner });
  assert.throws(() => check({ ...request, input: { note: 'gemini' } }), { code: 'SKILL_EVIDENCE' });
  assert.throws(() => check({ ...request, initialState: { step: 1 } }), { code: 'SKILL_EVIDENCE' });
  assert.throws(() => check({ ...request, budget: { ...request.budget, turns: request.budget.turns - 1 } }), { code: 'SKILL_EVIDENCE' });
  assert.throws(() => check({ ...request, ref: inferring.ref }), { code: 'SKILL_EVIDENCE' });
  assert.throws(() => check(fixture.model.request), { code: 'SKILL_EVIDENCE' });
  const { budget, ...unbudgeted } = request;
  assert.ok(budget);
  assert.throws(() => check(unbudgeted), { code: 'AGENT_REQUEST' });
});

test('skill evidence requires the original owner Station', () => {
  const { record, request } = fixture.free;
  assert.throws(() => verifySkillEvidence({ record, trust: fixture.trust, request, ownerPin: fixture.other }), { code: 'SKILL_EVIDENCE' });
  assert.throws(() => verifySkillEvidence({ record, trust: fixture.trust, request, ownerPin: 'not-a-pin' }), { code: 'SKILL_EVIDENCE' });
  assert.throws(() => verifySkillEvidence({ record, trust: { stations: [fixture.other], lighthouses: [] }, request, ownerPin: fixture.owner }),
    { code: 'TRUST' });
});

test('skill evidence rejects changed run records', () => {
  const { record, request } = fixture.free;
  const check = (changed) => verifySkillEvidence({ record: changed, trust: fixture.trust, request, ownerPin: fixture.owner });
  const output = structuredClone(record);
  output.payload.run.result.output.status = 'skipped';
  assert.throws(() => check(output), { code: 'BAD_SIGNATURE' });
  const relabeled = structuredClone(fixture.model.record);
  relabeled.payload.run.metrics.modelCalls = 0;
  assert.throws(() => verifySkillEvidence({ record: relabeled, trust: fixture.trust, request: fixture.model.request, ownerPin: fixture.owner }),
    { code: 'BAD_SIGNATURE' });
  const outcome = structuredClone(record);
  outcome.payload.run.outcome = 'cancelled';
  assert.throws(() => check(outcome), { code: 'BAD_SIGNATURE' });
  assert.throws(() => check({ ...record, payload: { ...record.payload, type: 'operator-mission-run' } }));
});

test('an unpaid local model run is not model-free skill evidence', () => {
  const { record, request } = fixture.model;
  const { metrics } = verifyRun(record, fixture.trust);
  assert.equal(metrics.modelCalls, 1);
  assert.equal(metrics.paidInputTokens, 0);
  assert.equal(metrics.paidOutputTokens, 0);
  assert.throws(() => verifySkillEvidence({ record, trust: fixture.trust, request, ownerPin: fixture.owner }),
    { code: 'SKILL_EVIDENCE', message: /zero model calls/ });
});
