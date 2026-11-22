import { requireApprovedRelease } from './airport.js';
import { keysAre, matches, SHA256 } from './backup-records.js';
import { keyFingerprint, verifySignedRecord } from './bridge-crypto.js';
import { CAPABILITY_JOB, CATALOG, RESTORE, RUN_ID, SEARCH, planVisitLimit, verifyCapabilityFinding } from './capability-records.js';
import { recordDigest, verifyCustody } from './custody.js';
import { lighthouseRequest } from './lighthouse-wire.js';
import { deriveMissionOutputs, resolveMissionStep } from './mission-definition.js';
import { requestedCapability, verifyMissionPlan } from './mission-plans.js';
import { verifyRecoveryPlan } from './recovery-policy.js';
import { pulseRecovery } from './recovery.js';
import { canonical, publicKeyFromWire, StationError } from './station.js';
import { localTravel, requireVisa } from './travel.js';
import { verifyPlatformRun } from './platform/records.js';

const RESULTS = new Set(['completed', 'unverified', 'cancelled']);

function invalid(message) {
  throw new StationError('RUN_RECORD', message);
}

export function stationKey(wire, pins) {
  const key = publicKeyFromWire(wire, 'ed25519');
  if (!pins.includes(keyFingerprint(key))) throw new StationError('TRUST', 'The record references an untrusted signing identity.');
  return key;
}

export function validTrust(trust) {
  return keysAre(trust, ['stations', 'lighthouses']) && Array.isArray(trust.stations) && trust.stations.length > 0 &&
    Array.isArray(trust.lighthouses) && [trust.stations, trust.lighthouses].every((list) =>
      list.length <= 64 && new Set(list).size === list.length && list.every((pin) => matches(SHA256, pin)));
}

export async function sealMissionRecord(station, cp) {
  const { passport, hops } = localTravel(station);
  const { capability } = cp;
  const run = {
    missionId: cp.missionId, passport, plan: capability.plan, outcome: capability.outcome,
    decisions: capability.decisions, visas: capability.visas, findings: capability.findings, custody: hops,
    sealedAt: new Date().toISOString(),
  };
  let authority = null;
  if (passport.payload.recovery) {
    await pulseRecovery(station);
    authority = await lighthouseRequest(station, passport.payload.recovery, cp.agentId, 'run-attestation', {
      missionId: cp.missionId, digest: recordDigest(run),
    });
  }
  return station.sign({ type: 'operator-mission-run', version: 1, run, authority });
}

export function checkAuthority(proof, run, identity, trust) {
  const { passport, holder, head } = identity;
  if (!passport.recovery) {
    if (proof !== null) invalid('This Passport does not authorize a Lighthouse.');
    return;
  }
  const key = stationKey(proof?.payload?.lighthouse, trust.lighthouses);
  const data = verifySignedRecord(proof, key);
  if (keyFingerprint(key) !== passport.recovery.pin || data.type !== 'lighthouse-mission-record' || data.version !== 1 ||
      data.digest !== recordDigest(run) || data.missionId !== run.missionId || data.agentId !== passport.agentId ||
      data.passport !== recordDigest(run.passport) || data.custodyHead !== head || data.holder !== holder ||
      !Number.isSafeInteger(data.epoch) || data.epoch < 1 || !Number.isSafeInteger(data.revision) || data.revision < 0 ||
      !matches(SHA256, data.snapshot) || !(Date.parse(data.issuedAt) < Date.parse(data.leaseUntil))) {
    invalid('The Lighthouse attestation does not cover this run and custody head.');
  }
}

