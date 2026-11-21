import crypto from 'node:crypto';
import path from 'node:path';
import { openCapsule, sealCapsule } from './bridge-crypto.js';
import { connectBridge } from './bridge-inbox-wire.js';
import { recordDigest } from './custody.js';
import { publicKeyFromWire, StationError } from './station.js';
import { exportRecord, readRecord, requireOutput, requirePin } from './travel.js';
import { validateWorkInput, verifyWorkFinding, verifyWorkInvitation } from './work-order-records.js';
import { openWork } from './work-orders.js';

const MAX_ORDERS = 8;
const TEMPORARY = new Set(['BRIDGE_OFFLINE', 'BUSY', 'LIGHTHOUSE_OFFLINE', 'STALE']);

function readPlan(filename) {
  const plan = readRecord(filename);
  if (!Array.isArray(plan?.orders) || Object.keys(plan).length !== 1 ||
      plan.orders.length < 1 || plan.orders.length > MAX_ORDERS) {
    throw new StationError('WORK_ORDER', 'provide a plan with one to eight approved orders');
  }
  const ids = new Set();
  const orders = plan.orders.map((entry) => {
    if (!entry || Object.keys(entry).length !== 3 || typeof entry.invitation !== 'string' || !entry.invitation ||
        typeof entry.pin !== 'string' || !entry.input) throw new StationError('WORK_ORDER', 'each order needs an invitation, a pin, and an input');
    const record = readRecord(path.resolve(path.dirname(path.resolve(filename)), entry.invitation));
    const terms = verifyWorkInvitation(record, { allowExpired: true });
    const workerKey = publicKeyFromWire(terms.receiver, 'ed25519');
    requirePin(workerKey, entry.pin);
    validateWorkInput(terms.job, entry.input);
    if (ids.has(terms.id)) throw new StationError('WORK_ORDER', 'each invitation can be used for only one order');
    ids.add(terms.id);
    return { terms, invitation: recordDigest(record), input: entry.input };
  });
  return { orders, digest: recordDigest(orders.map(({ invitation, input }) => [invitation, input])) };
}

function preparePlan(station, context, { orders, digest }) {
  const id = crypto.randomUUID();
  const missionId = context.checkpoint.missionId;
  const tasks = orders.map(({ terms, invitation, input }) => {
    if (terms.requesterPassport !== context.passportDigest || terms.requester !== context.passport.agentId ||
        terms.requesterStation !== station.publicKeyB64 || Date.parse(terms.expiresAt) <= Date.now()) {
      throw new StationError('WORK_ORDER', 'each current invitation must approve this coordinator Passport and Station');
    }
    const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
    const sealed = sealCapsule({
      type: 'work-order', version: 1, id: terms.id, invitation,
      requester: terms.requester, worker: terms.worker, job: terms.job, input,
      replyBox: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), planId: id, missionId,
    }, publicKeyFromWire(terms.receiverBox, 'x25519'), station.privateKey);
    return {
      id: terms.id, worker: terms.worker, job: terms.job, endpoint: terms.endpoint, receiver: terms.receiver,
      replyKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'), sealed,
    };
  });
  return { id, missionId, requester: context.passport.agentId, digest, tasks };
}

function readFinding(plan, task, finding) {
  const key = publicKeyFromWire(task.receiver, 'ed25519');
  const reply = crypto.createPrivateKey({ key: Buffer.from(task.replyKey, 'base64'), format: 'der', type: 'pkcs8' });
  const signed = openCapsule(finding, reply, key);
  verifyWorkFinding(signed, key, {
    id: task.id, request: recordDigest(task.sealed), worker: task.worker, requester: plan.requester, job: task.job, planId: plan.id,
  });
  return signed;
}

function resultFor(plan) {
  const orders = plan.tasks.map((task) => {
    const { id, job, worker, terminal, finding } = task;
    return {
      id, job, worker, status: terminal ?? 'pending',
      ...(finding ? { finding: readFinding(plan, task, finding) } : {}),
    };
  });
  const outstanding = orders.some(({ status }) => status === 'pending');
  const complete = orders.every(({ status }) => status === 'complete');
  return {
    type: 'work-plan-report', planId: plan.id, agentId: plan.requester, missionId: plan.missionId,
    status: outstanding ? 'pending' : complete ? 'complete' : 'finished-with-closures', orders,
  };
}

async function pollTask(plan, task) {
  const receiver = publicKeyFromWire(task.receiver, 'ed25519');
  const send = await connectBridge(task.endpoint, receiver);
  const result = await send({ direction: 'work', capsule: task.sealed, workId: task.id });
  if (result.agentId !== task.worker) throw new StationError('TRUST', 'the work receipt identifies a different worker');
  if (result.arrivalStatus === 'queued') return task;
  const terminal = result.arrivalStatus;
  if (terminal === 'complete') readFinding(plan, task, result.finding);
  return { ...task, terminal, ...(result.finding ? { finding: result.finding } : {}) };
}

async function collect(station, context, { out } = {}) {
  let cp = context.checkpoint;
  const plan = cp.workPlan;
  if (!plan || plan.requester !== context.passport.agentId) throw new StationError('WORK_ORDER', 'this agent has no saved work plan');
  const file = out === undefined ? undefined : requireOutput(station, out);
  const outcomes = await Promise.allSettled(plan.tasks.map((task) => task.terminal ? task : pollTask(plan, task)));
  const tasks = outcomes.map((result, i) => result.status === 'fulfilled' ? result.value : plan.tasks[i]);
  if (tasks.some((task, i) => task !== plan.tasks[i])) {
    cp = await context.commit(cp, `work-receipts-${plan.id}-${recordDigest(tasks)}`, () => ({ ...cp, workPlan: { ...plan, tasks } }));
  }
  const failure = outcomes.find((result) => result.status === 'rejected' && !TEMPORARY.has(result.reason.code));
  const report = resultFor(cp.workPlan);
  if (failure) throw failure.reason;
  if (file && report.status !== 'pending') {
    exportRecord(file, station.sign(report));
    return { ...report, reportFile: file };
  }
  return report;
}

export async function startWorkPlan(station, filename, options) {
  const specification = readPlan(filename);
  const context = await openWork(station);
  const cp = context.checkpoint;
  if (cp.workPlan?.digest === specification.digest) return collect(station, context, options);
  if (cp.workPlan) {
    const report = resultFor(cp.workPlan);
    if (report.status === 'pending') throw new StationError('WORK_ORDER', 'collect this agent’s outstanding plan before starting another');
    if (specification.orders.some(({ terms }) => cp.workPlan.tasks.some(({ id }) => terms.id === id))) {
      throw new StationError('WORK_ORDER', 'a new plan requires fresh work invitations');
    }
    exportRecord(station.file(`work-report-${report.planId}.json`), station.sign(report));
  }
  const plan = preparePlan(station, context, specification);
  const saved = await context.commit(cp, `work-plan-${plan.id}`, () => ({ ...cp, workPlan: plan }));
  return collect(station, { ...context, checkpoint: saved }, options);
}

export async function collectWorkPlan(station, options) {
  return collect(station, await openWork(station), options);
}
