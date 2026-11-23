import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openStationProfile } from '../../sdk/index.js';
import { codexReviewStatus, runCodexReview } from '../../src/environment/codex-review.js';

function fixture(t) {
  const base = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(base, 'superagent-codex-review-test-'));
  const op = openStationProfile(root, { init: 'Codex verification' });
  t.after(() => {
    const safe = fs.realpathSync(root);
    assert.equal(path.dirname(safe), base);
    assert.match(path.basename(safe), /^superagent-codex-review-test-/);
    fs.rmSync(safe, { recursive: true, force: true, maxRetries: 3 });
  });
  return { root, op, request: { id: 'test-review', model: 'gpt-test', brief: 'Approved code excerpt.' } };
}

const authorize = async () => ({ executable: 'approved-codex', executableDigest: 'a'.repeat(64), instructionsDigest: null });

test('a signed Codex review keeps one exact dispatch and survives reopening', async (t) => {
  const { root, op, request } = fixture(t);
  let turns = 0;
  const run = Promise.withResolvers();
  const ready = Promise.withResolvers();
  const options = { authorize, execute: async ({ prompt, cwd }) => {
    turns += 1;
    assert.ok(prompt.endsWith(request.brief));
    assert.deepEqual(fs.readdirSync(cwd), []);
    ready.resolve();
    return run.promise;
  } };
  const pending = runCodexReview(root, request, options);
  await Promise.race([ready.promise, pending]);
  assert.equal((await codexReviewStatus(root, request.id)).payload.phase, 'running');
  await assert.rejects(runCodexReview(root, request, options), { code: 'BUSY' });
  const result = { output: 'Review complete.', inputTokens: 27, cacheReadInputTokens: 0, outputTokens: 3 };
  run.resolve(result);
  const completed = await pending;
  assert.ok(op.identity.verifies(completed));
  assert.equal(completed.payload.phase, 'completed');
  assert.deepEqual(completed.payload.result, result);
  assert.equal(JSON.stringify(completed).includes(request.brief), false);
  assert.deepEqual(await codexReviewStatus(root, request.id), completed);
  assert.deepEqual(await runCodexReview(root, request, options), completed);
  await assert.rejects(runCodexReview(root, { ...request, brief: 'Different instructions.' }, options), { code: 'CODEX_REVIEW' });
  assert.equal(turns, 1);
});

test('an incomplete Codex call is preserved without submitting it again', async (t) => {
  const { root, op, request } = fixture(t);
  let turns = 0;
  const options = { authorize, execute: async () => { turns += 1; throw new Error('uncertain provider result'); } };
  const interrupted = await runCodexReview(root, request, options);
  assert.ok(op.identity.verifies(interrupted));
  assert.equal(interrupted.payload.phase, 'interrupted');
  assert.equal(interrupted.payload.code, 'CODEX_UNCERTAIN');
  assert.deepEqual(await runCodexReview(root, request, options), interrupted);
  assert.equal(turns, 1);
});

test('an unverified Codex profile stops before provider dispatch', async (t) => {
  const { root, request } = fixture(t);
  await assert.rejects(runCodexReview(root, request), { code: 'CODEX_CONNECTION' });
  await assert.rejects(codexReviewStatus(root, request.id), { code: 'CODEX_REVIEW' });
});
