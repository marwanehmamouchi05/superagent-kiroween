import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { SEARCH } from '../src/capability-records.js';
import { requestOperator } from '../src/operator-peer.js';
import { operatorHistory, readOperatorRunRecord } from '../src/operator-run.js';
import { operatorAction, startOperator } from '../src/operator-service.js';
import { openOperator, peerRecord } from '../src/operator-store.js';
import { verifyMissionRecord } from '../src/run-record.js';

async function untilSettled(op, id) {
  for (let attempt = 0; attempt < 90; attempt++) {
    const run = operatorHistory(op, id)[0];
    if (run?.state === 'paused') throw new Error(JSON.stringify(run.error));
    if (run?.state === 'completed') return run;
    await wait(100);
  }
  throw new Error('The paired Airport did not finish the mission.');
}

test('headless Airport pairs, travels, restarts with its identity, and refuses a revoked peer', { timeout: 25000 }, async () => {
  const temporary = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(temporary, 'superagent-airport-')));
  const homeDirectory = path.join(root, 'workspace');
  const remoteDirectory = path.join(root, 'airport');
  const folder = path.join(root, 'archive');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'guidance.txt'), 'Restore instructions for the approved quarter archive.');
  const owner = openOperator(homeDirectory, { init: 'Home workspace' });
  const remote = openOperator(remoteDirectory, { init: 'Headless archive' });
  let home;
  let archive;
  try {
    home = await startOperator(homeDirectory, { port: 0 });
    archive = await startOperator(remoteDirectory, { port: 0, headless: true });
    assert.equal(home.mode, 'workspace');
    assert.equal(archive.mode, 'standalone');
    assert.equal(archive.console, undefined);
    assert.equal(remote.identity.has('operator-link.txt'), false);
    assert.equal((await fetch(home.console)).status, 200);
    assert.equal((await fetch(archive.origin)).status, 404);
    await assert.rejects(startOperator(remoteDirectory, { port: 0, headless: true }), { code: 'BUSY' });
    const homePeer = peerRecord(owner);
    const archivePeer = peerRecord(remote);
    await operatorAction(homeDirectory, 'pair', { peer: archivePeer, verifiedPin: remote.pin });
    await operatorAction(remoteDirectory, 'pair', { peer: homePeer, verifiedPin: owner.pin });
    await operatorAction(remoteDirectory, 'approve', { id: SEARCH, folder, owners: [owner.pin] });
    const plan = await operatorAction(homeDirectory, 'plan-save', { definition: {
      version: 1, name: 'Airport verification', steps: [{ id: 'library', kind: 'search',
        input: { query: 'approved quarter archive', limit: 1 } }],
    } });
    const run = await operatorAction(homeDirectory, 'launch', { planId: plan.id, revision: plan.revision });
    const result = await untilSettled(owner, run.id);
    assert.equal(result.agentId, run.agentId);
    assert.equal(result.findings[0].payload.result.matches[0].path, 'guidance.txt');
    assert.ok(result.visas.length > 0);
    const record = readOperatorRunRecord(owner, run.id);
    await archive.close();
    archive = await startOperator(remoteDirectory, { port: Number(new URL(archivePeer.endpoint).port), headless: true });
    assert.equal(peerRecord(archive.op).pin, archivePeer.pin);
    await operatorAction(remoteDirectory, 'unpair', { pin: owner.pin });
    await assert.rejects(requestOperator(owner, archivePeer, 'discover', {}), { code: 'TRUST' });
    await archive.close();
    await home.close();
    assert.equal(verifyMissionRecord(record, { stations: [owner.pin, remote.pin], lighthouses: [] }).verified, true);
  } finally {
    await archive?.close();
    await home?.close();
    assert.equal(path.dirname(root), temporary);
    assert.match(path.basename(root), /^superagent-airport-/);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
