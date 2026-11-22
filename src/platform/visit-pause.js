import { keysAre } from '../backup-records.js';
import { verifySignedRecord } from '../bridge-crypto.js';
import { recordDigest } from '../custody.js';
import { publicKeyFromWire } from '../station.js';
import { plannerPauses } from './actions.js';
import { AGENT_CAPABILITY, platformError } from './contracts.js';

export function verifyVisitPause(body, visa, turns) {
  const terms = visa?.payload;
  const detail = body?.detail;
  if (terms?.capability?.id !== AGENT_CAPABILITY || body?.type !== 'platform-route' || body.version !== 1 ||
      body.event !== 'planner-paused' || body.station !== terms.receiverPublicKey || body.agentId !== terms.agentId ||
      body.passport !== terms.capability.passport || body.missionId !== terms.capability.missionId ||
      !keysAre(detail, ['permit', 'turn', 'reason']) || detail.permit !== recordDigest(visa) ||
      !Number.isInteger(detail.turn) || detail.turn < 0 || detail.turn > turns || !plannerPauses.has(detail.reason) ||
      !Number.isFinite(Date.parse(body.at)) || Date.parse(body.at) >= Date.parse(terms.expiresAt)) {
    throw platformError('CHECKPOINT', 'The planner pause does not match this signed visit and checkpoint.');
  }
  return detail;
}

export function visitPauseFor(state, visa) {
  const progress = state?.platform;
  if (!progress || visa?.payload?.capability?.id !== AGENT_CAPABILITY) return null;
  const id = recordDigest(visa);
  const record = progress.routes.findLast(({ payload }) => payload?.event === 'planner-paused' && payload.detail?.permit === id);
  if (!record) return null;
  const body = verifySignedRecord(record, publicKeyFromWire(visa.payload.receiverPublicKey, 'ed25519'));
  const detail = verifyVisitPause(body, visa, progress.turn);
  if (detail.turn !== progress.turn || progress.pending !== null || progress.result !== null) {
    throw platformError('CHECKPOINT', 'Return from a planner pause requires a settled turn with no pending operation.');
  }
  return detail;
}
