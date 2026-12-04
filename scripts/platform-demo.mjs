#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createInterface as terminal } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { exportRun, openStationProfile, signAgentPackage, stationAction, stationHistory, stationIdentity,
  stationVisits, verifyAgentPackage, verifyRun } from 'superagent-station/sdk';
import { keyFingerprint } from '../src/bridge-crypto.js';
import { openStation } from '../src/station.js';
import { requireDemoLoopback } from './demo-loopback.mjs';

const runtime = fileURLToPath(new URL('../', import.meta.url));
const demoGoal = 'Prepare the approved recovery checklist for Apollo';
const idle = () => {};

export async function waitFor(check, label, seconds = 45) {
  const end = Date.now() + seconds * 1000;
  do {
    const value = await check();
    if (value) return value;
    await delay(125);
  } while (Date.now() < end);
  throw new Error('Timed out waiting for ' + label + '.');
}

function processFor(file, args) {
  const proc = spawn(process.execPath, [file, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = [];
  let errors = '';
  let exited;
  createInterface({ input: proc.stdout }).on('line', (line) => lines.push(line));
  proc.stderr.on('data', (part) => { errors = (errors + part).slice(-3000); });
  const closed = once(proc, 'exit').then(([code, signal]) => {
    exited = { code, signal, at: new Date().toISOString() };
    return exited;
  });
  return {
    ready: (match) => waitFor(() => {
      if (exited) throw new Error('Station exited at startup. ' + errors);
      return lines.find(match);
    }, 'the Station listener', 12),
    async stop() { if (!exited) proc.kill(); return closed; },
    // Non-graceful termination: SIGKILL on POSIX, TerminateProcess on Windows.
    // Waits for the actual exit event and reports what Node observed.
    async kill(seconds = 15) {
      if (exited) throw new Error('The child process had already exited.');
      const pid = proc.pid;
      const requestedAt = new Date().toISOString();
      const started = performance.now();
      const delivered = proc.kill('SIGKILL');
      const timer = new AbortController();
      const observed = await Promise.race([closed, delay(seconds * 1000, null, { signal: timer.signal }).catch(() => null)]);
      timer.abort();
      if (!observed) throw new Error('The child process did not exit after SIGKILL.');
      return { requested: { signal: 'SIGKILL', method: 'ChildProcess.kill', pid, requestedAt, delivered },
        observed: { code: observed.code, signal: observed.signal, exitedAt: observed.at,
          waitedMs: Math.round(performance.now() - started) } };
    },
  };
}

function packageFor(root, name, definition) {
  const record = signAgentPackage({ ...definition, privateKey: generateKeyPairSync('ed25519').privateKey });
  const { ref, publisherPin } = verifyAgentPackage(record);
  const file = path.join(root, name + '.json');
  fs.writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
  return { ref, record, publisherPin, file };
}

export async function startPlatformSample({ warm = false, holdAfter = 2, output = idle, lighthouseProxy } = {}) {
  const base = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(base, 'superagent-platform-')));
  const external = path.join(root, 'developer-applications');
  const nodes = ['home', 'editor', 'standby', 'library'].map((role) => ({ role, root: path.join(root, role) }));
  const [home, editor, standby, library] = nodes;
  let light;
  let proxy;
  async function close() {
    await Promise.allSettled([...nodes.map((node) => node.process?.stop()), light?.stop()]);
    await proxy?.close();
    if (path.dirname(fs.realpathSync(root)) === base && /^superagent-platform-[^\\/]+$/.test(path.basename(root))) {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
    }
  }
  try {
    fs.cpSync(path.join(runtime, 'examples'), external, { recursive: true });
    const sdkPackage = path.join(external, 'node_modules', 'superagent-station');
    fs.mkdirSync(sdkPackage, { recursive: true });
    fs.writeFileSync(path.join(sdkPackage, 'package.json'), JSON.stringify({ exports: { './sdk': './sdk.mjs' } }));
    const sdkUrl = pathToFileURL(path.join(runtime, 'sdk/index.js')).href;
    fs.writeFileSync(path.join(sdkPackage, 'sdk.mjs'), 'export * from ' + JSON.stringify(sdkUrl) + ';\n');
    const { libraryDefinition } = await import(pathToFileURL(path.join(external, 'reference-library/library.mjs')));
    const { notebookDefinition } = await import(pathToFileURL(path.join(external, 'project-notebook/notebook.mjs')));
    const worker = packageFor(root, 'storage-agent', libraryDefinition());
    const agent = packageFor(root, 'notebook-agent', notebookDefinition(worker.ref));
    async function start(node, port = '0') {
      node.process = processFor(path.join(external, 'project-notebook/app.mjs'),
        ['--state', node.root, '--role', node.role, '--bridge-port', port, '--package', agent.file]);
      node.info = JSON.parse(await node.process.ready((line) => line.startsWith('{"bridge":')));
      node.peer = stationIdentity(openStationProfile(node.root), node.info.bridge);
    }
    await Promise.all(nodes.map((node) => start(node)));
    const lightRoot = path.join(root, 'lighthouse');
    const lightIdentity = openStation({ stateDir: lightRoot });
    light = processFor(path.join(runtime, 'src/lighthouse-cli.js'), ['--state-dir', lightRoot, '--port', '0', '--owner-pin', home.peer.pin]);
    const port = (await light.ready((line) => line.startsWith('Lighthouse port: '))).slice('Lighthouse port: '.length);
    const endpoint = 'http://127.0.0.1:' + port;
    proxy = await lighthouseProxy?.(endpoint);
    const lighthouse = { label: 'Lighthouse', pin: keyFingerprint(lightIdentity.publicKey), endpoint: proxy?.endpoint ?? endpoint };
    await Promise.all(nodes.map(async (node) => {
      for (const peer of [...nodes.filter((other) => other !== node).map((other) => other.peer), lighthouse]) {
        await stationAction(node.root, 'pair', { peer, verifiedPin: peer.pin });
      }
    }));
    await stationAction(standby.root, 'standby-allow', { owner: home.peer.pin });
    await stationAction(home.root, 'recovery', { standby: standby.peer.pin, lighthouse: lighthouse.pin, leaseSeconds: 4 });
    for (const node of [editor, standby]) {
      await stationAction(node.root, 'resource-policy', { data: ['project-notebook'], capacity: node === editor ? 5 : 4 });
      await stationAction(node.root, 'package-approve', { ref: agent.ref, publisherPin: agent.publisherPin, project: 'apollo',
        owners: [home.peer.pin, node.peer.pin], operations: ['prepare-recovery'], commands: ['start-note', 'save-note'], delegates: ['backup'],
        snapshots: true, model: null, returns: ['id', 'backupId', 'status'], holdAfter: node === editor ? holdAfter : 0 });
    }
    for (const node of [home, standby, ...(warm ? [editor] : [])]) {
      await stationAction(node.root, 'package-install', { record: agent.record, publisherPin: agent.publisherPin });
    }
    await stationAction(library.root, 'resource-policy', { data: ['recovery-library'], capacity: 4 });
    await stationAction(library.root, 'package-install', { record: worker.record, publisherPin: worker.publisherPin });
    await stationAction(library.root, 'package-approve', { ref: worker.ref, publisherPin: worker.publisherPin, project: 'apollo',
      owners: [home.peer.pin, editor.peer.pin, standby.peer.pin], operations: ['find-backup'], commands: ['usable-backup'],
      delegates: [], model: null, returns: ['backupId', 'checklist'], snapshots: false, holdAfter: 0 });
    const resident = await stationAction(library.root, 'worker-reside', { ref: worker.ref, project: 'apollo' });
    output('Home notebook private link ' + home.info.link);
    output('Editor notebook private link ' + editor.info.link);
    output('Standby notebook private link ' + standby.info.link);
    async function appState(node) {
      const link = new URL(fs.readFileSync(node.info.link, 'utf8').trim());
      const result = await fetch(new URL('/state', link.origin), { headers: { Authorization: 'Bearer ' + link.hash.slice(1) } });
      if (!result.ok) throw new Error('The notebook was unavailable.');
      return result.json();
    }
    const trust = { stations: nodes.map(({ peer }) => peer.pin), lighthouses: [lighthouse.pin] };
    const find = (node, id) => stationHistory(openStationProfile(node.root), id)[0];
    return { root, nodes, home, editor, standby, library, lighthouse, agent, worker, resident, trust, appState, find, close,
      launch: () => stationAction(home.root, 'launch', { kind: 'agent', protected: true, input: { ref: agent.ref,
        project: 'apollo', operation: 'prepare-recovery', input: { project: 'apollo', goal: demoGoal }, initialState: { phase: 0 } } }),
      visits: (node) => stationVisits(openStationProfile(node.root)),
      restart: async (node) => { const port = new URL(node.info.bridge).port; await node.process.stop(); await start(node, port); },
    };
  } catch (error) { await close(); throw error; }
}

