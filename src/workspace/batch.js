import { configuredMission } from '../operator-store.js';
import { isSlug, jsonBytes, platformError } from '../platform/contracts.js';
import { scheduleStationBatch } from '../platform/batch-schedule.js';
import { collectPlatformOffers } from '../platform/peers.js';
import { installedPackage, resourceMatch } from '../platform/store.js';

export async function previewWorkspaceBatch(op, data) {
  if (!Array.isArray(data?.jobs) || data.jobs.length < 1 || data.jobs.length > 24 ||
      new Set(data.jobs.map((job) => job?.id)).size !== data.jobs.length ||
      data.jobs.some((job) => !isSlug(job?.id) || job.request?.kind !== 'agent' ||
        !Number.isSafeInteger(job.estimatedMs) || job.estimatedMs < 1 || job.estimatedMs > 86400000)) {
    throw platformError('BATCH', 'Choose up to 24 distinct agent jobs and an estimated duration for each.');
  }
  const config = op.config();
  const peers = config.peers.filter(({ pin }) => pin !== config.recovery?.lighthouse && pin !== config.recovery?.standby).slice(0, 15);
  const inventory = new Map();
  const jobs = [];
  for (const job of data.jobs) {
    const { input: request } = configuredMission(op, config, job.request);
    const pkg = installedPackage(op, request.ref);
    const requirements = pkg.manifest.hosts;
    const query = { ref: request.ref, project: request.project, operation: request.operation, owner: op.pin, role: 'agent' };
    const candidates = await collectPlatformOffers(op, peers, query, { local: true });
    const available = candidates.filter(({ declined, resources, cached }) => !declined &&
      resourceMatch(requirements, resources, request.project) && (cached || jsonBytes(pkg.record) <= request.budget.transferBytes));
    const offers = available.map(({ peer, resources, expiresAt, cached, offer }) => {
      const previous = inventory.get(peer.pin);
      inventory.set(peer.pin, { id: peer.pin, label: peer.label, cpu: Math.min(previous?.cpu ?? 512, resources.cpu),
        memoryMiB: Math.min(previous?.memoryMiB ?? 1048576, resources.memoryMiB),
        slots: Math.min(previous?.slots ?? 32, resources.capacity) });
      return { station: peer.pin, durationMs: job.estimatedMs, bytes: cached ? 0 : jsonBytes(pkg.record), expiresAt, offer };
    });
    jobs.push({ id: job.id, after: job.after ?? [], cpu: Math.max(1, requirements.cpu), memoryMiB: Math.max(1, requirements.memoryMiB),
      deadlineMs: job.deadlineMs ?? request.budget.seconds * 1000, offers });
  }
  const now = Date.now();
  const live = jobs.map(({ offers, ...job }) => ({ ...job, offers: offers.filter(({ expiresAt }) => Date.parse(expiresAt) > now) }));
  const comparison = scheduleStationBatch(live.map(({ offers, ...job }) => ({
    ...job, offers: offers.map(({ station, durationMs, bytes }) => ({ station, durationMs, bytes })),
  })), [...inventory.values()]);
  const { elapsedMs, ...search } = comparison.search;
  const expiresAt = Math.min(now + 30000, ...live.flatMap(({ offers }) => offers.map((offer) => Date.parse(offer.expiresAt))));
  return op.identity.sign({ type: 'workspace-batch-preview', version: 1, station: op.pin, expiresAt: new Date(expiresAt).toISOString(),
    stations: [...inventory.values()], jobs: live, comparison: { ...comparison, search: {
      ...search, elapsedMicros: Math.round(elapsedMs * 1000),
    } } });
}
