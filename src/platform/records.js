import { requireApprovedRelease } from '../airport.js';
import { keysAre } from '../backup-records.js';
import { keyFingerprint, verifySignedRecord } from '../bridge-crypto.js';
import { verifyCapabilityFinding } from '../capability-records.js';
import { recordDigest, verifyCustody } from '../custody.js';
import { lighthouseRequest } from '../lighthouse-wire.js';
import { verifyRecoveryPlan } from '../recovery-policy.js';
import { pulseRecovery } from '../recovery.js';
import { checkAuthority, checkVisits, stationKey, validTrust } from '../run-record.js';
import { localTravel, requireVisa } from '../travel.js';
import { AGENT_CAPABILITY, boundedJson, isDigest, isId, isSlug, platformError, same } from './contracts.js';
import { verifyJournal } from './execute.js';
import { isPackageRef } from './packages.js';
import { validateValue } from './schemas.js';
import { verifyVisitPause } from './visit-pause.js';

function fail(message) {
  throw platformError('RUN_RECORD', message);
}

export function progressMetrics(progress) {
  const fields = ['cpuMicros', 'wallMicros', 'modelCalls', 'inputTokens', 'outputTokens', 'paidInputTokens', 'paidOutputTokens'];
  const values = Object.fromEntries(fields.map((name) => [name, 0]));
  const cache = { uncachedInputTokens: 0, cacheReadInputTokens: 0, cacheWriteInputTokens: 0, firstTokenMicros: [] };
  for (const { receipt } of progress.journal) {
    const usage = receipt.payload.usage;
    for (const name of fields) values[name] += usage[name];
    if (usage.cache) {
      for (const name of ['uncachedInputTokens', 'cacheReadInputTokens', 'cacheWriteInputTokens']) cache[name] += usage.cache[name];
      if (usage.cache.firstTokenMicros !== null) cache.firstTokenMicros.push(usage.cache.firstTokenMicros);
    } else cache.uncachedInputTokens += usage.inputTokens;
  }
  return { ...values, cache, packageBytes: progress.packageBytes, transferBytes: progress.transferBytes };
}

export function publicProgress(progress) {
  return { turn: progress.turn, startedAt: progress.startedAt, routes: progress.routes,
    current: progress.pending ? { type: progress.pending.action.type, name: progress.pending.action.name ?? null } : null,
    output: progress.result?.output ?? null, metrics: progressMetrics(progress) };
}

export async function sealPlatformRun(station, cp) {
  const { passport, hops } = localTravel(station);
  const { mission, platform, outcome, visas, findings } = cp.capability;
  const { ref, operation, project } = mission.input;
  const run = { missionId: cp.missionId, passport, request: { ref, operation, project, digest: recordDigest(mission.input) },
    outcome, visas, custody: hops, findings, journal: platform.journal, routes: platform.routes,
    result: platform.result, metrics: progressMetrics(platform), sealedAt: new Date().toISOString() };
  let authority = null;
  if (passport.payload.recovery) {
    await pulseRecovery(station);
    authority = await lighthouseRequest(station, passport.payload.recovery, cp.agentId, 'run-attestation', { missionId: cp.missionId, digest: recordDigest(run) });
  }
  return station.sign({ type: 'operator-platform-run', version: 1, run, authority });
}

