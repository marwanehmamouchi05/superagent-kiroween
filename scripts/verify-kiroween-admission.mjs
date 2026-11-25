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
import { readRecord } from '../src/travel.js';

// Resolve the receiving slot from the Station-signed address registered under the
// Visa's one-time receiver encryption key, then prove the slot holds this Visa.
function receivingSlot(receiver, visa, folder) {
  const recipient = keyFingerprint(publicKeyFromWire(visa.payload.receiverEncryptionKey, 'x25519'));
  const address = readRecord(path.join(receiver.storage, 'addresses', recipient + '.json'));
  assert.ok(receiver.identity.verifies(address), 'The receiving address record must carry the Station signature.');
  assert.equal(address.payload.kind, 'visits');
  const slot = openSlot(receiver, 'visits', address.payload.id, folder);
  return { slotId: address.payload.id, slot };
}

function signedOffer(receiver, slot) {
  assert.ok(slot.has('offer.json'), 'The receiving slot must hold its signed offer.');
  return verifySignedRecord(slot.readEnvelope('offer.json', 'VISA', 'offer'), receiver.identity.publicKey);
}

function findingsFor(origin, permit) {
  const { findings } = origin.requireCheckpoint(origin.loadPassport()).capability;
  return findings.filter(({ payload }) => payload.permit === permit).length;
}

function senderSuspended(origin) {
  try {
    origin.executionGrant(origin.loadPassport());
    return false;
  } catch (error) {
    if (error.code === 'DEPARTED') return true;
    throw error;
  }
}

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
    const { slotId, slot: reserved } = receivingSlot(receiver, visa, folder);
    const reservedOffer = signedOffer(receiver, reserved);
    assert.equal(reservedOffer.type, 'offer');
    assert.equal(recordDigest(reservedOffer.visa), permit);
    assert.equal(visa.payload.capability.missionId, rejected.id);
    assert.equal(visa.payload.senderPublicKey, owner.identity.publicKeyB64);
    const findingsBefore = findingsFor(origin, permit);
    assert.equal(findingsBefore, 0);
    let revokedBeforeDelivery;
    let suspendedBeforeDelivery;
    let rejection;
    await assert.rejects(departOverBridge(origin, {
      endpoint: archivePeer.endpoint, pin: receiver.pin, visaRecord: visa,
      onPrepared: async () => {
        await archiveAction('unpair', { pin: owner.pin });
        revokedBeforeDelivery = !receiver.config().peers.some(({ pin }) => pin === owner.pin);
        suspendedBeforeDelivery = Boolean(origin.departure());
      },
    }), (error) => {
      rejection = error.signedRejection;
      return error.code === 'TRUST' && Boolean(rejection);
    });
    assert.equal(revokedBeforeDelivery, true);
    assert.equal(suspendedBeforeDelivery, true);
    const transferId = recordDigest(origin.departure().payload.sealed);
    const code = verifyRefusal(rejection, receiver.identity.publicKey, receiver.pin, transferId);
    const arrivalAfterRefusal = reserved.has('arrival.json') || reserved.has('operator-stage.json');
    assert.equal(arrivalAfterRefusal, false);
    assert.equal(signedOffer(receiver, reserved).type, 'offer');
    const suspendedAfterRefusal = senderSuspended(origin);
    assert.equal(suspendedAfterRefusal, true);
    const findingsAfterRefusal = findingsFor(origin, permit);
    assert.equal(findingsAfterRefusal, 0);
    assert.equal((await resolveBridgeVisit(origin, {})).status, 'pending');

    await pairOwner();
    await requestOperator(owner, archivePeer, 'cancel-visit', { visa });
    const closedOffer = signedOffer(receiver, reserved);
    assert.equal(closedOffer.type, 'closed-offer');
    assert.equal(verifySignedRecord(closedOffer.closure, receiver.identity.publicKey).visaId, permit);
    const resolution = await resolveBridgeVisit(origin, {});
    assert.equal(resolution.status, 'reclaimed');
    assert.equal(resolution.missionId, rejected.id);
    assert.equal(resolution.agentId, rejected.agentId);
    assert.equal(resolution.visaId, permit);
    const arrivalAfterReconcile = reserved.has('arrival.json') || reserved.has('operator-stage.json');
    assert.equal(arrivalAfterReconcile, false);
    const findingsAfterReconcile = findingsFor(origin, permit);
    assert.equal(findingsAfterReconcile, 0);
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
        approvedOwnerRevokedBeforeDelivery: revokedBeforeDelivery,
        arrivalCommitted: arrivalAfterRefusal || arrivalAfterReconcile,
        sourceFencedUntilReconciled: suspendedBeforeDelivery && suspendedAfterRefusal, resolution,
        measurements: { slotId, offerBeforeDelivery: reservedOffer.type, offerAfterReconcile: closedOffer.type,
          revokedBeforeDelivery, suspendedBeforeDelivery, suspendedAfterRefusal, arrivalAfterRefusal, arrivalAfterReconcile,
          findingsBefore, findingsAfterRefusal, findingsAfterReconcile } } };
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
