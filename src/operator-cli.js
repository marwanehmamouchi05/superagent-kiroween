#!/usr/bin/env node
import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { END_STATES } from './capability-records.js';
import { keyFingerprint } from './bridge-crypto.js';
import { listMissionPlans, planSummary, readMissionPlan } from './mission-plans.js';
import { procedure } from './operator-procedures.js';
import { operatorHistory, operatorVisits, readOperatorRunRecord } from './operator-run.js';
import { operatorAction, previewAgentGoal, startOperator } from './operator-service.js';
import { openOperator, peerRecord } from './operator-store.js';
import { verifyMissionRecord } from './run-record.js';
import { StationError } from './station.js';
import { withStationLock } from './station-lock.js';
import { exportRecord, readRecord, requireOutput } from './travel.js';
import { signAgentPackage, verifyAgentPackage } from './platform/packages.js';
import { packageInventory } from './platform/store.js';
import { createAnthropicProvider } from './platform/anthropic.js';
import { createModelProvider } from './platform/model-provider.js';
import { isSlug } from './platform/contracts.js';
import { generateAppIntegration } from './platform/app-integration.js';
import { composeAgentPackage } from './platform/compose.js';
import { compileAgentPlan } from './platform/planner.js';
import { compileHierarchicalPlan } from './platform/hierarchy.js';
import { migrateAgentState, testAgentPackage } from './platform/package-tools.js';
import { endpointUrl } from './recovery-policy.js';
import { createMaintenanceHost, evaluateMaintenance, verifyMaintenanceFinding } from './workspace/maintenance.js';
import { createLocalSemanticRanker } from './environment/semantic-provider.js';
import { verifyAutomationReceipt } from './environment/automation.js';
import { kiroReviewStatus, requestKiroReviewCancellation, runKiroReview, verifyKiroConnection } from './environment/kiro-work.js';
import { verifyCodexConnection } from './environment/codex-connection.js';

