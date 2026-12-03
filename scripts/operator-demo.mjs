#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createInterface as terminal } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { keyFingerprint } from '../src/bridge-crypto.js';
import { CATALOG, END_STATES, RESTORE, SEARCH, verifyCapabilityFinding } from '../src/capability-records.js';
import { recordDigest, verifyCustody } from '../src/custody.js';
import { operatorHistory, operatorVisits } from '../src/operator-run.js';
import { operatorAction } from '../src/operator-service.js';
import { openOperator, peerRecord } from '../src/operator-store.js';
import { verifyMissionRecord } from '../src/run-record.js';
import { openStation } from '../src/station.js';
import { exportRecord } from '../src/travel.js';
import { requireDemoLoopback } from './demo-loopback.mjs';

const CLI = fileURLToPath(new URL('../src/operator-cli.js', import.meta.url));
const LIGHTHOUSE = fileURLToPath(new URL('../src/lighthouse-cli.js', import.meta.url));
const PROJECT = 'kiroween';
const probe = { id: 'release', value: 'SQLite restore verified' };
const verifyPins = (peer) => peer.pin;

function processFor(script, args) {
  const child = spawn(process.execPath, [script, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  child.stderr.on('data', (part) => { errors = (errors + part).slice(-4096); });
  let finished = false;
  const closed = once(child, 'close').then(([code]) => { finished = true; return { code, errors }; });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  return {
    async ready(prefix) {
      const timer = AbortSignal.timeout(12000);
      return Promise.race([
        new Promise((resolve, reject) => {
          lines.on('line', (line) => { if (line.startsWith(prefix)) resolve(line.slice(prefix.length).trim()); });
          timer.addEventListener('abort', () => reject(new Error('Listener startup timed out. ' + errors)), { once: true });
        }),
        closed.then(() => { throw new Error('Listener exited before startup. ' + errors); }),
      ]);
    },
    async stop() {
      if (!finished) child.kill();
      return closed;
    },
  };
}

export async function waitFor(get, label, seconds = 40) {
  const deadline = Date.now() + seconds * 1000;
  do {
    const value = get();
    if (value) return value;
    await delay(150);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for ' + label + '.');
}

function createDb(file, backupId) {
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE restore_probe (id TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE sample_backup (id TEXT)');
  db.prepare('INSERT INTO restore_probe VALUES (?, ?)').run(probe.id, probe.value);
  db.prepare('INSERT INTO sample_backup VALUES (?)').run(backupId);
  db.close();
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

async function startNode(node, port = 0) {
  node.process = processFor(CLI, ['serve', '--state-dir', node.root, '--port', String(port)]);
  node.origin = await node.process.ready('Bridge ');
  node.peer = peerRecord(openOperator(node.root), node.origin);
}

async function pair(node, ...peers) {
  for (const peer of peers) await operatorAction(node.root, 'pair', { peer, verifiedPin: peer.pin });
}

export async function startOperatorSample({ mode, output = console.log }) {
  const builder = mode.startsWith('builder');
  const base = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(base, 'superagent-release-')));
  const nodes = ['Home', 'Catalog', 'Archive', 'Replica', 'Standby'].map((name) => {
    const dir = path.join(root, name.toLowerCase());
    openOperator(dir, { init: name });
    return { name, root: dir };
  });
  const [home, catalog, archive, replica, standby] = nodes;
  let lighthouse;
  async function close() {
    await Promise.allSettled([...nodes.map((node) => node.process?.stop()), lighthouse?.stop()]);
    if (path.dirname(fs.realpathSync(root)) === base && /^superagent-release-[^\\/]+$/.test(path.basename(root))) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  try {
    await Promise.all(nodes.map((node) => startNode(node)));
    const lstate = path.join(root, 'lighthouse');
    const identity = openStation({ stateDir: lstate });
    lighthouse = processFor(LIGHTHOUSE, ['--state-dir', lstate, '--port', '0', '--owner-pin', home.peer.pin]);
    const lpeer = {
      label: 'Lighthouse', pin: keyFingerprint(identity.publicKey),
      endpoint: 'http://127.0.0.1:' + await lighthouse.ready('Lighthouse port: '),
    };
    await Promise.all(nodes.map((node) => pair(node, ...nodes.filter((other) => other !== node).map((other) => other.peer), lpeer)));
    await operatorAction(standby.root, 'standby-allow', { owner: home.peer.pin });
    await operatorAction(home.root, 'recovery', { standby: standby.peer.pin, lighthouse: lpeer.pin, leaseSeconds: 3 });
    const newest = path.join(root, 'newest.sqlite');
    const older = path.join(root, 'older.sqlite');
    const latestChecksum = createDb(newest, 'newest');
    const olderChecksum = createDb(older, 'older');
    const owners = [home.peer, standby.peer].map(verifyPins);
    for (const node of [archive, replica]) {
      const folder = path.join(root, node.name.toLowerCase() + '-approved');
      const staging = path.join(folder, 'restore-trials');
      fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
      fs.copyFileSync(older, path.join(folder, 'older.sqlite'));
      if (['fallback', 'builder', 'builder-mirror'].includes(mode) && node === archive) {
        fs.writeFileSync(path.join(folder, 'newest.sqlite'), 'damaged backup');
      }
      else fs.copyFileSync(newest, path.join(folder, 'newest.sqlite'));
      await operatorAction(node.root, 'approve', {
        id: RESTORE, project: PROJECT, folder, staging, owners, probe, report: builder && node === replica ? 'checks' : 'record',
        archives: [{ backupId: 'newest', file: 'newest.sqlite' }, { backupId: 'older', file: 'older.sqlite' }],
        catalogs: [catalog.peer.pin], hold: mode === 'outage' && node === archive,
        ...(mode === 'builder' && node === archive ? { holdBackupId: 'older' } : {}),
      });
    }
    const library = path.join(root, 'approved-library');
    fs.mkdirSync(library);
    fs.writeFileSync(path.join(library, 'rotation.txt'), 'The project backup rotation runs every Wednesday.\n');
    fs.writeFileSync(path.join(library, 'unrelated.txt'), 'This file is a travel itinerary.\n');
    if (builder) {
      for (const id of ['newest', 'older']) fs.writeFileSync(path.join(library, id + '-recovery.txt'), `Recovery instructions for backup ${id}. Validate the restored database before service restart.\n`);
    }
    await operatorAction(builder ? replica.root : archive.root, 'approve', { id: SEARCH, folder: library, owners });
    const catalogFolder = path.join(root, 'approved-catalog');
    fs.mkdirSync(catalogFolder);
    const copies = ['outage', 'builder-mirror'].includes(mode) ? [archive.peer.pin, replica.peer.pin] : [archive.peer.pin];
    await operatorAction(catalog.root, 'approve', {
      id: CATALOG, project: PROJECT, folder: catalogFolder, owners,
      backups: [
        { backupId: 'newest', checksum: latestChecksum, createdAt: '2026-11-20T00:00:00.000Z', copies },
        { backupId: 'older', checksum: olderChecksum, createdAt: '2026-11-19T00:00:00.000Z',
          copies: mode === 'builder' ? [archive.peer.pin, replica.peer.pin] : [archive.peer.pin] },
      ],
    });
    output('Home private console link ' + path.join(home.root, 'operator-link.txt'));
    output('Archive private console link ' + path.join(archive.root, 'operator-link.txt'));
    output('Standby private console link ' + path.join(standby.root, 'operator-link.txt'));
    const launch = (data) => operatorAction(home.root, 'launch', data);
    const find = (node, id) => operatorHistory(openOperator(node.root), id)[0];
    const visits = (node) => operatorVisits(openOperator(node.root));
    async function complete(id) {
      return waitFor(() => {
        const candidate = find(home, id);
        if (candidate?.state === 'paused') throw new Error(candidate.error.code + ' ' + candidate.error.message);
        return ['completed', 'cancelled', 'verified', 'unverified'].includes(candidate?.state) && candidate;
      }, 'mission completion', 35);
    }
    function runRestore(protectedRun = false) {
      return launch({ kind: 'restore', input: { project: PROJECT, probe, report: 'record' }, protected: protectedRun });
    }
    function runSearch() {
      return launch({ kind: 'search', input: { query: 'backup rotation runs every Wednesday', limit: 2 } });
    }
    async function restart(node) {
      const port = Number(new URL(node.origin).port);
      await node.process.stop();
      await startNode(node, port);
    }
    return { root, nodes, home, catalog, archive, standby, replica, lighthouse: lpeer, close, launch, complete, runRestore, runSearch, visits, find, restart };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function runOperatorDemo({ mode, pause, output = console.log }) {
  const sample = await startOperatorSample({ mode, output });
  try {
    const run = mode === 'search' ? await sample.runSearch() : await sample.runRestore(mode === 'outage');
    output(`Mission ${run.id} · Passport ${run.agentId}`);
    let checkpoint;
    let stale;
    if (mode === 'outage') {
      checkpoint = await waitFor(() => sample.visits(sample.archive).find((visit) => visit.stage?.missionId === run.id && visit.state === 'checkpointed'),
        'the primary archive checkpoint');
      output('Primary archive committed checkpoint for ' + checkpoint.stage.permit + '.');
      await pause?.('Press Enter to stop the checkpointed archive. ');
      const port = Number(new URL(sample.archive.origin).port);
      await sample.archive.process.stop();
      output('Stopped the archive while it held the Passport.');
      const recovered = await waitFor(() => {
        const status = sample.find(sample.standby, run.id);
        return status?.recovered && status;
      }, 'standby authority');
      assert.ok(recovered.custody.some(({ payload }) => payload.type === 'custody-recovery'));
      output(`Standby acquired epoch ${recovered.authorityEpoch} for mission ${recovered.id}.`);
      await startNode(sample.archive, port);
      stale = await waitFor(() => sample.visits(sample.archive).find((visit) => visit.id === checkpoint.id && visit.state === 'fenced'),
        'stale archive denial');
      output('The restarted archive was fenced.');
    }
    const result = await sample.complete(run.id);
    assert.equal(result.agentId, run.agentId);
    assert.equal(result.id, run.id);
    assert.equal(result.state, mode === 'search' ? 'completed' : 'verified', JSON.stringify(result.attempts));
    const findings = result.findings.map((receipt) => {
      const visa = result.visas.find((entry) => recordDigest(entry) === receipt.payload.permit);
      return verifyCapabilityFinding(receipt, visa);
    });
    if (mode === 'fallback') {
      const attempts = findings.filter(({ terms }) => terms.id === RESTORE);
      assert.deepEqual(attempts.map(({ result }) => result.status), ['checksum-mismatch', 'restored']);
      assert.equal(attempts[0].station, attempts[1].station);
      assert.deepEqual(attempts.map(({ terms }) => terms.input.backupId), ['newest', 'older']);
      output('The archive rejected the corrupt newest copy and opened its older SQLite backup.');
    } else if (mode === 'search') {
      assert.equal(findings[0].result.matches[0].path, 'rotation.txt');
      output('The approved library returned rotation.txt.');
    } else {
      assert.equal(findings.filter(({ terms }) => terms.id === CATALOG).length, 1);
      assert.equal(result.recovered, true);
      assert.equal(result.holder, sample.standby.peer.pin);
      const custody = verifyCustody(result.passport, result.custody);
      assert.equal(custody.holder, openOperator(sample.standby.root).identity.publicKeyB64);
      assert.equal(findings.find(({ terms }) => terms.id === RESTORE).station, openOperator(sample.replica.root).identity.publicKeyB64);
      output('Replica opened the SQLite backup and returned the probe ' + probe.value + '.');
    }
    const report = {
      mode, platform: process.platform, node: process.version,
      topology: [...sample.nodes.map(({ peer }) => peer), sample.lighthouse], checkpoint, stale, result,
    };
    output('RESULT ' + JSON.stringify(report));
    await pause?.('Press Enter to close the trial Stations. ');
    return report;
  } finally {
    await sample.close();
  }
}

export function builderSamplePlan() {
  return {
    version: 1, name: 'Restore and find recovery instructions', steps: [
      { id: 'restore', kind: 'restore', input: { project: PROJECT, probe, report: 'record' } },
      { id: 'search', kind: 'search', input: { query: { from: 'restore', field: 'backupId' }, limit: 1 },
        when: { from: 'restore', field: 'older', equals: true } },
    ],
  };
}

export function builderSampleTrust(sample) {
  return { stations: sample.nodes.map(({ peer }) => peer.pin), lighthouses: [sample.lighthouse.pin] };
}

export async function waitForOlderBackup(sample, missionId) {
  let home;
  try {
    return await waitFor(() => {
      home = sample.find(sample.home, missionId);
      if (home?.state === 'paused') throw new Error(home.error.code + ' ' + home.error.message);
      if (END_STATES.includes(home?.state)) throw new Error('The mission settled before Archive reached the planned checkpoint.');
      return sample.visits(sample.archive).find(({ stage, state, capability }) => stage?.missionId === missionId &&
        state === 'checkpointed' && capability.input.backupId === 'older');
    }, 'the older backup checkpoint');
  } catch (error) {
    const visits = sample.nodes.flatMap((node) => sample.visits(node)
      .filter(({ capability, stage }) => capability?.missionId === missionId || stage?.missionId === missionId)
      .map((visit) => node.name + ' ' + visit.capability.id + ' ' + visit.state +
        (visit.error ? ' (' + visit.error.code + ' ' + (visit.error.message ?? '') + ')' : '')));
    const attempt = home?.attempts?.at(-1);
    const lastAttempt = attempt ? ' Last route attempt ' + attempt.status + (attempt.code ? ' (' + attempt.code + ')' : '') + '.' : '';
    const waiting = home?.state?.startsWith('waiting-') && home.error ? ' ' + home.error.code + ' ' + home.error.message : '';
    throw new Error('Restore stopped before the older-backup checkpoint. ' + error.message + ' Home was ' +
      (home?.state ?? 'starting') + '.' + waiting + lastAttempt + ' Visits ' + (visits.join(', ') || 'none recorded') +
      '. Check the local Bridge, Catalog approval, and Archive visit state.', { cause: error });
  }
}

export async function runBuilderDemo({ pause, directory, output = console.log }) {
  const sample = await startOperatorSample({ mode: 'builder', output });
  try {
    let run;
    if (pause) {
      output('Open the Home private console link and build a mission. Add a restore step with project kiroween, probe release, and expected value SQLite restore verified.');
      output('Add library search. Set Search query source to restore.backupId and Run when to restore.older equals True.');
      output('Enable Lighthouse protection. Preview, save, and launch the revision.');
      run = await waitFor(() => operatorHistory(openOperator(sample.home.root)).find(({ planVersion }) => planVersion),
        'the console-built mission', 600);
    } else {
      const plan = await operatorAction(sample.home.root, 'plan-save', { definition: builderSamplePlan() });
      run = await sample.launch({ planId: plan.id, revision: plan.revision, protected: true });
    }
    output(`Mission ${run.id} · Passport ${run.agentId}`);
    const checkpoint = await waitForOlderBackup(sample, run.id);
    output('Archive committed an older-backup checkpoint at ' + checkpoint.stage.committedAt + ' under Visa ' + checkpoint.stage.permit + '.');
    await pause?.('Press Enter to stop the checkpointed Archive. ');
    await sample.archive.process.stop();
    output('Archive stopped. Waiting for Lighthouse to transfer authority.');
    const recovered = await waitFor(() => {
      const view = sample.find(sample.standby, run.id);
      return view?.custody?.some(({ payload }) => payload.type === 'custody-recovery') && view;
    }, 'the standby authority');
    assert.equal(recovered.agentId, run.agentId);
    output(`Standby acquired epoch ${recovered.authorityEpoch} for mission ${recovered.id}.`);
    await sample.restart(sample.archive);
    const stale = await waitFor(() => sample.visits(sample.archive).find((visit) => visit.id === checkpoint.id && visit.state === 'fenced'),
      'the former archive to be fenced');
    output('The restarted Archive was fenced. Its console shows the signed retirement.');
    const result = await sample.complete(run.id);
    assert.equal(result.state, 'completed');
    assert.equal(result.id, run.id);
    assert.equal(result.agentId, run.agentId);
    assert.equal(result.holder, sample.standby.peer.pin);
    assert.deepEqual(result.decisions.map(({ state }) => state), ['complete', 'complete']);
    assert.equal(result.decisions[0].outputs.backupId, 'older');
    assert.equal(result.decisions[0].outputs.older, true);
    assert.equal(result.decisions[1].outputs.firstPath, 'older-recovery.txt');
    assert.equal(result.findings.filter(({ payload }) => payload.terms.id === CATALOG).length, 1);
    const trust = builderSampleTrust(sample);
    const verified = verifyMissionRecord(result.runRecord, trust);
    const out = path.resolve(directory ?? 'superagent-demo-evidence');
    fs.mkdirSync(out, { recursive: true });
    const record = path.join(out, 'run-' + run.id + '.json');
    const pins = path.join(out, 'trust-' + run.id + '.json');
    exportRecord(record, result.runRecord);
    exportRecord(pins, trust);
    output('Replica opened the older SQLite backup and matched the probe. The library returned older-recovery.txt.');
    output('Verify offline with node "' + CLI + '" verify-record --file "' + record + '" --trust "' + pins + '"');
    output('RESULT ' + JSON.stringify({
      verified, checkpoint, stale, topology: [...sample.nodes.map(({ peer }) => peer), sample.lighthouse],
      record, pins, platform: process.platform, node: process.version,
    }));
    await pause?.('Press Enter to close the trial Stations. ');
    return { result, verified, checkpoint, stale, record, pins };
  } finally {
    await sample.close();
  }
}

const commandPath = process.argv[1];
if (commandPath && fs.existsSync(commandPath) && fs.realpathSync(commandPath) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const { values } = parseArgs({ options: { mode: { type: 'string' }, automatic: { type: 'boolean' }, 'out-dir': { type: 'string' } } });
  const mode = values.mode ?? 'outage';
  if (!['fallback', 'outage', 'search', 'builder'].includes(mode)) throw new Error('Choose fallback, outage, search, or builder.');
  const input = values.automatic ? null : terminal({ input: process.stdin, output: process.stdout });
  try {
    await requireDemoLoopback();
    const pause = input ? (prompt) => input.question(prompt) : undefined;
    if (mode === 'builder') await runBuilderDemo({ pause, directory: values['out-dir'] });
    else await runOperatorDemo({ mode, pause });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    input?.close();
  }
}
