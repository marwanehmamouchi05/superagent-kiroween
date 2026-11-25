import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { exportRun, openStationProfile, startStation, stationAction, stationHistory, stationIdentity, verifyRun } from 'superagent-station/sdk';
import { keyFingerprint, verifySignedRecord } from '../src/bridge-crypto.js';
import { departOverBridge, resolveBridgeVisit } from '../src/bridge-delivery.js';
import { SEARCH } from '../src/capability-records.js';
import { recordDigest } from '../src/custody.js';
import { requestOperator } from '../src/operator-peer.js';
import { advanceOperatorRun } from '../src/operator-run.js';
import { openSlot } from '../src/operator-store.js';
import { publicKeyFromWire } from '../src/station.js';

const { values } = parseArgs({ options: {
  out: { type: 'string' }, refusal: { type: 'string' }, pin: { type: 'string' }, transfer: { type: 'string' },
} });

function verifyRefusal(record, publicKey, pin, transferId) {
  assert.equal(keyFingerprint(publicKey), pin);
  const reply = verifySignedRecord(record, publicKey);
  assert.equal(reply.type, 'bridge-rejection');
  assert.equal(reply.direction, 'visit');
  assert.equal(reply.transferId, transferId);
  assert.equal(reply.code, 'TRUST');
  return reply.code;
}

async function untilSettled(owner, id) {
  const until = performance.now() + 18000;
  while (performance.now() < until) {
    const view = stationHistory(owner, id)[0];
    if (view?.state === 'completed') return view;
    if (view?.state === 'paused') throw Error(view.error.code + ' ' + view.error.message);
    await delay(90);
  }
  throw Error('The approved library visit did not return.');
}

async function exercise() {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(parent, 'superagent-admission-check-')));
  const homeRoot = path.join(root, 'home');
  const archiveRoot = path.join(root, 'archive');
  const folder = path.join(root, 'archive-guides');
  const filename = 'quarterly-restore.txt';
  const homeAction = (name, data) => stationAction(homeRoot, name, data);
  const archiveAction = (name, data) => stationAction(archiveRoot, name, data);
  let home;
  let archive;
  try {
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, filename), 'Approved quarterly archive restore instructions.');
    const owner = openStationProfile(homeRoot, { init: 'Owner Station' });
    const receiver = openStationProfile(archiveRoot, { init: 'Archive Airport' });
    home = await startStation(homeRoot, { port: 0 });
    archive = await startStation(archiveRoot, { port: 0, headless: true });
    const ownerPeer = stationIdentity(owner, home.origin);
    const archivePeer = stationIdentity(receiver, archive.origin);
    await homeAction('pair', { peer: archivePeer, verifiedPin: receiver.pin });
    const pairOwner = () => archiveAction('pair', { peer: ownerPeer, verifiedPin: owner.pin });
    await pairOwner();
    await archiveAction('approve', { id: SEARCH, folder: fs.realpathSync(folder), owners: [owner.pin] });

    const definition = { version: 1, name: 'Quarterly archive instructions', steps: [
      { id: 'library', kind: 'search', input: { query: 'quarterly archive restore', limit: 1 } },
    ] };
    const plan = await homeAction('plan-save', { definition });
    const launch = () => homeAction('launch', { planId: plan.id, revision: plan.revision });
    const granted = await launch();
    const completed = await untilSettled(owner, granted.id);
    assert.equal(completed.findings[0].payload.result.matches[0].path, filename);
    assert.equal(completed.custody[0].payload.to, receiver.identity.publicKeyB64);
    const allowedRecord = exportRun(owner, granted.id);
    const trust = { stations: [owner.pin, receiver.pin], lighthouses: [] };

    // Pause the owner dispatcher so the revocation can be placed precisely between sealing and delivery.
    await home.close();
    home = undefined;
    const rejected = await launch();
    await advanceOperatorRun(owner, 'runs', rejected.id);
    const origin = openSlot(owner, 'runs', rejected.id, rejected.folder);
    const { pending: { visa } } = origin.requireCheckpoint(origin.loadPassport()).capability;
    const permit = recordDigest(visa);
    const slotId = recordDigest([visa.payload.capability, visa.payload.head]);
    const reserved = openSlot(receiver, 'visits', slotId, folder);
    assert.equal(visa.payload.capability.missionId, rejected.id);
    assert.equal(visa.payload.senderPublicKey, owner.identity.publicKeyB64);
    let rejection;
    await assert.rejects(departOverBridge(origin, {
      endpoint: archivePeer.endpoint, pin: receiver.pin, visaRecord: visa,
      onPrepared: () => archiveAction('unpair', { pin: owner.pin }),
    }), (error) => {
      rejection = error.signedRejection;
      return error.code === 'TRUST' && Boolean(rejection);
    });
    const transferId = recordDigest(origin.departure().payload.sealed);
    const code = verifyRefusal(rejection, receiver.identity.publicKey, receiver.pin, transferId);
    assert.equal(reserved.has('arrival.json'), false);
    assert.equal(reserved.has('operator-stage.json'), false);
    assert.throws(() => origin.executionGrant(origin.loadPassport()), { code: 'DEPARTED' });
    assert.equal((await resolveBridgeVisit(origin, {})).status, 'pending');

    await pairOwner();
    await requestOperator(owner, archivePeer, 'cancel-visit', { visa });
    const resolution = await resolveBridgeVisit(origin, {});
    assert.equal(resolution.status, 'reclaimed');
    assert.equal(resolution.missionId, rejected.id);
    assert.equal(resolution.agentId, rejected.agentId);
    assert.equal(resolution.visaId, permit);
    assert.equal(reserved.has('arrival.json'), false);
    await archive.close();
    archive = undefined;
    const verified = verifyRun(allowedRecord, trust);
    assert.equal(verified.missionId, granted.id);
    assert.equal(verified.agentId, granted.agentId);
    assert.equal(verified.outcome, 'completed');

    return { topology: 'Two independently signed loopback Stations', os: process.platform,
      authorized: { verified, visa: completed.visas[0], record: allowedRecord, trust },
      refused: { code, missionId: rejected.id, passport: rejected.agentId, permit, transferId,
        signer: receiver.pin, signerKey: receiver.identity.publicKeyB64, signedRejection: rejection,
        approvedOwnerRevokedBeforeDelivery: true, arrivalCommitted: false,
        sourceFencedUntilReconciled: true, resolution } };
  } finally {
    await Promise.all([home?.close(), archive?.close()]);
    if (path.dirname(root) === parent && path.basename(root).startsWith('superagent-admission-check-')) {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

if (values.refusal) {
  if (!values.pin || !values.transfer || values.out) throw Error('Supply the expected archive pin and transfer digest with --refusal.');
  const { refused } = JSON.parse(fs.readFileSync(values.refusal, 'utf8'));
  const key = publicKeyFromWire(refused.signerKey, 'ed25519');
  const code = verifyRefusal(refused.signedRejection, key, values.pin, values.transfer);
  console.log(JSON.stringify({ verified: true, code, transferId: values.transfer }, null, 2));
} else {
  if (!values.out) throw Error('Supply a new filename with --out.');
  const evidence = await exercise();
  fs.writeFileSync(values.out, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ authorized: evidence.authorized.verified, refused: evidence.refused.code,
    signer: evidence.refused.signer, transferId: evidence.refused.transferId }, null, 2));
}
