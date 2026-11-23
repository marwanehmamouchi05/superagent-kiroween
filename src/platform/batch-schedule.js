import { performance } from 'node:perf_hooks';
import { isSlug, platformError } from './contracts.js';

const fail = () => { throw platformError('BATCH', 'Supply a bounded dependency graph and distinct compatible Station offers.'); };
const integer = (number, min, max) => Number.isSafeInteger(number) && number >= min && number <= max;
const idList = (values, max) => Array.isArray(values) && values.length <= max &&
  values.every(isSlug) && new Set(values).size === values.length;
export const MAX_BATCH_JOBS = 200;

function normalize(jobs, stations) {
  if (!Array.isArray(jobs) || !jobs.length || !idList(jobs.map((job) => job?.id), MAX_BATCH_JOBS) ||
      !Array.isArray(stations) || !idList(stations.map((station) => station?.id), 16)) fail();
  const pool = new Map(stations.map((station) => {
    if (!integer(station.slots, 1, 32) || !integer(station.cpu, 1, 512) ||
        !integer(station.memoryMiB, 1, 1048576)) fail();
    return [station.id, station];
  }));
  const graph = new Map(jobs.map((job) => {
    if (!idList(job.after, MAX_BATCH_JOBS - 1) || !integer(job.cpu, 1, 512) || !integer(job.memoryMiB, 1, 1048576) ||
        !integer(job.deadlineMs, 1, 86400000) || !Array.isArray(job.offers) ||
        !idList(job.offers.map((offer) => offer?.station), 16)) fail();
    for (const offer of job.offers) {
      if (!pool.has(offer.station) || !integer(offer.durationMs, 1, 86400000) ||
          !integer(offer.bytes, 0, Number.MAX_SAFE_INTEGER / 32)) fail();
    }
    return [job.id, job];
  }));
  const ordered = [];
  const placed = new Set();
  while (ordered.length < jobs.length) {
    const ready = [...graph.values()].find((job) => !placed.has(job.id) && job.after.every((id) => placed.has(id)));
    if (!ready) fail();
    placed.add(ready.id);
    ordered.push(ready);
  }
  return { ordered, pool };
}

function firstWindow(job, station, duration, lowerBound, assigned) {
  if (job.cpu > station.cpu || job.memoryMiB > station.memoryMiB) return null;
  const starts = [lowerBound, ...assigned.map(({ endMs }) => endMs).filter((end) => end > lowerBound)].sort((a, b) => a - b);
  for (const start of starts) {
    const end = start + duration;
    if (end > job.deadlineMs) break;
    const overlapping = assigned.filter((item) => item.startMs < end && item.endMs > start);
    const points = [start, ...overlapping.map((item) => item.startMs).filter((time) => time > start)];
    if (points.every((time) => {
      const active = overlapping.filter((item) => item.startMs <= time && item.endMs > time);
      return active.length < station.slots &&
        active.reduce((cpu, item) => cpu + item.cpu, job.cpu) <= station.cpu &&
        active.reduce((memory, item) => memory + item.memoryMiB, job.memoryMiB) <= station.memoryMiB;
    })) return start;
  }
  return null;
}

function candidates(job, pool, assignments) {
  const dependencies = job.after.map((id) => assignments.get(id));
  if (dependencies.some((item) => !item)) return [];
  const availableAt = Math.max(0, ...dependencies.map(({ endMs }) => endMs));
  return job.offers.flatMap(({ station, durationMs, bytes }) => {
    const assigned = [...assignments.values()].filter((item) => item.station === station);
    const startMs = firstWindow(job, pool.get(station), durationMs, availableAt, assigned);
    if (startMs === null) return [];
    return [{ job: job.id, station, startMs, endMs: startMs + durationMs,
      bytes, cpu: job.cpu, memoryMiB: job.memoryMiB }];
  }).sort((a, b) => a.endMs - b.endMs || a.bytes - b.bytes || a.station.localeCompare(b.station, 'en'));
}

function outcome(ordered, assignments) {
  const rows = [...assignments.values()];
  return { assignments: rows, unscheduled: ordered.filter(({ id }) => !assignments.has(id)).map(({ id }) => id),
    makespanMs: Math.max(0, ...rows.map(({ endMs }) => endMs)), bytes: rows.reduce((sum, row) => sum + row.bytes, 0) };
}

function better(next, best) {
  if (next.unscheduled.length !== best.unscheduled.length) return next.unscheduled.length < best.unscheduled.length;
  if (next.makespanMs !== best.makespanMs) return next.makespanMs < best.makespanMs;
  return next.bytes < best.bytes;
}

export function scheduleStationBatch(jobs, stations, { maxNodes = 4096, timeLimitMs = 80 } = {}) {
  if (!integer(maxNodes, 1, 25000) || !integer(timeLimitMs, 1, 500)) fail();
  const { ordered, pool } = normalize(jobs, stations);
  const starting = new Map();
  for (const job of ordered) {
    const [choice] = candidates(job, pool, starting);
    if (choice) starting.set(job.id, choice);
  }
  const baseline = outcome(ordered, starting);
  let best = baseline;
  let nodes = 0;
  let limited = false;
  const start = performance.now();
  const assignments = new Map();
  function explore(index) {
    if (nodes >= maxNodes || performance.now() - start >= timeLimitMs) { limited = true; return; }
    nodes++;
    if (ordered.length - index + assignments.size < best.assignments.length) return;
    if (index === ordered.length) {
      const next = outcome(ordered, assignments);
      if (better(next, best)) best = next;
      return;
    }
    const job = ordered[index];
    for (const choice of candidates(job, pool, assignments)) {
      assignments.set(job.id, choice);
      explore(index + 1);
      assignments.delete(job.id);
      if (limited) return;
    }
    explore(index + 1);
  }
  explore(0);
  return { baseline, selected: best, search: { nodes, limited, elapsedMs: performance.now() - start },
    preference: 'More eligible jobs, earlier completion, then fewer transferred bytes.' };
}
