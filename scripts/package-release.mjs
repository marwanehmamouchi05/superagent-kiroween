import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = path.resolve(process.argv[2] ?? path.join(root, 'dist'));
const npm = process.env.npm_execpath;
if (!npm) throw new Error('Use npm run package to build the release.');
fs.mkdirSync(out, { recursive: true });
const packed = spawnSync(process.execPath, [npm, 'pack', '--ignore-scripts', '--json', '--pack-destination', out], {
  cwd: root, encoding: 'utf8', windowsHide: true,
});
if (packed.status !== 0) throw new Error(packed.stderr || packed.error?.message || 'npm pack failed.');
const [record] = JSON.parse(packed.stdout);
const files = new Set(record.files.map(({ path }) => path));
for (const required of [
  'LICENSE',
  'docs/creator-quickstart.md', 'docs/creator-sdk-for-assistants.md', 'docs/creator-sdk-reference.v1.json', 'docs/workspace-design.md',
  'scripts/verify-creator-usability.mjs',
  'scripts/verify-agent-travel.mjs', 'docs/kiroween-travel-demo.md', 'operator-console/agent-journey.js',
  'operator-console/agent-journey.css', '.kiro/specs/superagent-operator-release/agent-travel-flow.md',
  'operator-console/workspace-layout.js', 'operator-console/workspace-layout.css', 'operator-console/superagent-mark.png', 'src/workspace/layout.js',
  'src/creator/recipes.js', 'src/creator/operator.js', 'src/creator/workbench.js', 'operator-console/creator.js',
  'src/creator/repair.js', 'src/creator/advice.js', 'src/creator/draft.js', 'scripts/catalog/cognitive-probes.mjs', 'scripts/creator-repair-verification.mjs',
  'src/environment/semantic-provider.js', 'src/environment/kiro-budget.js', 'src/workspace/context-relevance.js',
  'scripts/workspace-semantic.py', 'scripts/environment-intelligence-benchmark.mjs',
  'scripts/verify-environment-context-support.mjs', 'scripts/verify-environment-team-distributed.mjs',
  'scripts/lib/environment-team-evidence.mjs', 'test/workspace-context-support.test.js',
  '.kiro/specs/superagent-environment/design.md',
  'fixtures/ai-architecture-catalog.csv', 'scripts/catalog-benchmark.mjs', '.kiro/specs/superagent-creator/design.md', 'docs/creator.md',
  'src/airport-cli.js', 'src/workspace/operator.js', 'src/workspace/context.js', 'operator-console/station-tools.js',
  'src/platform/hierarchy.js', 'src/workspace/maintenance.js',
  'src/workspace/skill-evidence.js', 'src/workspace/batch.js', 'src/workspace/batch-execution.js',
  'src/workspace/batch-progress.js', 'src/workspace/batch-control.js', 'operator-console/batch.js', 'src/platform/model-provider.js',
  'docs/workspace-install.md',
  '.kiro/specs/superagent-workspace/requirements.md', '.kiro/specs/superagent-workspace/executable-batches.md',
  'src/operator-cli.js', 'src/restore-verifier.js', 'src/mission-definition.js', 'src/run-record.js',
  'operator-console/index.html', 'operator-console/station.css', 'operator-console/shell.js', 'operator-console/mission-builder.js',
  'scripts/operator-demo.mjs', 'src/workspace/code-host.js', '.kiro/specs/superagent-2.0/requirements.md',
  'sdk/index.js', 'src/platform/application-host.js', 'src/platform/anthropic.js', 'scripts/platform-demo.mjs', 'scripts/demo-loopback.mjs',
  'scripts/cache-benchmark.mjs', 'test/demo-launch.test.js',
  'examples/project-notebook/app.mjs', 'examples/reference-library/library.mjs', 'docs/platform-sdk.md',
  'src/platform/durable-application-host.js', 'src/lighthouse-store.js', 'scripts/quorum-rehearsal.mjs',
  'docs/platform-1.0.md', 'docs/kiroween-resurrection.md', '.kiro/specs/superagent-1.0/requirements.md',
  'scripts/verify-kiroween-admission.mjs', 'scripts/verify-kiroween-console.mjs', 'docs/kiroween-quality.md',
  'operator-console/station-setup.js', 'test/guided-result-verification.test.js', 'scripts/verify-round2-console.mjs',
  'scripts/verify-round2-cross-host.mjs', 'scripts/benchmark-round2-restore.mjs', 'scripts/benchmarks/round2_langgraph.py',
  'scripts/benchmarks/round2-requirements.txt', 'docs/kiroween-second-round.md', '.kiro/specs/superagent-second-round/requirements.md',
  'test/operator-visit-cancel.test.js', '.kiro/specs/superagent-kiroween-quality/requirements.md',
  'src/bridge-routes.js', 'test/bridge-routes.test.js', 'test/operator-bridge-failover.test.js',
  '.kiro/specs/superagent-second-round/resilient-bridge.md',
  'docs/operator-guide.md', 'docs/start-here.md', 'docs/judge-quickstart.md', 'docs/release-notes.md',
  '.kiro/specs/superagent-operator-release/requirements.md',
]) {
  if (!files.has(required)) throw new Error('Release is missing ' + required);
}
const artifact = path.join(out, record.filename);
const excluded = [...files].find((file) => file.startsWith('desktop/') ||
  ['operator-console/conversation.js', 'operator-console/workspace-theme.css', 'src/workspace/live-console.js',
    'src/workspace/attachments.js'].includes(file));
if (excluded) {
  fs.rmSync(artifact);
  throw new Error('The standalone release contains a Workstation file: ' + excluded);
}
const sha256 = createHash('sha256').update(fs.readFileSync(artifact)).digest('hex');
fs.writeFileSync(artifact + '.sha256', sha256 + '  ' + record.filename + '\n');
process.stdout.write(JSON.stringify({ artifact, sha256, files: files.size }, null, 2) + '\n');
