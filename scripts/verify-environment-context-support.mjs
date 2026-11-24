import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { openStationProfile, stationAction } from '../sdk/index.js';
import { recordDigest } from '../src/custody.js';
import { WORKSPACE_CONTEXT_PROFILES } from '../src/workspace/context.js';

const { values } = parseArgs({ options: { out: { type: 'string' }, 'legacy-package': { type: 'string' } } });
assert.ok(values.out, 'Supply a new output directory with --out.');
const directory = path.resolve(values.out);
fs.mkdirSync(directory, { mode: 0o700 });
const root = path.join(directory, 'station');
const station = openStationProfile(root, { init: 'Context support verification' });
const action = (command, data, options) => stationAction(root, command, data, options);
const projectScope = { kind: 'project' };

function casesFor(topic, depth) {
  const evidence = (id, text, extras = {}) => ({ id, text: topic + ' ' + text, kind: 'evidence', scope: projectScope, ...extras });
  const a = evidence('primary', 'initial reference observation');
  const b = evidence('independent', 'independent observation');
  const refreshed = evidence('revision', 'corrected reference observation', { supersedes: a.id });
  const disputed = evidence('derived', 'inference from initial observations', { support: [[a.id]] });
  const connected = evidence('descriptive', 'review notes for the original report', { links: [a.id] });
  const testCase = (name, history, current) => ({ id: topic + '-' + name, history,
    expected: [...current, connected.id].sort(), query: topic + ' observations and report' });
  const chain = Array.from({ length: depth }, (_, index) => evidence('chain-' + index, 'dependent evidence ' + index,
    { support: [[index ? 'chain-' + (index - 1) : disputed.id]] }));
  return [
    testCase('retraction', [a, disputed, connected, refreshed], [refreshed.id]),
    testCase('independent', [a, b, { ...disputed, support: [[a.id], [b.id]] }, connected, refreshed],
      [b.id, disputed.id, refreshed.id]),
    testCase('conjunction', [a, b, { ...disputed, support: [[a.id, b.id]] }, connected, refreshed], [b.id, refreshed.id]),
    testCase('transitive', [a, b, disputed, ...chain,
      evidence('alternate', 'independently recoverable evidence', { support: [[chain.at(-1).id], [b.id]] }),
      connected, refreshed], [b.id, 'alternate', refreshed.id]),
    testCase('replacement', [a, disputed, connected, refreshed,
      evidence('new-claim', 'new inference from corrected evidence', { support: [[refreshed.id]], supersedes: disputed.id })],
    [refreshed.id, 'new-claim']),
  ];
}

const fixtures = [['archive', 2], ['application', 5], ['inventory', 13], ['release', 39]]
  .flatMap(([topic, depth]) => casesFor(topic, depth));
const results = [];
for (const fixture of fixtures) {
  for (const withSupport of [false, true]) {
    const projectId = fixture.id + (withSupport ? '-support' : '-descriptive');
    await action('project-create', { id: projectId, title: fixture.id });
    let revision = 0;
    for (const { support, ...data } of fixture.history) {
      const entry = withSupport && support ? { ...data, support } : data;
      await action('project-entry', { projectId, expectedRevision: revision, entry });
      revision += 1;
    }
    for (const profile of [WORKSPACE_CONTEXT_PROFILES.lexical, WORKSPACE_CONTEXT_PROFILES.bm25]) {
      const selection = { query: fixture.query, profile, maxChars: 150000 };
      const timings = [];
      let ids;
      let characters;
      for (let i = 0; i < 3; i++) {
        const start = performance.now();
        const result = await action('project-context', { projectId, selection });
        timings.push(Math.round((performance.now() - start) * 1000));
        const returned = result.entries.map(({ id }) => id).sort();
        if (ids) assert.deepEqual(returned, ids);
        ids = returned;
        characters = result.characters;
      }
      const stale = ids.filter((id) => !fixture.expected.includes(id));
      const missing = fixture.expected.filter((id) => !ids.includes(id));
      if (withSupport) assert.deepEqual(ids, fixture.expected, projectId + ' at ' + profile);
      results.push({ fixture: fixture.id, withSupport, profile, ids, expected: fixture.expected,
        stale, missing, signedEntries: revision, elapsedMicros: timings, characters });
    }
  }
}
assert.ok(results.some(({ withSupport, stale }) => !withSupport && stale.length > 0));

