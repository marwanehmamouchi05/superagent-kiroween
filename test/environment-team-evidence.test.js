import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcileInventoryFindings } from '../scripts/lib/environment-team-evidence.mjs';

const A = 'sha256:aaaa';
const B = 'sha256:bbbb';

function fixture() {
  const expected = [
    { jobId: 'job-1', station: B, project: 'inv', shard: 0, sizes: [10, 20] },
    { jobId: 'job-2', station: A, project: 'inv', shard: 1, sizes: [] },
    { jobId: 'job-3', station: A, project: 'inv', shard: 2, sizes: [5] },
  ];
  const outputs = [
    { shard: 0, files: 2, bytes: 30 },
    { shard: 1, files: 0, bytes: 0 },
    { shard: 2, files: 1, bytes: 5 },
  ];
  const observed = expected.map((e, i) => ({
    jobId: e.jobId,
    station: e.station,
    project: e.project,
    missionId: `mission-${i}`,
    agentId: `agent-${i}`,
    output: outputs[i],
    metrics: {
      modelCalls: i + 1,
      paidInputTokens: 100 * (i + 1),
      paidOutputTokens: 10 * (i + 1),
      transferBytes: 1000,
      cpuMicros: 7,
      wallMicros: 9,
    },
  }));
  return { expected, observed };
}

function assertRejects(mutate, pattern) {
  const { expected, observed } = fixture();
  mutate(expected, observed);
  assert.throws(() => reconcileInventoryFindings(expected, observed), pattern);
}

test('reconciles two stations in shuffled order without mutating input', () => {
  const { expected, observed } = fixture();
  const shuffled = [observed[2], observed[0], observed[1]];
  const before = structuredClone({ expected, shuffled });

  const result = reconcileInventoryFindings(expected, shuffled);

  assert.deepEqual(result, {
    total: {
      jobs: 3, files: 3, bytes: 35, modelCalls: 6, paidInputTokens: 600,
      paidOutputTokens: 60, transferBytes: 3000, cpuMicros: 21, wallMicros: 27,
    },
    byStation: [
      {
        station: A, jobs: 2, files: 1, bytes: 5, modelCalls: 5, paidInputTokens: 500,
        paidOutputTokens: 50, transferBytes: 2000, cpuMicros: 14, wallMicros: 18,
      },
      {
        station: B, jobs: 1, files: 2, bytes: 30, modelCalls: 1, paidInputTokens: 100,
        paidOutputTokens: 10, transferBytes: 1000, cpuMicros: 7, wallMicros: 9,
      },
    ],
  });
  assert.deepEqual({ expected, shuffled }, before);
});

test('inherited-looking identifiers are ordinary keys', () => {
  const { expected, observed } = fixture();
  expected[0].jobId = observed[0].jobId = '__proto__';
  expected[0].station = observed[0].station = '__proto__';
  const result = reconcileInventoryFindings(expected, observed);
  assert.equal(result.total.jobs, 3);
  assert.equal(result.byStation[0].station, '__proto__');
});

const tampering = [
  ['wrong station', (e, o) => { o[0].station = A; }, /"job-1" station mismatch/],
  ['wrong project', (e, o) => { o[1].project = 'other'; }, /"job-2" project mismatch/],
  ['wrong shard', (e, o) => { o[0].output.shard = 1; }, /"job-1" shard mismatch/],
  ['string shard', (e, o) => { o[0].output.shard = '0'; }, /output\.shard must be a safe/],
  ['files total differs from sizes length', (e, o) => { o[0].output.files = 3; }, /"job-1" files mismatch/],
  ['bytes total differs from sizes sum', (e, o) => { o[0].output.bytes = 31; }, /"job-1" bytes mismatch/],
  ['additional output finding', (e, o) => { o[0].output.findings = []; }, /exactly the properties shard, files, bytes/],
  ['missing output property', (e, o) => { delete o[0].output.bytes; }, /exactly the properties/],
  ['output is an array', (e, o) => { o[0].output = ['s1', 2, 30]; }, /exactly the properties/],
];

const identity = [
  ['missing job', (e, o) => { o.pop(); }, /missing job "job-3"/],
  ['extra job', (e, o) => { o[0].jobId = 'job-9'; }, /extra job "job-9"/],
  ['inherited key is not a job', (e, o) => { o[0].jobId = 'toString'; }, /extra job "toString"/],
  ['duplicate observed job', (e, o) => { o[1] = { ...o[0], missionId: 'mission-x', agentId: 'agent-x' }; }, /duplicate observed job "job-1"/],
  ['duplicate expected job', (e) => { e[1].jobId = 'job-1'; }, /duplicate expected job "job-1"/],
  ['duplicate expected shard', (e) => { e[1].shard = 0; }, /duplicate expected shard 0/],
  ['duplicate agent', (e, o) => { o[1].agentId = 'agent-0'; }, /duplicate agent "agent-0"/],
  ['duplicate mission', (e, o) => { o[2].missionId = 'mission-0'; }, /duplicate mission "mission-0"/],
  ['empty identifier', (e, o) => { o[0].station = ''; }, /observed\[0\]\.station must be a nonempty string/],
  ['null row', (e, o) => { o[1] = null; }, /observed\[1\] must be an object/],
  ['sparse expected rows', (e) => { delete e[1]; }, /expected\[1\] must be an object/],
  ['sparse observed rows', (e, o) => { delete o[1]; }, /observed\[1\] must be an object/],
  ['no observed rows', (e, o) => { o.length = 0; }, /observed must be an array of 1 to 200 rows/],
  ['too many expected rows', (e) => { e.push(...Array(198).fill(e[0])); }, /expected must be an array of 1 to 200 rows/],
];

const metrics = [
  ['negative counter', (e, o) => { o[0].metrics.modelCalls = -1; }, /metrics\.modelCalls must be a safe nonnegative integer/],
  ['unsafe counter', (e, o) => { o[0].metrics.paidInputTokens = 2 ** 53; }, /metrics\.paidInputTokens must be a safe/],
  ['fractional counter', (e, o) => { o[0].metrics.wallMicros = 1.5; }, /metrics\.wallMicros must be a safe/],
  ['string counter', (e, o) => { o[0].metrics.paidOutputTokens = '1'; }, /metrics\.paidOutputTokens must be a safe/],
  ['missing counter', (e, o) => { delete o[2].metrics.cpuMicros; }, /observed\[2\]\.metrics\.cpuMicros must be a safe/],
  ['metrics not an object', (e, o) => { o[0].metrics = null; }, /observed\[0\]\.metrics must be an object/],
  ['total overflow', (e, o) => { o[0].metrics.transferBytes = Number.MAX_SAFE_INTEGER; }, /total\.transferBytes overflows/],
  ['sizes sum overflow', (e) => { e[0].sizes = [Number.MAX_SAFE_INTEGER, 1]; }, /sizes total overflows/],
  ['too many sizes', (e) => { e[0].sizes = Array(13).fill(1); }, /sizes must be an array of 0 to 12 sizes/],
  ['negative size', (e) => { e[0].sizes = [-1]; }, /sizes\.0 must be a safe nonnegative integer/],
];

for (const [name, mutate, pattern] of [...tampering, ...identity, ...metrics]) {
  test(`rejects ${name}`, () => assertRejects(mutate, pattern));
}
