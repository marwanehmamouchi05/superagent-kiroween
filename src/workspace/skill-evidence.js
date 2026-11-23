import { recordDigest } from '../custody.js';
import { isDigest, platformError, same, validateAgentRequest } from '../platform/contracts.js';
import { verifyPlatformRun } from '../platform/records.js';
import { ownerPin as passportOwner } from '../platform/store.js';

const fail = (message) => { throw platformError('SKILL_EVIDENCE', message); };

// Evidence that a learned procedure already completed once under the existing approved package.
// It grants no authority: a procedure built from it still needs its ordinary package approval, Visas and execution checks.
export function verifySkillEvidence({ record, trust, request, ownerPin } = {}) {
  if (!isDigest(ownerPin)) fail('Supply the independently verified owner Station fingerprint.');
  validateAgentRequest(request);
  const verified = verifyPlatformRun(record, trust);
  const run = record.payload.run;
  if (verified.outcome !== 'completed') fail('Use a completed run as skill evidence.');
  if (run.request.digest !== recordDigest(request) || !same(run.request.ref, request.ref) ||
      run.request.operation !== request.operation || run.request.project !== request.project) {
    fail('The run was signed for a different agent request.');
  }
  if (passportOwner(run.passport.payload) !== ownerPin) fail('The run belongs to a different owner Station.');
  const { modelCalls, inputTokens, outputTokens } = verified.metrics;
  if (modelCalls !== 0 || inputTokens !== 0 || outputTokens !== 0) {
    fail('A model-free procedure needs a run with zero model calls. Unpaid inference is still model use.');
  }
  return { missionId: verified.missionId, agentId: verified.agentId, recordDigest: recordDigest(record),
    packageRef: run.request.ref, project: run.request.project, operation: run.request.operation };
}
