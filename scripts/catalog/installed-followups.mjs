import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const inputs = ['installed', 'provider', 'quorum', 'windows-apps', 'ubuntu-apps', 'windows-probes', 'ubuntu-probes', 'out'];
const { values } = parseArgs({ options: Object.fromEntries(inputs.map((key) => [key, { type: 'string' }])) });
assert.ok(inputs.every((name) => values[name]), 'Supply the installed package, original application/provider/probe evidence and new output directory.');
const { openStationProfile, stationAction, verifyRun } = await import(pathToFileURL(path.resolve(values.installed, 'sdk/index.js')).href);
const out = path.resolve(values.out);
fs.mkdirSync(out, { mode: 0o700 });
const digests = {};
function read(key, file = values[key]) {
  const bytes = fs.readFileSync(file);
  digests[key] = createHash('sha256').update(bytes).digest('hex');
  return JSON.parse(bytes);
}
const modelFile = read('provider');
const state = path.resolve(path.dirname(values.provider), 'station');
const owner = openStationProfile(state);
assert.ok(owner.identity.verifies(modelFile));
const { local, codex, cases, trust, release } = modelFile.payload;
assert.deepEqual(trust, { stations: [owner.pin], lighthouses: [] });
assert.ok(owner.identity.verifies(codex.review));
for (const row of local.trials) assert.deepEqual(verifyRun(row.record, trust), row.verified);
const trials = new Map(local.trials.map((row) => [row.id + '/' + row.arm, row]));
const raw = cases.map(({ id, expected }) => {
  const direct = trials.get(id + '/direct');
  const retrieval = trials.get(id + '/retrieval');
  const verifiedCodex = codex.scores.find((value) => value.id === id);
  return { id, heldOut: true, expected, actual: retrieval.answer, baseline: direct.answer, measurement: {
    localDirect: direct.verified.metrics, localRetrieval: retrieval.verified.metrics, codexAnswer: verifiedCodex.answer,
    directMillis: direct.wallMs, retrievalMillis: retrieval.wallMs,
  } };
});
const measured = [{
  id: '10-12', title: 'Retrieval-augmented live local generation',
  method: 'Feed the installed project-memory selection into an actual Qwen call and independently check the signed output.',
  scope: 'Six held-out synthetic backup questions with corrected, restricted, independently supported and absent evidence.',
  baseline: 'Same model, Station permissions and budget with empty context. The query is unchanged.',
  metric: 'Exact answer or abstention and signed usage counters.',
  decision: 'Use current scoped project notes for questions about local facts. Require typed checks before acting on answers.',
  implementation: { release, model: local.model, weights: local.weights, codex: codex.model },
  cases: raw,
}];
const replay = [];
for (const { id, expected, actual } of raw) {
  const projectId = 'grounding-' + id;
  const project = await stationAction(state, 'project-read', { projectId });
  const context = await stationAction(state, 'project-context', { projectId, selection: {
    query: 'approval code for ' + project.title, maxChars: 8000, profile: 'workspace-bm25-v1',
  } });
  const prefix = 'The approval code for ' + project.title + ' is ';
  const options = new Set(context.entries.filter(({ text }) => text.startsWith(prefix))
    .map(({ text }) => text.slice(prefix.length)).flatMap((text) => /^[a-z]+\.$/.test(text) ? [text.slice(0, -1)] : []));
  const chosen = options.size === 1 ? [...options][0] : null;
  replay.push({ id, heldOut: true, expected, actual: chosen ?? actual, baseline: actual,
    measurement: { projectedFallbackCalls: chosen === null ? 1 : 0, baselineCalls: 1 } });
}
const simulation = [{
  id: '10-15', title: 'Deterministic early exit with saved model fallback',
  method: 'Use an exact scoped field reader for one unambiguous answer and replay the recorded model result for other inputs.',
  scope: 'Counterfactual replay of the six measured prompts. Call savings are a replay estimate for this exact fixture.',
  baseline: 'Call the same local model with project context on every input.',
  metric: 'Exact answer and baseline versus projected fallback calls.',
  decision: 'Evaluate a live early-exit integration on wider formats and measure actual calls before deployment.',
  cases: replay,
}];