export function verifyPlatformRun(record, trust) {
  if (!validTrust(trust)) throw platformError('TRUST', 'Supply independently verified Station and Lighthouse fingerprints.');
  const run = record?.payload?.run;
  if (!keysAre(run, ['missionId', 'passport', 'request', 'outcome', 'visas', 'custody', 'findings', 'journal', 'routes', 'result', 'metrics', 'sealedAt']) ||
      !isId(run.missionId) || !['completed', 'cancelled', 'unverified'].includes(run.outcome) ||
      !keysAre(run.request, ['ref', 'operation', 'project', 'digest']) || !isPackageRef(run.request.ref) ||
      !isSlug(run.request.operation) || !isSlug(run.request.project) || !isDigest(run.request.digest) ||
      !Array.isArray(run.journal) || run.journal.length > 24 || !Array.isArray(run.routes) || run.routes.length > 24 ||
      !Array.isArray(run.visas) || run.visas.length > 15 || !Array.isArray(run.findings) || run.findings.length > 15 ||
      !Array.isArray(run.custody) || !Number.isFinite(Date.parse(run.sealedAt))) fail('The platform run record is malformed.');
  const identity = verifyCustody(run.passport, run.custody);
  const { passport, holder } = identity;
  stationKey(passport.issuerPublicKey, trust.stations);
  requireApprovedRelease(passport);
  verifyRecoveryPlan(passport);
  if (passport.job !== 'capability-mission' || !same(passport.agentPackage, run.request.ref)) fail('The record uses another Passport package.');
  const envelope = verifySignedRecord(record, stationKey(holder, trust.stations));
  if (!keysAre(envelope, ['type', 'version', 'run', 'authority']) || envelope.version !== 1 || envelope.type !== 'operator-platform-run') {
    fail('Use a signed platform run record.');
  }
  checkAuthority(envelope.authority, run, identity, trust);
  const digest = recordDigest(run.passport);
  const visas = new Map();
  for (const signed of run.visas) {
    const visa = requireVisa(signed, stationKey(signed.payload.receiverPublicKey, trust.stations), { allowExpired: true });
    stationKey(visa.senderPublicKey, trust.stations);
    const terms = visa.capability;
    if (visa.agentId !== passport.agentId || visa.homePublicKey !== passport.issuerPublicKey || visa.controllerDigest !== passport.controllerDigest ||
        terms?.id !== AGENT_CAPABILITY || terms.missionId !== run.missionId || terms.passport !== digest ||
        !same(terms.input.ref, run.request.ref) || terms.input.operation !== run.request.operation || terms.input.project !== run.request.project ||
        terms.input.request !== run.request.digest) fail('A Visa names a different agent or package operation.');
    const permit = recordDigest(signed);
    if (visas.has(permit)) fail('A Visa is listed twice.');
    visas.set(permit, signed);
  }
  const visits = checkVisits(run, visas, trust, identity);
  const allowedHops = new Set([...visits].filter(([, state]) => ['returned', 'recovered'].includes(state)).map(([permit]) => permit));
  const localHolders = new Set([passport.issuerPublicKey, ...run.custody.filter(({ payload }) => payload.type === 'custody-recovery').map(({ payload }) => payload.to)]);
  const verified = verifyJournal(run.journal, run.request, run.passport, run.missionId, run.visas, { allowedHops, localHolders,
    requestDigest: run.request.digest, trust: (key) => {
      if (!trust.stations.includes(keyFingerprint(key))) throw platformError('TRUST', 'A turn references an untrusted Station.');
    } });
  const launchHolders = new Set([passport.issuerPublicKey, ...run.custody.map(({ payload }) => payload.to)]);
  for (const signed of run.routes) {
    const route = verifySignedRecord(signed, stationKey(signed?.payload?.station, trust.stations));
    if (route.type !== 'platform-route' || route.version !== 1 || route.passport !== digest || route.missionId !== run.missionId ||
        route.agentId !== passport.agentId || !['move', 'stay', 'declined', 'delegate', 'delegate-unavailable', 'planner-paused'].includes(route.event) || !launchHolders.has(route.station) ||
        !boundedJson(route.detail, 8192)) fail('A route decision belongs to another mission.');
    if (route.event === 'delegate-unavailable' && (!keysAre(route.detail, ['alias', 'observationScope', 'reason']) ||
        !isSlug(route.detail.alias) || !isDigest(route.detail.observationScope) || typeof route.detail.reason !== 'string')) {
      fail('The unavailable delegation is missing its scoped decision.');
    }
    if (route.event === 'planner-paused') {
      const permit = route.detail?.permit;
      if (!allowedHops.has(permit)) fail('The planner pause has no authorized visit.');
      verifyVisitPause(route, visas.get(permit), run.journal.length);
    }
  }
  const finish = verified.at(-1);
  if (run.outcome === 'completed' || run.result !== null) {
    if (finish?.body.kind !== 'finish' || !keysAre(run.result, ['output', 'schema']) || !boundedJson(run.result.output) ||
        recordDigest(run.result.output) !== finish.body.outputDigest || (finish.scope.returns !== null &&
          Object.keys(run.result.output).some((field) => !finish.scope.returns.includes(field)))) fail('The final output exceeds its approved scope or differs from its signed result.');
    validateValue(run.result.schema, run.result.output, 'signed final output');
  }
  for (const finding of run.findings) {
    const permit = finding?.payload?.permit;
    if (!allowedHops.has(permit) || !visas.has(permit)) fail('A signed finding does not have an authorized visit.');
    const result = verifyCapabilityFinding(finding, visas.get(permit));
    if (!same(result.result.output, run.result?.output) || result.result.journal !== recordDigest(run.journal)) fail('The visitor returned a different result.');
  }
  const measured = progressMetrics({ journal: run.journal, packageBytes: run.metrics?.packageBytes, transferBytes: run.metrics?.transferBytes });
  if (!same(measured, run.metrics) || !Number.isSafeInteger(measured.packageBytes) || measured.packageBytes < 0 ||
      !Number.isSafeInteger(measured.transferBytes) || measured.transferBytes < measured.packageBytes) fail('The reported usage differs from the signed work receipts.');
  return { verified: true, missionId: run.missionId, agentId: passport.agentId, package: run.request.ref, outcome: run.outcome,
    turns: run.journal.length, delegations: run.journal.filter(({ work }) => work).length,
    recoveryHops: run.custody.filter(({ payload }) => payload.type === 'custody-recovery').length, metrics: measured };
}
