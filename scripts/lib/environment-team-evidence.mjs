// Deterministic reconciliation of expected inventory jobs against observed, already-verified receipts.
// Signatures, Station/turn/Visa/custody links and receipt digests are verified by the caller.

const METRICS = ['modelCalls', 'paidInputTokens', 'paidOutputTokens', 'transferBytes', 'cpuMicros', 'wallMicros'];
const COUNTERS = ['jobs', 'files', 'bytes', ...METRICS];
const OUTPUT_KEYS = ['shard', 'files', 'bytes'];
const MAX_ROWS = 200;
const MAX_SIZES = 12;

function fail(message) {
  throw new Error(`inventory reconciliation: ${message}`);
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function own(record, key) {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function requireRows(rows, name) {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > MAX_ROWS) {
    fail(`${name} must be an array of 1 to ${MAX_ROWS} rows`);
  }
  for (let i = 0; i < rows.length; i++) {
    if (!Object.hasOwn(rows, i) || !isRecord(rows[i])) fail(`${name}[${i}] must be an object`);
  }
}

function requireId(record, key, where) {
  const value = own(record, key);
  if (typeof value !== 'string' || value.length === 0) fail(`${where}.${key} must be a nonempty string`);
  return value;
}

function requireCount(record, key, where) {
  const value = own(record, key);
  if (!Number.isSafeInteger(value) || value < 0) fail(`${where}.${key} must be a safe nonnegative integer`);
  return value;
}

function add(a, b, what) {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) fail(`${what} overflows the safe integer range`);
  return sum;
}

function zeroCounters() {
  return Object.fromEntries(COUNTERS.map((key) => [key, 0]));
}

function accumulate(into, counts, label) {
  for (const key of COUNTERS) into[key] = add(into[key], counts[key], `${label}.${key}`);
}

function indexExpected(expected) {
  requireRows(expected, 'expected');
  const jobs = new Map();
  const shards = new Map();
  expected.forEach((row, i) => {
    const where = `expected[${i}]`;
    const jobId = requireId(row, 'jobId', where);
    const station = requireId(row, 'station', where);
    const project = requireId(row, 'project', where);
    const shard = requireCount(row, 'shard', where);
    const sizes = own(row, 'sizes');
    if (!Array.isArray(sizes) || sizes.length > MAX_SIZES) {
      fail(`${where}.sizes must be an array of 0 to ${MAX_SIZES} sizes`);
    }
    let bytes = 0;
    for (let s = 0; s < sizes.length; s++) {
      bytes = add(bytes, requireCount(sizes, s, `${where}.sizes`), `${where}.sizes total`);
    }
    if (jobs.has(jobId)) fail(`duplicate expected job ${JSON.stringify(jobId)}`);
    if (shards.has(shard)) {
      fail(`duplicate expected shard ${JSON.stringify(shard)} (jobs ${JSON.stringify(shards.get(shard))} and ${JSON.stringify(jobId)})`);
    }
    shards.set(shard, jobId);
    jobs.set(jobId, { station, project, shard, files: sizes.length, bytes });
  });
  return jobs;
}

function claimUnique(claims, kind, id, jobId) {
  if (claims.has(id)) {
    fail(`duplicate ${kind} ${JSON.stringify(id)} (jobs ${JSON.stringify(claims.get(id))} and ${JSON.stringify(jobId)})`);
  }
  claims.set(id, jobId);
}

function requireMatch(jobId, field, expectedValue, observedValue) {
  if (expectedValue !== observedValue) {
    fail(`job ${JSON.stringify(jobId)} ${field} mismatch: expected ${JSON.stringify(expectedValue)}, observed ${JSON.stringify(observedValue)}`);
  }
}

export function reconcileInventoryFindings(expected, observed) {
  const jobs = indexExpected(expected);
  requireRows(observed, 'observed');

  const seen = new Set();
  const agents = new Map();
  const missions = new Map();
  const byStation = new Map();
  const total = zeroCounters();

  observed.forEach((row, i) => {
    const where = `observed[${i}]`;
    const jobId = requireId(row, 'jobId', where);
    const station = requireId(row, 'station', where);
    const project = requireId(row, 'project', where);
    const missionId = requireId(row, 'missionId', where);
    const agentId = requireId(row, 'agentId', where);

    const output = own(row, 'output');
    if (!isRecord(output) || Reflect.ownKeys(output).length !== OUTPUT_KEYS.length || !OUTPUT_KEYS.every((key) => Object.hasOwn(output, key))) {
      fail(`${where}.output must have exactly the properties ${OUTPUT_KEYS.join(', ')}`);
    }
    const shard = requireCount(output, 'shard', `${where}.output`);
    const counts = {
      jobs: 1,
      files: requireCount(output, 'files', `${where}.output`),
      bytes: requireCount(output, 'bytes', `${where}.output`),
    };

    const metrics = own(row, 'metrics');
    if (!isRecord(metrics)) fail(`${where}.metrics must be an object`);
    for (const key of METRICS) counts[key] = requireCount(metrics, key, `${where}.metrics`);

    const job = jobs.get(jobId);
    if (!job) fail(`extra job ${JSON.stringify(jobId)} at ${where}`);
    if (seen.has(jobId)) fail(`duplicate observed job ${JSON.stringify(jobId)} at ${where}`);
    seen.add(jobId);
    claimUnique(agents, 'agent', agentId, jobId);
    claimUnique(missions, 'mission', missionId, jobId);

    requireMatch(jobId, 'station', job.station, station);
    requireMatch(jobId, 'project', job.project, project);
    requireMatch(jobId, 'shard', job.shard, shard);
    requireMatch(jobId, 'files', job.files, counts.files);
    requireMatch(jobId, 'bytes', job.bytes, counts.bytes);

    if (!byStation.has(station)) byStation.set(station, zeroCounters());
    accumulate(byStation.get(station), counts, `station ${JSON.stringify(station)}`);
    accumulate(total, counts, 'total');
  });

  for (const jobId of jobs.keys()) {
    if (!seen.has(jobId)) fail(`missing job ${JSON.stringify(jobId)}`);
  }

  return {
    total,
    byStation: [...byStation]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([station, counters]) => ({ station, ...counters })),
  };
}
