import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { exportRun, openStationProfile, signAgentPackage, signSharedBundle, startStation, stationAction, stationHistory,
  verifyAgentPackage, verifyRun, verifySharedBundle } from '../sdk/index.js';

const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const schema = object({ reference: { type: 'string', maxLength: 64 } });

function makePackage(identity, id, version = '1.0.0') {
  return signAgentPackage({ privateKey: identity.privateKey, manifest: {
    id, version, title: 'Approved reference lookup', role: 'agent', runtime: 'quickjs-v1', checkpoint: 1,
    operations: { lookup: { input: schema, output: schema } }, state: object({}),
    hosts: { app: null, cpu: 1, memoryMiB: 16, gpu: false, model: null, data: [] },
    commands: {}, delegates: {}, limits: { turns: 4, scriptMs: 150 },
  }, source: 'function main({ input, state }) { return { type:"finish", state, output:{ reference:input.reference } }; }' });
}

async function completed(op, id) {
  const deadline = performance.now() + 9000;
  while (performance.now() < deadline) {
    const state = stationHistory(op, id)[0];
    if (state.state === 'completed') return state;
    assert.notEqual(state.state, 'paused', JSON.stringify(state.error));
    await delay(100);
  }
  assert.fail('The imported app did not complete.');
}

test('a private publication can be inspected, installed and run under a separate Station’s approval', { timeout: 24000 }, async () => {
  const temp = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp, 'superagent-sharing-'));
  const publisherRoot = path.join(root, 'publisher');
  const recipientRoot = path.join(root, 'recipient');
  const publisher = openStationProfile(publisherRoot, { init: 'Bundle publisher' });
  const recipient = openStationProfile(recipientRoot, { init: 'Bundle recipient' });
  const publish = (operation, data) => stationAction(publisherRoot, operation, data);
  const receive = (operation, data) => stationAction(recipientRoot, operation, data);
  let service;
  try {
    const agent = makePackage(publisher.identity, 'reference.lookup');
    const helper = makePackage(publisher.identity, 'reference.audit');
    const { ref } = verifyAgentPackage(agent, publisher.pin);
    const extra = verifyAgentPackage(helper, publisher.pin).ref;
    for (const record of [agent, helper]) await publish('package-install', { record, publisherPin: publisher.pin });
    const definition = { id: 'reference-library', version: '1.0.0', kind: 'app', title: 'Reference Library',
      author: 'Fixture publisher', license: 'MIT', entry: { ref, operation: 'lookup' } };
    const app = await publish('share-build', { definition, packages: [ref, extra] });
    const standalone = signSharedBundle(publisher.identity, { ...definition, id: 'reference-agent', kind: 'agent' }, [agent]);
    assert.throws(() => signSharedBundle(publisher.identity, definition, [helper]), { code: 'SHARE_BUNDLE' });
    assert.throws(() => signSharedBundle(publisher.identity, { ...definition, credential: 'unused-secret' }, [agent]), { code: 'SHARE_BUNDLE' });
    assert.throws(() => verifySharedBundle(app, recipient.pin), { code: 'SHARE_BUNDLE' });
    const modified = structuredClone(app);
    modified.payload.definition.title = 'Changed title';
    assert.throws(() => verifySharedBundle(modified, publisher.pin), { code: 'SHARE_BUNDLE' });

    const key = { publisherPin: publisher.pin, id: definition.id, version: definition.version };
    await publish('share-publish', { record: app, publisherPin: publisher.pin });
    const transferred = await publish('share-read', key);
    assert.deepEqual(transferred, app);
    await assert.rejects(receive('share-publish', { record: app, publisherPin: publisher.pin }), { code: 'SHARING_TRUST' });
    await receive('share-trust', { publisherPin: publisher.pin });
    await receive('share-publish', { record: app, publisherPin: publisher.pin });
    const changed = signSharedBundle(publisher.identity, { ...definition, title: 'New title' }, [agent, helper]);
    await assert.rejects(receive('share-publish', { record: changed, publisherPin: publisher.pin }), { code: 'SHARING_VERSION' });
    const inspection = await receive('share-inspect', { record: transferred, publisherPin: publisher.pin });
    assert.equal(inspection.packages.length, 2);
    assert.ok(inspection.packages.every((pkg) => pkg.source === undefined));
    await receive('share-install', { record: transferred, publisherPin: publisher.pin });
    await receive('share-install', { record: standalone, publisherPin: publisher.pin });
    assert.deepEqual(recipient.config().platform?.policies ?? [], []);
    await receive('package-approve', { ref, publisherPin: publisher.pin, project: 'recipient-library', owners: [recipient.pin],
      operations: ['lookup'], commands: [], delegates: [], model: null, returns: ['reference'], snapshots: false, holdAfter: 0 });
    service = await startStation(recipientRoot, { port: 0, headless: true });
    const input = { ...key, project: 'recipient-library', input: { reference: 'Local reference' }, initialState: {} };
    const first = await receive('share-launch', input);
    const second = await receive('share-launch', { ...input, id: 'reference-agent' });
    for (const run of [first, second]) {
      assert.deepEqual((await completed(recipient, run.id)).platform.output, input.input);
      const verified = verifyRun(exportRun(recipient, run.id), { stations: [recipient.pin], lighthouses: [] });
      assert.equal(verified.outcome, 'completed');
      assert.equal(verified.agentId, run.agentId);
    }
    assert.notEqual(first.agentId, second.agentId);
    await receive('share-revoke', { publisherPin: publisher.pin });
    await assert.rejects(receive('share-launch', input), { code: 'SHARING_TRUST' });
    const retained = await receive('share-list', {});
    assert.ok(retained.entries.every(({ revoked }) => revoked));
  } finally {
    await service?.close();
    const safe = fs.realpathSync(root);
    if (path.dirname(safe) === temp && path.basename(safe).startsWith('superagent-sharing-')) {
      fs.rmSync(safe, { recursive: true, force: true, maxRetries: 3 });
    }
  }
});
