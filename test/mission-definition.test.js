import assert from 'node:assert/strict';
import test from 'node:test';
import { CATALOG, RESTORE, SEARCH } from '../src/capability-records.js';
import {
  STEP_OUTPUTS,
  deriveMissionOutputs,
  resolveMissionStep,
  validateMissionDefinition,
} from '../src/mission-definition.js';

const probe = { id: 'release', value: 'ready' };
const csOld = 'a'.repeat(64);
const csNew = 'b'.repeat(64);
const pin1 = 'c'.repeat(64);
const pin2 = 'd'.repeat(64);
const pin3 = 'e'.repeat(64);
const pin4 = 'f'.repeat(64);
const tOld = '2026-01-01T00:00:00.000Z';
const tNew = '2026-02-01T00:00:00.000Z';

const catalogMain = {
  backups: [
    { backupId: 'snap-old', checksum: csOld, createdAt: tOld, copies: [pin1] },
    { backupId: 'snap-new', checksum: csNew, createdAt: tNew, copies: [pin2] },
  ],
};
// Same two backups (ids, checksums, timestamps) held on a different mirror with
// its own copy pins. The older/newest decision must not change.
const catalogMirror = {
  backups: [
    { backupId: 'snap-old', checksum: csOld, createdAt: tOld, copies: [pin3] },
    { backupId: 'snap-new', checksum: csNew, createdAt: tNew, copies: [pin4] },
  ],
};

function restoreFinding(backupId, checksum, { status = 'restored' } = {}) {
  const checks = status === 'restored'
    ? { checksum: true, integrity: true, probe: true }
    : { checksum: false, integrity: false, probe: false };
  return {
    terms: { id: RESTORE, input: { project: 'ledger', backupId, checksum, probe, report: 'checks' } },
    result: { status, checks },
  };
}

function catalogFinding(backups) {
  return { terms: { id: CATALOG, input: { project: 'ledger' } }, result: { backups } };
}

function searchFinding(matches, partial, limit = 5) {
  return { terms: { id: SEARCH, input: { query: 'needle', limit } }, result: { matches, partial } };
}

const validPlan = Object.freeze({
  version: 1,
  name: 'Recover and search',
  steps: [
    { id: 'survey', kind: 'catalog', input: { project: 'ledger' } },
    {
      id: 'recover',
      kind: 'restore',
      input: { project: 'ledger', probe, report: 'record' },
      when: { from: 'survey', field: 'backupCount', equals: 2 },
    },
    {
      id: 'lookup',
      kind: 'search',
      input: {
        query: { parts: ['backup:', { from: 'recover', field: 'backupId' }] },
        limit: { from: 'survey', field: 'backupCount' },
      },
    },
  ],
});

test('a valid plan passes and the outputs table is deeply immutable', () => {
  assert.equal(validateMissionDefinition(validPlan), validPlan);
  assert.ok(Object.isFrozen(STEP_OUTPUTS) && Object.isFrozen(STEP_OUTPUTS.restore));
  assert.throws(() => { STEP_OUTPUTS.restore.backupId = 'number'; }, TypeError);
});

test('definition validation rejects forbidden, forward, and mistyped bindings', () => {
  // Forward reference: step "a" reads a step declared after it.
  assert.throws(() => validateMissionDefinition({
    version: 1,
    name: 'forward',
    steps: [
      { id: 'a', kind: 'search', input: { query: { from: 'b', field: 'firstPath' }, limit: 1 } },
      { id: 'b', kind: 'search', input: { query: 'hi', limit: 1 } },
    ],
  }), { code: 'MISSION_PLAN' });

  // Forbidden template: only a search query may use parts.
  assert.throws(() => validateMissionDefinition({
    version: 1,
    name: 'template',
    steps: [{ id: 'a', kind: 'catalog', input: { project: { parts: ['p'] } } }],
  }), { code: 'MISSION_PLAN' });

  // Mistyped binding: limit must be an integer field, not a string one.
  assert.throws(() => validateMissionDefinition({
    version: 1,
    name: 'mistyped',
    steps: [
      { id: 'cat', kind: 'catalog', input: { project: 'ledger' } },
      { id: 'srch', kind: 'search', input: { query: 'hi', limit: { from: 'cat', field: 'newestBackupId' } } },
    ],
  }), { code: 'MISSION_PLAN' });

  // Unknown produced field.
  assert.throws(() => validateMissionDefinition({
    version: 1,
    name: 'unknown',
    steps: [
      { id: 'cat', kind: 'catalog', input: { project: 'ledger' } },
      { id: 'srch', kind: 'search', input: { query: { from: 'cat', field: 'missing' }, limit: 1 } },
    ],
  }), { code: 'MISSION_PLAN' });

  // Unregistered capability.
  assert.throws(() => validateMissionDefinition({
    version: 1,
    name: 'bad-kind',
    steps: [{ id: 'a', kind: 'delete', input: { project: 'ledger' } }],
  }), { code: 'MISSION_PLAN' });
});

