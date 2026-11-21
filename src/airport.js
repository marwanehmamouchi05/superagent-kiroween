import { jobPolicy } from './job-policy.js';
import { controllerBytesDigest, StationError } from './station.js';

export const MAX_CONTROLLER_BYTES = 64 * 1024;

export function runtimeShield() {
  return { runtime: 'node-esm', platform: process.platform, architecture: process.arch, minimumNode: 24 };
}

export function checkShield(shield) {
  const expected = runtimeShield();
  if (!shield || Object.keys(expected).some((key) => shield[key] !== expected[key]) ||
      Number(process.versions.node.split('.')[0]) < expected.minimumNode) {
    throw new StationError('VISA', 'the destination runtime does not match the approved Shield');
  }
}

export function requireApprovedRelease(passport) {
  const policy = jobPolicy(passport.job);
  if (!policy || passport.controllerDigest !== policy.digest) {
    throw new StationError('IDENTITY', 'Airport denied a controller outside the approved release');
  }
  return policy;
}

export function screenController(bytes, passport) {
  const policy = requireApprovedRelease(passport);
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > MAX_CONTROLLER_BYTES ||
      bytes.includes(0) || controllerBytesDigest(bytes) !== policy.digest) {
    throw new StationError('IDENTITY', 'Airport denied modified controller bytes');
  }
  return { policy: 'pinned-release-v1', digest: policy.digest };
}
