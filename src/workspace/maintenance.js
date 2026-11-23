import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { keyFingerprint, verifySignedRecord } from '../bridge-crypto.js';
import { recordDigest } from '../custody.js';
import { boundedJson, isDigest, isId, isSlug, platformError, same } from '../platform/contracts.js';
import { evaluateController } from '../platform/sandbox.js';
import { createDurableApplicationHost } from '../platform/durable-application-host.js';
import { openOperator } from '../operator-store.js';
import { publicKeyFromWire, writeAtomic } from '../station.js';
import { withStationLock } from '../station-lock.js';
import { synthesizeCreatorEdits } from '../creator/repair.js';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const fail = (message) => { throw platformError('MAINTENANCE', message); };

function sourceAt(root, file, digest) {
  if (typeof root !== 'string' || typeof file !== 'string' || !/^src\/[a-z0-9/-]+\.js$/.test(file) || !isDigest(digest)) {
    fail('Choose a pinned JavaScript source file in the approved checkout.');
  }
  const home = fs.realpathSync(path.resolve(root));
  const target = fs.realpathSync(path.join(home, file));
  const relative = path.relative(home, target);
  if (path.isAbsolute(relative) || relative.startsWith('..' + path.sep) || fs.statSync(target).size > 36 * 1024) {
    fail('The source path or size is outside the checkout allowance.');
  }
  const bytes = fs.readFileSync(target);
  if (sha256(bytes) !== digest) fail('The checkout source differs from the approved baseline digest.');
  return bytes.toString('utf8');
}

function replacer(source, match) {
  if (typeof match !== 'string' || !match || match.includes('\r') || match.length > 12000) {
    fail('Declare a bounded, LF-normalized source fragment for candidate replacement.');
  }
  const normalized = source.replaceAll('\r\n', '\n');
  const index = normalized.indexOf(match);
  if (index === -1 || normalized.indexOf(match, index + match.length) !== -1 ||
      (index > 0 && normalized[index - 1] !== '\n') ||
      (index + match.length < normalized.length && normalized[index + match.length] !== '\n')) {
    fail('The approved fragment must identify one exact span of source lines.');
  }
  const before = normalized.slice(0, index);
  const after = normalized.slice(index + match.length);
  const line = before.split('\n').length;
  return (replacement) => ({ source: before + replacement + after, line,
    diff(file) {
      const beforeLines = match.split('\n');
      const afterLines = replacement.split('\n');
      return ['diff --git a/' + file + ' b/' + file, '--- a/' + file, '+++ b/' + file,
        '@@ -' + line + ',' + beforeLines.length + ' +' + line + ',' + afterLines.length + ' @@',
        ...beforeLines.map((value) => '-' + value), ...afterLines.map((value) => '+' + value), ''].join('\n');
    },
  });
}

function checkCases(cases) {
  if (!Array.isArray(cases) || !cases.length || cases.length > 16 ||
      !cases.every((item) => isSlug(item?.id) && boundedJson(item.input, 16000) && boundedJson(item.expected, 16000)) ||
      new Set(cases.map(({ id }) => id)).size !== cases.length) {
    fail('Provide 1 to 16 distinct bounded independent checks with expected results.');
  }
}

async function measure(source, cases) {
  const program = source.replace(/^export function findPlan/m, 'function findPlan') + '\nfunction main(input) { return findPlan(input); }';
  const outcomes = [];
  for (const { id, input, expected } of cases) {
    try {
      const { action } = await evaluateController(program, input, 150);
      outcomes.push({ id, passed: same(action, expected) });
    } catch (error) {
      outcomes.push({ id, passed: false, error: error.code ?? 'CANDIDATE' });
    }
  }
  return outcomes;
}

