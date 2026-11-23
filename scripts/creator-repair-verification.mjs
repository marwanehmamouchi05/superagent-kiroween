import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { CREATOR_REPAIR, createMaintenanceHost, exportRun, openStationProfile, startStation, stationAction, stationHistory,
  verifyMaintenanceFinding, verifyRun } from '../sdk/index.js';
import { recordDigest } from '../src/custody.js';

const installed = fileURLToPath(new URL('../', import.meta.url));
export async function verifyCreatorRepair({ root = installed } = {}) {
  const temp = fs.realpathSync(os.tmpdir());
  const state = fs.mkdtempSync(path.join(temp, 'creator-repair-verification-'));
  const file = 'src/platform/planner-search.js';
  const sourceFile = path.join(root, file);
  const baseline = fs.readFileSync(sourceFile);
  const input = (requires, facts = {}) => ({
    facts, goal: { recovered: true }, maxSteps: 1, maxCost: 10, maxStates: 2,
    actions: [
      { id: 'full-recovery', cost: 7, requires: {}, effects: { recovered: true } },
      { id: 'reuse-checkpoint', cost: 2, requires, effects: { recovered: true } },
    ],
  });
  const result = (id, cost) => ({ status: 'found', actions: [id], cost });
  const verifier = {
    target: [{ id: 'checkpoint-double-route', input: input({}), expected: result('reuse-checkpoint', 2) }],
    independent: [
      { id: 'publisher-not-approved', input: input({ approved: true }), expected: result('full-recovery', 7) },
      { id: 'resumed-verified-record', input: { ...input({ receipt: true }, { receipt: true }), maxStates: 3 },
        expected: result('reuse-checkpoint', 2) },
      { id: 'same-cost-priority', input: { ...input({}), maxStates: 3,
        actions: input({}).actions.map((action) => ({ ...action, cost: 2 })) }, expected: result('full-recovery', 2) },
    ],
  };
  const experiment = 'checkpoint-recovery-cost';
  const approval = { format: 1, entry: 'find-plan', mission: experiment, file,
    fragment: '  const goalEntries = entriesOf(goal);', sourceDigest: createHash('sha256').update(baseline).digest('hex'),
    verifierDigest: recordDigest(verifier), synthesis: CREATOR_REPAIR };
  const project = 'creator-maintenance';
  const op = openStationProfile(state, { init: 'Creator maintenance verification' });
  const host = createMaintenanceHost({ operatorStateDir: state, hostStateDir: path.join(state, 'maintenance'), project,
    experiments: [{ root, approval, verifier }] });
  let station;
  try {
    const action = (name, data) => stationAction(state, name, data);
    const pkg = await action('creator-repair-setup', { project, experiment });
    station = await startStation(state, { headless: true, port: 0, applications: [host] });
    const begin = performance.now();
    const launched = await action('launch', { kind: 'agent', input: { ref: pkg.ref,
      operation: pkg.operation, project, initialState: pkg.initialState, input: {} } });
    let done;
    for (let attempt = 0; attempt < 140; attempt++) {
      done = stationHistory(op, launched.id)[0];
      if (done.state === 'completed') break;
      if (done.state === 'paused') throw Error(JSON.stringify(done.error));
      await delay(70);
    }
    assert.equal(done.state, 'completed');
    const trust = { stations: [op.pin], lighthouses: [] };
    const record = exportRun(op, launched.id);
    const verified = verifyRun(record, trust);
    assert.equal(verified.metrics.modelCalls, 0);
    const folder = path.join(state, 'maintenance', 'verified-findings');
    const [name] = fs.readdirSync(folder);
    const signed = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8')).payload.report;
    const finding = verifyMaintenanceFinding(signed, op.pin);
    assert.equal(done.platform.output.finding, recordDigest(signed));
    assert.equal(finding.synthesis, CREATOR_REPAIR);
    assert.equal(finding.baseline[0].passed, false);
    assert.equal(finding.candidates.find(({ id }) => id === 'same-effects').passed, false);
    assert.ok(finding.candidates.find(({ id }) => id === 'same-effects').trial[0].passed);
    assert.equal(finding.accepted?.id, 'same-requirements-and-effects');
    assert.ok(finding.candidates.find(({ id }) => id === finding.accepted.id).trial.every(({ passed }) => passed));
    assert.ok(fs.readFileSync(sourceFile).equals(baseline));
    return { verified, approval, verifier, signed, trust, record, elapsedMs: Math.round(performance.now() - begin) };
  } finally {
    await station?.close();
    host.close();
    if (path.dirname(fs.realpathSync(state)) === temp && path.basename(state).startsWith('creator-repair-verification-')) {
      fs.rmSync(state, { recursive: true, force: true, maxRetries: 4, retryDelay: 60 });
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { out: { type: 'string' }, root: { type: 'string' } } });
  if (!values.out) throw Error('Set a new --out evidence file and optionally an approved --root checkout.');
  const evidence = await verifyCreatorRepair({ root: values.root });
  fs.writeFileSync(values.out, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ verified: evidence.verified.verified, missionId: evidence.verified.missionId,
    selected: evidence.signed.payload.accepted.id, modelCalls: evidence.verified.metrics.modelCalls }));
}
