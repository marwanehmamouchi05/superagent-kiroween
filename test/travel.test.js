import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createModel } from '../src/model.js';
import { approveBirth, registerBirth } from '../src/birth.js';
import { openCapsule, sealCapsule } from '../src/bridge-crypto.js';
import { DEFAULT_CONTROLLER, DEFAULT_FOLDER, openStation, publicKeyFromWire } from '../src/station.js';
import { authorizeModelDispatch, importRequestedModel, naturalize, offerModel, requestModel } from '../src/settlement.js';
import { withStationLock } from '../src/station-lock.js';
import { arrive, depart, exportPassport, issueVisa, reenter, returnHome } from '../src/travel.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function sandbox(t) {
  const tempParent = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tempParent, 'superagent-travel-')));
  assert.match(path.relative(tempParent, root), /^superagent-travel-[^\\/]+$/);
  t.after(() => {
    assert.equal(fs.realpathSync(root), root);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function run(command, stateDir, folder, ...options) {
  return spawnSync(process.execPath, [CLI, command, '--state-dir', stateDir, '--folder', folder, ...options], {
    encoding: 'utf8',
  });
}

function success(result) {
  assert.equal(result.status, 0, result.stderr);
  return Object.fromEntries(result.stdout.trim().split(/\r?\n/).map((line) => {
    const colon = line.indexOf(':');
    return [line.slice(0, colon), line.slice(colon + 1).trimStart()];
  }));
}

function denied(result, code) {
  assert.notEqual(result.status, 0, result.stdout);
  assert.ok(result.stderr.includes('[' + code + ']'), result.stderr);
}

test('planned travel preserves identity and work after the source becomes unavailable', (t) => {
  const root = sandbox(t);
  const source = path.join(root, 'source');
  const destination = path.join(root, 'destination');
  const sourceNotes = path.join(root, 'source-notes');
  const destinationNotes = path.join(root, 'destination-notes');
  fs.cpSync(DEFAULT_FOLDER, sourceNotes, { recursive: true, filter: (src) => path.basename(src) !== 'REPORT.md' });
  fs.mkdirSync(destinationNotes);
  fs.writeFileSync(path.join(destinationNotes, '02-risks.txt'), 'Destination risk assessment\nAll notes are synthetic.\n');
  fs.writeFileSync(path.join(destinationNotes, '03-schedule.txt'), 'Destination delivery schedule\nReview on Friday.\n');
  const passportFile = path.join(root, 'passport-for-destination.json');
  const visaFile = path.join(root, 'visa-for-source.json');
  const capsule = path.join(root, 'capsule.json');
  const changedCapsule = path.join(root, 'damaged-capsule.json');

  const initial = success(run('start', source, sourceNotes, '--max-steps', '1'));
  assert.equal(initial.nextStep, '1');
  const passport = success(run('passport', source, sourceNotes, '--out', passportFile));
  denied(run('visa', destination, destinationNotes, '--passport', passportFile, '--pin', '0'.repeat(64), '--out', visaFile), 'TRUST');
  const visa = success(run('visa', destination, destinationNotes, '--passport', passportFile, '--pin', passport.stationFingerprint, '--out', visaFile));

  // The source stays fenced if it could not write the outgoing file.
  const departure = ['--visa', visaFile, '--pin', visa.stationFingerprint, '--out'];
  denied(run('depart', source, sourceNotes, ...departure, path.join(root, 'missing', 'capsule.json')), 'STORAGE');
  denied(run('resume', source, sourceNotes), 'DEPARTED');
  assert.equal(success(run('inspect', source, sourceNotes)).status, 'departed');
  success(run('depart', source, sourceNotes, ...departure, capsule));
  const retryBytes = fs.readFileSync(capsule);
  success(run('depart', source, sourceNotes, ...departure, capsule));
  assert.deepEqual(fs.readFileSync(capsule), retryBytes);
  assert.ok(!retryBytes.includes(Buffer.from('01-kickoff.txt')));
  assert.ok(!retryBytes.includes(Buffer.from('PRIVATE KEY')));

  const modified = JSON.parse(retryBytes.toString('utf8'));
  const wire = modified.payload.ciphertext;
  modified.payload.ciphertext = (wire.startsWith('A') ? 'B' : 'A') + wire.slice(1);
  fs.writeFileSync(changedCapsule, JSON.stringify(modified));
  denied(run('arrive', destination, destinationNotes, '--capsule', changedCapsule), 'BAD_SIGNATURE');
  assert.ok(!fs.existsSync(path.join(destination, 'arrival.json')));

  // An approved sender cannot substitute executable bytes even if it signs the capsule.
  const sourceStation = openStation({ stateDir: source, folder: sourceNotes, create: false });
  const visitorStation = openStation({ stateDir: destination, folder: destinationNotes, create: false });
  const visitorKey = crypto.createPrivateKey(fs.readFileSync(visitorStation.file('visit-key.pem')));
  const transferred = openCapsule(JSON.parse(retryBytes), visitorKey, sourceStation.publicKey);
  transferred.controller = Buffer.from('export const modifiedRelease = true;').toString('base64');
  const substituted = sealCapsule(
    transferred,
    publicKeyFromWire(JSON.parse(fs.readFileSync(visaFile)).payload.receiverEncryptionKey, 'x25519'),
    sourceStation.privateKey,
  );
  fs.writeFileSync(changedCapsule, JSON.stringify(substituted));
  denied(run('arrive', destination, destinationNotes, '--capsule', changedCapsule), 'IDENTITY');
  assert.ok(!visitorStation.has('arrival.json'));
  assert.ok(!visitorStation.has('visiting-controller.mjs'));
  assert.match(fs.readFileSync(visitorStation.file('denials.log'), 'utf8'), /Airport denied modified controller bytes/);

  // These are test-owned directories. Make the original state and notes
  // inaccessible at their original paths before the destination accepts.
  for (const directory of [source, sourceNotes]) {
    const actual = fs.realpathSync(directory);
    const parked = path.join(root, 'parked-' + path.basename(directory));
    assert.equal(path.dirname(actual), root);
    assert.equal(path.dirname(parked), root);
    fs.renameSync(actual, parked);
  }
  denied(run('arrive', destination, path.join(root, 'parked-source-notes'), '--capsule', capsule), 'VISA');
  const admitted = success(run('arrive', destination, destinationNotes, '--capsule', capsule));
  assert.equal(admitted.agentId, initial.agentId);
  assert.equal(admitted.missionId, initial.missionId);
  assert.equal(admitted.controllerDigest, initial.controllerDigest);
  assert.equal(admitted.completedSteps, '1');
  assert.notEqual(admitted.stationId, initial.stationId);
  assert.deepEqual(fs.readFileSync(path.join(destination, 'visiting-controller.mjs')), fs.readFileSync(DEFAULT_CONTROLLER));

  const station = openStation({ stateDir: destination, folder: destinationNotes, create: false });
  assert.throws(() => station.openGate().run({ op: 'read', path: '../passport-for-destination.json' }), (error) => error.code === 'OUT_OF_SCOPE');
  const completed = success(run('resume', destination, destinationNotes));
  assert.equal(completed.agentId, initial.agentId);
  assert.equal(completed.completedSteps, '3');
  assert.equal(completed.complete, 'true');
  const reportFile = path.join(destinationNotes, 'REPORT.md');
  const report = fs.readFileSync(reportFile, 'utf8');
  assert.equal((report.match(/<!-- mission:/g) ?? []).length, 3);
  assert.match(report, /01-kickoff\.txt/);
  assert.match(report, /Destination risk assessment/);
  assert.match(report, /Destination delivery schedule/);
  assert.equal(success(run('arrive', destination, destinationNotes, '--capsule', capsule)).completedSteps, '3');
  success(run('resume', destination, destinationNotes));
  assert.equal(fs.readFileSync(reportFile, 'utf8'), report);

  const expiresAt = JSON.parse(fs.readFileSync(visaFile, 'utf8')).payload.expiresAt;
  t.mock.method(Date, 'now', () => Date.parse(expiresAt) + 1);
  assert.throws(() => station.openGate().run({ op: 'list', path: '.' }), (error) => error.code === 'VISA');
});

test('concurrent CLI commands cannot both acquire a Station lock', async (t) => {
  const root = sandbox(t);
  const state = path.join(root, 'station');
  await withStationLock(state, async () => {
    await assert.rejects(withStationLock(state, () => assert.fail('duplicate owner')), (error) => error.code === 'BUSY');
  });
  assert.equal(await withStationLock(state, () => 'acquired'), 'acquired');
});

test('a configured model sees only approved note content and mismatched hosts deny the visit', async (t) => {
  const root = sandbox(t);
  const notes = path.join(root, 'notes');
  fs.mkdirSync(notes);
  fs.writeFileSync(path.join(notes, '01-project.txt'), 'Synthetic project note');
  const environment = {
    SUPERAGENT_MODEL_ENDPOINT: 'https://example.invalid/v1/chat/completions',
    SUPERAGENT_MODEL_NAME: 'fixture-model',
    SUPERAGENT_MODEL_API_KEY: 'synthetic-test-key',
  };
  let requests = 0;
  const model = createModel({
    enabled: true,
    environment,
    async fetchImpl(url, request) {
      requests += 1;
      assert.equal(url.href, environment.SUPERAGENT_MODEL_ENDPOINT);
      const body = JSON.parse(request.body);
      assert.equal(body.model, environment.SUPERAGENT_MODEL_NAME);
      assert.equal(body.messages[1].content, 'Synthetic project note');
      assert.equal(body.store, false);
      assert.ok(!Object.hasOwn(body, 'tools'));
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'Approved summary.' } }] }) };
    },
  });
  const source = path.join(root, 'source');
  const station = openStation({ stateDir: source, folder: notes, model });
  await station.start();
  assert.equal(requests, 1);
  assert.match(fs.readFileSync(path.join(notes, 'REPORT.md'), 'utf8'), /Approved summary/);

  const passportFile = path.join(root, 'passport.json');
  const passport = exportPassport(station, { out: passportFile });
  assert.ok(!fs.readFileSync(passportFile, 'utf8').includes(environment.SUPERAGENT_MODEL_API_KEY));
  const destination = openStation({ stateDir: path.join(root, 'destination'), folder: notes });
  assert.throws(() => issueVisa(destination, {
    passportFile,
    pin: passport.stationFingerprint,
    out: path.join(root, 'visa.json'),
  }), (error) => error.code === 'MODEL');
  assert.ok(!destination.has('offer.json'));
  await assert.rejects(openStation({ stateDir: source, folder: notes }).resume(), (error) => error.code === 'MODEL');
  assert.equal(requests, 1);
});