const quorum = read('quorum');
assert.equal(quorum.etcdReplicas, 3);
assert.equal(quorum.gateways, 2);
const quorumCases = [
  ['alternate-gateway-and-member-loss', quorum.gatewayAndReplicaLoss],
  ['minority-pauses', quorum.partitionPaused],
  ['restored-quorum-resumes', quorum.resumedWithQuorum],
  ['simultaneous-claims-have-one-winner', quorum.oneConcurrentClaim],
  ['return-fenced', quorum.staleHolder === 'FENCED'],
].map(([id, actual]) => ({ id, heldOut: true, expected: true, actual, baseline: null }));
assert.ok(quorumCases.every(({ actual }) => actual));
measured.push({
  id: '09-04', title: 'Installed quorum Lighthouse on actual etcd Raft',
  method: 'Three loopback etcd members and two Lighthouse gateways exercise gateway loss, partition, quorum recovery, contention and fencing.',
  scope: 'Separate processes on one machine. Verified invariants of the installed release.',
  baseline: 'The fixture tests exact quorum invariants. A matched single-store outage comparator is unavailable for this trace.',
  baselineComparable: false, metric: 'One authority, safety through minority and resumption with quorum.',
  decision: 'Use the quorum store when continued authority through member or gateway loss is required. Measure independently powered topology separately.',
  implementation: { release, engine: 'etcd 3.6.16', replicas: 3, gateways: 2 },
  cases: quorumCases,
});

const windowsApps = read('windows-apps').payload;
const ubuntuApps = read('ubuntu-apps').payload;
assert.equal(windowsApps.os, 'win32');
assert.equal(ubuntuApps.os, 'linux');
for (const app of [windowsApps, ubuntuApps]) {
  assert.equal(app.release, release);
  for (const [index, record] of app.records.entries()) assert.deepEqual(verifyRun(record, app.trust), app.metrics[index]);
}
const appAssertions = [
  ['git-approved-only', (app) => app.nativeCalls.gitScoped === 1 && app.nativeCalls.gitRestricted === 0],
  ['owner-denies-other-scope', (app) => app.denied.code === 'APPROVAL_REQUIRED'],
  ['sqlite-native-replay', (app) => isDeepStrictEqual(app.replay.nativeRow, [{ applied: 1, effects: 1 }]) && app.nativeCalls.sqlite === 2],
];
measured.push({
  id: '16-16', title: 'Host-diverse native admission and replay checks',
  method: 'Repeat the same installed Git and SQLite mission protocol under independent Station identities on Windows and Ubuntu.',
  scope: 'Two operating systems with one physical laptop. Same approved project contracts and independent native executables.',
  baseline: 'The same check on Windows only.',
  metric: 'Each safety and persistence outcome holds on both tested systems.',
  decision: 'Use mixed-OS checks to qualify native adapters. The scoped Git read and SQLite replay behaved the same on both systems.',
  implementation: { release, windows: windowsApps.versions, ubuntu: ubuntuApps.versions },
  cases: appAssertions.map(([id, verify]) => ({ id, heldOut: true, expected: true,
    actual: verify(windowsApps) && verify(ubuntuApps), baseline: verify(windowsApps) })),
});

const original = read('windows-probes');
const replica = read('ubuntu-probes');
const decisions = (rows) => rows.map(({ id, cases }) => [id, cases.map(({ id, heldOut, actual, expected, baseline }) =>
  [id, heldOut, actual, expected, baseline])]);
const reproduced = original.groups.map(({ key, sourceSha256, rows }) => {
  const other = replica.groups.find((group) => group.key === key);
  return { id: key, heldOut: true, expected: true,
    actual: sourceSha256 === other?.sourceSha256 && isDeepStrictEqual(decisions(rows), decisions(other.rows)), baseline: null,
    measurement: { rows: rows.length, sourceSha256 } };
});
assert.ok(reproduced.every(({ actual }) => actual));
measured.push({
  id: '16-07', title: 'Independent Windows and Ubuntu computational replication',
  method: 'Execute the same hashed experiment modules from fresh Node processes on separate operating systems and compare exact decisions.',
  scope: 'Cross-OS replication on one physical laptop, with the artifacts retained for independent analysis.',
  baseline: 'A single host supplies the reference outcomes. The case measures independent reproduction of those outcomes.',
  baselineComparable: false, metric: 'Group source hashes and all expected, candidate and comparator decisions match.',
  decision: 'Use matched cross-OS execution to qualify portable procedures and record any disagreement before promotion.',
  implementation: { windows: original.node, ubuntu: replica.node },
  cases: reproduced,
});

for (const [name, rows] of [['measured', measured], ['simulation', simulation]]) {
  fs.writeFileSync(path.join(out, name + '.json'), JSON.stringify(rows, null, 2) + '\n', { flag: 'wx' });
}
fs.writeFileSync(path.join(out, 'source-digests.json'), JSON.stringify(digests, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ measured: measured.map(({ id }) => id), replayProjectedCalls: replay.reduce((n, row) => n + row.measurement.projectedFallbackCalls, 0),
  replicated: reproduced.reduce((n, row) => n + row.measurement.rows, 0) }));
