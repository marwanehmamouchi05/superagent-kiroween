import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { verifyArchiveFile } from '../src/backup-archive.js';
import { findVerifiedBackup } from '../src/backup-mission.js';
import { verifyBackupOffer, verifyBackupResult } from '../src/backup-records.js';
import { answerBackupRequest } from '../src/backup-station.js';
import { keyFingerprint } from '../src/bridge-crypto.js';
import { resolveBridgeVisit } from '../src/bridge-delivery.js';
import { createBridgeInboxServer } from '../src/bridge-inbox-wire.js';
import { recordDigest, verifyCustody } from '../src/custody.js';
import { openStation, publicKeyFromWire } from '../src/station.js';
import { closeVisa, localTravel, prepareDeparture, requireVisa } from '../src/travel.js';

const demo = fileURLToPath(new URL('../scripts/backup-routing-demo.mjs', import.meta.url));
const project = 'test-project';

function lab(t) {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(parent, 'superagent-backup-test-')));
  t.after(() => {
    assert.equal(path.dirname(root), parent);
    assert.equal(fs.realpathSync(root), root);
    assert.match(path.basename(root), /^superagent-backup-test-[^\\/]+$/);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return {
    path: (name) => path.join(root, name),
    station(name) {
      const folder = path.join(root, name + '-files');
      fs.mkdirSync(folder);
      const options = { stateDir: path.join(root, name), folder };
      return { options, station: openStation(options) };
    },
  };
}

for (const scenario of ['normal', 'offline', 'decline', 'mismatch']) {
  test(`the ${scenario} demo uses a single Passport and returns a signed local match`, { timeout: 20000 }, () => {
    const run = spawnSync(process.execPath, [demo, '--' + scenario], {
      encoding: 'utf8', timeout: 15000, windowsHide: true,
    });
    assert.equal(run.status, 0, run.stderr || run.error?.message);
    assert.ok(!run.stdout.includes('Private synthetic project snapshot'));
    const report = JSON.parse(run.stdout.trimEnd().split(/\r?\n/).at(-1).slice('RESULT '.length));
    const [home, catalog, preferred, mirror] = report.stations;
    const chosen = scenario === 'normal' ? preferred : mirror;
    assert.equal(report.status, 'verified');
    assert.equal(report.passport, recordDigest(report.passportRecord));
    const custody = verifyCustody(report.passportRecord, report.custody);
    assert.equal(keyFingerprint(publicKeyFromWire(custody.holder, 'ed25519')), home.pin);
    const holders = report.custody.map(({ payload }) => keyFingerprint(publicKeyFromWire(payload.to, 'ed25519')));
    const visits = scenario === 'mismatch' ? [catalog, home, preferred, home, mirror, home] : [catalog, home, chosen, home];
    assert.deepEqual(holders, visits.map(({ pin }) => pin));
    const proof = verifyBackupResult(report.result, {
      agentId: report.agentId, missionId: report.missionId, passport: report.passport,
    });
    assert.equal(keyFingerprint(publicKeyFromWire(proof.station, 'ed25519')), chosen.pin);
    assert.equal(proof.matched, true);
    assert.equal(proof.scope.report, 'match-only');
    assert.equal(proof.observed, undefined);
    const manifest = verifyBackupResult(report.findings[0], { agentId: report.agentId, missionId: report.missionId });
    assert.equal(proof.scope.expected, manifest.backups[0].expected);
    const grant = report.visas.find(({ record }) => recordDigest(record) === proof.permit);
    assert.equal(grant.decision, 'narrowed');
    const terms = requireVisa(grant.record, publicKeyFromWire(proof.station, 'ed25519'));
    assert.deepEqual(terms.ops, ['backup-verify']);
    assert.deepEqual(terms.backup.scope, proof.scope);
    assert.equal(terms.backup.passport, report.passport);
    assert.equal(terms.backup.missionId, report.missionId);
    if (scenario === 'offline' || scenario === 'decline') {
      assert.equal(report.routes.find(({ pin, status }) => pin === preferred.pin && status !== 'selected').status,
        scenario === 'offline' ? 'offline' : 'declined');
    }
    if (scenario === 'mismatch') {
      assert.equal(report.findings[1].payload.matched, false);
      assert.notEqual(report.findings[1].payload.permit, proof.permit);
    }
  });
}

function makeCatalogTerms(home, catalog, cp) {
  const owner = { pin: keyFingerprint(home.publicKey), endpoint: 'http://127.0.0.1:1/' };
  const policy = { project, operation: 'catalog', owners: [owner], minutes: 2, backups: [] };
  const { offer } = answerBackupRequest(catalog, policy, { action: 'discover', project });
  const scope = { project, operation: 'catalog' };
  const request = home.sign({
    type: 'backup-visa-request', version: 1, travel: localTravel(home),
    missionId: cp.missionId, scope, offer,
  });
  const decision = answerBackupRequest(catalog, policy, { action: 'negotiate', project, request });
  return { policy, offer, request, visa: decision.visa };
}

function setPending(home, cp, visa, trust) {
  return home.writeCheckpoint({
    ...cp, backup: { version: 1, project, trust, routes: [], results: [], visas: [{ record: visa, decision: 'approved' }], pending: visa },
  });
}

test('forged, expired, and wrong-mission backup grants leave the source active', async (t) => {
  const root = lab(t);
  const { station: home } = root.station('home');
  const { station: catalog } = root.station('catalog');
  await home.start({ job: 'backup-finder' });
  const cp = home.requireCheckpoint(home.loadPassport());
  const { visa, offer, policy, request } = makeCatalogTerms(home, catalog, cp);
  const pin = keyFingerprint(catalog.publicKey);
  const expired = new Date(Date.now() - 1).toISOString();
  const withMission = { ...visa.payload, backup: { ...visa.payload.backup, missionId: randomUUID() } };
  assert.throws(() => requireVisa({ ...visa, payload: withMission }, catalog.publicKey), { code: 'BAD_SIGNATURE' });
  const expiredVisa = catalog.sign({ ...visa.payload, expiresAt: expired });
  assert.throws(() => requireVisa(expiredVisa, catalog.publicKey), { code: 'VISA' });
  assert.throws(() => verifyBackupOffer(catalog.sign({ ...offer.payload, expiresAt: expired }), catalog.publicKey, {
    station: catalog.publicKeyB64, project,
  }), { code: 'BACKUP_OFFER' });
  assert.throws(() => answerBackupRequest(catalog, { ...policy, owners: [] }, { action: 'negotiate', project, request }),
    { code: 'BACKUP_POLICY' });
  const wrongVisa = catalog.sign(withMission);
  setPending(home, cp, wrongVisa, '0'.repeat(64));
  assert.throws(() => prepareDeparture(home, { record: wrongVisa, pin }), { code: 'VISA' });
  assert.equal(home.departure(), undefined);
  assert.equal(home.requireCheckpoint(home.loadPassport()).missionId, cp.missionId);
});

test('the router keeps a prepared handoff fenced until the exact signed closure arrives', { timeout: 10000 }, async (t) => {
  const root = lab(t);
  const { station: home, options } = root.station('home');
  const { station: primary } = root.station('primary');
  const { station: alternate } = root.station('alternate');
  await home.start({ job: 'backup-finder' });
  const cp = home.requireCheckpoint(home.loadPassport());
  const { visa, policy } = makeCatalogTerms(home, primary, cp);
  const primaryPin = keyFingerprint(primary.publicKey);
  const alternatePin = keyFingerprint(alternate.publicKey);
  let negotiations = 0;
  const inbox = createBridgeInboxServer({ stations: new Map([[alternatePin, {
    publicKey: alternate.publicKeyB64, sign: (payload) => alternate.sign(payload),
    receive: () => { throw new Error('No capsule should be routed to the alternate.'); },
    backup(message) {
      if (message.action === 'negotiate') negotiations += 1;
      return answerBackupRequest(alternate, policy, message);
    },
  }]]) });
  inbox.listen(0, '127.0.0.1');
  await once(inbox, 'listening');
  t.after(() => new Promise((resolve) => inbox.close(resolve)));
  const peers = [
    { pin: primaryPin, endpoint: 'http://127.0.0.1:1/' },
    { pin: alternatePin, endpoint: `http://127.0.0.1:${inbox.address().port}/` },
  ];
  const trusted = root.path('trusted.json');
  fs.writeFileSync(trusted, JSON.stringify(peers));
  setPending(home, cp, visa, recordDigest(peers));
  prepareDeparture(home, { record: visa, pin: primaryPin, bridgeEndpoint: peers[0].endpoint });
  const pending = await findVerifiedBackup(options, { project, trusted, seconds: 1 });
  assert.equal(pending.status, 'paused');
  assert.equal(pending.station, null);
  assert.equal(negotiations, 0);
  assert.throws(() => home.executionGrant(home.loadPassport()), { code: 'DEPARTED' });
  const closureFile = root.path('closure.json');
  closeVisa(primary, { out: closureFile });
  const restored = await resolveBridgeVisit(home, { pin: primaryPin, closureFile });
  assert.equal(restored.status, 'reclaimed');
  assert.equal(restored.missionId, cp.missionId);
  assert.equal(home.departure(), undefined);
});

test('the archive verifies actual bytes and enforces its file scope and expiry', async (t) => {
  const root = lab(t);
  const { options } = root.station('archive');
  const bytes = Buffer.alloc(128 * 1024 + 17, 0x61);
  const expected = createHash('sha256').update(bytes).digest('hex');
  fs.writeFileSync(path.join(options.folder, 'approved.gz'), bytes);
  fs.writeFileSync(root.path('outside.gz'), bytes);
  const expiry = new Date(Date.now() + 5000).toISOString();
  assert.deepEqual(await verifyArchiveFile(options.folder, 'approved.gz', expected, expiry), { matches: true, observed: expected });
  await assert.rejects(verifyArchiveFile(options.folder, '../outside.gz', expected, expiry), { code: 'BACKUP_FILE' });
  await assert.rejects(verifyArchiveFile(options.folder, 'approved.gz', expected, new Date(0).toISOString()), { code: 'VISA' });
});