const help = `SuperAgent operator

  init --name <name> [--folder <absolute-path>]
  serve [--headless] [--creator] [--port <bridge-port>] [--console-port <port>] [--model-profile <profile.json>]
        [--workspace-code-profile <approved-checkout.json>]
    [--maintenance-profile <local-approved-experiments.json>] [--semantic-profile <local-minilm.json>]
  identity [--endpoint <advertised-origin>] [--bridge-alternate <backup-origin> ...]
  airport-status
  bridge-check --pin <peer-fingerprint>
  pair --file <peer.json> --pin <independently-verified-fingerprint>
  unpair --pin <peer-fingerprint>
  workspace-list
  creator-setup | creator-profiles | creator-skills
  creator-advise --file <goal.json> [--out <build-brief.json>]
  creator-repair-setup --file <approved-repair-project.json>
  creator-preview | creator-launch | creator-install --file <request.json>
  creator-status | creator-review --id <mission-id> [--out <review.json>]
  creator-skill-promote | creator-skill-rollback --file <request.json>
  batch-preview --file <dependent-agent-jobs.json>
  batch-launch --file <jobs.json> --approval <preview.json> | batch-list
  batch-status --id <batch-id> | batch-cancel --id <batch-id>
  maintenance-evaluate --file <approved-experiment.json> [--out <signed-finding.json>]
  maintenance-verify --file <signed-finding.json> --pin <independently-verified-fingerprint>
  project-create | project-read | project-entry | project-context | project-handoff | project-continue --file <request.json>
  project-context | project-handoff --file <request.json> [--semantic-profile <local-minilm.json>]
  kiro-budget-status | kiro-budget-update --file <approved-credit-reading-or-event.json>
  kiro-probe --file <kiro-profile.json>
  codex-probe --file <codex-profile.json>
  codex-review --file <approved-review.json> | codex-review-status --id <work-id>
  model-connections | model-save | model-test | model-disconnect --file <model-profile-or-request.json>
  share-build | share-read --file <bundle-definition-or-release.json> --out <bundle.json>
  share-inspect | share-install | share-publish --file <bundle.json> --pin <verified-publisher-fingerprint>
  share-list | share-trust | share-revoke --pin <publisher-fingerprint> | share-launch --file <local-entry.json>
  plugin-list | plugin-install | plugin-enable | plugin-disable | plugin-specialist --file <plugin-profile-or-version.json>
  guide-list | guide-preview | guide-approve | guide-disable --file <repository-guide.json> [--out <record.json>]
  kiro-review --file <approved-review.json> | kiro-review-status | kiro-review-cancel --id <work-id>
  kiro-review-preview --file <work-request.json> [--out <approval.json>] | kiro-review-submit --file <approval.json>
  automation-list | automation-run --id <run-id>
  automation-account-approve | automation-account-revoke | automation-account-test --file <account-request.json>
  automation-preview | automation-approve --file <workflow-or-preview.json> [--out <result.json>]
  automation-activate | automation-deactivate | automation-launch | automation-event --file <request.json>
  automation-retry | automation-cancel --id <run-id> | automation-export --id <run-id> --out <receipt.json>
  automation-verify --file <receipt.json> --pin <independently-verified-owner-fingerprint>
  intent-preview | intent-approve | dot-preview | dot-approve | dot-launch --file <request.json>
  skill-preview | skill-approve | skill-launch --file <request.json>
  approve --file <capability-policy.json>
  standby-allow --file <approved-owner.json>
  recovery --file <standby-and-lighthouse.json>
  launch --file <mission.json> [--wait]
  plan-list | plan-read --id <plan-id> [--revision <number>]
  plan-preview --file <definition.json> [--protected]
  plan-save --file <definition.json> [--id <plan-id> --revision <expected-revision>]
  launch --plan <plan-id> [--revision <number>] [--protected] [--wait]
  schedule --plan <plan-id> [--revision <number>] --interval <seconds> [--protected]
  history | status --id <mission-id> | visits
  export-run --id <mission-id> --out <record.json>
  verify-record --file <record.json> --trust <fingerprints.json>
  retry --id <mission-id> | cancel --id <mission-id>
  schedule --file <schedule.json> | unschedule --id <schedule-id>
  release-visit --id <visit-id>
  package-key --out <publisher.pem>
  package-build --file <manifest.json> --source <controller.js> --key <publisher.pem> --out <package.json>
  package-compose --file <workflow.json> --key <publisher.pem> --out <package.json>
  package-plan --file <planner.json> --key <publisher.pem> --out <package.json>
  package-hierarchy --file <hierarchy.json> --key <publisher.pem> --out <package.json>
  package-inspect --file <package.json> [--pin <publisher-fingerprint>]
  package-test --file <package.json> --example <example.json>
  package-migrate --from <old-package.json> --file <new-package.json> --source <migration.js> --example <old-state.json>
  package-install --file <package.json> --pin <publisher-fingerprint>
  package-list | package-approve --file <scope.json> | package-revoke --file <scope.json>
  worker-reside --file <worker.json> | resource-policy --file <resources.json>
  app-scaffold --out <new-application-directory>
  app-integrate --project-dir <existing-app> --source <relative-adapter.mjs> --out <patch>
  procedure-save --file <procedure.json> | procedure-preview --id <procedure-id>
  goal-preview --file <goal.json> [--anthropic <selector.json>]
  procedure-rollback --file <rollback.json> | procedure-list
  launch --procedure <id> [--revision <number>]
  schedule --procedure <id> --interval <seconds> [--revision <number>]
  assistant-grant --file <approval.json> --out <private-profile.json>
  assistant-revoke --id <profile-id>
  assistant --profile <private-profile.json> --operation <preview|launch|status|export> --id <procedure-or-run-id>

Pass --state-dir <profile-directory> or set SUPERAGENT_STATE_DIR.
An HTTPS Bridge accepts --host <bind-IP> --cert <file> --key <file>.
`;

