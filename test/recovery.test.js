import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { keyFingerprint, verifySignedRecord } from '../src/bridge-crypto.js';
import { connectBridge } from '../src/bridge-inbox-wire.js';
import { departOverBridge, inspectBridge, resendOverBridge, resolveBridgeVisit, returnOverBridge } from '../src/bridge-delivery.js';
import { createLighthouseServer } from '../src/lighthouse.js';
import { lighthouseRequest } from '../src/lighthouse-wire.js';
import { buildRecoveryPlan, prepareStandby } from '../src/recovery-policy.js';
import { pulseRecovery, readRecoveryFindings, reconcileRecovery, recover, releaseRecovery } from '../src/recovery.js';
import { authorizeTravel, synchronizeTravel } from '../src/recovery-travel.js';
import { openStation } from '../src/station.js';
import { closeVisa, exportPassport, issueVisa, localTravel, prepareDeparture, prepareReturn, readRecord } from '../src/travel.js';
import { closeWorkOrder, exportWorkIdentity, inviteWork, runWorkOrder } from '../src/work-orders.js';
import { collectWorkPlan, startWorkPlan } from '../src/work-plans.js';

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

function visitor(root, name) {
  const folder = path.join(root, `${name}-notes`);
  fs.mkdirSync(folder);
  for (const note of ['01-first.txt', '02-second.txt', '03-third.txt']) {
    fs.writeFileSync(path.join(folder, note), `Approved local note at ${name}.`);
  }
  return openStation({ stateDir: path.join(root, name), folder });
}

async function bridgeFor(t, root, stations) {
  const manifest = path.join(root, 'bridge-stations.json');
  fs.writeFileSync(manifest, JSON.stringify(stations.map((station) => ({ stateDir: station.dir, folder: station.folder }))));
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const child = spawn(process.execPath, [cli, 'bridge-listen', '--stations', manifest, '--port', '0'], { windowsHide: true });
  const exited = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  });
  let errors = '';
  child.stderr.on('data', (chunk) => { errors += chunk; });
  const lines = createInterface({ input: child.stdout });
  try {
    const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(10000) });
    assert.match(line, /^Bridge listening on http:\/\/127\.0\.0\.1:[0-9]+$/);
    return line.split(' ').at(-1);
  } catch (error) {
    throw new Error(`The Bridge did not start. ${errors}`, { cause: error });
  } finally {
    lines.close();
  }
}

function offerVisit(root, from, to, minutes, name) {
  const passportFile = path.join(root, `${name}-passport.json`);
  exportPassport(from, { out: passportFile });
  const visa = issueVisa(to, {
    passportFile, pin: keyFingerprint(from.publicKey), minutes, returnOnExpiry: true,
    out: path.join(root, `${name}-visa.json`),
  });
  return { visaFile: visa.visaFile, pin: visa.stationFingerprint };
}

