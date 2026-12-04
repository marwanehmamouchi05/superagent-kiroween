import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { isIP } from 'node:net';
import path from 'node:path';
import { keyFingerprint } from './bridge-crypto.js';
import { recordDigest } from './custody.js';
import { keysAre } from './backup-records.js';
import { checkBridgeRoutes, createBridgeInboxServer } from './bridge-inbox-wire.js';
import { END_STATES } from './capability-records.js';
import { STEP_OUTPUTS } from './mission-definition.js';
import { listMissionPlans } from './mission-plans.js';
import { assistantProcedure, findAssistant, procedure } from './operator-procedures.js';
import { advanceCapabilityVisit, handleOperatorExchange, receiveOperatorCapsule } from './operator-peer.js';
import { verifyMissionRecord } from './run-record.js';
import { advanceOperatorRun, operatorHistory, operatorVisits, previewOperatorPlan, readOperatorRunRecord } from './operator-run.js';
import {
  agentDestination, airportStatus, configureOperator, configuredMission, dueRuns, editOperator, openOperator, openSlot, peerRecord, queueAssistantRun,
  queueRun, readSlot, saveSlot, slotIds, slotPath,
} from './operator-store.js';
import { publicKeyFromWire, StationError, writeAtomic } from './station.js';
import { acquireStationLock, withStationLock } from './station-lock.js';
import { createHostRuntime, installedPackage, liveResources, packageInventory, resourceMatch } from './platform/store.js';
import { isId, isSlug, requestedAgentScope } from './platform/contracts.js';
import { selectAgentGoal } from './platform/goal-selection.js';
import { PLANNER_RUNTIME } from './platform/packages.js';
import { chooseOffer, collectPlatformOffers } from './platform/peers.js';
import { trafficMetrics } from './platform/traffic.js';
import { rememberConsultation, workspaceAction, workspaceChatHistory } from './workspace/operator.js';
import { consultWorkspaceAssistant, workspaceChatAction } from './workspace/assistant.js';
import { createWorkspaceCode } from './workspace/code-host.js';
import { draftWorkspaceLayout, workspaceLayoutAction, workspaceLayoutPrompt } from './workspace/layout.js';
import { previewWorkspaceBatch } from './workspace/batch.js';
import { advanceWorkspaceBatches, listWorkspaceBatches, workspaceBatchAction } from './workspace/batch-execution.js';
import { creatorAction } from './creator/operator.js';
import { creatorDraftRequest, draftCreatorBuild } from './creator/draft.js';
import { createCreatorHost } from './creator/workbench.js';
import { createLocalSemanticRanker } from './environment/semantic-provider.js';
import { stationKiroBudget } from './environment/kiro-budget.js';
import { savedKiroConnection } from './environment/kiro-work.js';
import { kiroWorkbenchAction } from './environment/kiro-workbench.js';
import { advanceAutomations, automationAction } from './environment/automation.js';
import { listModelConnections, modelConnectionAction, savedModelProviders, stationModelProvider } from './environment/model-connections.js';
import { savedCodexConnection } from './environment/codex-connection.js';
import { codexReviewStatus, runCodexReview } from './environment/codex-review.js';
import { sharingAction } from './environment/sharing.js';
import { createPluginHosts, pluginAction } from './environment/plugins.js';
import { guideAction } from './environment/guidance.js';

function workspaceCodexModels(op) {
  try {
    const connection = savedCodexConnection(op);
    if (connection?.status !== 'connected' || connection.auth !== 'chatgpt' ||
        !connection.executableDigest || connection.instructionsApproved !== true) return [];
    return connection.models.filter(({ id }) => isSlug(id));
  } catch (error) {
    if (error instanceof StationError && error.code === 'CODEX_CONNECTION') return [];
    throw error;
  }
}

function workspaceKiroModels(op) {
  try {
    const connection = savedKiroConnection(op);
    return (connection?.models ?? []).filter(isSlug).map((id) => ({ id, isDefault: id === connection.defaultModel }));
  } catch (error) {
    if (error instanceof StationError && error.code === 'KIRO_ACCOUNT') return [];
    throw error;
  }
}

