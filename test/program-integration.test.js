import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { listenFramehouse } from '../examples/framehouse/server.js';
import { createModel } from '../src/model.js';
import { grantResidentProgram, interactWithProgram } from '../src/program-access.js';
import { runProgram } from '../src/program-work.js';
import { authorizeModelDispatch, importRequestedModel, naturalize, offerModel, requestModel } from '../src/settlement.js';
import { openStation } from '../src/station.js';
import { arrive, depart, exportPassport, issueVisa, reenter, returnHome } from '../src/travel.js';

async function lab(t) {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, 'superagent-program-'));
  const folder = path.join(root, 'workspace');
  fs.mkdirSync(folder);
  const app = await listenFramehouse({ folder });
  t.after(async () => {
    app.server.close();
    await app.closed;
    assert.equal(path.dirname(root), parent);
    assert.match(path.basename(root), /^superagent-program-/);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const state = async () => {
    const response = await fetch(app.url + '/state');
    assert.ok(response.ok);
    return response.json();
  };
  const play = async (body) => {
    const response = await fetch(app.url + '/play', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.ok(response.ok);
    return (await response.json()).game;
  };
  return { root, folder, app, state, play };
}

function visitFiles(root) {
  return {
    passportFile: path.join(root, 'passport.json'), visaFile: path.join(root, 'visa.json'),
    capsuleFile: path.join(root, 'capsule.json'),
  };
}

test('an admitted designer rearranges the live program and returns its receipt', async (t) => {
  const { root, folder, app, state } = await lab(t);
  const home = openStation({ stateDir: path.join(root, 'home'), folder });
  const guest = openStation({ stateDir: path.join(root, 'guest'), folder });
  const files = visitFiles(root);
  const started = await home.start({ job: 'interface-designer' });
  await assert.rejects(runProgram(home), { code: 'PROGRAM' });
  const { stationFingerprint: pin } = exportPassport(home, { out: files.passportFile });
  const terms = { passportFile: files.passportFile, pin, out: files.visaFile, suitcase: 'program-kit', returnOnExpiry: true };
  assert.throws(() => issueVisa(guest, terms), { code: 'PROGRAM' });
  const visa = issueVisa(guest, { ...terms, program: 'framehouse' });
  const record = JSON.parse(fs.readFileSync(files.visaFile, 'utf8'));
  assert.deepEqual(record.payload.program, app.binding);
  assert.equal(record.payload.program.secret, undefined);
  depart(home, { visaFile: files.visaFile, pin: visa.stationFingerprint, out: files.capsuleFile });
  assert.equal(arrive(guest, { capsuleFile: files.capsuleFile }).agentId, started.agentId);
  assert.equal((await state()).layout.view, 'timeline');

  const unauthorized = await fetch(app.url + '/superagent', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: 'interface-designer', kind: 'layout', instance: app.binding.instance, agentId: started.agentId }),
  });
  assert.equal(unauthorized.status, 403);
  await unauthorized.body.cancel();
  await assert.rejects(interactWithProgram(guest, guest.loadPassport(), 'staff-brief', {}, 0), { code: 'PROGRAM' });
  const applied = await runProgram(guest);
  assert.equal(applied.agentId, started.agentId);
  assert.equal(applied.applied, true);
  const changed = await state();
  assert.deepEqual(changed.layout, { view: 'reviews', scale: 'large', order: ['review', 'queue', 'systems'] });
  assert.equal(changed.layoutBy, started.agentId);
  assert.equal((await runProgram(guest)).applied, false);
  assert.equal((await state()).revision, changed.revision);

  guest.setAdmission('unsafe');
  await assert.rejects(runProgram(guest), { code: 'ADMISSION' });
  const returned = path.join(root, 'return.json');
  returnHome(guest, { out: returned });
  const restored = reenter(home, { capsuleFile: returned });
  assert.equal(restored.agentId, started.agentId);
  assert.match(restored.receipt, /Applied layout to framehouse/);
});

test('a visitor returns home when the approved application is replaced in transit', async (t) => {
  const { root, folder, state } = await lab(t);
  const home = openStation({ stateDir: path.join(root, 'home'), folder });
  const guest = openStation({ stateDir: path.join(root, 'guest'), folder });
  const files = visitFiles(root);
  const started = await home.start({ job: 'interface-designer' });
  const { stationFingerprint: pin } = exportPassport(home, { out: files.passportFile });
  const visa = issueVisa(guest, {
    passportFile: files.passportFile, pin, out: files.visaFile, suitcase: 'program-kit', program: 'framehouse', returnOnExpiry: true,
  });
  depart(home, { visaFile: files.visaFile, pin: visa.stationFingerprint, out: files.capsuleFile });
  const file = path.join(folder, 'program-registration.json');
  const registration = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...registration, instance: crypto.randomUUID() }));
  assert.equal(arrive(guest, { capsuleFile: files.capsuleFile }).status, 'paused');
  await assert.rejects(runProgram(guest), { code: 'PROGRAM' });
  assert.equal((await state()).layout.view, 'timeline');
  const returned = path.join(root, 'back.json');
  returnHome(guest, { out: returned });
  assert.equal(reenter(home, { capsuleFile: returned }).agentId, started.agentId);
});

