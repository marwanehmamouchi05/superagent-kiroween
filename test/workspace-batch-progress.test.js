import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveBatchProgress } from '../src/workspace/batch-progress.js';

function job(id, { after = [], station = 'alpha', startMs = 0, cpu = 1, memoryMiB = 256 } = {}) {
  return { id, missionId: `m-${id}`, after, placement: { station, startMs, cpu, memoryMiB } };
}

function run(jobId, state, extra = {}) {
  return { id: `m-${jobId}`, state, ...extra };
}

function roomy(id = 'alpha') {
  return { id, slots: 16, cpu: 64, memoryMiB: 65536 };
}

function rowsById(result) {
  return Object.fromEntries(result.jobs.map((row) => [row.id, row]));
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

test('active runs and external reservations reduce capacity before selection', () => {
  const stations = [{ id: 'alpha', slots: 3, cpu: 4, memoryMiB: 8192 }];
  const jobs = [
    job('active', { cpu: 2, memoryMiB: 2048 }),
    job('a', { startMs: 10, cpu: 1, memoryMiB: 1024 }),
    job('b', { startMs: 20, cpu: 2, memoryMiB: 1024 }),
    job('c', { startMs: 30, cpu: 1, memoryMiB: 1024 })
  ];
  const runs = [run('active', 'running')];

  const withReservation = deriveBatchProgress({
    jobs, stations, runs, reserved: [{ station: 'alpha', cpu: 1, memoryMiB: 1024 }]
  });
  assert.deepEqual(withReservation.ready, ['a']);
  assert.deepEqual(withReservation.jobs.map((row) => row.state), ['running', 'ready', 'waiting-capacity', 'waiting-capacity']);
  assert.equal(withReservation.state, 'running');

  // Without the reservation, b misses on CPU and c still fits behind it.
  const withoutReservation = deriveBatchProgress({ jobs, stations, runs });
  assert.deepEqual(withoutReservation.ready, ['a', 'c']);
  assert.equal(rowsById(withoutReservation).b.state, 'waiting-capacity');
});

test('memory, slot and unknown Station misses report waiting-capacity', () => {
  const stations = [{ id: 'alpha', slots: 4, cpu: 8, memoryMiB: 2048 }, { id: 'beta', slots: 0, cpu: 8, memoryMiB: 4096 }];
  const result = deriveBatchProgress({
    jobs: [
      job('x', { startMs: 1, memoryMiB: 1536 }),
      job('y', { startMs: 2, memoryMiB: 1024 }),
      job('z', { station: 'beta' }),
      job('ghost', { station: 'missing' })
    ],
    stations,
    runs: []
  });
  assert.deepEqual(result.ready, ['x']);
  assert.deepEqual(result.jobs.map((row) => row.state), ['ready', 'waiting-capacity', 'waiting-capacity', 'waiting-capacity']);
});

test('an oversubscribed Station admits nothing and paused runs hold their reservation', () => {
  const stations = [{ id: 'alpha', slots: 1, cpu: 2, memoryMiB: 1024 }];
  const result = deriveBatchProgress({
    jobs: [job('held', { cpu: 2, memoryMiB: 1024 }), job('next', { cpu: 0, memoryMiB: 0 })],
    stations,
    runs: [run('held', 'paused')],
    reserved: [{ station: 'alpha', cpu: 1, memoryMiB: 512 }]
  });
  assert.deepEqual(result.ready, []);
  assert.equal(rowsById(result).next.state, 'waiting-capacity');
  assert.equal(result.state, 'paused');
});

test('independent placement across Stations is deterministic and rows follow input order', () => {
  const stations = [{ id: 'alpha', slots: 1, cpu: 2, memoryMiB: 2048 }, { id: 'beta', slots: 2, cpu: 4, memoryMiB: 4096 }];
  const jobs = [
    job('j1', { station: 'alpha', startMs: 100, cpu: 1, memoryMiB: 512 }),
    job('j2', { station: 'alpha', startMs: 100, cpu: 1, memoryMiB: 512 }),
    job('j3', { station: 'beta', startMs: 50, cpu: 2, memoryMiB: 512 }),
    job('j4', { station: 'beta', startMs: 50, cpu: 2, memoryMiB: 512 }),
    job('j5', { station: 'beta', startMs: 10, cpu: 1, memoryMiB: 512 })
  ];
  const expectedStates = { j1: 'ready', j2: 'waiting-capacity', j3: 'ready', j4: 'waiting-capacity', j5: 'ready' };

  for (const ordering of [jobs, [...jobs].reverse(), [jobs[3], jobs[0], jobs[4], jobs[2], jobs[1]]]) {
    const result = deriveBatchProgress({ jobs: ordering, stations, runs: [] });
    assert.deepEqual(result.ready, ['j5', 'j3', 'j1']);
    assert.deepEqual(result.jobs.map((row) => row.id), ordering.map((item) => item.id));
    for (const row of result.jobs) {
      assert.equal(row.state, expectedStates[row.id]);
      assert.equal(row.station, ordering.find((item) => item.id === row.id).placement.station);
    }
  }
});

test('start time ties break by code-unit ID order, independent of locale', () => {
  const stations = [{ id: 'alpha', slots: 1, cpu: 4, memoryMiB: 4096 }];
  const result = deriveBatchProgress({ jobs: [job('apple'), job('Zebra')], stations, runs: [] });
  assert.deepEqual(result.ready, ['Zebra']);
  assert.equal(rowsById(result).apple.state, 'waiting-capacity');
});

test('dependencies are gated on actual verified receipts', () => {
  const result = deriveBatchProgress({
    jobs: [
      job('prep'),
      job('build', { after: ['prep'] }),
      job('ship', { after: ['build'] }),
      job('lint'),
      job('docs', { after: ['lint'] }),
      job('audit'),
      job('report', { after: ['audit'] }),
      job('slow'),
      job('pkg', { after: ['slow', 'prep'] })
    ],
    stations: [roomy()],
    runs: [
      run('prep', 'completed', { receipt: 'sha256:aa' }),
      run('lint', 'completed'),
      run('audit', 'unverified', { code: 'SIGNATURE' }),
      run('slow', 'running')
    ]
  });
  const rows = rowsById(result);

  assert.deepEqual(rows.prep, { id: 'prep', missionId: 'm-prep', station: 'alpha', state: 'completed', receipt: 'sha256:aa' });
  assert.equal(rows.build.state, 'ready');
  assert.equal(rows.ship.state, 'waiting', 'a ready prerequisite is not a completed one');
  assert.deepEqual(rows.lint, { id: 'lint', missionId: 'm-lint', station: 'alpha', state: 'failed', code: 'RUN_EVIDENCE' });
  assert.deepEqual(rows.docs.blockedBy, ['lint']);
  assert.equal(rows.docs.state, 'blocked');
  assert.equal(rows.audit.state, 'failed');
  assert.equal(rows.audit.code, 'SIGNATURE');
  assert.deepEqual(rows.report.blockedBy, ['audit']);
  assert.equal(rows.pkg.state, 'waiting');
  assert.equal(rows.pkg.blockedBy, undefined);
  assert.deepEqual(result.ready, ['build']);
  assert.equal(result.state, 'running');
});

test('an empty receipt does not count as verified evidence', () => {
  const result = deriveBatchProgress({
    jobs: [job('a'), job('b', { after: ['a'] })],
    stations: [roomy()],
    runs: [run('a', 'completed', { receipt: '' })]
  });
  assert.equal(rowsById(result).a.code, 'RUN_EVIDENCE');
  assert.equal(rowsById(result).b.state, 'blocked');
  assert.equal(result.state, 'failed');
});

test('failures block dependents transitively regardless of input order', () => {
  const result = deriveBatchProgress({
    jobs: [
      job('deploy', { after: ['test'] }),
      job('test', { after: ['build'] }),
      job('build')
    ],
    stations: [roomy()],
    runs: [run('build', 'failed', { code: 'EXIT_1' })]
  });
  const rows = rowsById(result);
  assert.deepEqual(rows.build, { id: 'build', missionId: 'm-build', station: 'alpha', state: 'failed', code: 'EXIT_1' });
  assert.deepEqual(rows.test.blockedBy, ['build']);
  assert.deepEqual(rows.deploy.blockedBy, ['test']);
  assert.equal(rows.deploy.state, 'blocked');
  assert.deepEqual(result.jobs.map((row) => row.id), ['deploy', 'test', 'build']);
  assert.deepEqual(result.ready, []);
  assert.equal(result.state, 'failed');
});

test('blockedBy lists only blocking direct prerequisites in sorted order', () => {
  const result = deriveBatchProgress({
    jobs: [
      job('join', { after: ['y', 'x', 'y'] }),
      job('merge', { after: ['right', 'left'] }),
      job('y'),
      job('x'),
      job('left'),
      job('right')
    ],
    stations: [roomy()],
    runs: [run('y', 'cancelled'), run('x', 'blocked'), run('left', 'failed'), run('right', 'running')]
  });
  const rows = rowsById(result);
  assert.deepEqual(rows.join.blockedBy, ['x', 'y']);
  assert.deepEqual(rows.merge.blockedBy, ['left']);
  assert.equal(result.state, 'running');
});

test('cancellation while runs are active cancels unlaunched jobs and lists live missions', () => {
  const jobs = [
    job('done'),
    job('live'),
    job('hold'),
    job('queued'),
    job('next', { after: ['done'] }),
    job('broken')
  ];
  const stations = [roomy()];
  const active = deriveBatchProgress({
    jobs,
    stations,
    runs: [
      run('done', 'completed', { receipt: 'sha256:01' }),
      run('live', 'running'),
      run('hold', 'paused'),
      run('broken', 'unverified')
    ],
    cancelled: true
  });
  assert.deepEqual(active.jobs.map((row) => row.state), ['completed', 'running', 'paused', 'cancelled', 'cancelled', 'failed']);
  assert.deepEqual(active.ready, []);
  assert.deepEqual(active.cancel, ['m-live', 'm-hold']);
  assert.equal(active.state, 'cancelling');

  const settled = deriveBatchProgress({
    jobs,
    stations,
    runs: [
      run('done', 'completed', { receipt: 'sha256:01' }),
      run('live', 'cancelled'),
      run('hold', 'cancelled'),
      run('broken', 'unverified')
    ],
    cancelled: true
  });
  assert.deepEqual(settled.cancel, []);
  assert.equal(settled.state, 'cancelled');
});

test('a cancelled batch whose jobs all succeeded reports completed', () => {
  const result = deriveBatchProgress({
    jobs: [job('only')],
    stations: [roomy()],
    runs: [run('only', 'completed', { receipt: 'sha256:ff' })],
    cancelled: true
  });
  assert.deepEqual(result, {
    state: 'completed',
    jobs: [{ id: 'only', missionId: 'm-only', station: 'alpha', state: 'completed', receipt: 'sha256:ff' }],
    ready: [],
    cancel: []
  });
});

test('batch state covers completed, paused and waiting', () => {
  const stations = [{ id: 'alpha', slots: 1, cpu: 4, memoryMiB: 4096 }];
  assert.equal(deriveBatchProgress({
    jobs: [job('a'), job('b', { after: ['a'] })],
    stations,
    runs: [run('a', 'completed', { receipt: 'r1' }), run('b', 'completed', { receipt: 'r2' })]
  }).state, 'completed');

  assert.equal(deriveBatchProgress({
    jobs: [job('a'), job('b', { after: ['a'] })],
    stations,
    runs: [run('a', 'paused')]
  }).state, 'paused');

  assert.equal(deriveBatchProgress({
    jobs: [job('a')],
    stations: [{ id: 'alpha', slots: 0, cpu: 4, memoryMiB: 4096 }],
    runs: []
  }).state, 'waiting');

  assert.equal(deriveBatchProgress({
    jobs: [job('a'), job('b')],
    stations,
    runs: [run('a', 'paused')],
    reserved: []
  }).state, 'paused', 'a job that misses capacity is not running work');
});

test('inputs stay unchanged and outputs do not alias them', () => {
  const input = deepFreeze({
    jobs: [
      job('b', { after: ['a'], startMs: 5 }),
      job('a', { startMs: 1 }),
      job('c', { after: ['missing-run'] }),
      job('missing-run'),
      job('d', { after: ['b', 'a'] })
    ],
    stations: [{ id: 'alpha', slots: 2, cpu: 4, memoryMiB: 4096 }],
    runs: [run('a', 'completed', { receipt: 'sha256:aa' }), run('missing-run', 'failed')],
    reserved: [{ station: 'alpha', cpu: 1, memoryMiB: 256 }],
    cancelled: false
  });
  const snapshot = structuredClone(input);

  const first = deriveBatchProgress(input);
  const second = deriveBatchProgress(input);
  assert.deepEqual(input, snapshot);
  assert.deepEqual(first, second);

  first.jobs[2].blockedBy.push('tampered');
  first.ready.push('tampered');
  assert.deepEqual(input, snapshot);
  assert.deepEqual(second.jobs[2].blockedBy, ['missing-run']);
  assert.deepEqual(second.ready, ['b']);
});

test('unknown prerequisites and cycles are rejected rather than scheduled', () => {
  assert.throws(
    () => deriveBatchProgress({ jobs: [job('a', { after: ['nope'] })], stations: [roomy()], runs: [] }),
    /unknown job nope/
  );
  assert.throws(
    () => deriveBatchProgress({
      jobs: [job('a', { after: ['b'] }), job('b', { after: ['a'] }), job('c')],
      stations: [roomy()],
      runs: []
    }),
    /cycle through a, b/
  );
});

test('a policy hold does not consume capacity for an eligible independent job', () => {
  const result = deriveBatchProgress({
    jobs: [job('needs-approval'), job('ready'), job('dependent', { after: ['needs-approval'] })],
    stations: [{ id: 'alpha', slots: 1, cpu: 2, memoryMiB: 4096 }],
    runs: [],
    held: ['needs-approval'],
  });
  assert.deepEqual(result.ready, ['ready']);
  assert.deepEqual(result.jobs.map(({ state }) => state), ['waiting-approval', 'ready', 'waiting']);
});