export async function evaluateMaintenance(stateDir, { root, approval, verifier, candidates } = {}) {
  const op = openOperator(stateDir);
  if (!approval || approval.format !== 1 || !isDigest(approval.verifierDigest) ||
      recordDigest(verifier) !== approval.verifierDigest || !isSlug(approval.mission) ||
      !['find-plan'].includes(approval.entry)) fail('Supply independently pinned verification inputs and the approved maintenance mission.');
  const { target, independent } = verifier;
  checkCases(target);
  checkCases(independent);
  if (target.some(({ id }) => independent.some((item) => item.id === id))) fail('Use separate targeted and independent checks.');
  if (approval.synthesis !== undefined) {
    if (candidates !== undefined) fail('Choose either Creator synthesis or a supplied set of candidates.');
    candidates = synthesizeCreatorEdits(approval);
  }
  if (!Array.isArray(candidates) || candidates.length < 1 || candidates.length > 6 ||
      !candidates.every((item) => isSlug(item?.id) && typeof item.replacement === 'string' && item.replacement.trim() &&
        item.replacement.length <= 15000 && !item.replacement.includes('\r')) ||
      new Set(candidates.map(({ id }) => id)).size !== candidates.length) fail('Choose up to six distinct bounded candidate fragments.');

  const baseline = sourceAt(root, approval.file, approval.sourceDigest);
  const replace = replacer(baseline, approval.fragment);
  const cases = [...target, ...independent];
  const baselineChecks = await measure(baseline, cases);
  if (baselineChecks.slice(0, target.length).every(({ passed }) => passed)) {
    fail('The targeted improvement is already present in the approved baseline.');
  }
  const results = [];
  let accepted = null;
  for (const { id, replacement } of candidates) {
    const trial = replace(replacement);
    const result = await measure(trial.source, cases);
    const changedDigest = sha256(trial.source);
    const passed = result.every((check) => check.passed);
    results.push({ id, sourceDigest: changedDigest, trial: result, passed });
    if (passed && accepted === null) accepted = { id, sourceDigest: changedDigest, patch: trial.diff(approval.file) };
  }
  return op.identity.sign({
    type: 'workspace-maintenance', format: 1, station: op.pin, signer: op.identity.publicKeyB64, mission: approval.mission, file: approval.file,
    ...(approval.synthesis ? { synthesis: approval.synthesis } : {}),
    approvalDigest: recordDigest(approval), verifierDigest: approval.verifierDigest, baselineDigest: approval.sourceDigest,
    baseline: baselineChecks, candidates: results, accepted, recordedAt: new Date().toISOString(),
  });
}

export function verifyMaintenanceFinding(record, pin) {
  const key = publicKeyFromWire(record?.payload?.signer, 'ed25519');
  if (!isDigest(pin) || keyFingerprint(key) !== pin) fail('Supply the independently pinned maintenance Station fingerprint.');
  const finding = verifySignedRecord(record, key);
  if (finding.type !== 'workspace-maintenance' || finding.format !== 1 || finding.station !== pin) {
    fail('The finding type, version, or Station is invalid.');
  }
  return finding;
}

export function createMaintenanceHost({ operatorStateDir, hostStateDir, project, experiments }) {
  if (!isSlug(project) || !Array.isArray(experiments) || !experiments.length || experiments.length > 8 ||
      experiments.some((experiment) => !isSlug(experiment?.approval?.mission)) ||
      new Set(experiments.map(({ approval }) => approval.mission)).size !== experiments.length) {
    fail('Name an approved maintenance project and up to eight pinned experiments.');
  }
  const operator = openOperator(operatorStateDir);
  const entry = new Map(experiments.map((experiment) => [experiment.approval.mission, structuredClone(experiment)]));
  const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
  const id = { type: 'string', maxLength: 64 };
  const findings = new AsyncLocalStorage();
  const reports = path.join(path.resolve(hostStateDir), 'verified-findings');
  const host = createDurableApplicationHost({
    id: 'maintenance-workbench', version: '1.0.0', stateDir: hostStateDir,
    dataSchema: object({ lastFinding: id }), projects: { [project]: { lastFinding: '' } },
    commands: {
      evaluate: {
        mode: 'write', input: object({ experiment: id }),
        output: object({ finding: id, selected: id, passed: { type: 'boolean' } }),
        apply: () => {
          const finding = findings.getStore();
          if (!finding) fail('The approved maintenance finding is unavailable.');
          return { data: { lastFinding: finding.finding }, output: finding, event: 'Recorded independent maintenance checks' };
        },
      },
    },
  });
  return {
    ...host,
    async execute(request) {
      const experiment = entry.get(request?.input?.experiment);
      const actor = request?.actor;
      if (!experiment || request.project !== project || request.command !== 'evaluate' || !isDigest(request.key) ||
          !isId(actor?.agentId) || !isId(actor?.missionId) || !isDigest(actor?.packageDigest)) {
        fail('Choose an approved experiment in this maintenance project.');
      }
      const binding = recordDigest([request.project, request.key, actor, request.input, experiment.approval]);
      fs.mkdirSync(reports, { recursive: true, mode: 0o700 });
      const file = path.join(reports, request.key + '.json');
      return withStationLock(file, async () => {
        let report;
        if (fs.existsSync(file)) {
          const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
          const saved = verifySignedRecord(cached, operator.identity.publicKey);
          if (saved.binding !== binding) fail('The previous maintenance operation belongs to a different approved experiment.');
          report = saved.report;
        } else {
          report = await evaluateMaintenance(operatorStateDir, experiment);
          writeAtomic(file, JSON.stringify(operator.identity.sign({ binding, report })), 0o600, { exclusive: true });
        }
        const verified = verifyMaintenanceFinding(report, operator.pin);
        const finding = { finding: recordDigest(report), selected: verified.accepted?.id ?? '', passed: Boolean(verified.accepted) };
        return findings.run(finding, () => host.execute(request));
      });
    },
  };
}