const projectId = 'handoff-support';
const selection = { query: 'status', maxChars: 20000 };
const handoff = { task: 'Verify archive status', maxChars: selection.maxChars };
await action('project-create', { id: projectId, title: 'Signed continuation support' });
const intent = await action('intent-preview', { projectId, intent: { request: 'Verify the archive status.', mode: 'test' } });
await action('intent-approve', { projectId, preview: intent });
const add = async (id, text, extras = {}) => {
  const { revision } = await action('project-read', { projectId });
  return action('project-entry', { projectId, expectedRevision: revision,
    entry: { id, kind: 'evidence', text, scope: projectScope, ...extras } });
};
await add('status-a', 'Initial public status');
await add('claim', 'Derived public status', { support: [['status-a']] });
await add('private-a', 'Hidden mission observation', { scope: { kind: 'mission', id: 'authorized-mission' } });
await assert.rejects(() => add('scope-violation', 'Public entry referencing private support', { support: [['private-a']] }),
  { code: 'WORKSPACE', message: /links never widen access/ });
const before = await action('project-handoff', { projectId, selection: handoff });
assert.ok(station.identity.verifies(before.record));
assert.ok(before.record.payload.handoff.context.entries.some(({ id }) => id === 'claim'));
await add('status-b', 'Corrected public status', { supersedes: 'status-a' });
const reopened = openStationProfile(root);
assert.equal(reopened.pin, station.pin);
const after = await action('project-handoff', { projectId, selection: handoff });
assert.ok(reopened.identity.verifies(before.record));
assert.ok(reopened.identity.verifies(after.record));
const afterEntries = after.record.payload.handoff.context.entries;
assert.ok(!afterEntries.some(({ id }) => ['claim', 'status-a', 'private-a'].includes(id)));
assert.ok(afterEntries.some(({ id }) => id === 'status-b'));
const requestFile = path.join(directory, 'handoff-request.json');
fs.writeFileSync(requestFile, JSON.stringify({ projectId, selection: handoff }), { flag: 'wx', mode: 0o600 });
const cli = fileURLToPath(new URL('../src/operator-cli.js', import.meta.url));
const freshProcess = JSON.parse(execFileSync(process.execPath, [cli, 'project-handoff', '--state-dir', root, '--file', requestFile],
  { encoding: 'utf8', windowsHide: true }));
assert.ok(reopened.identity.verifies(freshProcess.record));
assert.deepEqual(freshProcess.record.payload.handoff, after.record.payload.handoff);
const encoded = [];
await action('project-context', { projectId, selection: { ...selection, profile: WORKSPACE_CONTEXT_PROFILES.semantic } }, {
  semanticRanker: { rank: ({ documents }) => { encoded.push(...documents); return documents.map(() => 0); } },
});
assert.ok(encoded.includes('Corrected public status'));
assert.ok(!encoded.some((text) => ['Initial public status', 'Derived public status', 'Hidden mission observation'].includes(text)));
let upgradedFrom = null;
if (values['legacy-package']) {
  const prior = path.resolve(values['legacy-package']);
  const { stationAction: legacy } = await import(pathToFileURL(path.join(prior, 'sdk/index.js')).href);
  const info = JSON.parse(fs.readFileSync(path.join(prior, 'package.json'), 'utf8'));
  const projectId = 'legacy-context';
  await legacy(root, 'project-create', { id: projectId, title: 'Legacy evidence before upgrade' });
  const entry = { id: 'legacy-finding', text: 'Legacy approved evidence', kind: 'evidence', scope: projectScope };
  await legacy(root, 'project-entry', { projectId, expectedRevision: 0, entry });
  const selected = await legacy(root, 'project-context', { projectId, selection });
  assert.deepEqual(await action('project-context', { projectId, selection }), selected);
  await action('project-entry', { projectId, expectedRevision: 1,
    entry: { ...entry, id: 'new-support', text: 'Evidence from the upgraded runtime', support: [[entry.id]] } });
  const migrated = await action('project-context', { projectId, selection });
  assert.deepEqual(migrated.entries.map(({ id }) => id).sort(), [entry.id, 'new-support']);
  assert.deepEqual(migrated.entries.find(({ id }) => id === 'new-support').support, [[entry.id]]);
  upgradedFrom = info.version;
}
const summary = [false, true].map((withSupport) => {
  const rows = results.filter((row) => row.withSupport === withSupport);
  return { withSupport, queries: rows.length, exact: rows.filter(({ stale, missing }) => !stale.length && !missing.length).length,
    staleReturned: rows.reduce((total, row) => total + row.stale.length, 0),
    currentMissing: rows.reduce((total, row) => total + row.missing.length, 0),
    maxProjectEntries: Math.max(...rows.map(({ signedEntries }) => signedEntries)) };
});
const evidence = { type: 'context-support-benchmark', fixtureDigest: recordDigest(fixtures), fixtures, node: process.version,
  platform: process.platform, modelCalls: 0, paidTokens: 0, scopeViolationRejected: true, cliReopened: true, upgradedFrom,
  semanticDocuments: encoded, handoff: { before: before.record, after: after.record }, summary, results };
fs.writeFileSync(path.join(directory, 'evidence.json'), JSON.stringify(station.identity.sign(evidence), null, 2) + '\n',
  { flag: 'wx', mode: 0o600 });
console.log(JSON.stringify(summary));