export async function operatorAction(root, action, data = {}, options = {}) {
  if (action.startsWith('creator-')) return creatorAction(root, action, data);
  if (action === 'layout-draft-request') return { prompt: workspaceLayoutPrompt(openOperator(root), data.request) };
  if (action.startsWith('layout-')) return workspaceLayoutAction(root, action, data);
  if (action === 'airport-status') return airportStatus(openOperator(root));
  if (action === 'bridge-check') {
    const peer = openOperator(root).config().peers.find(({ pin }) => pin === data.pin);
    if (!peer) throw new StationError('TRUST', 'Pair the Station before checking its Bridge routes.');
    const route = await checkBridgeRoutes(peer.endpoint, peer.pin, peer.bridgeAlternates);
    return { pin: peer.pin, label: peer.label, ...route };
  }
  if (action === 'batch-preview') return previewWorkspaceBatch(openOperator(root), data);
  if (['batch-launch', 'batch-list', 'batch-status', 'batch-cancel'].includes(action)) return workspaceBatchAction(root, action, data);
  if (/^(workspace|project|intent|dot|skill)-/.test(action)) return workspaceAction(root, action, data, options);
  if (action === 'kiro-budget-status') return stationKiroBudget(root);
  if (action === 'kiro-budget-update') return stationKiroBudget(root, data);
  if (['kiro-review-preview', 'kiro-review-submit', 'kiro-review-status', 'kiro-review-cancel'].includes(action)) {
    return kiroWorkbenchAction(root, action, data);
  }
  if (action.startsWith('automation-')) return automationAction(root, action, data);
  if (action.startsWith('share-')) return sharingAction(root, action, data);
  if (action.startsWith('plugin-')) return pluginAction(root, action, data);
  if (action.startsWith('guide-')) return guideAction(root, action, data);
  if (action === 'codex-review') return runCodexReview(root, data);
  if (action === 'codex-review-status') return codexReviewStatus(root, data.id);
  if (['model-save', 'model-disconnect', 'model-connections', 'model-test'].includes(action)) {
    return modelConnectionAction(openOperator(root), action, data);
  }
  if (action === 'plan-preview') return previewOperatorPlan(openOperator(root), data.definition, data.protected === true);
  if (action === 'goal-preview') return previewAgentGoal(root, data);
  if (action === 'agent-travel-preview') return previewAgentTravel(openOperator(root), data);
  if (action === 'verify-result') return verifyLocalResult(openOperator(root), data);
  if (action === 'procedure-preview') {
    const op = openOperator(root);
    return previewProcedure(op, procedure(op.config(), data.id, data.revision));
  }
  if (!['cancel', 'retry', 'release-visit'].includes(action)) {
    return editOperator(root, (op, config) => action === 'launch'
      ? queueRun(op, config, data) : configureOperator(op, config, action, data));
  }
  const op = openOperator(root);
  const kind = action === 'release-visit' ? 'visits' : data.slot ?? 'runs';
  if (!['runs', 'standbys'].includes(kind) && action !== 'release-visit') throw new StationError('OPERATOR', 'Choose a local run.');
  const id = data.id;
  return withStationLock(slotPath(op, kind, id), () => {
    const station = openSlot(op, kind, id, op.config().folder);
    if (action === 'release-visit') {
      if (!station.has('operator-stage.json')) throw new StationError('OPERATOR', 'Wait for the archive checkpoint.');
      saveSlot(station, 'operator-release', { releasedAt: new Date().toISOString() });
      return { id, status: 'released' };
    }
    if (station.has('status.json') && END_STATES.includes(readSlot(station, 'status').state)) {
      throw new StationError('OPERATOR', 'This run is settled. Launch a fresh mission to run again.');
    }
    if (action === 'cancel') saveSlot(station, 'operator-cancel', { requestedAt: new Date().toISOString() });
    if (action === 'retry') saveSlot(station, 'operator-retry', { id: crypto.randomUUID() });
    if (station.has('operator-error.json')) fs.unlinkSync(station.file('operator-error.json'));
    return { id, status: action === 'cancel' ? 'cancellation-requested' : 'queued' };
  }, { waitMs: 2500 });
}

