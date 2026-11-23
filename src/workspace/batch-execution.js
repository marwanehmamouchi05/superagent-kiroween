import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { END_STATES } from '../capability-records.js';
import { recordDigest } from '../custody.js';
import { operatorHistory } from '../operator-run.js';
import { configuredMission, openOperator, openSlot, queueRun, readSlot, slotPath } from '../operator-store.js';
import { isId, platformError, same } from '../platform/contracts.js';
import { verifyMissionRecord } from '../run-record.js';
import { withStationLock } from '../station-lock.js';
import { writeAtomic } from '../station.js';
import { batchInputDigest, prepareBatchJobs, readBatchApproval } from './batch.js';
import { deriveBatchProgress } from './batch-progress.js';
import { readBatchCancellation, requestBatchCancellation } from './batch-control.js';

const finalStates = new Set(['completed', 'failed', 'cancelled']);
const maxRecordBytes = 512 * 1024;
const archiveLimit = 40;
const verifiedReceipts = new WeakMap();
const finishedChildren = new WeakMap();

const directory = (op, type) => path.join(op.storage, 'batches', type);
const fail = (code, message) => { throw platformError(code, message); };

function batchFile(op, type, id) {
  if (!isId(id)) fail('BATCH', 'Use a valid batch ID.');
  return path.join(directory(op, type), id + '.json');
}

function readRecord(op, type, id) {
  const file = batchFile(op, type, id);
  if (!fs.existsSync(file)) return;
  if (fs.statSync(file).size > maxRecordBytes) fail('BATCH_RECORD', 'The saved batch exceeds its size limit.');
  let signed;
  try { signed = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { fail('BATCH_RECORD', 'The saved batch could not be read.'); }
  const kind = type === 'definitions' ? 'workspace-batch' : 'workspace-batch-settlement';
  if (!op.identity.verifies(signed) || signed.payload.type !== kind || signed.payload.version !== 1 ||
      signed.payload.owner !== op.pin || signed.payload.id !== id) {
    fail('BATCH_RECORD', 'The saved batch has an invalid signature or identity.');
  }
  return type === 'definitions' ? { ...signed.payload, cancelledAt: readBatchCancellation(op, id)?.cancelledAt ?? null } : signed.payload;
}

function saveRecord(op, type, value, exclusive = false) {
  const file = batchFile(op, type, value.id);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const signed = JSON.stringify(op.identity.sign(value));
  if (Buffer.byteLength(signed) > maxRecordBytes) fail('BATCH_RECORD', 'Reduce the batch to fit its local storage limit.');
  writeAtomic(file, signed, 0o600, { exclusive });
}

function definitions(op) {
  const root = directory(op, 'definitions');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) =>
    entry.isFile() && entry.name.endsWith('.json') && isId(entry.name.slice(0, -5)) ? [entry.name.slice(0, -5)] : []);
}

function assignment(batch, job) {
  return { id: batch.id, job: job.id, station: job.placement.station,
    ...(job.request.protected ? { recoveryDigest: batch.recoveryDigest } : {}) };
}

function receiptFor(op, saved, view, job) {
  const sealed = view.runRecord?.payload?.run;
  if (!sealed || sealed.request?.digest !== recordDigest(job.request.input) ||
      sealed.passport?.payload?.issuerPublicKey !== op.identity.publicKeyB64 || !same(sealed.passport, view.passport)) return;
  const trust = { stations: [...new Set([op.pin, ...saved.peers.map(({ pin }) => pin)])].sort(),
    lighthouses: saved.recovery ? [saved.recovery.lighthouse, ...(saved.recovery.alternates ?? []).map(({ pin }) => pin)].sort() : [] };
  const digest = recordDigest(view.runRecord);
  const key = recordDigest([digest, trust, view.id, view.agentId]);
  let cache = verifiedReceipts.get(op);
  if (!cache) { cache = new Set(); verifiedReceipts.set(op, cache); }
  if (cache.has(key)) return digest;
  const evidence = verifyMissionRecord(view.runRecord, trust);
  if (evidence.missionId !== view.id || evidence.agentId !== view.agentId || evidence.outcome !== 'completed') return;
  if (cache.size >= 1024) cache.delete(cache.values().next().value);
  cache.add(key);
  return digest;
}

function terminalStamp(root) {
  const run = path.join(root, 'run.json');
  const status = path.join(root, 'status.json');
  if (!fs.existsSync(status) || fs.existsSync(path.join(root, 'operator-error.json')) ||
      fs.existsSync(path.join(root, 'operator-wait.json'))) return;
  if ([run, status].some((file) => fs.statSync(file).size > maxRecordBytes)) return;
  return recordDigest([fs.readFileSync(run, 'utf8'), fs.readFileSync(status, 'utf8')]);
}

