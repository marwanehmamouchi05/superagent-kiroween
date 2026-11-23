// Pure batch progress selector for executable Station batches.
//
// Inputs come from the authenticated store and run adapter and are validated
// before this function runs. The selector never mutates its inputs and always
// orders results explicitly so that equal inputs give equal outputs.

const TERMINAL_STATES = new Set(['completed', 'failed', 'blocked', 'cancelled']);
const BLOCKING_STATES = new Set(['failed', 'blocked', 'cancelled']);

// Code-unit comparison. Unlike localeCompare it does not depend on the host locale.
function compareIds(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareNumbers(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function hasVerifiedReceipt(run) {
  return typeof run.receipt === 'string' && run.receipt.length > 0;
}

function rowFromRun(job, run) {
  const row = { id: job.id, missionId: job.missionId, station: job.placement.station };
  if (run.state === 'unverified') {
    row.state = 'failed';
    if (typeof run.code === 'string') row.code = run.code;
    return row;
  }
  if (run.state === 'completed') {
    if (!hasVerifiedReceipt(run)) {
      row.state = 'failed';
      row.code = 'RUN_EVIDENCE';
      return row;
    }
    row.state = 'completed';
    if (typeof run.code === 'string') row.code = run.code;
    row.receipt = run.receipt;
    return row;
  }
  row.state = run.state;
  if (typeof run.code === 'string') row.code = run.code;
  return row;
}

function uniqueSortedPrerequisites(job) {
  return [...new Set(job.after)].sort(compareIds);
}

// Returns job indexes so that every prerequisite precedes its dependents.
// Ties keep input order. Throws on unknown prerequisites and cycles, which
// would otherwise let a job start without its dependencies.
function topologicalOrder(jobs, indexById, prerequisites) {
  const remaining = new Array(jobs.length).fill(0);
  const dependents = jobs.map(() => []);
  for (let index = 0; index < jobs.length; index += 1) {
    for (const dependencyId of prerequisites[index]) {
      const dependencyIndex = indexById.get(dependencyId);
      if (dependencyIndex === undefined) {
        throw new TypeError(`Job ${jobs[index].id} depends on unknown job ${dependencyId}`);
      }
      remaining[index] += 1;
      dependents[dependencyIndex].push(index);
    }
  }
  const order = [];
  for (let index = 0; index < jobs.length; index += 1) {
    if (remaining[index] === 0) order.push(index);
  }
  for (let head = 0; head < order.length; head += 1) {
    for (const dependentIndex of dependents[order[head]]) {
      remaining[dependentIndex] -= 1;
      if (remaining[dependentIndex] === 0) order.push(dependentIndex);
    }
  }
  if (order.length !== jobs.length) {
    const cyclic = jobs.filter((_, index) => remaining[index] > 0).map((job) => job.id).sort(compareIds);
    throw new TypeError(`Batch dependencies contain a cycle through ${cyclic.join(', ')}`);
  }
  return order;
}

function createCapacity(stations) {
  const capacity = new Map();
  for (const station of stations) {
    capacity.set(station.id, {
      slots: station.slots,
      cpu: station.cpu,
      memoryMiB: station.memoryMiB,
      usedSlots: 0,
      usedCpu: 0,
      usedMemoryMiB: 0
    });
  }
  return capacity;
}

// Usage is accumulated rather than subtracted so an oversubscribed Station
// simply admits nothing new.
function charge(capacity, stationId, cpu, memoryMiB) {
  const station = capacity.get(stationId);
  if (!station) return;
  station.usedSlots += 1;
  station.usedCpu += cpu;
  station.usedMemoryMiB += memoryMiB;
}

function fits(capacity, placement) {
  const station = capacity.get(placement.station);
  if (!station) return false;
  return station.usedSlots + 1 <= station.slots
    && station.usedCpu + placement.cpu <= station.cpu
    && station.usedMemoryMiB + placement.memoryMiB <= station.memoryMiB;
}

export function deriveBatchProgress({ jobs, stations, runs, reserved = [], cancelled = false, held = [] }) {
  const runsByMission = new Map();
  for (const run of runs) {
    if (!runsByMission.has(run.id)) runsByMission.set(run.id, run);
  }
  const indexById = new Map(jobs.map((job, index) => [job.id, index]));
  const prerequisites = jobs.map(uniqueSortedPrerequisites);
  const launched = jobs.map((job) => runsByMission.has(job.missionId));
  const rows = jobs.map((job, index) => (
    launched[index]
      ? rowFromRun(job, runsByMission.get(job.missionId))
      : { id: job.id, missionId: job.missionId, station: job.placement.station, state: 'waiting' }
  ));
  const isActive = (index) => launched[index] && !TERMINAL_STATES.has(rows[index].state);

  const ready = [];
  const cancel = [];

  if (cancelled) {
    for (let index = 0; index < jobs.length; index += 1) {
      if (!launched[index]) rows[index].state = 'cancelled';
      else if (isActive(index)) cancel.push(jobs[index].missionId);
    }
  } else {
    const order = topologicalOrder(jobs, indexById, prerequisites);
    const waitingApproval = new Set(held);
    const eligible = [];
    for (const index of order) {
      if (launched[index]) continue;
      const dependencyRows = prerequisites[index].map((id) => rows[indexById.get(id)]);
      const blockedBy = dependencyRows.filter((row) => BLOCKING_STATES.has(row.state)).map((row) => row.id);
      if (blockedBy.length > 0) {
        rows[index].state = 'blocked';
        rows[index].blockedBy = blockedBy;
      } else if (dependencyRows.every((row) => row.state === 'completed')) {
        if (waitingApproval.has(jobs[index].id)) { rows[index].state = 'waiting-approval'; continue; }
        // Stays non-completed until selection, so dependents keep waiting.
        rows[index].state = 'waiting-capacity';
        eligible.push(index);
      }
    }

    const capacity = createCapacity(stations);
    for (let index = 0; index < jobs.length; index += 1) {
      if (isActive(index)) {
        const { station, cpu, memoryMiB } = jobs[index].placement;
        charge(capacity, station, cpu, memoryMiB);
      }
    }
    for (const reservation of reserved) {
      charge(capacity, reservation.station, reservation.cpu, reservation.memoryMiB);
    }

    eligible.sort((left, right) => (
      compareNumbers(jobs[left].placement.startMs, jobs[right].placement.startMs)
      || compareIds(jobs[left].id, jobs[right].id)
    ));
    for (const index of eligible) {
      const { placement } = jobs[index];
      if (fits(capacity, placement)) {
        charge(capacity, placement.station, placement.cpu, placement.memoryMiB);
        rows[index].state = 'ready';
        ready.push(jobs[index].id);
      }
    }
  }

  const allSucceeded = rows.every((row) => row.state === 'completed');
  let state;
  if (allSucceeded) {
    state = 'completed';
  } else if (cancelled) {
    state = rows.some((_, index) => isActive(index)) ? 'cancelling' : 'cancelled';
  } else if (rows.every((row) => TERMINAL_STATES.has(row.state))) {
    state = 'failed';
  } else if (ready.length > 0 || rows.some((row, index) => isActive(index) && row.state !== 'paused')) {
    state = 'running';
  } else if (rows.some((row, index) => row.state === 'waiting-approval' || (isActive(index) && row.state === 'paused'))) {
    state = 'paused';
  } else {
    state = 'waiting';
  }

  return { state, jobs: rows, ready, cancel };
}