async function previewAgentTravel(op, data) {
  const config = op.config();
  const mission = configuredMission(op, config, data);
  if (mission.kind !== 'agent') throw new StationError('OPERATOR', 'Choose an installed agent package to review its travel request.');
  const destination = agentDestination(op, config, data, mission.kind);
  const request = mission.input;
  const { manifest } = installedPackage(op, request.ref);
  const query = { ref: request.ref, project: request.project, operation: request.operation, owner: op.pin, role: 'agent' };
  const peers = config.peers.filter(({ pin }) => (!destination || destination === pin) &&
    (!data.protected || ![config.recovery.standby, config.recovery.lighthouse].includes(pin)));
  const offers = await collectPlatformOffers(op, peers, query, { local: !destination || destination === op.pin });
  const preferred = chooseOffer(offers, manifest.hosts, request.project);
  const { output } = manifest.operations[request.operation];
  return {
    requested: requestedAgentScope(request, manifest),
    outputs: output.type === 'object' ? Object.keys(output.properties) : [output.type],
    preferred: preferred?.peer.pin ?? null,
    stations: offers.map(({ peer, declined, resources, cached, expiresAt }) => ({
      pin: peer.pin, label: peer.label, local: peer.pin === op.pin,
      status: declined ?? (resourceMatch(manifest.hosts, resources, request.project) ? 'eligible' : 'RESOURCE'),
      ...(expiresAt ? { expiresAt, cached } : {}),
    })),
  };
}

// Trust comes only from this Station's signed profile: its own key, paired Stations, and the configured Lighthouse.
export function localResultTrust(op) {
  const { peers, recovery } = op.config();
  const lighthouse = recovery?.lighthouse;
  return {
    stations: [...new Set([op.pin, ...peers.map(({ pin }) => pin).filter((pin) => pin !== lighthouse)])],
    lighthouses: lighthouse && peers.some(({ pin }) => pin === lighthouse) ? [lighthouse] : [],
  };
}

export function verifyLocalResult(op, data) {
  if (!keysAre(data, ['id']) || typeof data.id !== 'string') {
    throw new StationError('TRUST', 'Verify a saved run by ID only. This Station uses its own pinned identities.');
  }
  const record = readOperatorRunRecord(op, data.id);
  const checked = verifyMissionRecord(record, localResultTrust(op));
  if (checked?.verified !== true) throw new StationError('RUN_RECORD', 'The signed record did not verify.');
  const run = record.payload.run;
  const summary = { verified: true, id: data.id, missionId: checked.missionId, agentId: checked.agentId, outcome: checked.outcome,
    recoveryHops: checked.recoveryHops, attested: record.payload.authority !== null };
  if (record.payload.type === 'operator-platform-run') {
    return { ...summary, kind: 'agent', package: checked.package, operation: run.request.operation, turns: checked.turns, metrics: checked.metrics,
      output: run.result?.output ?? null };
  }
  return { ...summary, kind: 'plan', planId: checked.planId, revision: checked.revision, findings: checked.findings,
    steps: run.decisions.map(({ id, state, outputs }) => ({ id, state, outputs })) };
}

export async function previewAgentGoal(root, { text, candidates } = {}, { model, budget } = {}) {
  const op = openOperator(root);
  const config = op.config();
  const installed = new Set(packageInventory(op).filter(({ manifest }) => manifest.runtime === PLANNER_RUNTIME).map(({ ref }) => ref.digest));
  if (candidates !== undefined && (!Array.isArray(candidates) || candidates.length > 16 ||
      candidates.some((entry) => !keysAre(entry, ['id', 'revision']) || !Number.isInteger(entry.revision)) ||
      new Set(candidates.map(({ id }) => id)).size !== candidates.length)) {
    throw new StationError('GOAL', 'Choose up to sixteen saved planner procedures with distinct IDs and pinned revisions.');
  }
  const available = candidates === undefined ? Object.values(config.procedures ?? {}).map((versions) => versions.at(-1))
    : candidates.map(({ id, revision }) => procedure(config, id, revision));
  const eligible = available.filter(({ request }) => request.kind === 'agent' && installed.has(request.input.ref.digest));
  if (candidates !== undefined && eligible.length !== available.length) throw new StationError('GOAL', 'Install the pinned planner package for each selected procedure.');
  const result = await selectAgentGoal(text, eligible.map(({ id, title, revision }) => ({ id, title, revision })), model, budget);
  if (result.status !== 'proposed') return result;
  const { id, revision } = result.candidate;
  return { ...result, confirmationRequired: true, preview: await previewProcedure(op, procedure(config, id, revision)) };
}

