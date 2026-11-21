import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createModel } from '../src/model.js';
import { DEFAULT_CONTROLLER, DEFAULT_FOLDER, openStation } from '../src/station.js';
import { withStationLock } from '../src/station-lock.js';
import { exportPassport, issueVisa } from '../src/travel.js';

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
    const colon = line.indexOf(': ');
    return [line.slice(0, colon), line.slice(colon + 2)];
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
