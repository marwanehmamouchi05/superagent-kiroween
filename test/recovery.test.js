import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import test from 'node:test';
import { keyFingerprint } from '../src/bridge-crypto.js';
import { createLighthouseServer } from '../src/lighthouse.js';
import { lighthouseRequest } from '../src/lighthouse-wire.js';
import { buildRecoveryPlan, prepareStandby } from '../src/recovery-policy.js';
import { pulseRecovery, recover, releaseRecovery } from '../src/recovery.js';
import { openStation } from '../src/station.js';

function sandbox(t) {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(parent, 'superagent-recovery-')));
  t.after(() => {
    assert.equal(path.dirname(root), parent);
    assert.match(path.basename(root), /^superagent-recovery-/);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

async function lab(t, { job, model, ownerPins } = {}) {
  const root = sandbox(t);
  let now = Date.now();
  const stateDir = path.join(root, 'ledger');
  const service = createLighthouseServer({ stateDir, now: () => now, ownerPins });
  service.server.listen(0, '127.0.0.1');
  await once(service.server, 'listening');
  t.after(async () => {
    if (!service.server.listening) return;
    const closed = once(service.server, 'close');
    service.server.close();
    service.server.closeAllConnections();
    await closed;
  });

  const sourceNotes = path.join(root, 'source-notes');
  const backupNotes = path.join(root, 'backup-notes');
  fs.mkdirSync(sourceNotes);
  fs.mkdirSync(backupNotes);
  fs.writeFileSync(path.join(sourceNotes, '01-first.txt'), 'Source finished this note.');
  fs.writeFileSync(path.join(sourceNotes, '02-second.txt'), 'Unfinished note.');
  fs.writeFileSync(path.join(backupNotes, '02-second.txt'), 'Standby finished this note.');
  const source = openStation({ stateDir: path.join(root, 'source'), folder: sourceNotes, model });
  const backup = openStation({ stateDir: path.join(root, 'standby'), folder: backupNotes, model });
  const offer = prepareStandby(backup, {
    pin: keyFingerprint(source.publicKey), job, out: path.join(root, 'standby.json'),
  });
  const remote = { endpoint: `http://127.0.0.1:${service.server.address().port}/`, pin: service.pin };
  const plan = buildRecoveryPlan(source, {
    ...remote, standbyFile: offer.standbyFile, standbyPin: offer.stationFingerprint, leaseMs: 2000, job,
  });
  return { root, stateDir, remote, source, backup, plan, elapse: (ms) => { now += ms; }, server: service.server };
}

test('the standby restores an encrypted checkpoint and retires the previous Station when it returns', async (t) => {
  const { root, stateDir, remote, source, backup, plan, elapse } = await lab(t);
  const first = await source.start({ recovery: plan, maxSteps: 1 });
  const options = { ...remote, agentId: first.agentId };
  const log = fs.readFileSync(path.join(stateDir, 'agent-' + first.agentId + '.json'), 'utf8');
  assert.ok(!log.includes('Source finished this note.'));
  assert.ok(!log.includes('PRIVATE KEY'));
  await assert.rejects(recover(backup, options), { code: 'ACTIVE' });
  assert.throws(() => source.openGate().run({ op: 'read', path: '02-second.txt' }), { code: 'RECOVERY' });
  const parked = path.join(root, 'offline-source');
  assert.equal(fs.realpathSync(source.dir), source.dir);
  assert.equal(path.dirname(parked), root);
  fs.renameSync(source.dir, parked);
  elapse(2001);
  const arrived = await recover(backup, options);
  assert.equal(arrived.agentId, first.agentId);
  assert.equal(arrived.missionId, first.missionId);
  assert.equal(arrived.completedSteps, 1);
  assert.equal(arrived.recoveryEpoch, 2);
  const completed = await backup.resume();
  assert.equal(completed.completedSteps, 2);
  const report = fs.readFileSync(path.join(backup.folder, 'REPORT.md'), 'utf8');
  assert.match(report, /Source finished this note\./);
  assert.match(report, /Standby finished this note\./);
  fs.renameSync(parked, source.dir);
  await assert.rejects(source.resume(), { code: 'FENCED' });
  assert.equal(source.inspect().status, 'retired');
  assert.equal(source.requireCheckpoint(source.loadPassport()).nextStep, 1);
  assert.equal((await recover(backup, options)).completedSteps, 2);
  assert.equal((await pulseRecovery(backup)).epoch, 2);
});

test('an unresolved file effect blocks standby activation and the original can finish it', async (t) => {
  const { remote, source, backup, plan, elapse } = await lab(t);
  const reportPath = path.join(source.folder, 'REPORT.md');
  fs.mkdirSync(reportPath);
  const initial = await source.start({ recovery: plan, maxSteps: 0 });
  await assert.rejects(source.resume({ maxSteps: 1 }), { code: 'VALIDATION' });
  elapse(3000);
  await assert.rejects(recover(backup, { ...remote, agentId: initial.agentId }), { code: 'UNCERTAIN' });
  assert.ok(!backup.has('arrival.json'));
  fs.rmdirSync(reportPath);
  const fixed = await source.resume({ maxSteps: 0 });
  assert.equal(fixed.completedSteps, 1);
  assert.match(fs.readFileSync(reportPath, 'utf8'), /Source finished this note/);
  elapse(2001);
  assert.equal((await recover(backup, { ...remote, agentId: initial.agentId })).completedSteps, 1);
});

test('the recovered Guard keeps the carried tool and policy', async (t) => {
  const { plan, source, backup, remote, elapse } = await lab(t, { job: 'guard' });
  fs.writeFileSync(path.join(backup.folder, 'approved-config.txt'), 'backup=disabled\n');
  const initial = await source.start({ recovery: plan, job: 'guard', suitcase: 'guard-audit', maxSteps: 0 });
  elapse(2200);
  const restored = await recover(backup, { ...remote, agentId: initial.agentId });
  assert.equal(restored.suitcase, 'guard-audit');
  const checked = await backup.resume();
  assert.equal(checked.receipt, 'Suitcase Guard alert. required setting differs: backup');
});

test('a late computation cannot commit after the standby claims a newer epoch', async (t) => {
  let entered;
  const observed = new Promise((resolve) => { entered = resolve; });
  let finish;
  const suspended = new Promise((resolve) => { finish = resolve; });
  const model = { profile: 'test-model', summarize: async () => {
    entered();
    await suspended;
    return 'A late result.';
  } };
  const { source, backup, plan, remote, elapse } = await lab(t, { model });
  const initial = await source.start({ recovery: plan, maxSteps: 0 });
  const work = assert.rejects(source.resume({ maxSteps: 1 }), { code: 'FENCED' });
  await observed;
  elapse(2001);
  const next = await recover(backup, { ...remote, agentId: initial.agentId });
  assert.equal(next.completedSteps, 0);
  finish();
  await work;
  assert.ok(source.has('unsent-checkpoint.json'));
  assert.ok(!source.has('REPORT.md'));
  assert.equal(backup.inspect().completedSteps, 0);
});

test('a Lighthouse outage pauses new work and a restarted server retains the checkpoint', async (t) => {
  const { stateDir, remote, source, plan, server } = await lab(t);
  const initial = await source.start({ recovery: plan, maxSteps: 0 });
  const port = server.address().port;
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
  await assert.rejects(source.resume({ maxSteps: 1 }), { code: 'LIGHTHOUSE_OFFLINE' });
  assert.equal(source.inspect().completedSteps, 0);
  const restarted = createLighthouseServer({ stateDir });
  restarted.server.listen(port, '127.0.0.1');
  await once(restarted.server, 'listening');
  t.after(async () => {
    const stopped = once(restarted.server, 'close');
    restarted.server.close();
    restarted.server.closeAllConnections();
    await stopped;
  });
  const saved = await lighthouseRequest(source, remote, initial.agentId, 'observe');
  assert.equal(saved.revision, 0);
  assert.equal(restarted.pin, remote.pin);
  assert.equal((await source.resume({ maxSteps: 1 })).completedSteps, 1);
});

test('a released resident moves to its only approved standby without waiting for lease expiry', async (t) => {
  const { remote, source, backup, plan, elapse } = await lab(t);
  const initial = await source.start({ recovery: plan, maxSteps: 1 });
  assert.equal((await releaseRecovery(source)).status, 'retired');
  const restored = await recover(backup, { ...remote, agentId: initial.agentId });
  assert.equal(restored.agentId, initial.agentId);
  assert.equal(restored.completedSteps, 1);
  elapse(6000);
  await assert.rejects(source.resume(), { code: 'DEPARTED' });
  assert.equal((await backup.resume()).completedSteps, 2);
});

test('the standby librarian retains lookup history and uses carried search code', async (t) => {
  const { root, remote, source, backup, plan, elapse } = await lab(t, { job: 'librarian' });
  fs.writeFileSync(path.join(source.folder, 'source.md'), 'The cobalt gasket assembly invoice.');
  fs.writeFileSync(path.join(backup.folder, 'sensor.md'), 'The frost sensor calibration target uses a blue LED.');
  const initial = await source.start({ recovery: plan, job: 'librarian' });
  const queried = await source.findFile({ query: 'cobalt gasket assembly invoice' });
  assert.equal(queried.receipt, 'Found source.md');
  elapse(2100);
  const restored = await recover(backup, { ...remote, agentId: initial.agentId });
  assert.equal(restored.suitcase, 'file-finder');
  assert.equal(restored.receipt, queried.receipt);
  const returned = path.join(root, 'returned.md');
  const found = await backup.findFile({ query: 'frost sensor calibration target', out: returned });
  assert.equal(found.pastMissions, 1);
  assert.equal(found.receipt, 'Found sensor.md');
  assert.equal(fs.readFileSync(returned, 'utf8'), 'The frost sensor calibration target uses a blue LED.');
});

test('an unauthorized owner cannot enroll an agent on a restricted Lighthouse', async (t) => {
  const { stateDir, source, plan } = await lab(t, { ownerPins: ['0'.repeat(64)] });
  await assert.rejects(source.start({ recovery: plan, maxSteps: 0 }), { code: 'TRUST' });
  assert.ok(!fs.readdirSync(stateDir).some((name) => name.startsWith('agent-')));
});

test('a checkpoint acknowledged by the Lighthouse survives failure of the local save', async (t) => {
  const { remote, source, backup, plan, elapse } = await lab(t);
  const started = await source.start({ recovery: plan, maxSteps: 0 });
  const write = source.writeCheckpoint.bind(source);
  source.writeCheckpoint = (cp) => {
    if (cp.nextStep === 1) throw new Error('test interrupted the local save');
    return write(cp);
  };
  await assert.rejects(source.resume({ maxSteps: 1 }), /test interrupted the local save/);
  assert.equal(source.inspect().completedSteps, 0);
  elapse(2001);
  const restored = await recover(backup, { ...remote, agentId: started.agentId });
  assert.equal(restored.completedSteps, 1);
  assert.equal((await backup.resume()).completedSteps, 2);
});