async function previewProcedure(op, entry) {
  const { request } = entry;
  if (request.plan) return { ...entry,
    access: await previewOperatorPlan(op, request.plan.payload.definition, request.protected) };
  if (request.kind !== 'agent') return { ...entry, access: { operation: request.kind } };
  const { manifest } = installedPackage(op, request.input.ref);
  const profile = op.config();
  return { ...entry, access: { operation: request.input.operation, requires: manifest.hosts,
    ...(manifest.runtime === PLANNER_RUNTIME ? { planning: 'goal-oriented' } : {}),
    commands: Object.entries(manifest.commands).map(([name, spec]) => ({ name, mode: spec.mode })),
    delegates: Object.values(manifest.delegates).map(({ ref, operation }) => ({ ref, operation })),
    fields: manifest.operations[request.input.operation].output,
    pairedStations: profile.peers.map(({ label, pin }) => ({ label, pin })),
  } };
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function consoleRun({ runRecord, ...run }) {
  const keys = new Set((run.visas ?? []).map(({ payload }) => payload.receiverPublicKey));
  const visaStations = Object.fromEntries([...keys].map((wire) => [wire, keyFingerprint(publicKeyFromWire(wire, 'ed25519'))]));
  return { ...run, downloadable: Boolean(runRecord), visaStations };
}

async function body(req) {
  if ((req.headers['content-type'] ?? '').split(';')[0] !== 'application/json') throw new StationError('OPERATOR', 'Send JSON.');
  const chunks = [];
  let bytes = 0;
  for await (const part of req) {
    bytes += part.length;
    if (bytes > 192 * 1024) throw new StationError('OPERATOR', 'The operator request exceeds its size limit.');
    chunks.push(part);
  }
  try {
    const message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof message?.action === 'string' && message.data && typeof message.data === 'object') return message;
  } catch { /* Reject malformed or incomplete requests before invoking an action. */ }
  throw new StationError('OPERATOR', 'Send an action and its configuration.');
}

export async function startOperator(root, options = {}) {
  const op = openOperator(root);
  const release = await acquireStationLock(op.identity.file('airport-service'));
  let workbench;
  let code;
  let plugins = [];
  const closeHosts = () => {
    for (const plugin of plugins) plugin.close();
    workbench?.close();
    code?.host.close();
  };
  try {
    if (options.semanticProfile) options = { ...options, semanticRanker: createLocalSemanticRanker(options.semanticProfile) };
    if (options.creator === true) {
      workbench = createCreatorHost(root);
      options = { ...options, applications: [...(options.applications ?? []), workbench] };
    }
    if (options.workspaceCode) {
      code = createWorkspaceCode(root, options.workspaceCode);
      options = { ...options, code, applications: [...(options.applications ?? []), code.host] };
    }
    plugins = createPluginHosts(op);
    if (plugins.length) options = { ...options, applications: [...(options.applications ?? []), ...plugins] };
    const service = await startAirport(op, root, options);
    let stopped;
    return { ...service, close() {
      return stopped ??= service.close().finally(closeHosts).finally(release);
    } };
  } catch (error) {
    try { closeHosts(); }
    finally { await release(); }
    throw error;
  }
}

const consoleFiles = new Map([
  ['/', ['index.html', 'text/html']],
  ['/start-here.md', ['../docs/start-here.md', 'text/markdown']],
  ['/superagent-mark.png', ['superagent-mark.png', 'image/png']],
  ...['console', 'station', 'workspace-layout', 'agent-journey'].map((name) => ['/' + name + '.css', [name + '.css', 'text/css']]),
  ...['console', 'mission-builder', 'platform', 'station-tools', 'batch', 'creator', 'automation',
    'connections', 'kiro-workbench', 'library', 'shell', 'station-setup', 'workspace-layout', 'agent-journey']
    .map((name) => ['/' + name + '.js', [name + '.js', 'text/javascript']]),
]);
const releaseVersion = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