export function checkVisits(run, visas, trust, identity) {
  const visited = new Map();
  let last = identity.passport.issuerPublicKey;
  let active;
  for (const hop of run.custody) {
    const { type, permit, to, prior, lighthouse } = hop.payload;
    stationKey(to, trust.stations);
    if (type === 'custody-recovery') {
      stationKey(lighthouse, trust.lighthouses);
      if (active) visited.set(active, 'recovered');
      active = undefined;
    } else {
      const visa = visas.get(permit)?.payload;
      if (!active && visa?.senderPublicKey === last && visa.receiverPublicKey === to && visa.head === prior && !visited.has(permit)) {
        visited.set(permit, 'admitted');
        active = permit;
      } else if (visa?.receiverPublicKey === last && visa.senderPublicKey === to && active === permit) {
        visited.set(permit, 'returned');
        active = undefined;
      } else invalid('A custody hop does not match its signed Visa.');
    }
    last = to;
  }
  if (active) invalid('The signed run has an open visit.');
  return visited;
}

function checkedFindings(run, visas, visited, identity) {
  const findings = new Map();
  for (const signed of run.findings) {
    const id = signed?.payload?.permit;
    if (!visas.has(id) || findings.has(id) || (visited && !['returned', 'recovered'].includes(visited.get(id)))) {
      invalid('A finding has no completed or recovered visit under its Visa.');
    }
    const value = verifyCapabilityFinding(signed, visas.get(id));
    if (value.agentId !== identity.passport.agentId) invalid('A finding belongs to another Passport.');
    findings.set(id, value);
  }
  return findings;
}

function matchingCatalog(terms, catalog, receiver) {
  const { input } = terms;
  return catalog?.terms.id === CATALOG && catalog.terms.plan?.step === terms.plan.step &&
    catalog.terms.input.project === input.project && catalog.result.backups.some((copy) =>
      copy.backupId === input.backupId && copy.checksum === input.checksum && copy.copies.includes(receiver));
}

function checkDecisions(run, definition, visas, findings) {
  const ready = new Map();
  const prior = [];
  if (run.decisions.length > definition.steps.length ||
      (run.outcome === 'completed' && run.decisions.length !== definition.steps.length)) {
    invalid('The signed decisions do not cover the completed plan.');
  }
  for (const decision of run.decisions) {
    const step = resolveMissionStep(definition, prior.length, prior);
    if (step.id !== decision?.id) invalid('A decision is out of the approved step order.');
    if (step.state === 'skipped') {
      if (!keysAre(decision, ['id', 'state', 'outputs']) || decision.state !== 'skipped' || !keysAre(decision.outputs, [])) {
        invalid('A skipped step does not match its verified condition.');
      }
    } else {
      if (step.state !== 'ready' || decision.state !== 'complete' ||
          !keysAre(decision, ['id', 'state', 'outputs', 'finding', 'catalog'])) invalid('A step completed without approved inputs.');
      ready.set(step.id, step);
      const finding = findings.get(decision.finding);
      const catalog = findings.get(decision.catalog);
      const kind = step.mission.kind;
      const capability = { restore: RESTORE, catalog: CATALOG, search: SEARCH }[kind];
      if (finding?.terms.id !== capability || finding.terms.plan.step !== step.id ||
          (kind === 'restore' ? !matchingCatalog(finding.terms, catalog, keyFingerprint(publicKeyFromWire(finding.station, 'ed25519')))
            : decision.catalog !== null)) invalid('The step result does not match its approved finding or catalog.');
      const outputs = deriveMissionOutputs(kind, { finding, catalog: catalog?.result });
      if (canonical(decision.outputs) !== canonical(outputs)) invalid('A step output differs from its signed finding.');
    }
    prior.push(decision);
  }
  if (prior.length < definition.steps.length) {
    const next = resolveMissionStep(definition, prior.length, prior);
    if (next.state === 'ready') ready.set(next.id, next);
  }
  for (const { payload: visa } of visas.values()) {
    const cap = visa.capability;
    if (!requestedCapability(ready.get(cap.plan.step), cap)) invalid('A Visa requests inputs outside its approved step.');
    if (cap.id === RESTORE) {
      const pin = keyFingerprint(publicKeyFromWire(visa.receiverPublicKey, 'ed25519'));
      if (![...findings.values()].some((listing) => matchingCatalog(cap, listing, pin))) {
        invalid('A restore Visa names a backup outside the signed catalog.');
      }
    }
  }
}