function inspectRun(op, batch, job) {
  const root = slotPath(op, 'runs', job.missionId);
  if (!fs.existsSync(path.join(root, 'run.json'))) return;
  let cache = finishedChildren.get(op);
  if (!cache) { cache = new Map(); finishedChildren.set(op, cache); }
  const stamp = terminalStamp(root);
  const jobDigest = recordDigest([batch.id, job]);
  const cached = cache.get(job.missionId);
  if (stamp && cached?.stamp === stamp && cached.jobDigest === jobDigest) return cached.row;
  cache.delete(job.missionId);
  const saved = readSlot(openSlot(op, 'runs', job.missionId, op.config().folder), 'run');
  if (!same(saved.workspace?.batch ?? null, assignment(batch, job)) || saved.kind !== 'agent' ||
      !same(saved.workspace?.creator ?? null, job.creator ?? null) || !same(saved.input, job.request.input) ||
      saved.protected !== job.request.protected) {
    fail('BATCH_RECORD', 'A reserved mission ID belongs to another operation.');
  }
  const view = operatorHistory(op, job.missionId).find(({ slot }) => slot === 'runs');
  if (!view || saved.id !== view.id || saved.agentId !== view.agentId) fail('BATCH_RECORD', 'The batch mission state has an invalid identity.');
  const row = { id: view.id, state: view.state === 'verified' ? 'unverified' : view.state,
    agentId: view.agentId, holder: view.holder ?? null, ...(view.error ? { code: view.error.code, message: view.error.message } : {}) };
  if (view.state === 'completed' && view.runRecord) {
    try { row.receipt = receiptFor(op, saved, view, job); }
    catch { /* Unverified evidence keeps dependents blocked. */ }
  }
  if (row.state === 'completed' && !row.receipt) row.message = 'The signed run evidence failed verification.';
  if (row.receipt && stamp && stamp === terminalStamp(root)) {
    if (cache.size >= 1024) cache.delete(cache.keys().next().value);
    cache.set(job.missionId, { stamp, jobDigest, row });
  }
  return row;
}

function snapshot(op, batch) {
  const runs = batch.jobs.map((job) => {
    try { return inspectRun(op, batch, job); }
    catch {
      return { id: job.missionId, state: 'paused', code: 'BATCH_RECORD',
        message: 'Inspect the saved child mission and restore its signed state.' };
    }
  }).filter(Boolean);
  return { batch, runs };
}

function reservations(active) {
  return active.flatMap(({ batch, runs }) => {
    const unsettled = new Set(runs.filter(({ state }) => !END_STATES.includes(state)).map(({ id }) => id));
    return batch.jobs.filter(({ missionId }) => unsettled.has(missionId)).map(({ placement }) => ({ batch: batch.id, ...placement }));
  });
}

function dispatchIssue(op, config, batch, job) {
  if (job.request.protected && (!config.recovery || recordDigest(config.recovery) !== batch.recoveryDigest)) {
    return { code: 'RECOVERY_CHANGED', message: 'Restore the approved recovery configuration or cancel and review a fresh batch.' };
  }
  if (job.placement.station !== op.pin && !config.peers.some(({ pin }) => pin === job.placement.station)) {
    return { code: 'STATION_UNPAIRED', message: 'Pair the selected Station by its verified fingerprint to dispatch this job.' };
  }
  try {
    if (same(configuredMission(op, config, job.request).input, job.request.input)) return;
  } catch { /* The pinned package or its contract may have changed. */ }
  return { code: 'BATCH_REQUEST', message: 'Restore the approved package version and inputs or review a fresh batch.' };
}

function inspectBatch(op, config, { batch, runs }, reserved) {
  const { jobs, stations, cancelledAt } = batch;
  const byMission = new Map(runs.map((run) => [run.id, run]));
  const blocked = new Map();
  if (!cancelledAt) {
    for (const job of jobs) {
      if (byMission.has(job.missionId)) continue;
      const issue = dispatchIssue(op, config, batch, job);
      if (issue) blocked.set(job.id, issue);
    }
  }
  const progress = deriveBatchProgress({ jobs, stations, runs, reserved,
    cancelled: Boolean(cancelledAt), held: [...blocked.keys()] });
  const rows = progress.jobs.map((row) => {
    const run = byMission.get(row.missionId);
    if (run) return { ...row, agentId: run.agentId, holder: run.holder, ...(run.message ? { message: run.message } : {}) };
    return row.state === 'waiting-approval' ? { ...row, ...blocked.get(row.id) } : row;
  });
  return {
    view: { id: batch.id, name: batch.name, createdAt: batch.createdAt, cancelledAt,
      approvalDigest: batch.approval, state: progress.state, jobs: rows },
    ready: progress.ready,
  };
}

function isActive(op, id) { return !fs.existsSync(batchFile(op, 'settled', id)); }

function faultView(id) {
  return { id, name: 'Batch ' + id.slice(0, 8), state: 'paused', code: 'BATCH_RECORD',
    message: 'Inspect the batch’s signed state and restore its valid record.', jobs: [] };
}

function activeSnapshots(op, ids = definitions(op)) {
  const active = [];
  const faults = [];
  for (const id of ids) {
    if (!isActive(op, id)) continue;
    try { active.push(snapshot(op, requireSaved(op, id))); }
    catch { faults.push(faultView(id)); }
  }
  active.sort((a, b) => a.batch.createdAt.localeCompare(b.batch.createdAt) || a.batch.id.localeCompare(b.batch.id));
  return { active, faults };
}