async function startAirport(op, root, {
  host = '127.0.0.1', port = 23119, consolePort = 0, headless = false, cert, key, applications, models, semanticRanker, code,
}) {
  if (typeof headless !== 'boolean' ||
      !isIP(host) || ![port, consolePort].every((n) => Number.isInteger(n) && n >= 0 && n <= 65535) ||
      Boolean(cert) !== Boolean(key) || (!cert && !['127.0.0.1', '::1'].includes(host))) {
    throw new StationError('CONFIG', 'Use a loopback Bridge or supply a TLS key and certificate for a remote bind.');
  }
  const tls = cert ? { cert: fs.readFileSync(cert), key: fs.readFileSync(key) } : undefined;
  op.platform = createHostRuntime({ applications, models: savedModelProviders(op, models) });
  const bridge = createBridgeInboxServer({ tls, stations: new Map([[op.pin, {
    publicKey: op.identity.publicKeyB64, sign: (payload) => op.identity.sign(payload),
    receive: (request) => receiveOperatorCapsule(op, request),
    operator: (message) => handleOperatorExchange(op, message),
  }]]) });
  bridge.listen(port, host);
  await once(bridge, 'listening');
  const actual = (tls ? 'https://' : 'http://') + (host.includes(':') ? '[' + host + ']' : host) + ':' + bridge.address().port + '/';
  const origin = op.config().endpoint ?? actual;
  const token = crypto.randomBytes(32);
  let consoleOrigin;
  let resourceSnapshot;
  function resources() {
    if (!resourceSnapshot || resourceSnapshot.until <= Date.now()) {
      resourceSnapshot = { until: Date.now() + 10000, values: liveResources(op).catch((error) => {
        resourceSnapshot = undefined;
        throw error;
      }) };
    }
    return resourceSnapshot.values;
  }
  const consoleServer = headless ? null : http.createServer({ requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'");
    if (!consoleOrigin || req.headers.host !== new URL(consoleOrigin).host) return json(res, 403, { error: 'Open the local console address.' });
    if (req.method === 'GET' && consoleFiles.has(req.url)) {
      const [file, type] = consoleFiles.get(req.url);
      res.writeHead(200, { 'Content-Type': type.startsWith('text/') ? type + '; charset=utf-8' : type });
      return res.end(fs.readFileSync(new URL('../operator-console/' + file, import.meta.url)));
    }
    if (req.url === '/favicon.ico') return res.writeHead(204).end();
    const secret = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization ?? '')?.[1];
    try {
      if (req.method === 'POST' && req.url === '/api/assistant' && (!req.headers.origin || req.headers.origin === consoleOrigin)) {
        const profile = findAssistant(op.config(), secret);
        if (!profile) return json(res, 403, { error: 'This assistant profile is invalid or revoked.' });
        const { action, data } = await body(req);
        if (action === 'preview') return json(res, 200, await previewProcedure(op, assistantProcedure(op.config(), profile, data.id)));
        if (action === 'launch') {
          const run = await editOperator(root, (local, config) => queueAssistantRun(local, config, secret, data.id));
          return json(res, 200, { id: run.id, agentId: run.agentId, state: 'queued' });
        }
        if (['status', 'export'].includes(action)) {
          const run = openSlot(op, 'runs', data.id, op.config().folder);
          if (readSlot(run, 'run').requester !== profile.fingerprint) {
            return json(res, 403, { error: 'This profile has no access to the requested run.' });
          }
          if (action === 'export') return json(res, 200, readOperatorRunRecord(op, data.id));
          return json(res, 200, consoleRun(operatorHistory(op, data.id)[0]));
        }
        return json(res, 403, { error: 'This action is outside assistant permissions.' });
      }
      if (!secret || !crypto.timingSafeEqual(Buffer.from(secret, 'hex'), token)) return json(res, 403, { error: 'Open the current private console link.' });
      if (req.method === 'GET' && req.url === '/api/state') {
        return json(res, 200, {
          release: releaseVersion, identity: peerRecord(op, origin), profile: op.config(), plans: listMissionPlans(op), stepOutputs: STEP_OUTPUTS,
          runs: operatorHistory(op, undefined, { tolerateDamage: true }).slice(0, 40).map(consoleRun), batches: listWorkspaceBatches(op),
          visits: operatorVisits(op).slice(-40),
          packages: packageInventory(op), resources: await resources(), traffic: trafficMetrics(),
          models: [...op.platform.models.values()].map(({ id, digest, provider, model }) => ({ id, digest, provider, model })),
          codexModels: workspaceCodexModels(op),
          kiroModels: workspaceKiroModels(op),
          development: code ? { title: code.title, files: code.files } : null,
        });
      }
      const runId = /^\/api\/run-record\/([a-f0-9-]{36})$/.exec(req.url)?.[1];
      if (req.method === 'GET' && runId) {
        const record = readOperatorRunRecord(op, runId);
        res.setHeader('Content-Disposition', 'attachment; filename="superagent-' + runId + '.json"');
        return json(res, 200, record);
      }
      if (req.method === 'POST' && req.url === '/api/action' && req.headers.origin === consoleOrigin) {
        const { action, data } = await body(req);
        if (action === 'creator-draft-request') return json(res, 200, creatorDraftRequest(data));
        if (action === 'creator-draft') return json(res, 200, await draftCreatorBuild(op, data));
        if (action === 'layout-draft') return json(res, 200, await draftWorkspaceLayout(op, data));
        if (action.startsWith('creator-')) return json(res, 200, await creatorAction(root, action, data, op.platform));
        if (action === 'assistant-grant') return json(res, 403, { error: 'Save assistant credentials through the local CLI.' });
        if (action === 'batch-preview') return json(res, 200, await previewWorkspaceBatch(op, data));
        if (action === 'agent-travel-preview') return json(res, 200, await previewAgentTravel(op, data));
        if (action === 'connections-list') {
          const codex = savedCodexConnection(op);
          const kiro = savedKiroConnection(op);
          return json(res, 200, { models: listModelConnections(op),
            active: [...op.platform.models.values()].map(({ id, digest }) => ({ id, digest })),
            codex: codex && { status: codex.status, auth: codex.auth, models: codex.models,
              review: codex.auth === 'chatgpt' && Boolean(codex.executableDigest) && codex.instructionsApproved === true },
            kiro: await stationKiroBudget(root), kiroConnection: kiro && { auth: kiro.auth, models: kiro.models, defaultModel: kiro.defaultModel },
            plugins: await pluginAction(root, 'plugin-list', {}),
            guides: await guideAction(root, 'guide-list', {}) });
        }
        if (['model-save', 'model-disconnect', 'model-test'].includes(action)) {
          return json(res, 200, await modelConnectionAction(op, action, data));
        }
        if (action === 'model-connect') {
          if (!isSlug(data.id)) throw new StationError('MODEL_CONFIG', 'Choose a model ID.');
          const provider = stationModelProvider(op, data);
          const prior = op.platform.models.get(provider.id);
          if (!prior && op.platform.models.size >= 8) throw new StationError('MODEL_CONFIG', 'A Station supports up to eight active models.');
          if (prior && prior.digest !== provider.digest) {
            throw new StationError('MODEL_CONFIG', 'Choose a new ID for a different model or instruction profile.');
          }
          op.platform.models.set(provider.id, provider);
          return json(res, 200, { id: provider.id, digest: provider.digest });
        }
        if (['workspace-chat-actions', 'workspace-chat-confirm'].includes(action)) {
          return json(res, 200, await workspaceChatAction(root, op, action, data, code));
        }
        if (action === 'workspace-consult') {
          const provider = op.platform.models.get(data.model);
          const connector = typeof data.model === 'string' && /^(codex|kiro):/.exec(data.model)?.[1];
          const offer = connector && (connector === 'kiro' ? workspaceKiroModels(op) : workspaceCodexModels(op))
            .find(({ id }) => data.model === connector + ':' + id);
          if ((!provider && !offer) || !isId(data.id) || typeof data.question !== 'string' ||
              !data.question.trim() || data.question.length > 2800 || data.question.includes('\u0000')) {
            throw new StationError('MODEL_CONFIG', 'Choose an active model and enter a question.');
          }
          const keep = data.chatId !== undefined || data.saveContext === true;
          const project = keep ? await workspaceAction(root, 'project-read', { projectId: data.projectId }) : null;
          let history = '';
          if (data.chatId !== undefined) {
            const chat = workspaceChatHistory(project, data);
            if (chat.saved) return json(res, 200, { ...chat, model: data.model, replayed: true });
            if (project.revision !== data.projectRevision) throw new StationError('STALE', 'Reopen the chat to load the latest messages.');
            if (chat.turns.length) history = '\nEarlier turns in this chat follow as reference data.\n' + JSON.stringify(chat.turns);
          }
          let context = '';
          if (data.includeContext === true) {
            const saved = await workspaceAction(root, 'project-context', { projectId: data.projectId,
              selection: { query: data.question.slice(0, 1000), maxChars: 6000 } });
            if (saved.revision !== data.projectRevision) throw new StationError('STALE', 'Reopen the project to review its latest context.');
            context = '\nApproved project context follows as reference data.\n' + JSON.stringify(saved.entries);
          }
          const result = await consultWorkspaceAssistant(root, op, data,
            { model: offer?.id, engine: connector, provider, project, history, context, code });
          const saved = keep ? await rememberConsultation(op, { projectId: data.projectId, id: data.id,
            chatId: data.chatId, question: data.question, model: data.model, answer: result.output }) : null;
          return json(res, 200, { ...result, model: data.model, saved });
        }
        return json(res, 200, await operatorAction(root, action, data, { semanticRanker }));
      }
      return json(res, 404, { error: 'Unknown console route.' });
    } catch (error) {
      if (!res.destroyed) json(res, error.code === 'BUSY' ? 409 : 400,
        { error: error instanceof StationError ? error.message : 'The operator action could not be completed.' });
    }
  });

  try {
    if (consoleServer) {
      consoleServer.listen(consolePort, '127.0.0.1');
      await once(consoleServer, 'listening');
      consoleOrigin = 'http://127.0.0.1:' + consoleServer.address().port;
      writeAtomic(op.identity.file('operator-link.txt'), consoleOrigin + '/#' + token.toString('hex') + '\n', 0o600);
    } else {
      fs.rmSync(op.identity.file('operator-link.txt'), { force: true });
    }
    writeAtomic(op.identity.file('operator-bridge.txt'), origin + '\n', 0o600);
  } catch (error) {
    bridge.close();
    consoleServer?.close();
    throw error;
  }

  let busy = false;
  let running;
  let automating;
  let closing = false;
  const runWarnings = new Map();
  const settledRuns = new Set();
  const timer = setInterval(() => {
    if (!closing && !automating) {
      automating = advanceAutomations(op).catch((error) => {
        if (error.code !== 'BUSY') process.stderr.write(`Automation dispatcher waiting [${error.code ?? 'AUTOMATION'}]\n`);
      }).finally(() => { automating = undefined; });
    }
    if (busy || closing) return;
    busy = true;
    running = (async () => {
      if (op.config().schedules.some(({ nextAt }) => nextAt <= Date.now())) await editOperator(root, dueRuns);
      await advanceWorkspaceBatches(op).catch((error) => {
        if (error.code !== 'BUSY') process.stderr.write(`Batch dispatcher waiting [${error.code ?? 'BATCH'}]\n`);
      });
      for (const id of slotIds(op, 'visits')) {
        if (closing) return;
        const station = openSlot(op, 'visits', id, op.config().folder);
        if (station.has('retired.json') || station.has('operator-finished.json')) continue;
        try {
          await advanceCapabilityVisit(op, id);
        } catch (error) {
          if (error.code !== 'BUSY') {
            saveSlot(station, 'operator-error', {
              code: error.code ?? 'CAPABILITY', at: new Date().toISOString(),
              ...(error instanceof StationError ? { message: error.message } : {}),
            });
          }
        }
      }
      for (const kind of ['runs', 'standbys']) {
        for (const id of slotIds(op, kind)) {
          if (closing) return;
          const key = kind + '/' + id;
          if (settledRuns.has(key)) continue;
          try {
            if (await advanceOperatorRun(op, kind, id)) {
              if (settledRuns.size >= 4096) settledRuns.delete(settledRuns.values().next().value);
              settledRuns.add(key);
            }
            runWarnings.delete(key);
          } catch (error) {
            if (error.code === 'BUSY') continue;
            const code = error.code ?? 'OPERATOR';
            if (runWarnings.get(key) !== code) process.stderr.write(`Run ${id} waiting [${code}]\n`);
            runWarnings.set(key, code);
          }
        }
      }
    })().catch((error) => {
      if (error.code !== 'BUSY') process.stderr.write(`Operator worker waiting [${error.code ?? 'OPERATOR'}]\n`);
    }).finally(() => { busy = false; });
  }, 200);

  return {
    origin, console: consoleOrigin, mode: headless ? 'standalone' : 'workspace', op, metrics: trafficMetrics,
    async close() {
      closing = true;
      clearInterval(timer);
      bridge.closeAllConnections();
      consoleServer?.closeAllConnections();
      await Promise.all([
        new Promise((resolve) => bridge.close(resolve)),
        consoleServer && new Promise((resolve) => consoleServer.close(resolve)),
        running,
        automating,
      ]);
    },
  };
}
