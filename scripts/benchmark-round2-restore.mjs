#!/usr/bin/env node
// Round 2 controlled comparison: SuperAgent builder restore mission versus a durable LangGraph fixed-worker workflow.
// Local synthetic fixtures only. Results are written as raw per-trial records plus aggregates, including failures.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const PINS = { langgraph: '1.0.10', checkpointSqlite: '3.0.3' };
const SCENARIOS = ['healthy', 'crash'];
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const { values } = parseArgs({ options: {
  trials: { type: 'string', default: '1' },
  'out-dir': { type: 'string' },
  runtime: { type: 'string' },
} });
const trials = Number(values.trials);
if (!Number.isInteger(trials) || trials < 1) throw new Error('Use --trials 1 or more.');
const runtime = fs.realpathSync(path.resolve(values.runtime ?? repo));
const python = process.env.SUPERAGENT_BENCH_PYTHON;
if (!python) throw new Error('Set SUPERAGENT_BENCH_PYTHON to the baseline venv interpreter.');
// Evidence is never overwritten: --out-dir must not exist yet and is created exclusively.
// Without --out-dir, a fresh directory is created with mkdtemp under dist/.
let outDir;
if (values['out-dir'] !== undefined) {
  outDir = path.resolve(values['out-dir']);
  fs.mkdirSync(path.dirname(outDir), { recursive: true });
  try { fs.mkdirSync(outDir); } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Choose a fresh --out-dir. ' + outDir + ' already exists and is left untouched.');
    throw error;
  }
} else {
  fs.mkdirSync(path.join(repo, 'dist'), { recursive: true });
  outDir = fs.mkdtempSync(path.join(repo, 'dist', 'round2-benchmark-'));
}

const load = (rel) => import(pathToFileURL(path.join(runtime, rel)).href);
const demo = await load('scripts/operator-demo.mjs');
const { operatorAction } = await load('src/operator-service.js');
const { verifyMissionRecord } = await load('src/run-record.js');
const { openOperator } = await load('src/operator-store.js');
const { operatorVisits } = await load('src/operator-run.js');
const { CATALOG, RESTORE, SEARCH, verifyCapabilityFinding } = await load('src/capability-records.js');
const { recordDigest } = await load('src/custody.js');
const runtimeVersion = JSON.parse(fs.readFileSync(path.join(runtime, 'package.json'), 'utf8')).version;

const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const now = () => performance.now();
const ms = (a, b) => Math.round((b - a) * 10) / 10;

function dirBytes(dir) {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirBytes(full);
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full) : entry.isFile() ? [full] : [];
  });
}

// Opens a restored artifact read-only and queries the same probe and backup marker for both workflows.
function inspectDatabase(file, probe) {
  const info = { file, bytes: fs.statSync(file).size, sha256: sha(file) };
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      info.probeValue = db.prepare('SELECT value FROM restore_probe WHERE id = ?').get(probe.id)?.value ?? null;
      info.backupId = db.prepare('SELECT id FROM sample_backup').get()?.id ?? null;
      info.probeMatches = info.probeValue === probe.value;
    } finally { db.close(); }
  } catch (error) {
    info.error = String(error.message ?? error);
  }
  return info;
}

// Reads one Station's product traffic counters through its private console. The link and token stay in memory only.
async function stationTraffic(node) {
  try {
    const link = new URL(fs.readFileSync(path.join(node.root, 'operator-link.txt'), 'utf8').trim());
    const token = link.hash.slice(1);
    const response = await fetch(link.origin + '/api/state', { headers: { authorization: 'Bearer ' + token } });
    if (!response.ok) return { error: 'state route returned ' + response.status };
    const { traffic } = await response.json();
    return { bridgeSent: traffic?.bridge?.sent ?? null, lighthouseSent: traffic?.lighthouse?.sent ?? null };
  } catch (error) {
    return { error: String(error.message ?? error).replace(/[a-f0-9]{64}/g, '<redacted>') };
  }
}

async function trafficSnapshot(sample) {
  return Object.fromEntries(await Promise.all(sample.nodes.map(async (node) => [node.name, await stationTraffic(node)])));
}