async function settled(sample, id) {
  return waitFor(() => {
    const view = sample.find(sample.home, id);
    if (view?.state === 'paused') throw new Error(view.error.code + ' ' + view.error.message);
    return view?.state === 'completed' && view;
  }, 'the original mission to complete');
}

export async function runPlatformDemo({
  output = console.log, pause, directory, warm = false, outage = true, lighthouseProxy, stationConsole = false, openConsole,
} = {}) {
  const sample = await startPlatformSample({ warm, holdAfter: outage ? 2 : 0, output, lighthouseProxy });
  const start = performance.now();
  try {
    let run;
    if (pause) {
      if (stationConsole) {
        const linkFile = path.join(sample.home.root, 'operator-link.txt');
        output('Home Station private link file ' + linkFile);
        output('Select Project notebook agent, prepare-recovery, the apollo project and ' + sample.editor.peer.label + '.');
        output('Enter goal “' + demoGoal + '”, project apollo and starting phase 0.');
        output('Enable Lighthouse standby, review the Visa request and send the agent.');
        await openConsole?.(linkFile, demoGoal);
      } else output('Open Home notebook. Send the goal “' + demoGoal + '” with protection enabled.');
      run = await waitFor(() => stationHistory(openStationProfile(sample.home.root))[0], 'the agent launch', 600);
    } else run = await sample.launch();
    output(`Mission ${run.id} · Passport ${run.agentId}`);
    let checkpoint = null;
    let fenced = null;
    let crash = null;
    if (outage) {
      checkpoint = await waitFor(() => {
        const view = sample.find(sample.home, run.id);
        if (view?.state === 'paused') throw new Error(view.error.code + ' ' + view.error.message);
        const active = sample.visits(sample.editor).find(({ stage }) => stage?.missionId === run.id && stage.turn === 2);
        if (active?.error) throw new Error(active.error.code + ' ' + active.error.message);
        return active;
      }, 'the committed native change and worker finding');
      const before = await sample.appState(sample.editor);
      assert.equal(before.notebook.data.notes[0].status, 'draft');
      assert.equal(before.notebook.revision, 1);
      assert.equal(before.notebook.receipts.length, 1);
      const draftReceipt = structuredClone(before.notebook.receipts[0]);
      assert.equal(draftReceipt.command, 'start-note');
      assert.equal(draftReceipt.actor.agentId, run.agentId);
      const holderView = sample.find(sample.home, run.id);
      output('Editor saved a native draft and signed worker finding at ' + checkpoint.stage.committedAt + '.');
      await pause?.('Press Enter to stop the active Editor. ');
      const termination = await sample.editor.process.kill();
      assert.equal(termination.requested.delivered, true, 'SIGKILL was not delivered to the Editor.');
      const { code, signal } = termination.observed;
      assert.ok(signal === 'SIGKILL' || (process.platform === 'win32' && signal === null && Number.isInteger(code) && code !== 0),
        `The Editor did not exit from SIGKILL (code ${code}, signal ${signal}).`);
      assert.equal(holderView?.holder, sample.editor.peer.pin, 'The Editor was not the active holder at termination.');
      output(`Editor process ${termination.requested.pid} terminated (code ${termination.observed.code}, signal ${termination.observed.signal}).`);
      crash = { requested: termination.requested, observed: termination.observed, platform: process.platform,
        missionId: run.id, agentId: run.agentId, visitId: checkpoint.id, committedStage: checkpoint.stage,
        holderAtTermination: holderView.holder, notebookRevision: before.notebook.revision,
        draftReceipt, draftNote: structuredClone(before.notebook.data.notes[0]) };
      const takeover = await waitFor(() => {
        const view = sample.find(sample.standby, run.id);
        if (view?.state === 'paused') throw new Error(view.error.code + ' ' + view.error.message);
        return view?.recovered && view;
      }, 'Lighthouse takeover');
      assert.ok(takeover);
      assert.equal(takeover.agentId, run.agentId);
      await sample.restart(sample.editor);
      fenced = await waitFor(() => sample.visits(sample.editor).find(({ id, state }) => id === checkpoint.id && state === 'fenced'), 'the former holder to be fenced');
      output('Standby took custody. The restarted Editor was fenced.');
    }
    const done = await settled(sample, run.id);
    const record = exportRun(openStationProfile(sample.home.root), run.id);
    const verified = verifyRun(record, sample.trust);
    assert.equal(verified.agentId, run.agentId);
    assert.equal(verified.delegations, 1);
    assert.equal(verified.recoveryHops, outage ? 1 : 0);
    assert.equal(done.platform.output.backupId, 'apollo-r17');
    assert.equal(done.platform.output.status, 'ready');
    assert.equal(record.payload.run.journal.find(({ work }) => work).work.finding.payload.output.auditTag, undefined);
    const projectHost = outage ? sample.standby : sample.editor;
    const reopened = await sample.appState(projectHost);
    assert.equal(reopened.notebook.revision, 2);
    assert.equal(reopened.notebook.data.notes.length, 1);
    assert.equal(reopened.notebook.data.notes[0].status, 'ready');
    assert.equal(reopened.notebook.receipts[0].actor.agentId, run.agentId);
    const receipts = reopened.notebook.receipts;
    assert.equal(receipts.length, 2);
    assert.deepEqual(receipts.map(({ command }) => command), ['start-note', 'save-note']);
    assert.equal(new Set(receipts.map(({ key }) => key)).size, 2);
    assert.deepEqual(reopened.notebook.events.map(({ revision }) => revision), [1, 2]);
    assert.ok(receipts.every(({ actor }) => actor.agentId === run.agentId));
    assert.equal(verified.missionId, run.id);
    assert.equal(verified.metrics.modelCalls, 0);
    assert.equal(record.payload.run.journal.filter(({ work }) => work).length, 1);
    if (crash) {
      assert.deepEqual(receipts[0], crash.draftReceipt);
      assert.equal(fenced.id, crash.visitId);
    }
    const traffic = await Promise.all(sample.nodes.map(async (node) => ({ label: node.peer.label, ...((await sample.appState(node)).metrics) })));
    const evidence = { platform: process.platform, node: process.version, topology: [...sample.nodes.map(({ peer }) => peer), sample.lighthouse],
      verified, checkpoint, fenced, elapsedMs: Math.round(performance.now() - start), traffic, reopenedProjectRevision: reopened.notebook.revision };
    const runText = JSON.stringify(record, null, 2) + '\n';
    evidence.nativeReceipts = { host: projectHost.peer.label, revision: reopened.notebook.revision,
      receipts: receipts.map(({ key, command, inputDigest }) => ({ key, command, inputDigest })),
      readyNotes: reopened.notebook.data.notes.filter(({ status }) => status === 'ready').length,
      workerFindings: record.payload.run.journal.filter(({ work }) => work).length, modelCalls: verified.metrics.modelCalls };
    if (crash) {
      evidence.termination = { ...crash, draftReceiptPreserved: true, recoveredBy: sample.standby.peer.label,
        fencedVisit: fenced.id, fencedState: fenced.state,
        runRecord: { file: `run-${run.id}.json`, sha256: createHash('sha256').update(runText).digest('hex') } };
    }
    if (outage) {
      await sample.restart(projectHost);
      const afterRestart = await sample.appState(projectHost);
      assert.deepEqual(afterRestart.notebook, reopened.notebook);
      assert.equal(sample.find(projectHost, run.id).agentId, run.agentId);
      evidence.projectRestartVerified = true;
    }
    if (directory) {
      fs.mkdirSync(directory, { recursive: true });
      const recordFile = path.join(directory, 'run-' + run.id + '.json');
      const trustFile = path.join(directory, 'trust-' + run.id + '.json');
      fs.writeFileSync(recordFile, runText, { mode: 0o600 });
      fs.writeFileSync(trustFile, JSON.stringify(sample.trust, null, 2) + '\n', { mode: 0o600 });
      fs.writeFileSync(path.join(directory, `evidence-${run.id}.json`), JSON.stringify(evidence, null, 2) + '\n', { mode: 0o600 });
      fs.copyFileSync(sample.agent.file, path.join(directory, 'notebook-agent.json'));
      fs.copyFileSync(sample.worker.file, path.join(directory, 'storage-agent.json'));
      output('Verify offline with node "' + path.join(runtime, 'src/operator-cli.js') + '" verify-record --file "' +
        recordFile + '" --trust "' + trustFile + '"');
    }
    output('The same Passport finished the native notebook with the approved apollo-r17 checklist.');
    output('RESULT ' + JSON.stringify({ ...verified, elapsedMs: evidence.elapsedMs, platform: evidence.platform }));
    await pause?.('Press Enter to close the temporary Stations. ');
    return { evidence, record, trust: sample.trust };
  } finally { await sample.close(); }
}

const commandPath = process.argv[1];
if (commandPath && fs.existsSync(commandPath) && fs.realpathSync(commandPath) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const { values } = parseArgs({ options: { automatic: { type: 'boolean' }, 'out-dir': { type: 'string' },
    benchmark: { type: 'boolean' }, 'station-console': { type: 'boolean' } } });
  const input = values.automatic || values.benchmark ? null : terminal({ input: process.stdin, output: process.stdout });
  try {
    await requireDemoLoopback();
    const directory = path.resolve(values['out-dir'] ?? 'superagent-platform-evidence');
    if (values.benchmark) {
      const cold = await runPlatformDemo({ directory: path.join(directory, 'cold'), outage: false });
      const warm = await runPlatformDemo({ directory: path.join(directory, 'warm'), outage: false, warm: true });
      const comparison = { cold: cold.evidence, warm: warm.evidence };
      fs.writeFileSync(path.join(directory, 'package-cache-comparison.json'), JSON.stringify(comparison, null, 2) + '\n');
    } else await runPlatformDemo({ directory, stationConsole: values['station-console'],
      pause: input ? (prompt) => input.question(prompt) : undefined });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally { input?.close(); }
}