test('one-file Visa delivers once, denies birth, and returns to the original Station after expiry', async (t) => {
  const root = sandbox(t);
  const homeFolder = path.join(root, 'home-folder');
  const desktop = path.join(root, 'desktop');
  fs.mkdirSync(homeFolder);
  fs.mkdirSync(desktop);
  const home = openStation({ stateDir: path.join(root, 'home'), folder: homeFolder });
  const destination = openStation({ stateDir: path.join(root, 'visitor'), folder: desktop });
  const passportFile = path.join(root, 'passport.json');
  const visaFile = path.join(root, 'visa.json');
  const capsuleFile = path.join(root, 'outbound.json');
  const returnFile = path.join(root, 'return.json');
  const initial = await home.start({ job: 'delivery', maxSteps: 0 });
  const passport = exportPassport(home, { out: passportFile });
  const visa = issueVisa(destination, { passportFile, pin: passport.stationFingerprint, out: visaFile, returnOnExpiry: true });
  depart(home, { visaFile, pin: visa.stationFingerprint, out: capsuleFile });
  await assert.rejects(home.resume(), { code: 'DEPARTED' });
  const arrival = arrive(destination, { capsuleFile });
  assert.equal(arrival.agentId, initial.agentId);
  assert.equal(arrival.missionId, initial.missionId);
  assert.notEqual(arrival.stationId, initial.stationId);
  const gate = destination.openGate();
  assert.throws(() => gate.run({ op: 'birth', path: '.' }), { code: 'BIRTH' });
  assert.throws(() => gate.run({ op: 'create', path: 'different.txt', data: 'no' }), { code: 'OUT_OF_SCOPE' });
  assert.throws(() => gate.run({ op: 'list', path: '.' }), { code: 'GOVERNOR' });
  assert.throws(() => returnHome(destination, { out: returnFile }), { code: 'VISA' });
  const delivery = path.join(desktop, 'First SuperAgent Journey.txt');
  fs.writeFileSync(delivery, 'A pre-existing user file.');
  await assert.rejects(destination.resume(), { code: 'CONFLICT' });
  assert.equal(fs.readFileSync(delivery, 'utf8'), 'A pre-existing user file.');
  fs.unlinkSync(delivery);
  await destination.resume();
  const first = fs.readFileSync(delivery, 'utf8');
  assert.ok(first.includes(initial.agentId));
  assert.ok(first.includes(initial.missionId));
  await destination.resume();
  assert.equal(fs.readFileSync(delivery, 'utf8'), first);

  t.mock.method(Date, 'now', () => Date.parse(visa.expiresAt) + 1);
  assert.equal(destination.inspect().status, 'expired');
  await assert.rejects(destination.resume(), { code: 'VISA' });
  returnHome(destination, { out: returnFile });
  returnHome(destination, { out: returnFile });
  await assert.rejects(destination.resume(), { code: 'DEPARTED' });
  const returned = reenter(home, { capsuleFile: returnFile });
  assert.equal(returned.stationId, initial.stationId);
  assert.equal(returned.agentId, initial.agentId);
  assert.equal(returned.missionId, initial.missionId);
  assert.equal(returned.receipt, 'Created First SuperAgent Journey.txt');
  assert.equal(returned.complete, true);
  assert.deepEqual(reenter(home, { capsuleFile: returnFile }), returned);
  assert.equal((await home.resume()).status, 'complete');
  assert.deepEqual(fs.readdirSync(homeFolder), []);
});