test('the SuperAgent rival catches the same courier that escapes the classic rival', async (t) => {
  const { root, folder, play, state } = await lab(t);
  const station = openStation({ stateDir: path.join(root, 'station'), folder });
  const { agentId } = await station.start({ job: 'game-rival' });
  grantResidentProgram(station, { program: 'framehouse', approved: true });
  const route = [
    { x: 0, y: 1 }, { x: 0, y: 2 }, { x: 0, y: 3 }, { x: 0, y: 4 },
    { x: 1, y: 4 }, { x: 2, y: 4 }, { x: 3, y: 4 }, { x: 4, y: 4 },
  ];
  for (const to of route) await play({ action: 'move', to });
  const classic = (await state()).game;
  assert.equal(classic.result, 'escaped');
  assert.equal(classic.moves, route.length);

  await play({ action: 'reset', mode: 'superagent' });
  for (const to of route) {
    await play({ action: 'move', to });
    await runProgram(station);
    if ((await state()).game.result) break;
  }
  const visitor = (await state()).game;
  assert.equal(visitor.result, 'caught');
  assert.ok(visitor.moves < classic.moves);
  assert.ok(visitor.agentTurns > 1);
  assert.equal(visitor.lastRival.agentId, agentId);
  assert.equal(station.readCheckpoint().history.length, visitor.agentTurns - 1);
});

test('a studio citizen keeps the program grant and reports live health through its local model', async (t) => {
  const { root, folder, state } = await lab(t);
  const asset = path.join(root, 'approved.gguf');
  const weightsBytes = Buffer.from('GGUF synthetic program settlement test');
  fs.writeFileSync(asset, weightsBytes);
  const inputs = [];
  const model = createModel({
    local: true,
    environment: {
      SUPERAGENT_MODEL_ENDPOINT: 'http://127.0.0.1:11442/v1/chat/completions',
      SUPERAGENT_MODEL_NAME: 'studio-test',
      SUPERAGENT_MODEL_DIGEST: crypto.createHash('sha256').update(weightsBytes).digest('hex'),
    },
    async fetchImpl(_url, request) {
      inputs.push(JSON.parse(request.body).messages[1].content);
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'Check the studio service list.' } }] }) };
    },
  });
  const home = openStation({ stateDir: path.join(root, 'host'), folder, model });
  const config = { stateDir: path.join(root, 'studio'), folder, model };
  const studio = openStation(config);
  const started = await home.start({ job: 'studio-governor' });
  const files = visitFiles(root);
  const { stationFingerprint: pin } = exportPassport(home, { out: files.passportFile });
  const visa = issueVisa(studio, {
    passportFile: files.passportFile, pin, out: files.visaFile, suitcase: 'program-kit',
    program: 'framehouse', settlement: true, returnOnExpiry: true,
  });
  const offerFile = path.join(root, 'offer.json');
  const requestFile = path.join(root, 'request.json');
  offerModel(home, { asset, pin: visa.stationFingerprint, out: offerFile, memoryMiB: 1 });
  depart(home, { visaFile: files.visaFile, pin: visa.stationFingerprint, out: files.capsuleFile, settlement: true });
  arrive(studio, { capsuleFile: files.capsuleFile });
  const request = requestModel(studio, { offerFile, out: requestFile });
  await authorizeModelDispatch(home, { asset, offerFile, requestFile });
  fs.copyFileSync(asset, request.inboxFile);
  await importRequestedModel(studio);
  const citizenship = await naturalize(studio, { approved: true });
  assert.equal(citizenship.residence, 'standing');
  assert.equal(citizenship.agentId, started.agentId);
  assert.equal(citizenship.program, 'framehouse');
  t.mock.method(Date, 'now', () => Date.parse(visa.expiresAt) + 1);
  const reopened = openStation(config);
  assert.equal((await runProgram(reopened)).modelCalls, 1);
  assert.equal((await state()).brief.value.ready, 3);

  const exports = path.join(folder, 'export-queue.json');
  const held = path.join(folder, 'held-exports.json');
  fs.renameSync(exports, held);
  assert.equal((await runProgram(reopened)).applied, true);
  assert.deepEqual((await state()).brief.value.attention, [{ id: 'export-queue', status: 'down' }]);
  fs.renameSync(held, exports);
  assert.equal((await runProgram(reopened)).applied, true);
  assert.deepEqual((await state()).brief.value.attention, []);
  assert.equal((await state()).brief.agentId, started.agentId);
  assert.equal((await runProgram(reopened)).applied, false);
  assert.equal(inputs.length, 4);
  assert.deepEqual(JSON.parse(inputs[2]), { ready: 2, attention: [{ id: 'export-queue', status: 'down' }], pendingReviews: 2 });
});
