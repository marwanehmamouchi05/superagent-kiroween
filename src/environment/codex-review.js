import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keysAre } from '../backup-records.js';
import { recordDigest } from '../custody.js';
import { isSlug } from '../platform/contracts.js';
import { openOperator } from '../operator-store.js';
import { StationError, writeAtomic } from '../station.js';
import { withStationLock } from '../station-lock.js';
import { approvedCodexReview } from './codex-connection.js';
import { runCodexExec } from './codex-exec.js';

const REVIEW_TIMEOUT_MS = 120000;
const TYPE = 'codex-text-review';

function reviewFile(op, id) {
  if (!isSlug(id) || id in Object.prototype) throw new StationError('CODEX_REVIEW', 'Choose a stable Codex review ID.');
  return path.join(op.storage, 'codex-reviews', id + '.json');
}

function readReview(op, file, id) {
  if (!fs.existsSync(file)) throw new StationError('CODEX_REVIEW', 'Choose an existing Codex review.');
  const signed = op.identity.readEnvelope(path.relative(op.identity.dir, file), 'CODEX_REVIEW', 'Codex review');
  if (!op.identity.verifies(signed) || signed.payload.type !== TYPE || signed.payload.version !== 1 || signed.payload.id !== id) {
    throw new StationError('CODEX_REVIEW', 'Restore the verified Codex review record.');
  }
  return signed;
}

function saveReview(op, file, review) {
  const signed = op.identity.sign(review);
  writeAtomic(file, JSON.stringify(signed), 0o600);
  return signed;
}

export async function codexReviewStatus(root, id) {
  const op = openOperator(root);
  const file = reviewFile(op, id);
  const signed = readReview(op, file, id);
  if (signed.payload.phase !== 'running') return signed;
  try {
    return await withStationLock(file, () => {
      const current = readReview(op, file, id);
      return current.payload.phase === 'running' ? saveReview(op, file, { ...current.payload,
        phase: 'interrupted', code: 'CODEX_UNCERTAIN', finishedAt: Date.now() }) : current;
    });
  } catch (error) {
    if (error.code === 'BUSY') return signed;
    throw error;
  }
}

export async function runCodexReview(root, data, { authorize = approvedCodexReview, execute = runCodexExec } = {}) {
  if (!keysAre(data, ['id', 'model', 'brief']) || !isSlug(data.model) || typeof data.brief !== 'string' ||
      !data.brief.trim() || Buffer.byteLength(data.brief) > 16 * 1024) {
    throw new StationError('CODEX_REVIEW', 'Choose an approved Codex model and a review brief up to 16 KiB.');
  }
  const op = openOperator(root);
  const file = reviewFile(op, data.id);
  const briefDigest = recordDigest([data.model, data.brief]);
  return withStationLock(file, async () => {
    if (fs.existsSync(file)) {
      const signed = readReview(op, file, data.id);
      if (signed.payload.briefDigest !== briefDigest) {
        throw new StationError('CODEX_REVIEW', 'This ID already names a different approved Codex review.');
      }
      if (signed.payload.phase !== 'running') return signed;
      return saveReview(op, file, { ...signed.payload, phase: 'interrupted', code: 'CODEX_UNCERTAIN', finishedAt: Date.now() });
    }
    return withStationLock(op.identity.file('codex-review-engine'), async () => {
      const cwd = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'superagent-codex-'));
      try {
        const runtime = await authorize(op, data.model, cwd);
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        const state = { type: TYPE, version: 1, id: data.id, model: data.model, briefDigest, account: 'chatgpt',
          executableDigest: runtime.executableDigest, instructionsDigest: runtime.instructionsDigest,
          phase: 'running', startedAt: Date.now() };
        saveReview(op, file, state);
        let result;
        try {
          result = await execute({ executable: runtime.executable, cwd, model: data.model, timeoutMs: REVIEW_TIMEOUT_MS,
            prompt: 'Review the approved text below. Return a concise answer with no tools or file access.\n\n' + data.brief });
        } catch (error) {
          const confirmed = error instanceof StationError && ['CODEX_REVIEW', 'CODEX_UNCERTAIN'].includes(error.code);
          return saveReview(op, file, { ...state, phase: 'interrupted', code: confirmed ? error.code : 'CODEX_UNCERTAIN',
            message: confirmed ? error.message : 'Reopen this review to check its saved state.', finishedAt: Date.now() });
        }
        return saveReview(op, file, { ...state, phase: 'completed', result, finishedAt: Date.now() });
      } finally {
        try { fs.rmdirSync(cwd); } catch { /* Preserve any unexpected output for the operator. */ }
      }
    });
  });
}