test('an active visitor can hand off to a third Station using the same signed Passport', async (t) => {
  const root = sandbox(t);
  const home = openStation({ stateDir: path.join(root, 'home'), folder: DEFAULT_FOLDER });
  const middle = openStation({ stateDir: path.join(root, 'middle'), folder: DEFAULT_FOLDER });
  const end = openStation({ stateDir: path.join(root, 'end'), folder: DEFAULT_FOLDER });
  const initial = await home.start({ maxSteps: 0 });
  for (const [index, [from, to]] of [[home, middle], [middle, end]].entries()) {
    const passportFile = path.join(root, 'passport-' + index);
    const visaFile = path.join(root, 'visa-' + index);
    const capsuleFile = path.join(root, 'capsule-' + index);
    const passport = exportPassport(from, { out: passportFile });
    const visa = issueVisa(to, { passportFile, pin: passport.stationFingerprint, out: visaFile });
    depart(from, { visaFile, pin: visa.stationFingerprint, out: capsuleFile });
    const received = arrive(to, { capsuleFile });
    assert.equal(received.agentId, initial.agentId);
    assert.equal(received.missionId, initial.missionId);
    await assert.rejects(from.resume(), { code: 'DEPARTED' });
  }
  assert.equal(end.visit().hops.length, 2);
});

