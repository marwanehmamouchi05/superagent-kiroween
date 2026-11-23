import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyCreatorRepair } from '../scripts/creator-repair-verification.mjs';

test('Creator synthesizes a signed source improvement from a pinned failing planner case', async () => {
  const evidence = await verifyCreatorRepair();
  assert.equal(evidence.verified.turns, 2);
  assert.equal(evidence.signed.payload.accepted.id, 'same-requirements-and-effects');
});