test('a recovered coordinator collects two specialists’ signed work without the source Station', { timeout: 25000 }, async (t) => {
  const job = 'studio-governor';
  const { root, source, backup, plan, remote, elapse } = await lab(t, { job });
  const librarian = visitor(root, 'studio-library');
  const guard = visitor(root, 'studio-watch');
  fs.writeFileSync(path.join(librarian.folder, 'stable-export.txt'), 'The atlas animation export master stable reference.');
  const eventAt = new Date().toISOString();
  fs.writeFileSync(path.join(guard.folder, 'security.jsonl'), JSON.stringify({
    id: 'private-event-id', at: eventAt, type: 'privilege_granted', account: 'private-local-account',
  }) + '\n');
  const initial = await source.start({ job, recovery: plan, maxSteps: 0 });
  await librarian.start({ job: 'librarian', maxSteps: 0 });
  await guard.start({ job: 'log-guard', maxSteps: 0 });
  const endpoint = await bridgeFor(t, root, [librarian, guard]);
  const identityFile = path.join(root, 'coordinator.json');
  await exportWorkIdentity(source, { out: identityFile });
  const inputs = [[librarian, { query: 'atlas animation export master stable reference' }], [guard, {
    since: new Date(Date.parse(eventAt) - 30000).toISOString(), until: new Date(Date.parse(eventAt) + 30000).toISOString(),
  }]];
  const orders = [];
  for (const [worker, input] of inputs) {
    const invitation = path.join(root, `${worker.stationId}.json`);
    await inviteWork(worker, { passportFile: identityFile, pin: keyFingerprint(source.publicKey), endpoint, out: invitation, approved: true });
    orders.push({ invitation, input, pin: keyFingerprint(worker.publicKey) });
  }
  const manifest = path.join(root, 'studio-plan.json');
  fs.writeFileSync(manifest, JSON.stringify({ orders }));
  const dispatched = await startWorkPlan(source, manifest);
  assert.equal(dispatched.status, 'pending');
  assert.equal(dispatched.orders.length, 2);
  assert.equal((await startWorkPlan(source, manifest)).planId, dispatched.planId);
  const [lookupOrder, auditOrder] = source.readCheckpoint().workPlan.tasks;
  const sendToGuard = await connectBridge(endpoint, guard.publicKey);
  await assert.rejects(sendToGuard({ direction: 'work', workId: auditOrder.id, capsule: lookupOrder.sealed }), { code: 'WORK_ORDER' });
  assert.equal((await runWorkOrder(librarian)).status, 'complete');
  const savedFinding = librarian.readCheckpoint().workResult;
  const localWork = librarian.file(`work-order-${savedFinding.id}.json`);
  const { finding: cached, ...queued } = librarian.readEnvelope(`work-order-${savedFinding.id}.json`, 'WORK_ORDER', 'test order').payload;
  fs.writeFileSync(localWork, JSON.stringify(librarian.sign({ ...queued, status: 'queued' })));
  assert.deepEqual(cached, savedFinding.finding);
  assert.equal((await runWorkOrder(openStation({ stateDir: librarian.dir, folder: librarian.folder }))).status, 'recorded');
  assert.deepEqual(librarian.readCheckpoint().workResult, savedFinding);

  guard.setAdmission('unsafe');
  await assert.rejects(runWorkOrder(guard), { code: 'ADMISSION' });
  guard.setAdmission('open');
  const offline = path.join(root, 'offline-coordinator');
  assert.equal(path.dirname(source.dir), root);
  assert.equal(fs.realpathSync(source.dir), source.dir);
  assert.equal(path.dirname(offline), root);
  fs.renameSync(source.dir, offline);
  elapse(2001);
  const recovered = await recover(backup, { ...remote, agentId: initial.agentId });
  assert.equal(recovered.missionId, initial.missionId);
  const partial = await collectWorkPlan(backup);
  assert.equal(partial.planId, dispatched.planId);
  assert.deepEqual(partial.orders.map(({ status }) => status), ['complete', 'pending']);
  assert.equal((await runWorkOrder(guard)).status, 'complete');
  const output = path.join(root, 'studio-findings.json');
  const complete = await collectWorkPlan(backup, { out: output });
  assert.equal(complete.status, 'complete');
  assert.equal(complete.agentId, initial.agentId);
  assert.equal(complete.missionId, initial.missionId);
  assert.deepEqual(verifySignedRecord(complete.orders[0].finding, librarian.publicKey).result.matches, ['stable-export.txt']);
  assert.deepEqual(verifySignedRecord(complete.orders[1].finding, guard.publicKey).result.incidents, [
    { rule: 'unapproved-privilege', severity: 'high', eventAt },
  ]);
  assert.doesNotMatch(fs.readFileSync(output, 'utf8'), /private-local-account|private-event-id|replyKey|sealed/);
  assert.equal((await runWorkOrder(librarian)).status, 'idle');
  assert.equal((await runWorkOrder(guard)).status, 'idle');
  assert.equal((await collectWorkPlan(backup, { out: output })).reportFile, output);

  const restoredIdentity = path.join(root, 'coordinator-standby.json');
  assert.equal((await exportWorkIdentity(backup, { out: restoredIdentity })).agentId, initial.agentId);
  const invitation = path.join(root, 'new-invitation.json');
  const approved = await inviteWork(librarian, {
    passportFile: restoredIdentity, pin: keyFingerprint(backup.publicKey), endpoint, out: invitation, approved: true,
  });
  await closeWorkOrder(librarian, { id: approved.id, approved: true });
  fs.writeFileSync(manifest, JSON.stringify({ orders: [{ ...orders[0], invitation }] }));
  const closed = await startWorkPlan(backup, manifest);
  assert.equal(closed.status, 'finished-with-closures');
  assert.equal(closed.orders[0].status, 'closed');
  assert.ok(backup.has(`work-report-${dispatched.planId}.json`));
});