const print = (value) => process.stdout.write(JSON.stringify(value, null, 2) + '\n');
try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      ...Object.fromEntries([
        'state-dir', 'name', 'folder', 'endpoint', 'port', 'console-port', 'host', 'cert', 'key', 'file', 'pin', 'id', 'slot', 'seconds',
        'plan', 'revision', 'interval', 'out', 'trust', 'source', 'anthropic', 'example', 'from', 'project-dir', 'procedure', 'profile', 'operation',
        'maintenance-profile', 'semantic-profile', 'approval',
      ].map((name) => [name, { type: 'string' }])),
      wait: { type: 'boolean' }, protected: { type: 'boolean' }, help: { type: 'boolean' }, headless: { type: 'boolean' }, creator: { type: 'boolean' },
      version: { type: 'boolean' },
      'model-profile': { type: 'string', multiple: true },
      'bridge-alternate': { type: 'string', multiple: true },
      'workspace-code-profile': { type: 'string' },
    },
  });
  const [command] = positionals;
  const root = values['state-dir'] || process.env.SUPERAGENT_STATE_DIR;
  const revision = values.revision === undefined ? undefined : Number(values.revision);
  if (values.version) process.stdout.write(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version + '\n');
  else if (values.help || !command) process.stdout.write(help);
  else if (positionals.length !== 1) throw new StationError('CONFIG', 'Choose one operator command.');
  else if (command === 'verify-record') print(verifyMissionRecord(readRecord(values.file), readRecord(values.trust)));
  else if (command === 'automation-verify') print(verifyAutomationReceipt(readRecord(values.file), values.pin));
  else if (command === 'maintenance-verify') print(verifyMaintenanceFinding(readRecord(values.file), values.pin));
  else if (command === 'package-key') {
    if (!values.out) throw new StationError('CONFIG', 'Choose a new private publisher key file.');
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    fs.writeFileSync(values.out, privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
    print({ publisherPin: keyFingerprint(publicKey), keyFile: path.resolve(values.out) });
  } else if (['package-build', 'package-compose', 'package-plan', 'package-hierarchy'].includes(command)) {
    const compiler = { 'package-plan': compileAgentPlan, 'package-compose': composeAgentPackage,
      'package-hierarchy': compileHierarchicalPlan }[command];
    if ((!compiler && (!values.source || fs.statSync(values.source).size > 48 * 1024)) ||
        !values.key || !values.out || fs.statSync(values.key).size > 4096) {
      throw new StationError('CONFIG', 'Supply a bounded controller file, a private publisher key and an output file.');
    }
    const definition = readRecord(values.file);
    const { manifest, source, initialState } = compiler ? compiler(definition) :
      { manifest: definition, source: fs.readFileSync(values.source, 'utf8') };
    const record = signAgentPackage({ manifest, source, privateKey: createPrivateKey(fs.readFileSync(values.key)) });
    exportRecord(path.resolve(values.out), record);
    const { ref, publisherPin } = verifyAgentPackage(record);
    print({ ref, publisherPin, file: path.resolve(values.out), ...(initialState ? { initialState } : {}) });
  } else if (command === 'package-inspect') {
    const { ref, manifest, publisherPin } = verifyAgentPackage(readRecord(values.file), values.pin);
    print({ ref, manifest, publisherPin });
  } else if (command === 'package-test') {
    print(await testAgentPackage(readRecord(values.file), readRecord(values.example), values.pin));
  } else if (command === 'package-migrate') {
    if (!values.source || fs.statSync(values.source).size > 16 * 1024) throw new StationError('CONFIG', 'Provide a reviewed migration script.');
    print(await migrateAgentState(readRecord(values.from), readRecord(values.file), readRecord(values.example), fs.readFileSync(values.source, 'utf8')));
  } else if (command === 'app-integrate') {
    if (!values.out) throw new StationError('CONFIG', 'Choose a new patch output file.');
    const { patch, ...review } = generateAppIntegration({ root: values['project-dir'], adapter: values.source });
    fs.writeFileSync(values.out, patch, { flag: 'wx', mode: 0o600 });
    print({ ...review, patch: path.resolve(values.out) });
  } else if (command === 'assistant') {
    const profile = readRecord(values.profile);
    const url = new URL(endpointUrl(profile.endpoint, 'assistant Station'));
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new StationError('CONFIG', 'Use a loopback assistant Station endpoint.');
    const response = await fetch(new URL('/api/assistant', url), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + profile.token },
      body: JSON.stringify({ action: values.operation, data: { id: values.id } }),
    });
    const result = await response.json();
    if (!response.ok) throw new StationError('ASSISTANT', result.error);
    if (values.out && values.operation === 'export') exportRecord(path.resolve(values.out), result);
    else print(result);
  } else if (command === 'app-scaffold') {
    if (!values.out || fs.existsSync(values.out)) throw new StationError('CONFIG', 'Choose a new directory for the reviewable application starter.');
    fs.cpSync(fileURLToPath(new URL('../examples/', import.meta.url)), path.resolve(values.out), {
      recursive: true, force: false, errorOnExist: true,
    });
    print({ directory: path.resolve(values.out), entry: 'project-notebook/app.mjs' });
  }
  else if (!root) throw new StationError('CONFIG', 'Specify a Station state directory.');
  else if (command === 'init') {
    const op = await withStationLock(root, () => openOperator(root, {
      init: values.name ?? 'Station', folder: values.folder, endpoint: values.endpoint,
    }));
    print({ stationFingerprint: op.pin, profile: op.config() });
  } else if (command === 'serve') {
    const models = [];
    const maintenance = values['maintenance-profile'] ? readRecord(values['maintenance-profile']) : null;
    for (const file of values['model-profile'] ?? []) {
      const profile = readRecord(file);
      if (!isSlug(profile.id) || Object.hasOwn(profile, 'apiKey')) {
        throw new StationError('CONFIG', 'Choose a model ID and reference a provider key through an environment variable.');
      }
      models.push(createModelProvider(profile, { receiptDir: path.resolve(root, 'operator', 'model-receipts', profile.id) }));
    }
    if (values.anthropic) {
      const { id, model, system, tools, history, cache } = readRecord(values.anthropic);
      if (!isSlug(id)) throw new StationError('CONFIG', 'Provide a model adapter ID.');
      models.push(createAnthropicProvider({ id, model, system, tools, history, cache,
        receiptDir: path.resolve(root, 'operator', 'model-receipts', id) }));
    }
    const applications = maintenance ? [createMaintenanceHost({
      operatorStateDir: root, hostStateDir: path.resolve(root, 'operator', 'maintenance'),
      project: maintenance.project, experiments: maintenance.experiments,
    })] : [];
    const service = await startOperator(root, {
      host: values.host, port: Number(values.port ?? 23119), consolePort: Number(values['console-port'] ?? 0),
      headless: values.headless ?? false, creator: values.creator ?? !values.headless, cert: values.cert, key: values.key, models, applications,
      semanticProfile: values['semantic-profile'] ? readRecord(values['semantic-profile']) : undefined,
      workspaceCode: values['workspace-code-profile'] ? readRecord(values['workspace-code-profile']) : undefined,
    });
    process.stdout.write(`Bridge ${service.origin}\n`);
    if (service.console) {
      process.stdout.write(`Console ${service.console}/\nPrivate link ${service.op.identity.file('operator-link.txt')}\n`);
    }
    await new Promise((resolve) => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
    try { await service.close(); }
    finally { for (const host of applications) host.close(); }
  } else if (command === 'identity') print(peerRecord(openOperator(root), values.endpoint, values['bridge-alternate']));
  else if (command === 'airport-status') print(await operatorAction(root, 'airport-status'));
  else if (command === 'bridge-check') print(await operatorAction(root, 'bridge-check', { pin: values.pin }));
  else if (command === 'unpair') print(await operatorAction(root, 'unpair', { pin: values.pin }));
  else if (command === 'workspace-list') print(await operatorAction(root, command));
  else if (command.startsWith('creator-')) {
    const input = values.id ? { id: values.id } : values.file ? readRecord(values.file) : {};
    const result = await operatorAction(root, command, input);
    if (values.out) exportRecord(requireOutput(openOperator(root).identity, values.out), result);
    else print(result);
  }
  else if (command === 'batch-preview') {
    const preview = await operatorAction(root, command, readRecord(values.file));
    if (values.out) exportRecord(path.resolve(values.out), preview);
    else print(preview);
  } else if (command === 'batch-launch') {
    const jobs = readRecord(values.file);
    const review = values.approval && readRecord(values.approval);
    const approval = review?.payload?.type === 'workspace-batch-preview' ? review.payload.approval : review;
    print(await operatorAction(root, command, review ? { ...jobs, approval } : jobs));
  }
  else if (command === 'batch-list') print(await operatorAction(root, command));
  else if (['batch-status', 'batch-cancel'].includes(command)) print(await operatorAction(root, command, { id: values.id }));
  else if (command === 'maintenance-evaluate') {
    const finding = await evaluateMaintenance(root, readRecord(values.file));
    if (values.out) exportRecord(path.resolve(values.out), finding);
    else print(finding);
  }
  else if (/^(project|intent|dot|skill)-/.test(command)) {
    const semanticRanker = values['semantic-profile'] ? createLocalSemanticRanker(readRecord(values['semantic-profile'])) : undefined;
    print(await operatorAction(root, command, readRecord(values.file), { semanticRanker }));
  }
  else if (command === 'kiro-budget-status') print(await operatorAction(root, command));
  else if (command === 'kiro-budget-update') print(await operatorAction(root, command, readRecord(values.file)));
  else if (command === 'kiro-probe') print(await verifyKiroConnection(root, readRecord(values.file)));
  else if (command === 'codex-probe') print(await verifyCodexConnection(root, readRecord(values.file)));
  else if (command === 'kiro-review') print(await runKiroReview(root, readRecord(values.file)));
  else if (command === 'kiro-review-preview') {
    const approval = await operatorAction(root, command, readRecord(values.file));
    if (values.out) exportRecord(requireOutput(openOperator(root).identity, values.out), approval);
    else print(approval);
  }
  else if (command === 'kiro-review-submit') print(await operatorAction(root, command, { approval: readRecord(values.file) }));
  else if (command === 'kiro-review-status') print(await kiroReviewStatus(root, values.id));
  else if (command === 'kiro-review-cancel') print(requestKiroReviewCancellation(root, values.id));
  else if (command === 'codex-review') print(await operatorAction(root, command, readRecord(values.file)));
  else if (command === 'codex-review-status') print(await operatorAction(root, command, { id: values.id }));
  else if (['model-connections', 'model-save', 'model-test', 'model-disconnect'].includes(command)) {
    print(await operatorAction(root, command, values.file ? readRecord(values.file) : {}));
  }
  else if (command.startsWith('share-')) {
    const input = ['share-inspect', 'share-install', 'share-publish'].includes(command)
      ? { record: readRecord(values.file), publisherPin: values.pin }
      : values.file ? readRecord(values.file) : values.pin ? { publisherPin: values.pin } : {};
    const result = await operatorAction(root, command, input);
    if (values.out) exportRecord(requireOutput(openOperator(root).identity, values.out), result);
    else print(result);
  }
  else if (command.startsWith('plugin-')) print(await operatorAction(root, command, values.file ? readRecord(values.file) : {}));
  else if (command.startsWith('guide-')) {
    const result = await operatorAction(root, command, values.file ? readRecord(values.file) : {});
    if (values.out) exportRecord(requireOutput(openOperator(root).identity, values.out), result);
    else print(result);
  }
  else if (command.startsWith('automation-')) {
    const input = values.file ? readRecord(values.file) : values.id ? { id: values.id } : {};
    const result = await operatorAction(root, command, input);
    if (values.out) exportRecord(requireOutput(openOperator(root).identity, values.out), result);
    else print(result);
  }
  else if (command === 'goal-preview') {
    const goal = readRecord(values.file);
    let model;
    let budget;
    if (values.anthropic) {
      const { id, model: exactModel, inputTokens, outputTokens } = readRecord(values.anthropic);
      budget = { inputTokens, outputTokens };
      let provider;
      const getProvider = () => provider ??= createAnthropicProvider({ id, model: exactModel });
      model = { countTokens: (prompt) => getProvider().countTokens(prompt), invoke: (call) => getProvider().invoke(call) };
    }
    print(await previewAgentGoal(root, goal, { model, budget }));
  }
  else if (command === 'package-list') print(packageInventory(openOperator(root)));
  else if (command === 'package-install') print(await operatorAction(root, command, { record: readRecord(values.file), publisherPin: values.pin }));
  else if (['package-approve', 'package-revoke', 'worker-reside', 'resource-policy'].includes(command)) {
    print(await operatorAction(root, command, readRecord(values.file)));
  }
  else if (command === 'plan-list') print(listMissionPlans(openOperator(root)));
  else if (command === 'procedure-list') print(Object.values(openOperator(root).config().procedures ?? {}).map((history) => history.at(-1)));
  else if (command === 'procedure-preview') print(await operatorAction(root, command, { id: values.id, revision }));
  else if (['procedure-save', 'procedure-rollback', 'assistant-revoke'].includes(command)) {
    print(await operatorAction(root, command, command === 'assistant-revoke' ? { id: values.id } : readRecord(values.file)));
  } else if (command === 'assistant-grant') {
    const op = openOperator(root);
    const output = requireOutput(op.identity, values.out);
    if (fs.existsSync(output)) throw new StationError('CONFIG', 'Choose a new assistant profile file.');
    const endpoint = new URL(fs.readFileSync(op.identity.file('operator-link.txt'), 'utf8').trim()).origin;
    const { token, ...approval } = await operatorAction(root, command, readRecord(values.file));
    exportRecord(output, { id: approval.id, token, endpoint });
    print({ ...approval, output });
  }
  else if (command === 'plan-read') print(planSummary(readMissionPlan(openOperator(root), values.id, revision)));
  else if (command === 'plan-preview' || command === 'plan-save') {
    print(await operatorAction(root, command, {
      definition: readRecord(values.file), id: values.id, revision, protected: values.protected,
    }));
  } else if (command === 'export-run') {
    const op = openOperator(root);
    const record = readOperatorRunRecord(op, values.id);
    const output = requireOutput(op.identity, values.out);
    exportRecord(output, record);
    print({ missionId: record.payload.run.missionId, output });
  }
  else if (command === 'visits') print(operatorVisits(openOperator(root)));
  else if (command === 'history' || command === 'status') {
    if (command === 'status' && !values.id) throw new StationError('CONFIG', 'Supply a mission ID.');
    print(operatorHistory(openOperator(root), command === 'status' ? values.id : undefined));
  } else if (['pair', 'approve', 'standby-allow', 'recovery', 'launch', 'schedule', 'unschedule', 'cancel', 'retry', 'release-visit'].includes(command)) {
    const byId = ['unschedule', 'cancel', 'retry', 'release-visit'].includes(command);
    if ([values.plan, values.file, values.procedure].filter(Boolean).length > 1) throw new StationError('CONFIG', 'Choose one saved plan, procedure or mission file.');
    const planned = ['launch', 'schedule'].includes(command) && values.plan;
    const procedureId = ['launch', 'schedule'].includes(command) && values.procedure;
    const input = byId ? { id: values.id, slot: values.slot } : procedureId ? {
      procedureId, revision, ...(command === 'schedule' ? { interval: Number(values.interval) } : {}),
    } : planned ? {
      planId: values.plan, revision, protected: values.protected, ...(command === 'schedule' ? { interval: Number(values.interval) } : {}),
    } : readRecord(values.file);
    const result = await operatorAction(root, command, command === 'pair' ? { peer: input, verifiedPin: values.pin } : input);
    if (command !== 'launch' || !values.wait) print(result);
    else {
      const seconds = Number(values.seconds ?? 120);
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 600) throw new StationError('CONFIG', 'Choose a wait from 1 to 600 seconds.');
      const deadline = Date.now() + seconds * 1000;
      let status;
      do {
        [status] = operatorHistory(openOperator(root), result.id);
        if (status?.state === 'paused' || END_STATES.includes(status?.state)) break;
        await delay(250);
      } while (Date.now() < deadline);
      print(status ?? result);
      if (!END_STATES.includes(status?.state)) process.exitCode = 4;
    }
  } else throw new StationError('CONFIG', 'Unknown operator command. See --help.');
} catch (error) {
  process.stderr.write(`error [${error.code ?? 'OPERATOR'}] ${error.message}\n`);
  process.exitCode = 1;
}
