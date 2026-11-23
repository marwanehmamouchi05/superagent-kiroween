import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { keyFingerprint, verifySignedRecord } from '../bridge-crypto.js';
import { END_STATES } from '../capability-records.js';
import { recordDigest } from '../custody.js';
import { operatorHistory, readOperatorRunRecord } from '../operator-run.js';
import { editOperator, openOperator, openSlot, queueRun, readSlot, saveSlot, slotPath } from '../operator-store.js';
import { isId } from '../platform/contracts.js';
import { verifyMissionRecord } from '../run-record.js';
import { publicKeyFromWire, StationError, writeAtomic } from '../station.js';
import { withStationLock } from '../station-lock.js';
import { automationAccountRequest, automationError, automationKey, normalizeAutomationConnection } from './automation-accounts.js';
import { activeAutomationAccount, automationId, automationTitle, previewAutomation, requireAutomationDot,
  resolveAutomationValue } from './automation-plan.js';

const FILE = 'operator-automation.json';
const LIMIT = 6 * 1024 * 1024;
const FINISHED = new Set(['completed', 'cancelled']);
const POLL_MS = 500;

function read(op) {
  const file = op.identity.file(FILE);
  if (!op.identity.has(FILE)) return { format: 1, accounts: {}, plans: {}, active: {}, runs: {} };
  if (fs.statSync(file).size > LIMIT) automationError('The automation journal exceeds its data limit.');
  const stored = op.identity.readEnvelope(FILE, 'AUTOMATION', 'automation journal');
  if (!op.identity.verifies(stored) || stored.payload.format !== 1) {
    automationError('Restore a verified automation journal before dispatching work.');
  }
  return stored.payload;
}

function save(op, state) {
  const serialized = JSON.stringify(op.identity.sign(state));
  if (Buffer.byteLength(serialized) > LIMIT) automationError('The Station automation journal has no space for this change.', 'AUTOMATION_STORAGE');
  writeAtomic(op.identity.file(FILE), serialized, 0o600);
}

function planAt(state, id, revision) {
  automationId(id);
  const plan = Object.hasOwn(state.plans, id) && state.plans[id].find((entry) => entry.revision === revision);
  if (!plan) automationError('Choose an approved workflow and its exact revision.', 'AUTOMATION_PLAN');
  return plan;
}

function validatePlan(op, state, plan) {
  const config = op.config();
  for (const step of plan.steps) {
    if (step.type === 'dot') requireAutomationDot(config, step);
    else activeAutomationAccount(state, step.account);
  }
}

function runAt(state, id) {
  const run = isId(id) && state.runs[id];
  if (!run) automationError('Choose a saved workflow run.');
  return run;
}

