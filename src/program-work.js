import crypto from 'node:crypto';
import { jobPolicy } from './job-policy.js';
import { interactWithProgram } from './program-access.js';
import { summarizeWithRuntime } from './model-runtime.js';
import { connectRecovery } from './recovery.js';
import { loadProgramPlanner } from './suitcase.js';
import { StationError, writeAtomic } from './station.js';

const INTENT = 'program-intent.json';

function readIntent(station, checkpoint) {
  if (!station.has(INTENT)) return;
  const record = station.readEnvelope(INTENT, 'PROGRAM', 'program intent');
  if (!station.verifies(record) || record.payload.type !== INTENT ||
      record.payload.agentId !== checkpoint.agentId) {
    throw new StationError('PROGRAM', 'the saved program intent is invalid');
  }
  if (record.payload.checkpoint === checkpoint.integrity) return record.payload;
}

export async function runProgram(station) {
  const passport = station.loadPassport();
  station.executionGrant(passport);
  if (!jobPolicy(passport.job).program) throw new StationError('PROGRAM', 'the Passport does not name a program job');
  const initial = station.requireCheckpoint(passport);
  const managed = passport.recovery ? await connectRecovery(station, passport, initial) : undefined;
  const cp = managed?.checkpoint ?? initial;
  const controller = await station.loadController(passport);
  let intent = readIntent(station, cp);

  if (!intent) {
    const inspect = () => interactWithProgram(station, passport, 'inspect');
    const observed = managed
      ? await managed.work(cp, 'inspect-program', 'compute', inspect, { checkpoint: false })
      : await inspect();
    if (!Number.isSafeInteger(observed.revision) || observed.revision < 0) {
      throw new StationError('PROGRAM', 'the program returned an invalid revision');
    }
    const plan = await loadProgramPlanner(passport.suitcase, passport.job, station.readSuitcase(passport));
    const action = controller.nextAction(passport.job, observed.snapshot, plan);
    if (!action) return { ...station.summary(cp, 'waiting-for-program'), program: observed.program, applied: false };
    const useLocalModel = action.kind === 'staff-brief' && Boolean(station.model.weights);
    if (useLocalModel) {
      const summary = await summarizeWithRuntime(station, passport, JSON.stringify(action.value));
      action.value.note = summary.trim().slice(0, 500);
    }
    intent = {
      type: INTENT, agentId: passport.agentId, checkpoint: cp.integrity,
      kind: action.kind, value: action.value, revision: observed.revision, modelCalls: Number(useLocalModel),
      instance: observed.instance, program: observed.program,
    };
    writeAtomic(station.file(INTENT), JSON.stringify(station.sign(intent)), 0o600);
  }

  let response;
  const apply = async () => {
    try {
      response = await interactWithProgram(
        station, passport, intent.kind, intent.value, intent.revision, intent.instance, intent.program,
      );
    } catch (error) {
      if (error.code !== 'PROGRAM_CONFLICT') throw error;
      // The signed adapter rejected the old revision before any mutation.
      return cp;
    }
    return {
      ...cp,
      ...(cp.complete ? {
        missionId: crypto.randomUUID(),
        history: [...(cp.history ?? []), { missionId: cp.missionId, notes: cp.notes, steps: cp.steps }],
      } : {}),
      nextStep: 1,
      complete: true,
      steps: [{ index: 0, note: cp.notes[0], section: controller.receipt(response.program, intent.kind, response.revision) }],
    };
  };
  const saved = managed
    ? await managed.work(cp, 'apply-program-' + intent.revision, 'effect', apply)
    : station.writeCheckpoint(await apply());
  if (!response) {
    // A new snapshot may plan a different action even though the checkpoint is unchanged.
    writeAtomic(station.file(INTENT), JSON.stringify(station.sign({ ...intent, checkpoint: null })), 0o600);
    return { ...station.summary(saved, 'program-state-changed'), ...(intent.program ? { program: intent.program } : {}), applied: false };
  }
  return {
    ...station.summary(saved, 'complete'), program: response.program, applied: true,
    programRevision: response.revision, modelCalls: intent.modelCalls,
  };
}
