import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { builderSamplePlan, startOperatorSample } from '../scripts/operator-demo.mjs';
import { operatorAction } from '../src/operator-service.js';
import { openOperator, openSlot, readSlot, saveSlot } from '../src/operator-store.js';

// Synthetic owned Stations only: the shared demo fixture creates every Station, Lighthouse and SQLite backup in a temp folder.
test('verify-result checks a saved run against this Station\'s own pinned identities', { timeout: 120000 }, async () => {
  const sample = await startOperatorSample({ mode: 'builder-mirror', output: () => {} });
  try {
    const plan = await operatorAction(sample.home.root, 'plan-save', { definition: builderSamplePlan() });
    const run = await sample.launch({ planId: plan.id, revision: plan.revision });
    const settled = await sample.complete(run.id);
    assert.equal(settled.state, 'completed');
    const verify = (data) => operatorAction(sample.home.root, 'verify-result', data);

    const result = await verify({ id: run.id });
    assert.equal(result.verified, true);
    assert.equal(result.missionId, run.id);
    assert.equal(result.agentId, run.agentId);
    assert.equal(result.kind, 'plan');
    assert.equal(result.outcome, 'completed');
    assert.deepEqual(result.steps, settled.runRecord.payload.run.decisions.map(({ id, state, outputs }) => ({ id, state, outputs })));

    // Real console endpoint of the owned Home fixture Station.
    const link = fs.readFileSync(path.join(sample.home.root, 'operator-link.txt'), 'utf8').trim();
    const [consoleOrigin, token] = link.split('/#');
    const setup = await fetch(consoleOrigin + '/station-setup.js');
    assert.equal(setup.status, 200);
    assert.match(setup.headers.get('content-type'), /^text\/javascript/);
    await setup.text();
    const post = async (data, { auth = true, origin = consoleOrigin } = {}) => {
      const response = await fetch(consoleOrigin + '/api/action', { method: 'POST', headers: {
        'Content-Type': 'application/json', Origin: origin, ...(auth ? { Authorization: 'Bearer ' + token } : {}),
      }, body: JSON.stringify({ action: 'verify-result', data }) });
      return { status: response.status, body: await response.json() };
    };
    const viaConsole = await post({ id: run.id });
    assert.equal(viaConsole.status, 200);
    assert.equal(viaConsole.body.verified, true);
    assert.equal(viaConsole.body.missionId, run.id);
    assert.equal(viaConsole.body.agentId, run.agentId);
    const unauthenticated = await post({ id: run.id }, { auth: false });
    assert.equal(unauthenticated.status, 403);
    assert.equal(unauthenticated.body.verified, undefined);
    const foreign = await post({ id: run.id }, { origin: 'http://attacker.invalid' });
    assert.notEqual(foreign.status, 200);
    assert.equal(foreign.body.verified, undefined);
    const suppliedTrust = await post({ id: run.id, trust: { stations: [sample.home.peer.pin], lighthouses: [] } });
    assert.equal(suppliedTrust.status, 400);
    assert.match(suppliedTrust.body.error, /pinned identities/);

    const supplied = { stations: sample.nodes.map(({ peer }) => peer.pin), lighthouses: [sample.lighthouse.pin] };
    await assert.rejects(verify({ id: run.id, trust: supplied }), /pinned identities/);
    await assert.rejects(verify({ id: run.id, stations: supplied.stations }), /pinned identities/);
    await assert.rejects(verify({}), /pinned identities/);
    await assert.rejects(verify({ id: '00000000-0000-4000-8000-000000000000' }), /settled mission builder run/);

    const op = openOperator(sample.home.root);
    const slot = openSlot(op, 'runs', run.id, op.config().folder);
    const original = readSlot(slot, 'status');
    const signed = original.runRecord;
    try {
      // An edited record with its original signature must not verify.
      const edited = structuredClone(signed);
      edited.payload.run.outcome = 'cancelled';
      saveSlot(slot, 'status', { ...original, runRecord: edited });
      await assert.rejects(verify({ id: run.id }), (error) => typeof error.code === 'string');

      // A re-signed record whose step outputs exceed the signed findings is outside scope.
      const widened = structuredClone(signed.payload);
      widened.run.decisions[0].outputs = { ...widened.run.decisions[0].outputs, backupId: 'not-in-catalog' };
      saveSlot(slot, 'status', { ...original, runRecord: slot.sign(widened) });
      await assert.rejects(verify({ id: run.id }), /differs from its signed finding/);
    } finally {
      saveSlot(slot, 'status', original);
    }
    assert.equal((await verify({ id: run.id })).verified, true);

    // Removing a signing Station from the local pins makes the record untrusted, even though its signatures are intact.
    await operatorAction(sample.home.root, 'unpair', { pin: sample.catalog.peer.pin });
    await assert.rejects(verify({ id: run.id }), /untrusted/);
  } finally {
    await sample.close();
  }
});