function trafficDelta(segments) {
  // segments: [{ from, to, nodes }] summed per node; a restart resets counters, so each process lifetime is its own segment.
  const perStation = {};
  let bridge = 0;
  let lighthouse = 0;
  const errors = [];
  for (const { from, to, nodes } of segments) {
    for (const name of nodes) {
      const a = from?.[name] ?? { bridgeSent: 0, lighthouseSent: 0 };
      const b = to[name];
      if (!b || b.error || a.error) { errors.push(name + ': ' + (b?.error ?? a.error ?? 'missing')); continue; }
      const entry = perStation[name] ??= { bridgeSent: 0, lighthouseSent: 0 };
      entry.bridgeSent += b.bridgeSent - a.bridgeSent;
      entry.lighthouseSent += b.lighthouseSent - a.lighthouseSent;
      bridge += b.bridgeSent - a.bridgeSent;
      lighthouse += b.lighthouseSent - a.lighthouseSent;
    }
  }
  return { bridgeSentBytes: bridge, lighthouseSentBytes: lighthouse, totalSentBytes: bridge + lighthouse, perStation, errors };
}

function pythonProcess(args, { stdin = 'pipe' } = {}) {
  const child = spawn(python, args, { windowsHide: true, stdio: [stdin, 'pipe', 'pipe'] });
  const ipc = { stdoutBytes: 0, stdinBytes: 0 };
  child.stdout.on('data', (part) => { ipc.stdoutBytes += part.length; });
  const events = [];
  const waiters = [];
  let stderr = '';
  child.stderr.on('data', (part) => { stderr = (stderr + part).slice(-8192); });
  const closed = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    event.at = now();
    events.push(event);
    for (const waiter of [...waiters]) if (waiter.name === event.event) { waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(event); }
  });
  return {
    child, events, closed, ipc, stderr: () => stderr,
    send(text) { ipc.stdinBytes += Buffer.byteLength(text); child.stdin.write(text); },
    wait(name, seconds = 90) {
      const seen = events.find((event) => event.event === name);
      if (seen) return Promise.resolve(seen);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${name}. ${stderr}`)), seconds * 1000);
        waiters.push({ name, resolve: (event) => { clearTimeout(timer); resolve(event); } });
        closed.then(({ code }) => { clearTimeout(timer); reject(new Error(`Worker exited (${code}) before ${name}. ${stderr}`)); });
      });
    },
  };
}

// Captures the exact files the shipped builder sample created, before any mission runs.
function captureFixtures(sample, dest) {
  const files = ['newest.sqlite', 'older.sqlite', 'archive-approved/newest.sqlite', 'archive-approved/older.sqlite',
    'replica-approved/older.sqlite', 'approved-library/older-recovery.txt'];
  fs.mkdirSync(dest, { recursive: true });
  for (const dir of ['approved-library']) {
    for (const name of fs.readdirSync(path.join(sample.root, dir))) {
      fs.mkdirSync(path.join(dest, dir), { recursive: true });
      fs.copyFileSync(path.join(sample.root, dir, name), path.join(dest, dir, name));
    }
  }
  const digests = {};
  for (const rel of files) {
    const source = path.join(sample.root, rel);
    const target = path.join(dest, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    digests[rel] = sha(source);
    if (sha(target) !== digests[rel]) throw new Error('Fixture copy differs for ' + rel);
  }
  const probe = demo.builderSamplePlan().steps[0].input.probe;
  // Same catalog entries, ordering and copies the shipped sample approves at the Catalog Station in builder mode.
  const spec = { probe, catalog: [
    { backupId: 'newest', file: 'newest.sqlite', checksum: digests['newest.sqlite'], createdAt: '2026-11-20T00:00:00.000Z',
      copies: ['archive-approved'] },
    { backupId: 'older', file: 'older.sqlite', checksum: digests['older.sqlite'], createdAt: '2026-11-19T00:00:00.000Z',
      copies: ['archive-approved', 'replica-approved'] },
  ] };
  fs.writeFileSync(path.join(dest, 'spec.json'), JSON.stringify(spec, null, 2));
  return { digests, spec, library: fs.readdirSync(path.join(dest, 'approved-library')).sort() };
}

function decodeFindings(result) {
  return (result.findings ?? []).map((receipt) => {
    try {
      const visa = result.visas.find((entry) => recordDigest(entry) === receipt.payload.permit);
      const checked = verifyCapabilityFinding(receipt, visa);
      return { id: checked.terms.id, backupId: checked.terms.input?.backupId ?? null, status: checked.result?.status ?? null,
        station: checked.station, verified: true, result: checked.terms.id === CATALOG ? checked.result : undefined };
    } catch (error) {
      return { id: receipt.payload?.terms?.id ?? null, verified: false, error: String(error.message ?? error) };
    }
  });
}

async function superAgentTrial(scenario, dir) {
  const record = { approach: 'superagent', scenario, interventions: [], checks: {}, timings: {}, bytes: {} };
  const t0 = now();
  const sample = await demo.startOperatorSample({ mode: 'builder', output: () => {} });
  record.timings.setupMs = ms(t0, now());
  try {
    const fixtures = captureFixtures(sample, path.join(dir, 'fixtures'));
    record.fixtures = fixtures.digests;
    const pinOf = (node) => node.peer.pin;
    const stationName = Object.fromEntries(sample.nodes.map((node) => [openOperator(node.root).identity.publicKeyB64, node.name]));
    const plan = await operatorAction(sample.home.root, 'plan-save', { definition: demo.builderSamplePlan() });
    const names = sample.nodes.map(({ name }) => name);
    const beforeLaunch = await trafficSnapshot(sample);
    const launchAt = now();
    const run = await sample.launch({ planId: plan.id, revision: plan.revision, protected: true });
    record.runId = run.id;
    record.agentId = run.agentId;
    const checkpoint = await demo.waitFor(() => {
      const state = sample.find(sample.home, run.id);
      if (state?.error) throw new Error(state.error.code + ' ' + state.error.message);
      return sample.visits(sample.archive).find((visit) => visit.stage?.missionId === run.id && visit.state === 'checkpointed' &&
        visit.capability.input.backupId === 'older');
    }, 'the older backup checkpoint', 60);
    record.timings.launchToCheckpointMs = ms(launchAt, now());
    record.checkpoint = { visit: checkpoint.id, committedAt: checkpoint.stage.committedAt, permit: checkpoint.stage.permit };
    const atCheckpoint = await trafficSnapshot(sample);
    let restartBaseline;
    let verifiedAt;
    let resultPromise;
    if (scenario === 'healthy') {
      const at = now();
      await operatorAction(sample.archive.root, 'release-visit', { id: checkpoint.id });
      record.interventions.push({ kind: 'operator', action: 'release-visit on Archive (scripted stand-in for a human approval)', atMs: ms(launchAt, at) });
      resultPromise = sample.complete(run.id).then((value) => { verifiedAt = now(); return value; });
    } else {
      const stopAt = now();
      await sample.archive.process.stop();
      record.interventions.push({ kind: 'injected', action: 'stop owned Archive listener while it holds the older checkpoint', atMs: ms(launchAt, stopAt) });
      resultPromise = sample.complete(run.id).then((value) => { verifiedAt = now(); return value; });
      const recovered = await demo.waitFor(() => {
        const view = sample.find(sample.standby, run.id);
        return view?.custody?.some(({ payload }) => payload.type === 'custody-recovery') && view;
      }, 'standby authority', 60);
      record.timings.crashToStandbyAuthorityMs = ms(stopAt, now());
      record.checks.standbyEpoch = recovered.authorityEpoch;
      record.checks.standbySamePassport = recovered.agentId === run.agentId;
      const fenceAt = now();
      await sample.restart(sample.archive);
      restartBaseline = { Archive: { bridgeSent: 0, lighthouseSent: 0 } };
      record.interventions.push({ kind: 'injected', action: 'restart old Archive to test fencing (not needed for recovery)', atMs: ms(launchAt, fenceAt) });
      await demo.waitFor(() => sample.visits(sample.archive).find((visit) => visit.id === checkpoint.id && visit.state === 'fenced'),
        'the former Archive to be fenced', 60);
      record.timings.fencingMs = ms(fenceAt, now());
      record.checks.oldArchiveFenced = true;
    }
    const result = await resultPromise;
    record.timings.launchToVerifiedResultMs = ms(launchAt, verifiedAt);
    const atEnd = await trafficSnapshot(sample);
    const traffic = scenario === 'healthy'
      ? trafficDelta([{ from: beforeLaunch, to: atEnd, nodes: names }])
      : trafficDelta([
        { from: beforeLaunch, to: atEnd, nodes: names.filter((n) => n !== 'Archive') },
        { from: beforeLaunch, to: atCheckpoint, nodes: ['Archive'] },
        { from: restartBaseline, to: atEnd, nodes: ['Archive'] },
      ]);
    const trust = demo.builderSampleTrust(sample);
    const verifyAt = now();
    const verified = verifyMissionRecord(result.runRecord, trust);
    record.timings.signatureVerifyMs = ms(verifyAt, now());
    const findings = decodeFindings(result);
    const restoreFindings = findings.filter(({ id }) => id === RESTORE);
    const artifacts = ['archive-approved', 'replica-approved'].flatMap((folder) => listFiles(path.join(sample.root, folder, 'restore-trials'))
      .map((file) => ({ folder, ...inspectDatabase(file, fixtures.spec.probe), file: path.relative(sample.root, file) })));
    const olderArtifacts = artifacts.filter(({ backupId }) => backupId === 'older');
    record.checks = {
      ...record.checks,
      state: result.state,
      samePassport: result.agentId === run.agentId,
      sameMission: result.id === run.id,
      holder: Object.entries({ Home: sample.home, Standby: sample.standby }).find(([, node]) => pinOf(node) === result.holder)?.[0] ?? result.holder,
      signedRecordVerified: verified?.verified === true,
      decisions: result.decisions?.map(({ id, state, outputs }) => ({ id, state, outputs })),
      catalogFindings: findings.filter(({ id }) => id === CATALOG).length,
      catalogResult: findings.find(({ id }) => id === CATALOG)?.result ?? null,
      restoreAttempts: restoreFindings.map(({ backupId, status, station }) => ({ backupId, status, station: stationName[station] ?? station })),
      searchFindings: findings.filter(({ id }) => id === SEARCH).length,
      newestRejected: restoreFindings.some(({ backupId, status }) => backupId === 'newest' && status === 'checksum-mismatch'),
      olderRestored: restoreFindings.some(({ backupId, status }) => backupId === 'older' && status === 'restored'),
      firstPath: result.decisions?.[1]?.outputs?.firstPath ?? null,
      restoredArtifacts: artifacts,
      restoredArtifactIntegrity: olderArtifacts.length > 0 && olderArtifacts.every((a) => a.sha256 === fixtures.digests['older.sqlite'] && a.probeMatches),
    };
    record.reuse = {
      catalogExecutions: record.checks.catalogFindings,
      newestChecks: restoreFindings.filter(({ backupId }) => backupId === 'newest').length,
      olderRestores: restoreFindings.filter(({ backupId, status }) => backupId === 'older' && status === 'restored').length,
      checkpointReused: scenario === 'crash' ? 'Standby resumed from the Lighthouse-held encrypted checkpoint; catalog and newest results carried in the mission' : 'same process continued',
    };
    record.duplicates = { olderRestoreFindings: Math.max(0, record.reuse.olderRestores - 1), olderArtifacts: Math.max(0, olderArtifacts.length - 1),
      searchFindings: Math.max(0, record.checks.searchFindings - 1) };
    const runRecordBytes = Buffer.byteLength(JSON.stringify(result.runRecord));
    fs.writeFileSync(path.join(dir, 'run-record.json'), JSON.stringify(result.runRecord));
    fs.writeFileSync(path.join(dir, 'trust.json'), JSON.stringify(trust));
    record.bytes = {
      approvedResultBytes: runRecordBytes,
      approvedResultBoundary: 'UTF-8 JSON of the signed mission run record (findings, visas, custody, decisions) exported from Home',
      stationStateBytes: Object.fromEntries([...sample.nodes.map((node) => [node.name, dirBytes(node.root)]), ['Lighthouse', dirBytes(path.join(sample.root, 'lighthouse'))]]),
      stationStateBoundary: 'On-disk bytes of each Station and Lighthouse state directory at completion, including keys, slots and logs',
      wireTraffic: traffic,
      wireTrafficBoundary: 'Sum over Stations of product counters traffic.bridge.sent and traffic.lighthouse.sent (payload bytes) from launch to verified result, read via each private /api/state. ' +
        'Excludes HTTP headers, TCP/IP framing, Lighthouse process replies and the console reads themselves. In the crash scenario Archive bytes sent between the checkpoint snapshot and the stop are not counted, and the restarted Archive counts from zero.',
    };
    record.passed = record.checks.state === 'completed' && record.checks.samePassport && record.checks.sameMission &&
      record.checks.signedRecordVerified && record.checks.newestRejected && record.checks.olderRestored &&
      record.checks.firstPath === 'older-recovery.txt' && record.checks.catalogFindings === 1 &&
      (scenario === 'healthy' || (record.checks.oldArchiveFenced && record.checks.holder === 'Standby'));
    record.artifactNote = artifacts.length ? undefined : 'No restored database remained in the restore-trials staging folders after completion; integrity rests on the signed restore finding.';
    return { record, spec: fixtures.spec, fixtureDir: path.join(dir, 'fixtures') };
  } finally {
    const closeAt = now();
    await sample.close();
    record.timings.teardownMs = ms(closeAt, now());
  }
}

async function langGraphTrial(scenario, dir, fixtureDir, spec, worker) {
  const record = { approach: 'langgraph', scenario, interventions: [], checks: {}, timings: {}, bytes: {} };
  const work = path.join(dir, 'langgraph-work');
  fs.mkdirSync(work, { recursive: true });
  const checkpoints = path.join(dir, 'langgraph-checkpoints.sqlite');
  const thread = 'round2-' + scenario;
  const base = [worker, '--spec', path.join(fixtureDir, 'spec.json'), '--fixtures', fixtureDir, '--work', work,
    '--checkpoints', checkpoints, '--thread', thread];
  const processes = [];
  const launchAt = now();
  const first = pythonProcess([...base, '--phase', 'start', ...(scenario === 'healthy' ? ['--wait-release'] : [])]);
  processes.push(first);
  try {
    const marker = await first.wait('checkpoint');
    record.timings.launchToCheckpointMs = ms(launchAt, marker.at);
    record.checkpoint = { id: marker.checkpointId, next: marker.next, rejected: marker.rejected };
    let finisher = first;
    if (scenario === 'healthy') {
      const at = now();
      first.send('release\n');
      record.interventions.push({ kind: 'operator', action: 'release line to the waiting worker (scripted stand-in for a human approval)', atMs: ms(launchAt, at) });
    } else {
      const killAt = now();
      first.child.kill();
      await first.closed;
      record.interventions.push({ kind: 'injected', action: 'terminate worker process at the interrupt checkpoint', atMs: ms(launchAt, killAt) });
      const resumeAt = now();
      finisher = pythonProcess([...base, '--phase', 'resume']);
      processes.push(finisher);
      record.interventions.push({ kind: 'supervisor', action: 'start a second worker process on the shared checkpoint file', atMs: ms(launchAt, resumeAt) });
      const resumed = await finisher.wait('resuming');
      record.timings.crashToResumeMs = ms(killAt, resumed.at);
      record.checks.resumedFrom = { checkpointId: resumed.checkpointId, next: resumed.next };
    }
    const done = await finisher.wait('result');
    await finisher.closed;
    const result = JSON.parse(fs.readFileSync(done.file, 'utf8'));
    const verifyAt = now();
    const restoredFile = path.join(work, 'restore-trials', 'restored-older.sqlite');
    const artifact = fs.existsSync(restoredFile) ? inspectDatabase(restoredFile, spec.probe) : null;
    record.timings.launchToVerifiedResultMs = ms(launchAt, now());
    record.timings.harnessVerifyMs = ms(verifyAt, now());
    const journal = fs.readFileSync(path.join(work, 'journal.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    const count = (node) => journal.filter((entry) => entry.node === node).length;
    const artifacts = listFiles(path.join(work, 'restore-trials'));
    record.checks = {
      ...record.checks,
      checkpointBeforeOlder: JSON.stringify(marker.next) === JSON.stringify(['restore_older']),
      newestRejected: JSON.stringify(marker.rejected) === JSON.stringify(['newest']),
      backupId: result.backupId,
      firstPath: result.firstPath,
      restoredArtifacts: artifacts.map((file) => path.relative(dir, file)),
      restoredArtifact: artifact && { ...artifact, file: path.relative(dir, artifact.file) },
      restoredArtifactIntegrity: Boolean(artifact && artifact.sha256 === spec.catalog[1].checksum && artifact.probeMatches && artifact.backupId === 'older'),
      workerPids: [...new Set(journal.map(({ pid }) => pid))],
      signedRecordVerified: 'not applicable: the baseline result file is unsigned',
    };
    record.reuse = {
      catalogExecutions: count('catalog'), newestChecks: count('check_newest'), olderRestores: count('restore_older'),
      reusedRestoreEffect: journal.some((entry) => entry.node === 'restore_older' && entry.reusedEffect),
      checkpointReused: scenario === 'crash' ? 'second worker resumed the SqliteSaver thread at restore_older' : 'same process continued',
    };
    record.duplicates = { olderRestoreExecutions: Math.max(0, count('restore_older') - 1), olderArtifacts: Math.max(0, artifacts.length - 1),
      searchExecutions: Math.max(0, count('search') - 1) };
    record.bytes = {
      approvedResultBytes: fs.statSync(done.file).size,
      approvedResultBoundary: 'UTF-8 JSON result file written by the worker (backup, digest, probe, first path, rejected list); unsigned',
      checkpointStoreBytes: ['', '-wal', '-shm'].map((suffix) => checkpoints + suffix)
        .reduce((sum, file) => sum + (fs.existsSync(file) ? fs.statSync(file).size : 0), 0),
      checkpointStoreBoundary: 'On-disk bytes of the SqliteSaver database and its WAL/SHM files at completion',
      workDirBytes: dirBytes(work),
      wireTraffic: 'none: both workers read the shared local files directly',
      workerIpcJsonBytes: processes.reduce((sum, p) => sum + p.ipc.stdoutBytes + p.ipc.stdinBytes, 0),
      workerIpcBoundary: 'Bytes on worker stdout (JSON event lines) plus stdin release lines between harness and workers; excludes the shared SQLite and fixture file I/O',
    };
    record.passed = record.checks.checkpointBeforeOlder && record.checks.newestRejected && result.backupId === 'older' &&
      result.firstPath === 'older-recovery.txt' && record.checks.restoredArtifactIntegrity &&
      record.reuse.catalogExecutions === 1 && record.reuse.newestChecks === 1 && record.reuse.olderRestores === 1 &&
      (scenario === 'healthy' || record.checks.workerPids.length === 2);
    return { record };
  } finally {
    for (const proc of processes) if (proc.child.exitCode === null) proc.child.kill();
    await Promise.all(processes.map((proc) => proc.closed));
    record.workerStderr = processes.map((proc) => proc.stderr()).filter(Boolean);
  }
}

const median = (list) => {
  const sorted = list.filter((n) => typeof n === 'number').sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

function aggregate(records) {
  const groups = {};
  for (const record of records) (groups[record.approach + '/' + record.scenario] ??= []).push(record);
  return Object.fromEntries(Object.entries(groups).map(([key, list]) => {
    const timingKeys = [...new Set(list.flatMap((r) => Object.keys(r.timings ?? {})))];
    return [key, {
      trials: list.length, passed: list.filter((r) => r.passed).length,
      failures: list.filter((r) => !r.passed).map((r) => ({ trial: r.trial, error: r.error ?? 'a success assertion failed', checks: r.checks })),
      medianTimingsMs: Object.fromEntries(timingKeys.map((k) => [k, median(list.map((r) => r.timings?.[k]))])),
      medianApprovedResultBytes: median(list.map((r) => r.bytes?.approvedResultBytes)),
      interventions: list[0]?.interventions?.map(({ kind, action }) => ({ kind, action })) ?? [],
      duplicatesTotal: list.reduce((sum, r) => sum + Object.values(r.duplicates ?? {}).reduce((a, b) => a + b, 0), 0),
    }];
  }));
}

// Companion worker lives beside this runner so the source under test is reviewable and pinned by round2-requirements.txt.
const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'benchmarks', 'round2_langgraph.py');

async function main() {
  fs.mkdirSync(path.join(outDir, 'trials'), { recursive: true });
  if (!fs.existsSync(WORKER)) throw new Error('Missing LangGraph worker ' + WORKER);
  const worker = WORKER;
  const probe = pythonProcess([worker, '--versions'], { stdin: 'ignore' });
  const versions = await probe.wait('versions', 60);
  await probe.closed;
  if (versions.langgraph !== PINS.langgraph || versions.checkpointSqlite !== PINS.checkpointSqlite) {
    throw new Error(`Pinned langgraph==${PINS.langgraph} and langgraph-checkpoint-sqlite==${PINS.checkpointSqlite} required; found ${versions.langgraph} and ${versions.checkpointSqlite}.`);
  }
  const environment = {
    startedAt: new Date().toISOString(), platform: process.platform, release: os.release(), arch: process.arch,
    cpu: os.cpus()[0]?.model, cpus: os.cpus().length, memoryBytes: os.totalmem(), node: process.version,
    superagent: { version: runtimeVersion, runtime: runtime === repo ? 'worktree source' : runtime },
    python: versions.python, pythonExecutable: python, langgraph: versions.langgraph, langgraphCheckpointSqlite: versions.checkpointSqlite,
    langgraphWorker: { path: path.relative(repo, worker), sha256: sha(worker) },
    privacy: 'local synthetic fixtures only; loopback listeners; no network beyond 127.0.0.1',
  };
  const records = [];
  const raw = path.join(outDir, 'raw-trials.jsonl');
  fs.writeFileSync(raw, '', { flag: 'wx' });
  for (let trial = 1; trial <= trials; trial += 1) {
    for (const scenario of SCENARIOS) {
      const dir = path.join(outDir, 'trials', `${trial}-${scenario}`);
      fs.mkdirSync(dir);
      let fixture;
      for (const approach of ['superagent', 'langgraph']) {
        let record;
        try {
          if (approach === 'superagent') {
            const out = await superAgentTrial(scenario, dir);
            fixture = out;
            record = out.record;
          } else if (!fixture) {
            record = { approach, scenario, passed: false, error: 'Fixture capture failed in the SuperAgent sample; LangGraph trial not run.' };
          } else {
            record = (await langGraphTrial(scenario, dir, fixture.fixtureDir, fixture.spec, worker)).record;
          }
        } catch (error) {
          record = { approach, scenario, passed: false, error: String(error.stack ?? error) };
        }
        record.trial = trial;
        records.push(record);
        fs.writeFileSync(path.join(dir, approach + '.json'), JSON.stringify(record, null, 2));
        fs.appendFileSync(raw, JSON.stringify(record) + '\n');
        console.log(`trial ${trial} ${scenario} ${approach}: ${record.passed ? 'pass' : 'FAIL'} ` +
          `launch->verified ${record.timings?.launchToVerifiedResultMs ?? 'n/a'} ms${record.error ? ' ' + record.error.split('\n')[0] : ''}`);
      }
    }
  }
  const summary = {
    environment, finishedAt: new Date().toISOString(), trialsPerScenario: trials, aggregates: aggregate(records),
    method: {
      order: 'Per trial and scenario, SuperAgent runs first on a fresh shipped builder sample; its exact fixture files are copied and the LangGraph run follows after the sample closes. Order is fixed, not alternated.',
      timing: 'launchToVerifiedResultMs runs from mission launch (or worker spawn) to a harness-verified result. Setup, fencing and teardown are separate. SuperAgent completion is observed by the shipped 150 ms polling helper; LangGraph completion is observed from worker stdout. No sleeps were added.',
      crashBoundary: 'Both stop after the catalog and the corrupt-newest decision are durable and before the older restore effect. SuperAgent: Archive holds at its older-backup checkpoint. LangGraph: interrupt_before restore_older in SqliteSaver.',
    },
    differences: {
      topology: 'LangGraph baseline: two local Python worker processes sharing one SqliteSaver file and the fixture folders. SuperAgent: five Stations and a Lighthouse as separate processes on authenticated loopback Bridges, each with its own state and approval.',
      interventionPolicy: 'Healthy: one scripted release in each. Crash: SuperAgent recovers through the pre-approved Standby after the Lighthouse lease expires, with no operator step; the Archive restart is a test-only fencing probe. The LangGraph baseline has no failure detector: the runner acts as local supervisor and starts the second worker, so its resume time reflects an immediate supervisor.',
      approvalAndCustody: 'SuperAgent checks Station-local approvals, Visas and signed custody, fences the old holder and emits a signed run record verified against pinned trust. The baseline has none of these here. LangGraph deployments can add equivalent controls (auth, leases, signing, per-host policy), but each must be built and administered separately; this benchmark does not claim it cannot.',
      failureTiming: 'SuperAgent crash recovery waits for the 3 s Lighthouse lease to expire before Standby claims authority. The LangGraph resume time is process start plus checkpoint load and depends on when the supervisor acts.',
      restoreSource: 'After a crash, SuperAgent restores the older backup at the Replica (a different Station copy). The LangGraph resume worker reads the first verified copy from the shared folders.',
    },
    records: raw,
  };
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2), { flag: 'wx' });
  console.log('Summary ' + path.join(outDir, 'summary.json'));
  console.log(JSON.stringify(summary.aggregates, null, 2));
  if (records.some((r) => !r.passed)) process.exitCode = 1;
}

await main();