test('an occupied Station refuses a Visa and an unsafe visitor returns early with its history', async (t) => {
  const root = sandbox(t);
  const home = openStation({ stateDir: path.join(root, 'home'), folder: DEFAULT_FOLDER });
  const guest = openStation({ stateDir: path.join(root, 'guest'), folder: DEFAULT_FOLDER });
  const passportFile = path.join(root, 'passport');
  const visaFile = path.join(root, 'visa');
  const capsuleFile = path.join(root, 'capsule');
  const returnFile = path.join(root, 'return');
  const start = await home.start({ maxSteps: 0 });
  const { stationFingerprint: pin } = exportPassport(home, { out: passportFile });
  const offer = { passportFile, pin, out: visaFile, returnOnExpiry: true };
  guest.setAdmission('occupied');
  assert.throws(() => issueVisa(guest, offer), { code: 'ADMISSION' });
  guest.setAdmission('open');
  const visa = issueVisa(guest, offer);
  depart(home, { visaFile, pin: visa.stationFingerprint, out: capsuleFile });
  guest.setAdmission('unsafe');
  const received = arrive(guest, { capsuleFile });
  assert.equal(received.platform, process.platform);
  assert.equal(received.airportScreening, 'pinned-release-v1');
  assert.equal(received.status, 'paused');
  await assert.rejects(guest.resume(), { code: 'ADMISSION' });
  assert.ok(Date.now() < Date.parse(visa.expiresAt));
  returnHome(guest, { out: returnFile });
  guest.setAdmission('open');
  returnHome(guest, { out: returnFile });
  const returned = reenter(home, { capsuleFile: returnFile });
  assert.equal(returned.stationId, start.stationId);
  assert.equal(returned.agentId, start.agentId);
  assert.equal(returned.nextStep, start.nextStep);
});

