import { createHash } from 'node:crypto';
import { openCapsule, sealCapsule } from '../bridge-crypto.js';
import { recordDigest } from '../custody.js';
import { lighthouseRequest } from '../lighthouse-wire.js';
import { readSlot, saveSlot } from '../operator-store.js';
import { readRecoveryKey, verifyRecoveryPlan } from '../recovery-policy.js';
import { pulseRecovery } from '../recovery.js';
import { publicKeyFromWire } from '../station.js';
import { isDigest, platformError } from './contracts.js';

const digestOf = (bytes) => createHash('sha256').update(bytes).digest('hex');
const compact = (snapshot) => snapshot?.version === 2 && isDigest(snapshot.head);
const IMPORT = 'native-project-import';

export function projectMatches(host, station, project, snapshot) {
  if (!host.checkpoint) return recordDigest(host.snapshot(project)) === recordDigest(snapshot);
  const local = host.checkpoint(project);
  if (compact(snapshot)) return recordDigest(local) === recordDigest(snapshot);
  const imported = station.has(IMPORT + '.json') && readSlot(station, IMPORT);
  return imported?.prior === recordDigest(snapshot) && imported?.current === recordDigest(local);
}

function objectAccess(station, context, op, data) {
  return lighthouseRequest(station, context.passport.recovery, context.checkpoint.agentId, op, data);
}

function keepLease(station, recovery) {
  let next = Date.now() + recovery.leaseMs / 3;
  return async () => {
    if (Date.now() < next) return;
    await pulseRecovery(station);
    next = Date.now() + recovery.leaseMs / 3;
  };
}

export async function backupProject(host, station, context, project, target, prior, checkBudget, { recoveryOperation } = {}) {
  if (!compact(target) || !context.passport.recovery || recordDigest(target) === recordDigest(prior)) return 0;
  const standby = verifyRecoveryPlan(context.passport);
  const recipient = publicKeyFromWire(standby.box, 'x25519');
  const digests = host.objectsSince(project, target, compact(prior) ? prior : null);
  const renew = keepLease(station, context.passport.recovery);
  const proof = recoveryOperation ? { recoveryOperation } : {};
  let transferred = 0;
  for (let offset = 0; offset < digests.length; offset += 8) {
    if (!recoveryOperation) await renew();
    const group = digests.slice(offset, offset + 8);
    const { missing } = await objectAccess(station, context, 'project-need', { digests: group, ...proof });
    if (!Array.isArray(missing) || missing.some((digest) => !group.includes(digest))) {
      throw platformError('APP_SNAPSHOT', 'Lighthouse requested objects outside the approved project checkpoint');
    }
    if (!missing.length) continue;
    const objects = missing.map((digest) => {
      const bytes = host.readObject(project, digest);
      if (!Buffer.isBuffer(bytes) || bytes.length > 48 * 1024 || digestOf(bytes) !== digest) {
        throw platformError('APP_SNAPSHOT', 'the approved local project object changed');
      }
      transferred += bytes.length;
      const capsule = sealCapsule({ passport: context.passportDigest, digest, bytes: bytes.toString('base64') },
        recipient, station.privateKey);
      return { digest, capsule };
    });
    checkBudget(transferred);
    await objectAccess(station, context, 'project-put', { objects, ...proof });
  }
  return transferred;
}

export async function restoreProject(host, station, context, project, target, checkBudget) {
  let transferred = 0;
  const recovery = context.passport.recovery;
  const renew = recovery && keepLease(station, recovery);
  const fetchObject = async (digest) => {
    if (!recovery) throw platformError('APP_SNAPSHOT', 'the compatible application does not have the project data locally');
    await renew();
    const saved = await objectAccess(station, context, 'project-get', { digest });
    if (saved.passport !== context.passportDigest || saved.digest !== digest) {
      throw platformError('APP_SNAPSHOT', 'the recovery object belongs to another checkpoint');
    }
    const body = openCapsule(saved.capsule, readRecoveryKey(station), publicKeyFromWire(saved.writer, 'ed25519'));
    const bytes = Buffer.from(body.bytes, 'base64');
    if (body.passport !== context.passportDigest || body.digest !== digest || bytes.length > 48 * 1024 || digestOf(bytes) !== digest) {
      throw platformError('APP_SNAPSHOT', 'the restored project object failed integrity verification');
    }
    transferred += bytes.length;
    checkBudget(transferred);
    return bytes;
  };
  const checkpoint = compact(target) ? await host.restore(project, target, fetchObject) : await host.restore(project, target);
  if (compact(checkpoint) && !compact(target)) saveSlot(station, IMPORT, {
    prior: recordDigest(target), current: recordDigest(checkpoint),
  });
  return transferred;
}
