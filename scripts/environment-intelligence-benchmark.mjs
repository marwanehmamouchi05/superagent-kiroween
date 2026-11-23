import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { recordDigest } from '../src/custody.js';
import { openStationProfile, stationAction } from '../sdk/index.js';
import { WORKSPACE_CONTEXT_PROFILES } from '../src/workspace/context.js';
import { createLocalSemanticRanker } from '../src/environment/semantic-provider.js';

const { values } = parseArgs({ options: { out: { type: 'string' }, 'semantic-profile': { type: 'string' } } });
if (!values.out) throw Error('Provide a new --out filename.');
const fixture = JSON.parse(fs.readFileSync(new URL('../fixtures/creator-retrieval-evaluation.json', import.meta.url), 'utf8'));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'superagent-evidence-benchmark-'));

try {
  openStationProfile(root, { init: 'Evidence Benchmark' });
  const projects = new Set(fixture.queries.map(({ project }) => project));
  for (const id of projects) {
    await stationAction(root, 'project-create', { id, title: 'Independent project procedure fixtures' });
    for (const doc of fixture.documents.filter((row) => row.project === id && row.expires > fixture.now)) {
      const present = await stationAction(root, 'project-read', { projectId: id });
      await stationAction(root, 'project-entry', { projectId: id, expectedRevision: present.revision, entry: {
        id: doc.id, kind: 'evidence', text: doc.text, scope: { kind: 'project' },
      } });
    }
  }
  const semanticRanker = values['semantic-profile'] ? createLocalSemanticRanker(JSON.parse(fs.readFileSync(values['semantic-profile'], 'utf8'))) : undefined;
  const result = { catalogFixtureDigest: recordDigest(fixture), node: process.version, platform: process.platform,
    generativeModelCalls: 0, paidModelCalls: 0, semanticDevice: semanticRanker?.device ?? null, trials: [] };
  const candidates = Object.entries(WORKSPACE_CONTEXT_PROFILES).filter(([name]) => name !== 'semantic' || semanticRanker);
  for (const [name, profile] of candidates) {
    const rows = [];
    for (const item of fixture.queries) {
      const elapsedMicros = [];
      const cpuMicros = [];
      let first = null;
      for (let i = 0; i < 2; i++) {
        const begin = performance.now();
        const cpu = process.cpuUsage();
        const found = await stationAction(root, 'project-context', {
          projectId: item.project, selection: { query: item.query, profile, maxChars: 1400 },
        }, { semanticRanker });
        const spent = process.cpuUsage(cpu);
        elapsedMicros.push(Math.round((performance.now() - begin) * 1000));
        cpuMicros.push(spent.user + spent.system);
        first = found.entries[0]?.id ?? null;
      }
      rows.push({ id: item.id, group: item.group, expected: item.expected, first, elapsedMicros, cpuMicros });
    }
    const heldOut = rows.filter(({ group }) => group === 'paraphrase' || group === 'exact');
    result.trials.push({ name, profile, rows, heldOutCorrect: heldOut.filter(({ expected, first }) => expected === first).length,
      heldOutCases: heldOut.length });
  }
  fs.writeFileSync(values.out, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(result.trials.map(({ profile, heldOutCorrect, heldOutCases }) => ({ profile, heldOutCorrect, heldOutCases }))));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