test('a local inference profile follows verified weights across different loopback endpoints', async () => {
  const base = {
    SUPERAGENT_MODEL_ENDPOINT: 'http://127.0.0.1:11441/v1/chat/completions',
    SUPERAGENT_MODEL_NAME: 'qwen-test',
    SUPERAGENT_MODEL_DIGEST: 'a'.repeat(64),
  };
  const configured = createModel({
    local: true,
    environment: base,
    async fetchImpl(url, request) {
      assert.equal(url.href, base.SUPERAGENT_MODEL_ENDPOINT);
      assert.equal(request.redirect, 'error');
      assert.ok(!Object.hasOwn(request.headers, 'Authorization'));
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'Synthetic summary.' } }] }) };
    },
  });
  const differentEndpoint = createModel({
    local: true,
    environment: { ...base, SUPERAGENT_MODEL_ENDPOINT: 'http://localhost:11442/v1/chat/completions' },
  });
  const differentWeights = createModel({
    local: true,
    environment: { ...base, SUPERAGENT_MODEL_DIGEST: 'b'.repeat(64) },
  });
  assert.equal(configured.profile, differentEndpoint.profile);
  assert.notEqual(configured.profile, differentWeights.profile);
  assert.throws(() => createModel({
    local: true, environment: { ...base, SUPERAGENT_MODEL_ENDPOINT: 'http://example.invalid/v1/chat/completions' },
  }), { code: 'MODEL' });
  assert.equal(await configured.summarize('Synthetic note.'), 'Synthetic summary.');
});

test('a settlement visit requests an approved model and keeps identity after naturalization', async (t) => {
  const root = sandbox(t);
  const notes = path.join(root, 'guest-notes');
  fs.mkdirSync(notes);
  fs.cpSync(path.join(DEFAULT_FOLDER, '01-kickoff.txt'), path.join(notes, '01-kickoff.txt'));
  const asset = path.join(root, 'approved.gguf');
  const fakeModel = Buffer.from('GGUF synthetic model import fixture');
  fs.writeFileSync(asset, fakeModel);
  const weights = crypto.createHash('sha256').update(fakeModel).digest('hex');
  let running = false;
  const model = createModel({
    local: true,
    environment: {
      SUPERAGENT_MODEL_ENDPOINT: 'http://127.0.0.1:11442/v1/chat/completions',
      SUPERAGENT_MODEL_NAME: 'synthetic-model',
      SUPERAGENT_MODEL_DIGEST: weights,
    },
    async fetchImpl() {
      if (!running) throw new Error('offline');
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'Synthetic summary.' } }] }) };
    },
  });
  const home = openStation({ stateDir: path.join(root, 'home'), folder: notes, model });
  const guest = openStation({ stateDir: path.join(root, 'guest'), folder: notes, model });
  const passportFile = path.join(root, 'passport');
  const visaFile = path.join(root, 'visa');
  const capsuleFile = path.join(root, 'capsule');
  const offerFile = path.join(root, 'model-offer');
  const requestFile = path.join(root, 'model-request');
  const first = await home.start({ maxSteps: 0 });
  const { stationFingerprint: pin } = exportPassport(home, { out: passportFile });
  const visa = issueVisa(guest, { passportFile, pin, out: visaFile, settlement: true, returnOnExpiry: true });
  const departure = { visaFile, pin: visa.stationFingerprint, out: capsuleFile };
  assert.throws(() => depart(home, departure), { code: 'VISA' });
  offerModel(home, { asset, pin: visa.stationFingerprint, out: offerFile, memoryMiB: 1 });
  depart(home, { ...departure, settlement: true });
  arrive(guest, { capsuleFile });
  const request = requestModel(guest, { offerFile, out: requestFile });
  assert.equal(request.status, 'requested');
  assert.equal((await authorizeModelDispatch(home, { asset, requestFile, offerFile })).digest, weights);
  fs.copyFileSync(asset, request.inboxFile);
  assert.equal((await importRequestedModel(guest)).digest, weights);
  await assert.rejects(naturalize(guest, { approved: false }), { code: 'SETTLEMENT' });
  await assert.rejects(naturalize(guest, { approved: true }), { code: 'MODEL' });
  assert.ok(!guest.has('citizenship.json'));
  running = true;
  const settled = await naturalize(guest, { approved: true });
  assert.equal(settled.residence, 'standing');
  assert.equal(settled.citizenshipStation, guest.stationId);
  assert.equal(settled.agentId, first.agentId);
  assert.equal(settled.missionId, first.missionId);
  t.mock.method(Date, 'now', () => Date.parse(visa.expiresAt) + 1);
  assert.throws(() => returnHome(guest, { out: path.join(root, 'return') }), { code: 'VISA' });
  assert.equal((await guest.resume()).complete, true);
  await assert.rejects(home.resume(), { code: 'DEPARTED' });
});