test('definition validation rejects sparse arrays, oversized template text, and unsafe integer conditions', () => {
  // Sparse steps array (a hole at index 1).
  const sparseSteps = [{ id: 'a', kind: 'catalog', input: { project: 'ledger' } }];
  sparseSteps.length = 2;
  assert.throws(() => validateMissionDefinition({ version: 1, name: 'sparse-steps', steps: sparseSteps }), { code: 'MISSION_PLAN' });

  // Sparse template parts array.
  const sparseParts = ['prefix'];
  sparseParts.length = 2;
  assert.throws(() => validateMissionDefinition({
    version: 1,
    name: 'sparse-parts',
    steps: [{ id: 's', kind: 'search', input: { query: { parts: sparseParts }, limit: 1 } }],
  }), { code: 'MISSION_PLAN' });

  // Literal template text already past the 400-character query limit.
  assert.throws(() => validateMissionDefinition({
    version: 1,
    name: 'long-template',
    steps: [{ id: 's', kind: 'search', input: { query: { parts: ['x'.repeat(401)] }, limit: 1 } }],
  }), { code: 'MISSION_PLAN' });

  // Unsafe integer in an equality condition.
  assert.throws(() => validateMissionDefinition({
    version: 1,
    name: 'unsafe-int',
    steps: [
      { id: 'cat', kind: 'catalog', input: { project: 'ledger' } },
      {
        id: 'srch',
        kind: 'search',
        input: { query: 'hi', limit: 1 },
        when: { from: 'cat', field: 'backupCount', equals: Number.MAX_SAFE_INTEGER + 1 },
      },
    ],
  }), { code: 'MISSION_PLAN' });
});

test('a step resolves ready with a string binding through a template', () => {
  const decisions = [
    { id: 'survey', state: 'complete', outputs: { backupCount: 2, newestBackupId: 'snap-new' } },
    { id: 'recover', state: 'complete', outputs: { backupId: 'snap-new', checksum: csNew, older: false } },
  ];
  assert.deepEqual(resolveMissionStep(validPlan, 2, decisions), {
    id: 'lookup',
    state: 'ready',
    mission: { kind: 'search', input: { query: 'backup:snap-new', limit: 2 } },
  });
});

test('a false equality condition skips the step', () => {
  const decisions = [
    { id: 'survey', state: 'complete', outputs: { backupCount: 3, newestBackupId: 'snap-new' } },
  ];
  const resolved = resolveMissionStep(validPlan, 1, decisions);
  assert.equal(resolved.id, 'recover');
  assert.equal(resolved.state, 'skipped');
  assert.equal(typeof resolved.reason, 'string');
});

test('a missing upstream output blocks the step with a reason', () => {
  const decisions = [
    { id: 'survey', state: 'complete', outputs: { backupCount: 2, newestBackupId: 'snap-new' } },
    { id: 'recover', state: 'skipped', reason: 'condition not met' },
  ];
  const resolved = resolveMissionStep(validPlan, 2, decisions);
  assert.equal(resolved.state, 'blocked');
  assert.equal(typeof resolved.reason, 'string');
  assert.equal(resolved.mission, undefined);
});

test('restore derivation sets older from the newest copy and holds across a mirror', () => {
  const newest = { backupId: 'snap-new', checksum: csNew, older: false };
  const earlier = { backupId: 'snap-old', checksum: csOld, older: true };

  assert.deepEqual(deriveMissionOutputs('restore', { finding: restoreFinding('snap-new', csNew), catalog: catalogMain }), newest);
  assert.deepEqual(deriveMissionOutputs('restore', { finding: restoreFinding('snap-old', csOld), catalog: catalogMain }), earlier);
  // The mirror holds the same backups at the same timestamps: same decisions.
  assert.deepEqual(deriveMissionOutputs('restore', { finding: restoreFinding('snap-new', csNew), catalog: catalogMirror }), newest);
  assert.deepEqual(deriveMissionOutputs('restore', { finding: restoreFinding('snap-old', csOld), catalog: catalogMirror }), earlier);
});

test('restore derivation rejects missing catalog, unmatched backups, and failed restores', () => {
  assert.throws(() => deriveMissionOutputs('restore', { finding: restoreFinding('snap-new', csNew) }), { code: 'MISSION_PLAN' });
  assert.throws(() => deriveMissionOutputs('restore', {
    finding: restoreFinding('ghost', csNew), catalog: catalogMain,
  }), { code: 'MISSION_PLAN' });
  assert.throws(() => deriveMissionOutputs('restore', {
    finding: restoreFinding('snap-new', csNew, { status: 'checksum-mismatch' }), catalog: catalogMain,
  }), { code: 'MISSION_PLAN' });
});

test('catalog and search derivation return only approved fields and omit absent ones', () => {
  assert.deepEqual(deriveMissionOutputs('catalog', { finding: catalogFinding(catalogMain.backups) }), {
    backupCount: 2,
    newestBackupId: 'snap-new',
  });
  assert.deepEqual(deriveMissionOutputs('catalog', { finding: catalogFinding([]) }), { backupCount: 0 });

  assert.deepEqual(deriveMissionOutputs('search', {
    finding: searchFinding([{ path: 'notes/a.txt', score: 3 }], false),
  }), { matchCount: 1, partial: false, firstPath: 'notes/a.txt' });
  assert.deepEqual(deriveMissionOutputs('search', { finding: searchFinding([], true) }), {
    matchCount: 0,
    partial: true,
  });
});
