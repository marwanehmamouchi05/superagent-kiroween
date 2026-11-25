import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { keyFingerprint, verifySignedRecord } from '../src/bridge-crypto.js';
import { SEARCH } from '../src/capability-records.js';
import { recordDigest } from '../src/custody.js';
import { handleOperatorExchange } from '../src/operator-peer.js';
import { advanceOperatorRun } from '../src/operator-run.js';
import { operatorAction } from '../src/operator-service.js';
import { openOperator, openSlot, peerRecord, readSlot } from '../src/operator-store.js';
import { publicKeyFromWire } from '../src/station.js';
import { localTravel } from '../src/travel.js';

const INPUT = { query: 'backup rotation', limit: 1 };

function tempRoot(t) {
  const base = fs.realpathSync(os.tmpdir());
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(base, 'superagent-visit-cancel-')));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(dir)), base);
    assert.match(path.basename(dir), /^superagent-visit-cancel-/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function exchange(from, to, action, data) {
  return handleOperatorExchange(to, {
    action,
    request: from.identity.sign({
      type: 'operator-request', version: 1, action, recipient: to.pin, caller: from.identity.publicKeyB64,
      issuedAt: new Date().toISOString(), data,
    }),
  });
}

function slotFor(op, visa) {
  const recipient = keyFingerprint(publicKeyFromWire(visa.payload.receiverEncryptionKey, 'x25519'));
  const address = JSON.parse(fs.readFileSync(path.join(op.storage, 'addresses', recipient + '.json'), 'utf8'));
  assert.ok(op.identity.verifies(address));
  return path.join(op.storage, 'visits', address.payload.id);
}

function offerAt(op, slot) {
  return verifySignedRecord(JSON.parse(fs.readFileSync(path.join(slot, 'offer.json'), 'utf8')), op.identity.publicKey);
}

async function pairedStations(t) {
  const root = tempRoot(t);
  const roots = Object.fromEntries(['home', 'library', 'other'].map((name) => {
    const dir = path.join(root, name);
    openOperator(dir, { init: name[0].toUpperCase() + name.slice(1) });
    return [name, dir];
  }));
  const endpoint = (port) => 'http://127.0.0.1:' + port + '/';
  const peers = {
    home: peerRecord(openOperator(roots.home), endpoint(47101)),
    library: peerRecord(openOperator(roots.library), endpoint(47102)),
    other: peerRecord(openOperator(roots.other), endpoint(47103)),
  };

  // The Home owner saves a one-step plan and queues it before pairing, so the
  // run creates its Passport and checkpoint without contacting any peer.
  const plan = await operatorAction(roots.home, 'plan-save', { definition: {
    version: 1, name: 'Find rotation note', steps: [{ id: 'find', kind: 'search', input: INPUT }],
  } });
  const run = await operatorAction(roots.home, 'launch', { planId: plan.id, revision: plan.revision });
  await advanceOperatorRun(openOperator(roots.home), 'runs', run.id);
  await operatorAction(roots.home, 'retry', { id: run.id });

  for (const peer of [peers.home, peers.other]) await operatorAction(roots.library, 'pair', { peer, verifiedPin: peer.pin });
  await operatorAction(roots.home, 'pair', { peer: peers.library, verifiedPin: peers.library.pin });
  await operatorAction(roots.other, 'pair', { peer: peers.library, verifiedPin: peers.library.pin });
  const folder = path.join(root, 'approved-library');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'rotation.txt'), 'Synthetic note: the backup rotation runs every Wednesday.\n');
  await operatorAction(roots.library, 'approve', { id: SEARCH, folder, owners: [peers.home.pin] });

  const home = openOperator(roots.home);
  const library = openOperator(roots.library);
  const other = openOperator(roots.other);
  const station = openSlot(home, 'runs', run.id, home.config().folder);
  assert.ok(station.has('checkpoint.json'));
  const travel = localTravel(station);
  const retryId = readSlot(station, 'operator-retry').id;
  const { offer } = await exchange(home, library, 'discover', {});
  const binding = { digest: plan.digest, step: 'find' };
  const negotiate = (retryId) => exchange(home, library, 'negotiate', {
    travel, missionId: run.id, capability: SEARCH, input: INPUT, offer, plan: binding, ...(retryId ? { retryId } : {}),
  });
  return { home, library, other, run, retryId, negotiate };
}

test('cancelling a retried reservation closes only the retried Visa, and repeats are stable', { timeout: 30000 }, async (t) => {
  const { home, library, other, run, retryId, negotiate } = await pairedStations(t);
  const first = await negotiate();
  const retried = await negotiate(retryId);
  assert.equal(first.status, 'approved');
  assert.equal(retried.status, 'approved');
  assert.notEqual(recordDigest(first.visa), recordDigest(retried.visa));
  assert.equal(recordDigest(first.visa.payload.capability), recordDigest(retried.visa.payload.capability));
  assert.equal(first.visa.payload.capability.missionId, run.id);

  const firstSlot = slotFor(library, first.visa);
  const retriedSlot = slotFor(library, retried.visa);
  assert.notEqual(firstSlot, retriedSlot);
  const firstFiles = ['offer.json', 'operator-visit.json', 'visit-key.pem'].map((name) => fs.readFileSync(path.join(firstSlot, name)));

  // A different paired Station cannot cancel the Home Station's Visa.
  await assert.rejects(exchange(other, library, 'cancel-visit', { visa: retried.visa }), { code: 'TRUST' });
  assert.equal(offerAt(library, retriedSlot).type, 'offer');

  assert.deepEqual(await exchange(home, library, 'cancel-visit', { visa: retried.visa }), { status: 'closing' });
  const closed = offerAt(library, retriedSlot);
  assert.equal(closed.type, 'closed-offer');
  assert.equal(recordDigest(closed.visa), recordDigest(retried.visa));
  const closure = verifySignedRecord(closed.closure, library.identity.publicKey);
  assert.equal(closure.type, 'visit-closure');
  assert.equal(closure.visaId, recordDigest(retried.visa));
  assert.equal(closure.senderPublicKey, home.identity.publicKeyB64);

  // The original reservation is byte-for-byte unchanged and still reservable.
  const after = ['offer.json', 'operator-visit.json', 'visit-key.pem'].map((name) => fs.readFileSync(path.join(firstSlot, name)));
  after.forEach((bytes, index) => assert.ok(bytes.equals(firstFiles[index])));
  assert.equal(offerAt(library, firstSlot).type, 'offer');
  assert.equal(recordDigest((await negotiate()).visa), recordDigest(first.visa));

  // Repeating the cancellation keeps the same signed closure.
  const closedBytes = fs.readFileSync(path.join(retriedSlot, 'offer.json'));
  assert.deepEqual(await exchange(home, library, 'cancel-visit', { visa: retried.visa }), { status: 'closing' });
  assert.ok(fs.readFileSync(path.join(retriedSlot, 'offer.json')).equals(closedBytes));
  await assert.rejects(negotiate(retryId), { code: 'VISA_CLOSED' });
  assert.equal(offerAt(library, firstSlot).type, 'offer');

  // A reservation from the normal allocator still cancels under its own Visa.
  assert.deepEqual(await exchange(home, library, 'cancel-visit', { visa: first.visa }), { status: 'closing' });
  const original = offerAt(library, firstSlot);
  assert.equal(original.type, 'closed-offer');
  assert.equal(verifySignedRecord(original.closure, library.identity.publicKey).visaId, recordDigest(first.visa));
  assert.ok(fs.readFileSync(path.join(retriedSlot, 'offer.json')).equals(closedBytes));
});