test('birth needs the original owner and destination and places one inactive child in custody', async (t) => {
  const root = sandbox(t);
  const home = openStation({ stateDir: path.join(root, 'home'), folder: DEFAULT_FOLDER });
  const guest = openStation({ stateDir: path.join(root, 'guest'), folder: DEFAULT_FOLDER });
  const passportFile = path.join(root, 'passport');
  const visaFile = path.join(root, 'visa');
  const capsuleFile = path.join(root, 'capsule');
  const permitFile = path.join(root, 'birth-permit');
  const parent = await home.start({ maxSteps: 0 });
  const { stationFingerprint: pin } = exportPassport(home, { out: passportFile });
  const visa = issueVisa(guest, { passportFile, pin, out: visaFile });
  const birth = { destination: visa.stationFingerprint, job: 'guard', out: permitFile };
  assert.throws(() => approveBirth(home, birth), { code: 'BIRTH' });
  const offered = approveBirth(home, { ...birth, approved: true });
  depart(home, { visaFile, pin: visa.stationFingerprint, out: capsuleFile });
  arrive(guest, { capsuleFile });
  assert.throws(() => guest.openGate().run({ op: 'birth', path: '.' }), { code: 'BIRTH' });
  assert.throws(() => registerBirth(guest, { permitFile }), { code: 'BIRTH' });
  guest.setAdmission('occupied');
  assert.throws(() => registerBirth(guest, { approved: true, permitFile }), { code: 'BIRTH' });
  assert.ok(!guest.has('children'));
  guest.setAdmission('open');
  const born = registerBirth(guest, { approved: true, permitFile });
  assert.equal(born.parentAgentId, parent.agentId);
  assert.equal(born.childAgentId, offered.childAgentId);
  assert.notEqual(born.childAgentId, parent.agentId);
  assert.deepEqual(registerBirth(guest, { approved: true, permitFile }), born);
  const child = openStation({ stateDir: born.stateDir, create: false });
  assert.equal(child.loadPassport().lineage.parentAgentId, parent.agentId);
  assert.equal(child.loadPassport().job, 'guard');
  assert.ok(!child.has('residence-grant.json'));
  assert.ok(!child.has('governor-grant.json'));
  assert.ok(!child.has('checkpoint.json'));
});

test('completed mission history follows a resident on a later trip', async (t) => {
  const root = sandbox(t);
  const notes = path.join(root, 'notes');
  fs.mkdirSync(notes);
  fs.writeFileSync(path.join(notes, '01-notes.txt'), 'Synthetic history.');
  const home = openStation({ stateDir: path.join(root, 'home'), folder: notes });
  const guest = openStation({ stateDir: path.join(root, 'guest'), folder: notes });
  const previous = await home.start();
  const current = await home.start({ maxSteps: 0 });
  assert.equal(current.agentId, previous.agentId);
  assert.notEqual(current.missionId, previous.missionId);
  const passportFile = path.join(root, 'passport');
  const visaFile = path.join(root, 'visa');
  const capsuleFile = path.join(root, 'capsule');
  const { stationFingerprint: pin } = exportPassport(home, { out: passportFile });
  const visa = issueVisa(guest, { passportFile, pin, out: visaFile });
  depart(home, { visaFile, pin: visa.stationFingerprint, out: capsuleFile });
  assert.equal(arrive(guest, { capsuleFile }).pastMissions, 1);
  const [archived] = guest.readCheckpoint().history;
  assert.equal(archived.missionId, previous.missionId);
  assert.equal(archived.steps[0].note, '01-notes.txt');
});