function requireSaved(op, id) {
  const batch = readRecord(op, 'definitions', id);
  if (!batch) fail('BATCH', 'Choose a saved batch.');
  return batch;
}

function status(op, batch, active) {
  const settled = readRecord(op, 'settled', batch.id);
  if (settled) return settled.view;
  const rows = active ?? activeSnapshots(op).active;
  const activeBatch = rows.find(({ batch: item }) => item.id === batch.id) ?? snapshot(op, batch);
  return inspectBatch(op, op.config(), activeBatch, reservations(rows).filter((item) => item.batch !== batch.id)).view;
}

export function listWorkspaceBatches(op) {
  const ids = definitions(op);
  const { active, faults } = activeSnapshots(op, ids);
  const ended = ids.filter((id) => !isActive(op, id))
    .map((id) => ({ id, modified: fs.statSync(batchFile(op, 'settled', id)).mtimeMs }))
    .sort((a, b) => b.modified - a.modified).slice(0, archiveLimit);
  const recent = ended.map(({ id }) => {
    try { return readRecord(op, 'settled', id).view; }
    catch { return faultView(id); }
  });
  const reserved = reservations(active);
  const config = op.config();
  return active.map((entry) => inspectBatch(op, config, entry, reserved.filter((item) => item.batch !== entry.batch.id)).view)
    .reverse().concat(faults, recent).slice(0, archiveLimit);
}

export async function workspaceBatchAction(root, action, data) {
  const op = openOperator(root);
  if (action === 'batch-list') return listWorkspaceBatches(op);
  if (action === 'batch-status') return status(op, requireSaved(op, data.id));
  return withStationLock(op.identity.dir, () => {
    if (action === 'batch-cancel') {
      const batch = requireSaved(op, data.id);
      const view = status(op, batch);
      if (finalStates.has(view.state) || batch.cancelledAt) return view;
      const { cancelledAt } = requestBatchCancellation(op, batch.id);
      return status(op, { ...batch, cancelledAt });
    }
    const approval = readBatchApproval(op, data.approval);
    if (batchInputDigest(data) !== approval.inputDigest) fail('BATCH_APPROVAL', 'The jobs differ from the signed review. Prepare a new preview.');
    const prior = readRecord(op, 'definitions', approval.id);
    if (prior) {
      if (prior.approval !== recordDigest(data.approval)) fail('BATCH_APPROVAL', 'That batch was approved from a different preview.');
      return status(op, prior);
    }
    if (!(Date.parse(approval.expiresAt) > Date.now())) fail('BATCH_APPROVAL', 'This placement expired. Review fresh Station offers.');
    const config = op.config();
    const plan = prepareBatchJobs(op, config, data);
    if (recordDigest(plan.jobs) !== approval.definitionDigest || plan.recoveryDigest !== approval.recoveryDigest) {
      fail('BATCH_APPROVAL', 'The approved mission or recovery configuration changed. Review a fresh placement.');
    }
    const placements = new Map(approval.assignments.map(({ job, ...placement }) => [job, placement]));
    const jobs = plan.jobs.map((job) => ({ ...job, missionId: randomUUID(), placement: placements.get(job.id) }));
    const batch = { type: 'workspace-batch', version: 1, owner: op.pin, id: approval.id, name: plan.name,
      createdAt: new Date().toISOString(), cancelledAt: null, approval: recordDigest(data.approval),
      recoveryDigest: approval.recoveryDigest, stations: approval.stations, jobs };
    saveRecord(op, 'definitions', batch, true);
    return status(op, batch);
  }, { waitMs: 2500 });
}

export async function advanceWorkspaceBatches(op) {
  const ids = definitions(op).filter((id) => isActive(op, id));
  if (!ids.length) return;
  return withStationLock(op.identity.dir, () => {
    const { active } = activeSnapshots(op, ids);
    const config = op.config();
    const reserved = reservations(active);
    for (const entry of active) {
      const { batch } = entry;
      try {
        const state = inspectBatch(op, config, entry, reserved.filter((item) => item.batch !== batch.id));
        if (finalStates.has(state.view.state)) {
          saveRecord(op, 'settled', { type: 'workspace-batch-settlement', version: 1, owner: op.pin, id: batch.id,
            approval: batch.approval, finishedAt: new Date().toISOString(), view: state.view }, true);
          continue;
        }
        for (const id of state.ready) {
          const job = batch.jobs.find((item) => item.id === id);
          queueRun(op, config, job.request, job.missionId, undefined, { batch: assignment(batch, job),
            ...(job.creator ? { creator: job.creator } : {}) });
          reserved.push({ batch: batch.id, ...job.placement });
        }
      } catch (error) {
        process.stderr.write(`Batch ${batch.id} waiting [${error.code ?? 'BATCH_RECORD'}]\n`);
      }
    }
  }, { waitMs: 0 });
}
