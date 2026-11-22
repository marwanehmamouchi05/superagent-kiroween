import { plannerContext, validateAction } from './actions.js';
import { recordDigest } from '../custody.js';
import { grantScope, platformError } from './contracts.js';
import { verifyAgentPackage } from './packages.js';
import { evaluateController } from './sandbox.js';
import { validateValue } from './schemas.js';

export async function testAgentPackage(record, example, publisherPin) {
  const { ref, manifest, source } = verifyAgentPackage(record, publisherPin);
  const { operation, project, input, state, last = null, turn = 0 } = example;
  const contract = Object.hasOwn(manifest.operations, operation) && manifest.operations[operation];
  if (!contract || typeof project !== 'string' || !Number.isSafeInteger(turn) || turn < 0 || turn >= manifest.limits.turns) {
    throw platformError('AGENT_TEST', 'provide a project, declared operation and valid example turn');
  }
  validateValue(contract.input, input, 'operation input');
  validateValue(manifest.state, state, 'checkpoint state');
  const scope = grantScope({ ref, operation, project, input }, {
    commands: Object.keys(manifest.commands), delegates: Object.keys(manifest.delegates),
    model: manifest.hosts.model, returns: null, snapshots: false,
  });
  const measurement = await evaluateController(source, {
    operation, input, state, last, turn, host: { app: manifest.hosts.app, project },
    ...plannerContext(manifest, scope, recordDigest(['package-test', scope]), manifest.limits.turns - turn),
  }, manifest.limits.scriptMs);
  return { ref, ...measurement, action: validateAction(measurement.action, manifest, operation, scope) };
}

export async function migrateAgentState(previous, next, state, source) {
  const before = verifyAgentPackage(previous);
  const after = verifyAgentPackage(next, before.publisherPin);
  if (before.ref.id !== after.ref.id || before.ref.digest === after.ref.digest ||
      typeof source !== 'string' || Buffer.byteLength(source) > 16 * 1024) {
    throw platformError('AGENT_MIGRATION', 'choose two distinct versions from the same publisher and a bounded migration script');
  }
  validateValue(before.manifest.state, state, 'previous checkpoint');
  const { action } = await evaluateController(source, { state, from: before.ref, to: after.ref }, 150);
  validateValue(after.manifest.state, action, 'migrated checkpoint');
  return { from: before.ref, to: after.ref, state: action };
}