test('a carried tool and its policy run on a Station with no local suitcase release', (t) => {
  const root = sandbox(t);
  const release = fileURLToPath(new URL('../', import.meta.url));
  const guestApp = path.join(root, 'guest-app');
  fs.mkdirSync(guestApp);
  for (const item of ['package.json', 'src', 'controller']) {
    fs.cpSync(path.join(release, item), path.join(guestApp, item), { recursive: true });
  }
  const source = path.join(root, 'source');
  const guest = path.join(root, 'guest');
  const folder = path.join(root, 'approved');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'approved-config.txt'), 'backup=disabled\n');
  const passportFile = path.join(root, 'passport.json');
  const visaFile = path.join(root, 'visa.json');
  const capsule = path.join(root, 'capsule.json');
  const badCapsule = path.join(root, 'modified.json');
  const guestRun = (command, ...options) => spawnSync(process.execPath, [
    path.join(guestApp, 'src', 'cli.js'), command, '--state-dir', guest, '--folder', folder, ...options,
  ], { encoding: 'utf8' });

  const born = success(run('start', source, folder, '--job', 'guard', '--suitcase', 'guard-audit', '--max-steps', '0'));
  const passport = success(run('passport', source, folder, '--out', passportFile));
  const approval = ['--passport', passportFile, '--pin', passport.stationFingerprint, '--out', visaFile];
  denied(guestRun('visa', ...approval), 'SUITCASE');
  const visa = success(guestRun('visa', ...approval, '--suitcase', 'guard-audit'));
  success(run('depart', source, folder, '--visa', visaFile, '--pin', visa.stationFingerprint, '--out', capsule));

  const primary = openStation({ stateDir: source, folder, create: false });
  const receiver = crypto.createPrivateKey(fs.readFileSync(path.join(guest, 'visit-key.pem')));
  const parsed = openCapsule(JSON.parse(fs.readFileSync(capsule, 'utf8')), receiver, primary.publicKey);
  parsed.suitcase.entries[1].content = Buffer.from('{"version":1,"required":{"backup":"disabled"}}').toString('base64');
  fs.writeFileSync(badCapsule, JSON.stringify(sealCapsule(parsed, crypto.createPublicKey(receiver), primary.privateKey)));
  denied(guestRun('arrive', '--capsule', badCapsule), 'SUITCASE');
  assert.ok(!fs.existsSync(path.join(guest, 'arrival.json')));
  assert.ok(!fs.existsSync(path.join(guestApp, 'suitcases')));
  const arrived = success(guestRun('arrive', '--capsule', capsule));
  assert.equal(arrived.agentId, born.agentId);
  assert.equal(arrived.suitcase, 'guard-audit');
  const result = success(guestRun('resume'));
  assert.equal(result.receipt, 'Suitcase Guard alert. required setting differs: backup');
  assert.equal(fs.readFileSync(path.join(folder, 'approved-config.txt'), 'utf8'), 'backup=disabled\n');
});

test('the travelling librarian finds and returns the actual file from a nested approved folder', (t) => {
  const root = sandbox(t);
  const source = path.join(root, 'source');
  const guest = path.join(root, 'guest');
  const docs = path.join(root, 'documents');
  const outsiders = path.join(root, 'other-files');
  fs.mkdirSync(path.join(docs, 'projects'), { recursive: true });
  fs.mkdirSync(outsiders);
  const contents = 'The copper lantern supplier paid a thirty percent deposit.\n';
  fs.writeFileSync(path.join(docs, 'projects', 'brief-03.md'), contents);
  fs.writeFileSync(path.join(docs, 'decoy.txt'), 'The copper lantern supplier will be paid after inspection.');
  fs.writeFileSync(path.join(docs, 'budget.csv'), 'material,deposit\nsteel,thirty percent\n');
  fs.writeFileSync(path.join(outsiders, 'elsewhere.txt'), 'Purple octagonal sundial experiment');
  fs.symlinkSync(outsiders, path.join(docs, 'outside-library'), process.platform === 'win32' ? 'junction' : 'dir');
  const passportFile = path.join(root, 'passport.json');
  const visaFile = path.join(root, 'visa.json');
  const capsule = path.join(root, 'capsule.json');
  const returned = path.join(root, 'returned.md');

  const initial = success(run('start', source, docs, '--job', 'librarian', '--suitcase', 'file-finder'));
  const passport = success(run('passport', source, docs, '--out', passportFile));
  const visa = success(run('visa', guest, docs, '--passport', passportFile, '--pin',
    passport.stationFingerprint, '--suitcase', 'file-finder', '--out', visaFile));
  success(run('depart', source, docs, '--visa', visaFile, '--pin', visa.stationFingerprint, '--out', capsule));
  success(run('arrive', guest, docs, '--capsule', capsule));
  const found = success(run('find', guest, docs, '--query',
    'Find the file where the copper lantern supplier paid a thirty percent deposit', '--out', returned));
  assert.equal(found.agentId, initial.agentId);
  assert.equal(found.missionId, initial.missionId);
  assert.equal(found.scannedFiles, '3');
  assert.match(found.matches, /^projects\/brief-03\.md/);
  assert.equal(fs.readFileSync(returned, 'utf8'), contents);
  const elsewhere = success(run('find', guest, docs, '--query', 'purple octagonal sundial experiment'));
  assert.equal(elsewhere.matches, '');
  assert.equal(elsewhere.pastMissions, '1');
});

