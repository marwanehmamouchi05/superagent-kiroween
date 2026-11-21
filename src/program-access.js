import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { jobPolicy } from './job-policy.js';
import { canonical, StationError, writeAtomic } from './station.js';

export const PROGRAM_RECORD = 'program-registration.json';
export const PROGRAM_LIMIT = 32768;
const PROGRAM_GRANT = 'program-grant.json';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SECRET = /^[0-9a-f]{64}$/;
const PROGRAM_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ACTIONS = Object.freeze({
  'interface-designer': 'layout',
  'game-rival': 'rival-move',
  'studio-governor': 'staff-brief',
});

export function permittedProgramAction(role, kind) {
  return Object.hasOwn(ACTIONS, role) && (kind === 'inspect' || ACTIONS[role] === kind);
}

export function validProgramBinding(binding, required) {
  if (!required) return binding === undefined;
  return Boolean(binding && Object.keys(binding).length === 3 &&
    typeof binding.id === 'string' && PROGRAM_NAME.test(binding.id) &&
    typeof binding.instance === 'string' && UUID.test(binding.instance) &&
    Number.isInteger(binding.port) && binding.port >= 1024 && binding.port <= 65535);
}

function readRegistration(folder, expected) {
  const filename = path.join(folder, PROGRAM_RECORD);
  try {
    const original = fs.lstatSync(filename);
    if (!original.isFile() || original.size > 2048 || fs.realpathSync(filename) !== filename) throw new Error('file');
    const { secret, ...binding } = JSON.parse(fs.readFileSync(filename, 'utf8'));
    if (!validProgramBinding(binding, true) || binding.id !== expected ||
        typeof secret !== 'string' || !SECRET.test(secret)) {
      throw new Error('registration');
    }
    return { binding, secret };
  } catch {
    throw new StationError('PROGRAM', 'the approved folder needs a valid local program registration');
  }
}

export function approveProgramBinding(folder, required, supplied) {
  if (!required && supplied === undefined) return;
  if (!required || typeof supplied !== 'string' || !PROGRAM_NAME.test(supplied)) {
    throw new StationError('PROGRAM', 'explicitly approve a registered program for this job');
  }
  return readRegistration(folder, supplied).binding;
}

export function confirmProgramBinding(folder, required, binding) {
  if (!validProgramBinding(binding, required) ||
      (required && canonical(readRegistration(folder, binding.id).binding) !== canonical(binding))) {
    throw new StationError('PROGRAM', 'the approved program instance changed');
  }
}

export function grantResidentProgram(station, { program, approved }) {
  if (!approved) throw new StationError('PROGRAM', 'the owner must approve the resident program grant');
  const passport = station.loadPassport();
  const grant = station.executionGrant(passport);
  if (station.visit() && !station.visit().recovered && !station.settlement()) {
    throw new StationError('PROGRAM', 'a visitor uses the program grant in its Visa');
  }
  const folder = station.folderReal();
  if (grant.folder !== folder || !grant.ops.includes('program')) {
    throw new StationError('PROGRAM', 'the resident does not govern this program folder');
  }
  const binding = approveProgramBinding(folder, jobPolicy(passport.job).program, program);
  if (!binding) throw new StationError('PROGRAM', 'choose a program for the resident');
  if (grant.program) {
    if (canonical(grant.program) !== canonical(binding)) {
      throw new StationError('PROGRAM', 'Citizenship binds the original program instance');
    }
    return { agentId: passport.agentId, program: binding.id, instance: binding.instance };
  }
  const record = station.sign({ type: PROGRAM_GRANT, agentId: passport.agentId, folder, binding });
  writeAtomic(station.file(PROGRAM_GRANT), JSON.stringify(record), 0o600);
  return { agentId: passport.agentId, program: binding.id, instance: binding.instance };
}

function residentBinding(station, passport, folder) {
  if (!station.has(PROGRAM_GRANT)) return;
  const record = station.readEnvelope(PROGRAM_GRANT, 'PROGRAM', 'program grant');
  const grant = record.payload;
  if (!station.verifies(record) || grant.type !== PROGRAM_GRANT ||
      grant.agentId !== passport.agentId || grant.folder !== folder) {
    throw new StationError('PROGRAM', 'the resident program grant is invalid');
  }
  return grant.binding;
}

export function programSignature(secret, payload) {
  return crypto.createHmac('sha256', Buffer.from(secret, 'hex')).update(canonical(payload)).digest('hex');
}

export function verifiesProgramSignature(secret, payload, signature) {
  return typeof signature === 'string' && SECRET.test(signature) &&
    crypto.timingSafeEqual(Buffer.from(programSignature(secret, payload), 'hex'), Buffer.from(signature, 'hex'));
}

async function readResponse(response) {
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > PROGRAM_LIMIT) throw new Error('response size');
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function interactWithProgram(station, passport, kind, value, revision, expectedInstance, expectedName) {
  const grant = station.executionGrant(passport);
  const folder = station.folderReal();
  if (!jobPolicy(passport.job).program || !permittedProgramAction(passport.job, kind) ||
      folder !== grant.folder || !grant.ops.includes('program')) {
    throw new StationError('PROGRAM', 'the destination grant does not allow this program operation');
  }
  if (passport.recovery && !station.recoveryWork) {
    throw new StationError('RECOVERY', 'a program operation needs current Lighthouse authorization');
  }
  const binding = grant.program ?? residentBinding(station, passport, folder);
  if (!validProgramBinding(binding, true)) {
    throw new StationError('PROGRAM', 'the program instance needs explicit approval');
  }
  const registered = readRegistration(folder, binding.id);
  if (canonical(binding) !== canonical(registered.binding)) {
    throw new StationError('PROGRAM', 'the program instance needs explicit approval');
  }
  if ((expectedInstance !== undefined && binding.instance !== expectedInstance) ||
      (expectedName !== undefined && binding.id !== expectedName)) {
    throw new StationError('PROGRAM', 'the saved intent is for a different program instance');
  }
  const request = {
    instance: binding.instance, agentId: passport.agentId, role: passport.job, kind,
    ...(revision === undefined ? {} : { revision }),
    ...(value === undefined ? {} : { value }),
  };
  let result;
  try {
    const response = await fetch('http://127.0.0.1:' + binding.port + '/superagent', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(1500),
      headers: { 'Content-Type': 'application/json', 'X-Program-Signature': programSignature(registered.secret, request) },
      body: JSON.stringify(request),
    });
    if (!response.ok && response.status !== 409) throw new Error('request rejected');
    result = await readResponse(response);
  } catch (error) {
    if (error instanceof StationError) throw error;
    throw new StationError('PROGRAM_OFFLINE', 'the authorized program did not return a valid response');
  }
  if (!result?.payload || result.payload.instance !== binding.instance || result.payload.kind !== kind ||
      !verifiesProgramSignature(registered.secret, { request, response: result.payload }, result.signature)) {
    throw new StationError('PROGRAM', 'the program response does not match the approved instance');
  }
  if (result.payload.conflict) throw new StationError('PROGRAM_CONFLICT', 'the program state changed before applying the plan');
  if (!Number.isSafeInteger(result.payload.revision) || result.payload.revision < 0) {
    throw new StationError('PROGRAM', 'the authorized program returned an invalid revision');
  }
  return { ...result.payload, program: binding.id };
}