function stableId(parts) {
  const hash = recordDigest(parts);
  return [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-');
}

function launch(op, state, plan, id, trigger, now, event = null) {
  if (state.runs[id]) return state.runs[id];
  validatePlan(op, state, plan);
  if (Object.keys(state.runs).length >= 2000) automationError('The Station reached its automation history limit.', 'AUTOMATION_STORAGE');
  const run = { id, planId: plan.id, revision: plan.revision, planDigest: recordDigest(plan), trigger, event,
    status: 'queued', results: [], pending: null, createdAt: now, updatedAt: now, nextAt: now };
  state.runs[id] = run;
  return run;
}

function accountView({ credentialEnv, ...account }) {
  return { ...account, credentialConfigured: Boolean(process.env[credentialEnv]) };
}

function runView({ pending, ...run }) {
  return { ...run, step: pending?.id ?? null, childRun: pending?.mission ?? null };
}

function receipt(op, state, run) {
  const plan = planAt(state, run.planId, run.revision);
  return op.identity.sign({ format: 1, type: 'automation-run', station: op.pin, publicKey: op.identity.publicKeyB64,
    plan: { id: plan.id, title: plan.title, revision: plan.revision, digest: run.planDigest },
    run: runView(run), modelCalls: run.results.reduce((total, result) => total + (result.modelCalls ?? 0), 0) });
}

export function verifyAutomationReceipt(record, pin) {
  const payload = record?.payload;
  if (payload?.type !== 'automation-run' || payload.format !== 1 || payload.station !== pin) {
    automationError('Provide the signed automation receipt and the independently verified owner fingerprint.', 'AUTOMATION_RECEIPT');
  }
  const key = publicKeyFromWire(payload.publicKey, 'ed25519');
  if (keyFingerprint(key) !== pin) automationError('The automation receipt uses a different signing identity.', 'AUTOMATION_RECEIPT');
  return verifySignedRecord(record, key);
}

export async function automationAction(root, action, data, now = Date.now()) {
  const op = openOperator(root);
  return withStationLock(op.identity.file(FILE), async () => {
    const state = read(op);
    if (action === 'automation-list') return { accounts: Object.values(state.accounts).map(accountView),
      plans: Object.values(state.plans).map((versions) => versions.at(-1)), active: Object.values(state.active),
      runs: Object.values(state.runs).reverse().slice(0, 80).map(runView) };
    if (action === 'automation-run') return runView(runAt(state, data.id));
    if (action === 'automation-export') return receipt(op, state, runAt(state, data.id));
    if (action === 'automation-account-test') {
      const account = activeAutomationAccount(state, { id: automationId(data.id), revision: data.revision });
      if (data.revision !== account.revision) automationError('Select an approved account revision.');
      const field = Object.keys(account.fields)[0];
      const value = await automationAccountRequest(account, data.record, { fields: [field] });
      if (value === null) automationError(`Choose an existing test record on ${account.title}.`, 'ACCOUNT_RECORD');
      return { id: account.id, revision: account.revision, verified: true };
    }
    if (action === 'automation-preview') {
      const plan = previewAutomation(state, op.config(), data);
      return { plan, approval: op.identity.sign({ type: 'automation-preview', plan }) };
    }
    let result;
    if (action === 'automation-account-approve') {
      const { expectedRevision, ...account } = normalizeAutomationConnection(data);
      const id = automationId(account.id);
      const revision = (state.accounts[id]?.revision ?? 0) + 1;
      if (expectedRevision !== revision - 1) automationError('Reload the current account approval before changing it.', 'STALE');
      state.accounts[id] = { ...account, title: automationTitle(account.title), revision, revoked: false };
      result = accountView(state.accounts[id]);
    } else if (action === 'automation-account-revoke') {
      const account = activeAutomationAccount(state, { id: automationId(data.id), revision: data.revision });
      if (data.revision !== account.revision) automationError('Select the exact account revision to revoke.');
      account.revoked = true;
      result = accountView(account);
    } else if (action === 'automation-approve') {
      const { type, plan } = verifySignedRecord(data.approval, op.identity.publicKey);
      if (type !== 'automation-preview' || plan?.format !== 1) automationError('Approve the current signed workflow preview.');
      const revisions = state.plans[automationId(plan.id)] ??= [];
      const prior = revisions.find(({ revision }) => revision === plan.revision);
      if (prior && recordDigest(prior) === recordDigest(plan)) return prior;
      if (plan.revision !== revisions.length + 1) automationError('Reload the current workflow and preview again.', 'STALE');
      validatePlan(op, state, plan);
      revisions.push(plan);
      result = plan;
    } else if (action === 'automation-activate' || action === 'automation-deactivate') {
      const plan = planAt(state, data.id, data.revision);
      if (action === 'automation-activate') {
        if (plan.trigger.type === 'manual') automationError('Choose an event or interval workflow to activate.');
        validatePlan(op, state, plan);
        if (state.active[plan.id]?.revision === plan.revision) return state.active[plan.id];
        state.active[plan.id] = { id: plan.id, revision: plan.revision, ...
          (plan.trigger.type === 'interval' ? { nextAt: now + plan.trigger.seconds * 1000 } : {}) };
        result = state.active[plan.id];
      } else {
        if (state.active[plan.id]?.revision === plan.revision) delete state.active[plan.id];
        result = { id: plan.id, revision: plan.revision, active: false };
      }
    } else if (action === 'automation-launch') {
      const plan = planAt(state, data.id, data.revision);
      if (plan.trigger.type === 'event') automationError('Deliver the approved named event and its stable record key.');
      result = runView(launch(op, state, plan, randomUUID(), 'manual', now));
    } else if (action === 'automation-event') {
      const id = automationId(data.id);
      const event = { name: automationId(data.name), key: automationKey(data.key) };
      const runId = stableId([op.pin, 'automation-event', id, event.name, event.key]);
      if (state.runs[runId]) return runView(state.runs[runId]);
      const plan = planAt(state, id, state.active[id]?.revision);
      if (plan.trigger.type !== 'event' || plan.trigger.name !== event.name) {
        automationError('Deliver an event matching the active workflow trigger.', 'AUTOMATION_TRIGGER');
      }
      result = runView(launch(op, state, plan, runId, 'event', now, event));
    } else if (['automation-retry', 'automation-cancel'].includes(action)) {
      const run = runAt(state, data.id);
      if (FINISHED.has(run.status)) return runView(run);
      if (action === 'automation-retry' && run.status !== 'blocked') automationError('Retry a blocked workflow run.');
      // Finish reconciling an attempted external effect or a delegated Dot before cancellation settles.
      if (action === 'automation-cancel') run.cancellationRequested = true;
      run.status = run.cancellationRequested ? run.pending ? 'cancelling' : 'cancelled' : 'queued';
      delete run.error;
      run.nextAt = now;
      run.updatedAt = now;
      result = runView(run);
    } else automationError('Choose a supported automation operation.');
    save(op, state);
    return result;
  }, { waitMs: 3500 });
}

async function runDot(op, run, step, persist) {
  const mission = stableId([op.pin, 'automation-dot', run.id, step.id]);
  if (!run.pending) {
    run.pending = { id: step.id, mission };
    persist();
  }
  const path = slotPath(op, 'runs', mission);
  if (!fs.existsSync(path) || !openSlot(op, 'runs', mission, op.config().folder).has('run.json')) {
    if (run.status === 'cancelling') return { id: step.id, state: 'cancelled' };
    await editOperator(op.identity.dir, (station, config) => {
      const { dot, dotId } = requireAutomationDot(config, step);
      return queueRun(station, config, dot.request, mission, undefined, { dotId, dot: dot.id, revision: dot.revision });
    });
    return null;
  }
  const view = operatorHistory(op, mission).find(({ slot }) => slot === 'runs');
  if (run.status === 'cancelling') {
    if (view.state === 'cancelled') return { id: step.id, mission, state: 'cancelled' };
    if (!END_STATES.includes(view.state) && !view.cancellation) {
      await withStationLock(path, () => {
        const slot = openSlot(op, 'runs', mission, op.config().folder);
        if (!slot.has('status.json') || !END_STATES.includes(readSlot(slot, 'status').state)) {
          saveSlot(slot, 'operator-cancel', { requestedAt: new Date().toISOString() });
          if (slot.has('operator-error.json')) fs.unlinkSync(slot.file('operator-error.json'));
        }
      });
      return null;
    }
  }
  if (view.state === 'paused') automationError(`Review Dot mission ${mission} to resolve its error, then retry here.`, 'AUTOMATION_DOT');
  if (!END_STATES.includes(view.state)) return null;
  if (!['verified', 'completed'].includes(view.state)) automationError(`Inspect the outcome of Dot mission ${mission}.`, 'AUTOMATION_DOT');
  const job = readSlot(openSlot(op, 'runs', mission, op.config().folder), 'run');
  const record = readOperatorRunRecord(op, mission);
  const verified = verifyMissionRecord(record, { stations: [...new Set([op.pin, ...job.peers.map(({ pin }) => pin)])],
    lighthouses: job.recovery ? [job.recovery.lighthouse, ...(job.recovery.alternates ?? []).map(({ pin }) => pin)] : [] });
  if (verified.missionId !== mission) automationError('The Dot result belongs to another mission.', 'AUTOMATION_DOT');
  return { id: step.id, mission, state: view.state, recordDigest: recordDigest(record), modelCalls: verified.metrics?.modelCalls ?? 0 };
}

async function runAccount(state, run, step, persist) {
  const account = activeAutomationAccount(state, step.account);
  const record = resolveAutomationValue(step.record, run);
  const fields = Object.keys(step.outputs);
  if (step.type === 'read') {
    const value = await automationAccountRequest(account, record, { fields });
    if (value === null) automationError(`Check that the requested record exists on ${account.title}.`, 'ACCOUNT_RECORD');
    return { id: step.id, state: 'completed', account: account.id, value };
  }
  const create = Object.fromEntries(Object.entries(step.values).map(([field, input]) => [field, resolveAutomationValue(input, run)]));
  const operationKey = recordDigest([run.id, run.planDigest, step.id, record, create]);
  if (!run.pending) {
    run.pending = { id: step.id, key: operationKey, sent: false };
    persist();
  }
  if (operationKey !== run.pending.key) automationError('The prepared write differs from the approved request.', 'AUTOMATION_JOURNAL');
  const value = await automationAccountRequest(account, record, { fields });
  if (value !== null) {
    if (recordDigest(value) !== recordDigest(create)) {
      automationError(`Review the conflicting record on ${account.title} before retrying.`, 'ACCOUNT_CONFLICT');
    }
    return { id: step.id, state: 'completed', account: account.id, operationKey, value };
  }
  if (run.status === 'cancelling') {
    if (run.pending.sent) automationError(`Confirm whether ${account.title} applied the write before settling cancellation.`, 'ACCOUNT_RECONCILIATION');
    return { id: step.id, state: 'cancelled', operationKey };
  }
  if (run.pending.confirmed) automationError(`The write on ${account.title} has not become readable. Verify the account and retry.`, 'ACCOUNT_RECONCILIATION');
  run.pending.sent = true;
  persist();
  await automationAccountRequest(account, record, { create, operationKey });
  run.pending.confirmed = true;
  return null;
}

export async function advanceAutomations(op, now = Date.now()) {
  if (!op.identity.has(FILE)) return;
  return withStationLock(op.identity.file(FILE), async () => {
    const state = read(op);
    const persist = () => save(op, state);
    for (const active of Object.values(state.active)) {
      if (active.nextAt === undefined || active.nextAt > now) continue;
      const plan = planAt(state, active.id, active.revision);
      const id = stableId([op.pin, 'automation-schedule', plan.id, plan.revision, active.nextAt]);
      try { launch(op, state, plan, id, 'interval', now); delete active.error; }
      catch (error) { active.error = { code: error.code ?? 'AUTOMATION', message: error.message }; }
      const interval = plan.trigger.seconds * 1000;
      active.nextAt += (Math.floor((now - active.nextAt) / interval) + 1) * interval;
      persist();
    }
    const run = Object.values(state.runs).filter(({ status, nextAt }) =>
      ['queued', 'running', 'cancelling'].includes(status) && nextAt <= now).sort((a, b) => a.updatedAt - b.updatedAt)[0];
    if (!run) return;
    const plan = planAt(state, run.planId, run.revision);
    if (recordDigest(plan) !== run.planDigest) automationError('A workflow checkpoint has an invalid revision digest.', 'AUTOMATION_JOURNAL');
    const step = plan.steps[run.results.length];
    try {
      const result = step.type === 'dot' ? await runDot(op, run, step, persist) : await runAccount(state, run, step, persist);
      if (result) {
        run.results.push(result);
        run.pending = null;
        run.status = run.status === 'cancelling' ? 'cancelled' : run.results.length === plan.steps.length ? 'completed' : 'running';
      } else if (run.status !== 'cancelling') run.status = 'running';
    } catch (error) {
      if (error.code === 'BUSY') return;
      run.status = 'blocked';
      run.error = { code: error instanceof StationError ? error.code : 'AUTOMATION',
        message: error instanceof StationError ? error.message : 'Inspect the workflow step and try again.' };
    }
    run.nextAt = now + POLL_MS;
    run.updatedAt = now;
    persist();
  });
}