test('a log guard returns signed alerts and earlier monitoring receipts to its original Station', async (t) => {
  const root = sandbox(t);
  const source = path.join(root, 'source-logs');
  const destination = path.join(root, 'destination-logs');
  fs.mkdirSync(source);
  fs.mkdirSync(destination);
  const home = openStation({ stateDir: path.join(root, 'source'), folder: source });
  const guest = openStation({ stateDir: path.join(root, 'destination'), folder: destination });
  const passportFile = path.join(root, 'passport.json');
  const visaFile = path.join(root, 'visa.json');
  const capsuleFile = path.join(root, 'capsule.json');
  const returnFile = path.join(root, 'return.json');
  const entry = (id, type) => JSON.stringify({ id, type, at: new Date().toISOString() }) + '\n';
  const events = path.join(destination, 'security.jsonl');

  const started = await home.start({ job: 'log-guard', maxSteps: 0 });
  fs.writeFileSync(path.join(source, 'security.jsonl'), entry('source-1', 'privilege_granted'));
  const local = await home.monitorLogs({ seconds: 1, pollMs: 100 });
  assert.equal(local.newlyReported, 1);
  const passport = exportPassport(home, { out: passportFile });
  const visa = issueVisa(guest, {
    passportFile, pin: passport.stationFingerprint, out: visaFile, suitcase: 'log-watch', returnOnExpiry: true,
  });
  depart(home, { visaFile, pin: visa.stationFingerprint, out: capsuleFile });
  assert.equal(arrive(guest, { capsuleFile }).agentId, started.agentId);
  assert.throws(() => guest.openGate().run({ op: 'read', path: 'security.jsonl' }), { code: 'GOVERNOR' });

  const reports = [];
  const watch = () => guest.monitorLogs({ seconds: 1, pollMs: 100, notify: (report) => reports.push(report) });
  fs.writeFileSync(events, entry('visit-1', 'integrity_changed') + '{"unfinished":');
  const first = await watch();
  assert.equal(first.newlyReported, 1);
  assert.equal(first.invalidLines, 0);
  fs.writeFileSync(events, entry('visit-1', 'integrity_changed') + entry('visit-2', 'privilege_granted'));
  const second = await watch();
  assert.equal(second.newlyReported, 1);
  assert.equal(second.securityAlerts, 3);
  assert.deepEqual(reports.map((report) => report.eventId), ['visit-1', 'visit-2']);
  assert.ok(reports.every((report) => report.stationId === guest.stationId));

  guest.setAdmission('unsafe');
  returnHome(guest, { out: returnFile });
  const returned = reenter(home, { capsuleFile: returnFile });
  assert.equal(returned.agentId, started.agentId);
  assert.equal(returned.missionId, second.missionId);
  assert.equal(returned.pastMissions, 2);
  const repeated = await home.monitorLogs({ seconds: 1, pollMs: 100 });
  assert.equal(repeated.newlyReported, 0);
  assert.equal(repeated.securityAlerts, 3);
  assert.equal(repeated.missionId, second.missionId);
  assert.deepEqual(home.readCheckpoint().alerts.map((report) => report.eventId), ['source-1', 'visit-1', 'visit-2']);
});