test('a protected Passport visits three Stations and unwinds each signed return', { timeout: 20000 }, async (t) => {
  const { root, source, backup, plan, remote } = await lab(t);
  fs.writeFileSync(path.join(source.folder, '03-third.txt'), 'A third approved note.');
  const first = visitor(root, 'first-visit');
  const second = visitor(root, 'second-visit');
  const third = visitor(root, 'third-visit');
  const endpoint = await bridgeFor(t, root, [source, first, second, third]);
  const started = await source.start({ recovery: plan, maxSteps: 0 });
  const destinations = [first, second, third];
  for (const [index, target] of destinations.entries()) {
    const from = index === 0 ? source : destinations[index - 1];
    const visa = offerVisit(root, from, target, 45 - index * 10, `visit-${index}`);
    if (index === 1) {
      const departure = prepareDeparture(from, {
        record: readRecord(visa.visaFile), pin: visa.pin, bridgeEndpoint: endpoint,
        recoveryView: await synchronizeTravel(from),
      });
      await authorizeTravel(from);
      const send = await connectBridge(endpoint, target.publicKey);
      assert.equal((await send({ direction: 'visit', capsule: departure.sealed })).arrivalStatus, 'admitted');
      assert.equal(inspectBridge(from).handoffStatus, 'awaiting-receipt');
    } else {
      assert.equal((await departOverBridge(from, { ...visa, endpoint })).arrivalStatus, 'admitted');
    }
    await assert.rejects(from.resume(), { code: 'DEPARTED' });
    const advanced = await target.resume({ maxSteps: 1 });
    assert.equal(advanced.agentId, started.agentId);
    assert.equal(advanced.completedSteps, index + 1);
    if (index === 1) {
      assert.equal((await resendOverBridge(from, { endpoint })).arrivalStatus, 'recorded');
      assert.equal(target.inspect().completedSteps, 2);
    }
  }
  await assert.rejects(recover(backup, { ...remote, agentId: started.agentId }), { code: 'ACTIVE' });
  for (const [target, prior] of [[third, second], [second, first], [first, source]]) {
    target.setAdmission('unsafe');
    if (target === third) {
      const capsule = prepareReturn(target, {
        bridgeEndpoint: endpoint, recoveryView: await synchronizeTravel(target, { returning: true }),
      });
      await authorizeTravel(target);
      const send = await connectBridge(endpoint, prior.publicKey);
      assert.equal((await send({ direction: 'return', capsule })).arrivalStatus, 'restored');
      assert.equal(inspectBridge(target).handoffStatus, 'awaiting-receipt');
      assert.equal((await resendOverBridge(target, { endpoint })).arrivalStatus, 'recorded');
    } else {
      assert.equal((await returnOverBridge(target, { endpoint })).arrivalStatus, 'restored');
    }
    assert.equal(prior.inspect().completedSteps, 3);
    await assert.rejects(target.resume(), { code: 'DEPARTED' });
  }
  assert.equal(localTravel(source).hops.length, 6);
  assert.equal((await source.resume()).agentId, started.agentId);
});

test('closing an undelivered onward Visa restores the previous visitor checkpoint', { timeout: 20000 }, async (t) => {
  const { root, source, plan, remote } = await lab(t);
  const first = visitor(root, 'parent-visitor');
  const second = visitor(root, 'closed-visitor');
  const endpoint = await bridgeFor(t, root, [source, first, second]);
  const started = await source.start({ recovery: plan, maxSteps: 0 });
  await departOverBridge(source, { ...offerVisit(root, source, first, 40, 'parent'), endpoint });
  assert.equal((await first.resume({ maxSteps: 1 })).completedSteps, 1);
  const onward = offerVisit(root, first, second, 20, 'closure');
  prepareDeparture(first, {
    record: readRecord(onward.visaFile), pin: onward.pin, bridgeEndpoint: endpoint,
    recoveryView: await synchronizeTravel(first),
  });
  await authorizeTravel(first);
  const closureFile = path.join(root, 'closure-proof.json');
  closeVisa(second, { out: closureFile });
  assert.equal((await resolveBridgeVisit(first, { closureFile })).status, 'reclaimed');
  assert.equal((await first.resume({ maxSteps: 1 })).completedSteps, 2);
  const authority = await lighthouseRequest(first, remote, started.agentId, 'observe');
  assert.equal(authority.holder, first.publicKeyB64);
  assert.equal(authority.trip.status, 'admitted');
  assert.equal(authority.lastTrip.status, 'cancelled');
  assert.equal(second.has('arrival.json'), false);
});

test('one Bridge admits two distinct Passports simultaneously and rejects a misrouted capsule', { timeout: 20000 }, async (t) => {
  const root = sandbox(t);
  const originA = visitor(root, 'origin-a');
  const originB = visitor(root, 'origin-b');
  const guestA = visitor(root, 'guest-a');
  const guestB = visitor(root, 'guest-b');
  const identityA = (await originA.start({ maxSteps: 0 })).agentId;
  const identityB = (await originB.start({ maxSteps: 0 })).agentId;
  const optionsA = offerVisit(root, originA, guestA, 30, 'flight-a');
  const optionsB = offerVisit(root, originB, guestB, 30, 'flight-b');
  const endpoint = await bridgeFor(t, root, [guestA, guestB]);
  const receipts = await Promise.all([
    departOverBridge(originA, { ...optionsA, endpoint }),
    departOverBridge(originB, { ...optionsB, endpoint }),
  ]);
  assert.notEqual(identityA, identityB);
  assert.deepEqual(receipts.map((receipt) => receipt.agentId), [identityA, identityB]);
  const sendToB = await connectBridge(endpoint, guestB.publicKey);
  await assert.rejects(sendToB({ direction: 'visit', capsule: originA.departure().payload.sealed }));
  const continued = await Promise.all([guestA.resume(), guestB.resume()]);
  assert.deepEqual(continued.map((mission) => mission.agentId), [identityA, identityB]);
  assert.deepEqual(continued.map((mission) => mission.completedSteps), [3, 3]);
});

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
  assert.equal((await reconcileRecovery(source)).status, 'reported');
  const findings = path.join(path.dirname(backup.dir), 'findings.json');
  assert.equal((await readRecoveryFindings(backup, { out: findings })).completedSteps, 1);
  assert.match(fs.readFileSync(findings, 'utf8'), /A late result/);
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
