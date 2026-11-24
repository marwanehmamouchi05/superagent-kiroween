import { openOperator } from '../operator-store.js';
import { StationError } from '../station.js';
import { approvedGuidance } from './guidance.js';
import { makeKiroReviewApproval, resolveKiroReviewApproval } from './kiro-approval.js';
import { stationKiroBudget } from './kiro-budget.js';
import { kiroExecutableDigest, kiroReviewStatus, requestKiroReviewCancellation, runKiroReview,
  savedKiroConnection } from './kiro-work.js';

export async function kiroWorkbenchAction(root, action, data) {
  if (action === 'kiro-review-status') return kiroReviewStatus(root, data.id);
  if (action === 'kiro-review-cancel') return requestKiroReviewCancellation(root, data.id);
  const op = openOperator(root);
  const connection = savedKiroConnection(op);
  const budget = await stationKiroBudget(root);
  if (action === 'kiro-review-preview') {
    const preview = makeKiroReviewApproval(op.identity, data, { connection, budget });
    if (data.guidance) approvedGuidance(op, data.guidance);
    return preview;
  }
  const request = resolveKiroReviewApproval(op.identity, data.approval, { connection, budget });
  if (await kiroExecutableDigest(request.executable) !== connection.executableDigest) {
    throw new StationError('KIRO_ACCOUNT', 'The Kiro executable changed. Verify it again with kiro-probe.');
  }
  return runKiroReview(root, request);
}