function verifiedVisas(run, passport, planDigest, trust) {
  const passportDigest = recordDigest(run.passport);
  const visas = new Map();
  for (const signed of run.visas) {
    const receiver = signed?.payload?.receiverPublicKey;
    const key = trust ? stationKey(receiver, trust.stations) : publicKeyFromWire(receiver, 'ed25519');
    const visa = requireVisa(signed, key, { allowExpired: true });
    if (trust) stationKey(visa.senderPublicKey, trust.stations);
    const permit = recordDigest(signed);
    if (visas.has(permit) || visa.agentId !== passport.agentId || visa.homePublicKey !== passport.issuerPublicKey ||
        visa.controllerDigest !== passport.controllerDigest || visa.modelProfile !== passport.modelProfile ||
        visa.capability?.plan?.digest !== planDigest || visa.capability?.missionId !== run.missionId ||
        visa.capability.passport !== passportDigest) invalid('A Visa is bound to another plan, Passport, or mission.');
    visas.set(permit, signed);
  }
  return visas;
}

export function verifyCheckpointDecisions(state, signedPassport, missionId) {
  const passport = signedPassport.payload;
  const { definition } = verifyMissionPlan(state.plan, passport.issuerPublicKey);
  const run = { ...state, passport: signedPassport, missionId };
  const visas = verifiedVisas(run, passport, recordDigest(state.plan));
  const findings = checkedFindings(run, visas, undefined, { passport });
  checkDecisions(run, definition, visas, findings);
  return definition;
}

export function verifyMissionRecord(record, trust) {
  if (record?.payload?.type === 'operator-platform-run') return verifyPlatformRun(record, trust);
  if (!validTrust(trust)) throw new StationError('TRUST', 'Supply independently verified Station and Lighthouse fingerprints.');
  const run = record?.payload?.run;
  if (!keysAre(run, ['missionId', 'passport', 'plan', 'outcome', 'decisions', 'visas', 'findings', 'custody', 'sealedAt']) ||
      !matches(RUN_ID, run.missionId) || !RESULTS.has(run.outcome) || !Number.isFinite(Date.parse(run.sealedAt)) ||
      !Array.isArray(run.decisions) || run.decisions.length > 8 ||
      ![run.visas, run.findings].every((list) => Array.isArray(list) && list.length <= planVisitLimit()) || !Array.isArray(run.custody)) {
    invalid('The signed mission record format is invalid.');
  }
  const identity = verifyCustody(run.passport, run.custody);
  const { passport, holder } = identity;
  stationKey(passport.issuerPublicKey, trust.stations);
  requireApprovedRelease(passport);
  if (passport.job !== CAPABILITY_JOB) invalid('The Passport does not authorize capability missions.');
  verifyRecoveryPlan(passport);
  const envelope = verifySignedRecord(record, stationKey(holder, trust.stations));
  if (!keysAre(envelope, ['type', 'version', 'run', 'authority']) ||
      envelope.type !== 'operator-mission-run' || envelope.version !== 1) invalid('Use a signed mission run record.');
  checkAuthority(envelope.authority, run, identity, trust);
  const plan = verifyMissionPlan(run.plan, passport.issuerPublicKey);
  const planDigest = recordDigest(run.plan);
  const visas = verifiedVisas(run, passport, planDigest, trust);
  const visited = checkVisits(run, visas, trust, identity);
  const findings = checkedFindings(run, visas, visited, identity);
  checkDecisions(run, plan.definition, visas, findings);
  return {
    verified: true, missionId: run.missionId, agentId: passport.agentId, planId: plan.id, revision: plan.revision,
    planDigest, outcome: run.outcome, findings: findings.size,
    recoveryHops: run.custody.filter(({ payload }) => payload.type === 'custody-recovery').length,
  };
}
