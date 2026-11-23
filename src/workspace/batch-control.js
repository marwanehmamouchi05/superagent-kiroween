import fs from 'node:fs';
import path from 'node:path';
import { isId, platformError } from '../platform/contracts.js';
import { writeAtomic } from '../station.js';

function cancellationFile(op, id) {
  if (!isId(id)) throw platformError('BATCH', 'Use a valid batch ID.');
  return path.join(op.storage, 'batches', 'cancellations', id + '.json');
}

export function readBatchCancellation(op, id) {
  const file = cancellationFile(op, id);
  if (!fs.existsSync(file)) return null;
  let signed;
  try {
    if (fs.statSync(file).size > 4096) throw new Error('Cancellation record too large.');
    signed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { throw platformError('BATCH_RECORD', 'The batch cancellation record could not be read.'); }
  const body = signed?.payload;
  if (!op.identity.verifies(signed) || body?.type !== 'workspace-batch-cancellation' ||
      body.version !== 1 || body.id !== id || body.owner !== op.pin || !Number.isFinite(Date.parse(body.cancelledAt))) {
    throw platformError('BATCH_RECORD', 'The batch cancellation record did not verify.');
  }
  return body;
}

export function requestBatchCancellation(op, id) {
  const file = cancellationFile(op, id);
  const body = { type: 'workspace-batch-cancellation', version: 1, owner: op.pin, id, cancelledAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeAtomic(file, JSON.stringify(op.identity.sign(body)), 0o600, { exclusive: true });
  return body;
}
