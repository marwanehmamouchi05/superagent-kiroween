import { randomUUID } from 'node:crypto';
import { keysAre } from '../backup-records.js';
import { approvedCreatorLaunch } from '../creator/operator.js';
import { recordDigest } from '../custody.js';
import { configuredMission } from '../operator-store.js';
import { isId, isSlug, jsonBytes, platformError, same } from '../platform/contracts.js';
import { MAX_BATCH_JOBS, scheduleStationBatch } from '../platform/batch-schedule.js';
import { collectPlatformOffers } from '../platform/peers.js';
import { installedPackage, resourceMatch } from '../platform/store.js';

function validateJob(job) {
  const request = job?.request;
  return keysAre(job, ['id', 'request', 'estimatedMs', ...(job?.after !== undefined ? ['after'] : []),
    ...(job?.creatorPreview !== undefined ? ['creatorPreview'] : []),
    ...(job?.deadlineMs !== undefined ? ['deadlineMs'] : [])]) && isSlug(job.id) && request?.kind === 'agent' &&
    keysAre(request, ['kind', 'input', ...(request.protected !== undefined ? ['protected'] : [])]) &&
    (request.protected === undefined || typeof request.protected === 'boolean') &&
    Number.isSafeInteger(job.estimatedMs) && job.estimatedMs >= 1 && job.estimatedMs <= 86400000;
}

export function batchInputDigest(data) {
  if (!Array.isArray(data?.jobs) || data.jobs.length < 1 || data.jobs.length > MAX_BATCH_JOBS ||
      new Set(data.jobs.map((job) => job?.id)).size !== data.jobs.length || ![...data.jobs].every(validateJob) ||
      (data.name !== undefined && (typeof data.name !== 'string' || !data.name.trim() || data.name.length > 80 ||
        /[\p{Cc}]/u.test(data.name)))) {
    throw platformError('BATCH', `Choose up to ${MAX_BATCH_JOBS} distinct agent jobs and an estimated duration for each.`);
  }
  return recordDigest([data.name?.trim() ?? 'Agent batch', data.jobs]);
}

export function prepareBatchJobs(op, config, data) {
  const inputDigest = batchInputDigest(data);
  const jobs = data.jobs.map(({ id, after = [], estimatedMs, deadlineMs, request, creatorPreview }) => {
    const { input } = configuredMission(op, config, request);
    const protectedRun = request.protected === true;
    const creator = creatorPreview === undefined ? null : approvedCreatorLaunch(op, creatorPreview);
    if (creator && (creator.request.protected !== protectedRun || !same(configuredMission(op, config, creator.request).input, input))) {
      throw platformError('BATCH_APPROVAL', 'The job must match the reviewed Creator inputs, budget and protection.');
    }
    return { id, after, estimatedMs, deadlineMs: deadlineMs ?? input.budget.seconds * 1000, request: {
      kind: 'agent', input, protected: protectedRun,
    }, ...(creator ? { creator: { preview: creator.digest } } : {}) };
  });
  const recoveryDigest = jobs.some(({ request }) => request.protected) ? recordDigest(config.recovery) : null;
  return { name: data.name?.trim() ?? 'Agent batch', jobs, inputDigest, recoveryDigest };
}

export function readBatchApproval(op, record) {
  if (!record || !op.identity.verifies(record) || record.payload?.type !== 'workspace-batch-approval' ||
      record.payload.version !== 1 || record.payload.station !== op.pin || !isId(record.payload.id)) {
    throw platformError('BATCH_APPROVAL', 'Choose a signed batch approval from this Station.');
  }
  return record.payload;
}

const schedulerJobs = (jobs) => jobs.map(({ offers, ...job }) => ({
  ...job, offers: offers.map(({ station, durationMs, bytes }) => ({ station, durationMs, bytes })),
}));

export async function previewWorkspaceBatch(op, data) {
  const config = op.config();
  const definition = prepareBatchJobs(op, config, data);
  const specs = definition.jobs.map(({ id, after, deadlineMs, estimatedMs, request }) => {
    const pkg = installedPackage(op, request.input.ref);
    const requirements = pkg.manifest.hosts;
    const schedule = { id, after, cpu: Math.max(1, requirements.cpu), memoryMiB: Math.max(1, requirements.memoryMiB),
      deadlineMs, offers: [] };
    return { schedule, pkg, requirements, estimatedMs, request };
  });
  // Validate the entire graph before asking any peer for an offer.
  scheduleStationBatch(specs.map(({ schedule }) => schedule), [], { maxNodes: 1 });
  const peers = config.peers.filter(({ pin }) => ![config.recovery?.lighthouse, config.recovery?.standby].includes(pin)).slice(0, 15);
  const inventory = new Map();
  const byCapability = new Map();
  const jobs = [];
  for (const { schedule, pkg, requirements, estimatedMs, request: { input: request } } of specs) {
    const query = { ref: request.ref, project: request.project, operation: request.operation, owner: op.pin, role: 'agent' };
    const key = recordDigest(query);
    if (!byCapability.has(key)) byCapability.set(key, await collectPlatformOffers(op, peers, query, { local: true }));
    const candidates = byCapability.get(key);
    const packageBytes = jsonBytes(pkg.record);
    const available = candidates.filter(({ declined, resources, cached }) => !declined &&
      resourceMatch(requirements, resources, request.project) && (cached || packageBytes <= request.budget.transferBytes));
    const offers = available.map(({ peer, resources, expiresAt, cached, offer }) => {
      const previous = inventory.get(peer.pin);
      inventory.set(peer.pin, { id: peer.pin, label: peer.label, cpu: Math.min(previous?.cpu ?? 512, resources.cpu),
        memoryMiB: Math.min(previous?.memoryMiB ?? 1048576, resources.memoryMiB),
        slots: Math.min(previous?.slots ?? 32, resources.capacity) });
      return { station: peer.pin, durationMs: estimatedMs, bytes: cached ? 0 : packageBytes, expiresAt, offer };
    });
    jobs.push({ ...schedule, offers });
  }
  const now = Date.now();
  const live = jobs.map(({ offers, ...job }) => ({ ...job, offers: offers.filter(({ expiresAt }) => Date.parse(expiresAt) > now) }));
  const stations = [...inventory.values()];
  const comparison = scheduleStationBatch(schedulerJobs(live), stations);
  const { elapsedMs, ...search } = comparison.search;
  const expiresAt = new Date(Math.min(now + 30000, ...live.flatMap(({ offers }) => offers.map(({ expiresAt }) =>
    Date.parse(expiresAt))))).toISOString();
  const approval = comparison.selected.unscheduled.length ? null : op.identity.sign({
    type: 'workspace-batch-approval', version: 1, station: op.pin, id: randomUUID(), name: definition.name,
    inputDigest: definition.inputDigest, definitionDigest: recordDigest(definition.jobs), recoveryDigest: definition.recoveryDigest,
    expiresAt, stations: stations.filter(({ id }) => comparison.selected.assignments.some(({ station }) => station === id)),
    assignments: comparison.selected.assignments,
  });
  return op.identity.sign({ type: 'workspace-batch-preview', version: 1, station: op.pin, expiresAt,
    stations, jobs: live, approval, comparison: { ...comparison, search: {
      ...search, elapsedMicros: Math.round(elapsedMs * 1000),
    } } });
}
