import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { recordDigest } from '../custody.js';
import { editOperator, openOperator, openSlot, queueRun, readSlot } from '../operator-store.js';
import { operatorHistory, readOperatorRunRecord } from '../operator-run.js';
import { verifyMissionRecord } from '../run-record.js';
import { isDigest, isId, isSlug, same } from '../platform/contracts.js';
import { writeAtomic } from '../station.js';
import { signAgentPackage, verifyAgentPackage } from '../platform/packages.js';
import { configurePlatform, installedPackage, resourceMatch } from '../platform/store.js';
import { collectPlatformOffers } from '../platform/peers.js';
import { testAgentPackage } from '../platform/package-tools.js';
import { validateCreatorRecipe } from './recipes.js';
import { creatorError, creatorProfiles, creatorSpec, creatorTask, draftCreatorRecipe } from './profiles.js';
import { candidateFor, createCreatorPackage, CREATOR_PROJECT } from './workbench.js';
import { createCreatorRepairPackage } from './repair.js';
import { workspaceAction } from '../workspace/operator.js';
import { adviseAgentBuild } from './advice.js';

const creatorPackage = (op, model) => createCreatorPackage({ privateKey: op.identity.privateKey, model });
const own = (value, key) => Object.hasOwn(value ?? {}, key);
const profileKey = ({ id, version }) => ({ id, version });
const creatorId = (value) => isSlug(value) && !Object.hasOwn(Object.prototype, value);
const previewLifetime = 10 * 60_000;

function scope(ref, op, model, operation, commands, snapshots) {
  return { ref, publisherPin: op.pin, project: CREATOR_PROJECT, owners: [op.pin], operations: [operation],
    commands, delegates: [], model, returns: null, snapshots, holdAfter: 0 };
}

function readLocalRun(op, id) {
  if (!isId(id)) throw creatorError('Choose a Creator mission ID.');
  const run = readSlot(openSlot(op, 'runs', id, op.config().folder), 'run');
  if (!run.workspace?.creator || run.input?.operation !== 'build' || run.input.project !== CREATOR_PROJECT ||
      typeof run.input.input?.spec !== 'string' || !['creator', 'creator-model'].includes(run.input.ref?.id)) {
    throw creatorError('Choose a mission launched by the SuperAgent Creator.');
  }
  const { publisherPin } = installedPackage(op, run.input.ref);
  if (publisherPin !== op.pin) throw creatorError('The mission uses a different Creator publisher.');
  return run;
}

function triedSpecs(op, id) {
  const run = readLocalRun(op, id);
  const record = readOperatorRunRecord(op, id);
  const trust = {
    stations: [...new Set([op.pin, ...run.peers.map(({ pin }) => pin)])],
    lighthouses: run.recovery ? [run.recovery.lighthouse] : [],
  };
  const verification = verifyMissionRecord(record, trust);
  const body = record.payload.run;
  if (verification.outcome !== 'completed' || verification.missionId !== id || body.request.digest !== recordDigest(run.input)) {
    throw creatorError('The signed Creator result does not match the approved mission.');
  }
  return { spec: JSON.parse(run.input.input.spec), output: body.result.output, verification, record, trust };
}

function reviewCandidate(op, id) {
  const evidence = triedSpecs(op, id);
  const { output, spec } = evidence;
  if (!output.artifact || output.issue || output.cases < 2 || output.passed !== output.cases ||
      output.cases !== spec.cases.length) {
    throw creatorError(output.issue || 'The Creator did not verify all of the approved examples.', 'CREATOR_REVIEW');
  }
  const recipe = validateCreatorRecipe(JSON.parse(output.recipe));
  const { compiled, artifact } = candidateFor(spec, recipe);
  if (artifact !== output.artifact) throw creatorError('The built package differs from the signed result.', 'CREATOR_REVIEW');
  const signed = signAgentPackage({ ...compiled, privateKey: op.identity.privateKey });
  const { ref } = verifyAgentPackage(signed, op.pin);
  return { ...evidence, recipe, compiled, signed, ref, artifact };
}

// Run each independent example against the compiled candidate, as the workbench does, so the operator sees
// expected and observed outputs before approving a build. The signed build still repeats these checks.
async function exampleChecks(op, spec) {
  if (spec.mode !== 'recipe') return null;
  const failed = (input, expected, reason) => ({ input, expected, observed: null, passed: false, reason: reason.slice(0, 180) });
  let compiled;
  try {
    ({ compiled } = candidateFor(spec, spec.recipe));
  } catch (error) {
    if (!error.code) throw error;
    return spec.cases.map(({ input, expected }) => failed(input, expected, error.message));
  }
  const record = signAgentPackage({ ...compiled, privateKey: op.identity.privateKey });
  const checks = [];
  for (const { input, expected } of spec.cases) {
    try {
      const { action } = await testAgentPackage(record, { operation: compiled.operation, project: CREATOR_PROJECT,
        input, state: compiled.initialState }, op.pin);
      if (action.type !== 'finish') {
        checks.push(failed(input, expected, 'The agent did not finish with a result for this input.'));
        continue;
      }
      const passed = same(action.output, expected);
      checks.push({ input, expected, observed: action.output, passed,
        reason: passed ? null : 'The agent returned a different output from the expected one.' });
    } catch (error) {
      if (!error.code) throw error;
      checks.push(failed(input, expected, error.message));
    }
  }
  return checks;
}

async function recommendations(op, data, runtime, launchId = randomUUID()) {
  const base = creatorSpec(data);
  if (!creatorId(base.id) || base.id === 'creator' || base.id === 'creator-model') {
    throw creatorError('Choose a distinct package ID for the new agent.');
  }
  if (data.kind !== undefined && !creatorProfiles(data.kind).length) throw creatorError('Choose a supported authoring task.');
  if (data.offline !== undefined && typeof data.offline !== 'boolean') throw creatorError('Use an explicit offline setting.');
  if (data.protected !== undefined && typeof data.protected !== 'boolean') throw creatorError('Use an explicit protection setting.');
  const config = op.config();
  const skills = config.creatorSkills ?? {};
  let learned = null;
  if (data.skill !== undefined) {
    if (!creatorId(data.skill) || !own(skills, data.skill)) throw creatorError('Choose an installed Creator skill.');
    const entry = skills[data.skill];
    learned = entry.versions[entry.active - 1];
    if (!learned) throw creatorError('This skill has no active revision. Choose an active skill or a new recipe.');
  }
  const explicit = data.recipe === undefined ? null : validateCreatorRecipe(data.recipe);
  const kind = data.kind ?? explicit?.kind ?? learned?.recipe.kind ?? creatorTask(base.goal);
  if (!kind) return { state: 'clarification', question: 'Describe the inputs and expected results, or supply a typed program recipe.' };
  if ((explicit && explicit.kind !== kind) || (learned && learned.recipe.kind !== kind)) {
    throw creatorError('The recipe or learned skill is for a different kind of agent.', 'CREATOR_PROFILE');
  }
  const eligible = creatorProfiles(kind);
  const rank = explicit?.ranking ?? learned?.recipe.ranking;
  let profile = eligible.find((entry) => data.profile !== undefined ? entry.id === data.profile : !rank || entry.ranking === rank);
  if (!profile || (rank && rank !== profile.ranking)) {
    throw creatorError('Choose a profile compatible with the task and the supplied recipe.', 'CREATOR_PROFILE');
  }
  if (explicit && learned) throw creatorError('Choose one recipe source for this build.');
  const recipe = explicit ?? learned?.recipe ?? draftCreatorRecipe(base.goal, kind);
  if (kind === 'program' && !recipe) return { state: 'clarification', question: 'Provide the program recipe and its input and output schemas.' };
  const mode = recipe ? 'recipe' : 'model';
  const model = mode === 'model' ? data.model ?? null : null;
  if (mode === 'model' && (!model || data.offline)) {
    return { state: 'clarification', question: 'Provide the classification phrases and label for each rule, plus a fallback label. A live model can also propose rules when allowed.', eligible };
  }
  if (runtime && !runtime.hosts.has('superagent-creator@1.0.0') && !config.peers.length) {
    return { state: 'blocked', reason: 'Start this Station with superagent serve --creator.', eligible };
  }
  const storedPackage = verifyAgentPackage(creatorPackage(op, model), op.pin);
  const approved = config.platform?.policies.some(({ ref, project, owners, operations, commands }) =>
    same(ref, storedPackage.ref) && project === CREATOR_PROJECT && owners.includes(op.pin) &&
    operations.includes('build') && commands.includes('build'));
  if (!approved || !installedPackage(op, storedPackage.ref, { optional: true })) {
    return { state: 'blocked', reason: 'Set up the Creator for this model choice, then preview again.', eligible, model };
  }
  if (data.protected && !config.recovery) {
    return { state: 'blocked', reason: 'Authorize a standby and Lighthouse before enabling recovery.', eligible };
  }
  let stations;
  if (runtime) {
    op.platform = runtime;
    const query = { ref: storedPackage.ref, project: CREATOR_PROJECT, operation: 'build', owner: op.pin, role: 'agent' };
    const offers = await collectPlatformOffers(op, config.peers, query, { local: true });
    stations = offers.filter((offer) => !offer.declined && resourceMatch(storedPackage.manifest.hosts, offer.resources, CREATOR_PROJECT))
      .map(({ peer, resources, cached }) => ({ pin: peer.pin, name: peer.label, cached, capacity: resources.capacity }));
    if (!stations.length) {
      return { state: 'blocked', reason: model
        ? 'Start an approved Creator workbench with the selected model and available capacity.'
        : 'Start or pair a compatible Creator workbench, approve this package there, and check its capacity.', eligible };
    }
  }
  const examples = new Set(base.cases.map(({ input }) => recordDigest(input)));
  if (examples.size !== base.cases.length) throw creatorError('Use distinct inputs for the independent checks.');
  const fits = [];
  if (kind === 'search' && mode === 'recipe') {
    for (const option of eligible) {
      const { compiled } = candidateFor({ ...base, kind, profile: profileKey(option) }, { ...recipe, ranking: option.ranking });
      const record = signAgentPackage({ ...compiled, privateKey: op.identity.privateKey });
      let matched = 0;
      for (const { input, expected } of base.cases) {
        try {
          const observed = await testAgentPackage(record, { operation: compiled.operation, project: CREATOR_PROJECT, input, state: compiled.initialState }, op.pin);
          if (same(observed.action.output, expected)) matched++;
        } catch (error) {
          if (error.code !== 'SCHEMA') throw error;
        }
      }
      fits.push({ profile: option.id, matched, cases: base.cases.length });
    }
    if (data.profile === undefined && !rank) {
      const winner = fits.reduce((best, entry) => entry.matched > best.matched ? entry : best);
      profile = eligible.find(({ id }) => id === winner.profile);
    }
  }
  const spec = { ...base, kind, profile: profileKey(profile), mode, model,
    recipe: recipe ? validateCreatorRecipe({ ...recipe, ...(profile.ranking ? { ranking: profile.ranking } : {}) }) : null,
    skill: learned ? { id: data.skill, revision: learned.revision, evidence: learned.evidence } : null };
  const serialized = JSON.stringify(spec);
  if (serialized.length > 4096 || Buffer.byteLength(serialized) > 7530) throw creatorError('Use shorter goals and independent examples for this portable build.');
  const checks = await exampleChecks(op, spec);
  const preview = op.identity.sign({ type: 'creator-preview', format: 1, station: op.pin,
    launchId, expiresAt: Date.now() + previewLifetime, ref: storedPackage.ref, spec: serialized,
    protected: data.protected === true });
  return { state: 'review', selected: profile, eligible, fits, checks, profile: spec.profile, mode, model, recipe: spec.recipe,
    access: { project: CREATOR_PROJECT, commands: ['build'], modelCalls: model ? 1 : 0, childCommands: [], approvedTests: spec.cases.length,
      stations: stations ?? null }, preview };
}

export function approvedCreatorLaunch(op, record) {
  if (!op.identity.verifies(record) || record.payload.type !== 'creator-preview' || record.payload.format !== 1 ||
      record.payload.station !== op.pin || record.payload.expiresAt <= Date.now()) {
    throw creatorError('Preview this build again and approve the current signed preview.', 'CREATOR_PREVIEW');
  }
  const preview = record.payload;
  const { model } = JSON.parse(preview.spec);
  const request = { kind: 'agent', protected: preview.protected,
    input: { ref: preview.ref, project: CREATOR_PROJECT, operation: 'build', input: { spec: preview.spec }, initialState: { phase: 0 },
      budget: { turns: 4, ...(model ? { modelCalls: 1, inputTokens: 1500, outputTokens: 512 } : {}) } } };
  return { preview, request, digest: recordDigest(record) };
}

function launchCreator(op, config, data) {
  const { preview, request, digest } = approvedCreatorLaunch(op, data.preview);
  const run = queueRun(op, config, request, preview.launchId, undefined, { creator: { preview: digest } });
  if (run.input?.input?.spec !== preview.spec) throw creatorError('The mission ID was already used for another build.');
  return { id: run.id, agentId: run.agentId, state: 'queued' };
}

function skillCheckFile(op, digest) {
  if (!isDigest(digest)) throw creatorError('The skill has no signed validation digest.', 'CREATOR_SKILL');
  return path.join(op.storage, 'creator-skill-checks', digest + '.json');
}

function storedSkillChecks(op, digest) {
  const record = JSON.parse(fs.readFileSync(skillCheckFile(op, digest), 'utf8'));
  if (!op.identity.verifies(record) || !Array.isArray(record.payload) || recordDigest(record.payload) !== digest) {
    throw creatorError('The saved skill checks failed verification.', 'CREATOR_SKILL');
  }
  return record.payload;
}

function saveSkillChecks(op, examples) {
  const digest = recordDigest(examples);
  const file = skillCheckFile(op, digest);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (fs.existsSync(file)) storedSkillChecks(op, digest);
  else writeAtomic(file, JSON.stringify(op.identity.sign(examples)), 0o600, { exclusive: true });
  return digest;
}

async function checkSkillEvidence(op, data, active) {
  const built = reviewCandidate(op, data.id);
  const { recipe, compiled, signed } = built;
  if (!Array.isArray(data.cases) || data.cases.length < 2 || data.cases.length > 6) {
    throw creatorError('Supply two to six new independently expected skill cases.');
  }
  const prior = active ? storedSkillChecks(op, active.validation) : [];
  const identities = new Set([...built.spec.cases, ...prior].map(({ input }) => recordDigest(input)));
  if (prior.length + data.cases.length > 24) {
    throw creatorError('This skill has 24 saved checks. Keep the current revision or start a distinct skill.');
  }
  for (const test of data.cases) {
    const { input, expected } = test ?? {};
    if (input === undefined || expected === undefined || identities.has(recordDigest(input))) {
      throw creatorError('Use new and distinct held-out examples.');
    }
    identities.add(recordDigest(input));
  }
  const examples = [...prior, ...data.cases];
  for (const [index, { input, expected }] of examples.entries()) {
    try {
      const result = await testAgentPackage(signed, { operation: compiled.operation, project: CREATOR_PROJECT,
        input, state: compiled.initialState }, op.pin);
      if (result.action.type === 'finish' && same(result.action.output, expected)) continue;
    } catch (error) {
      if (error.code !== 'SCHEMA') throw error;
    }
    if (index < prior.length) throw creatorError('The candidate contradicts a verified check from the active skill.', 'CREATOR_SKILL_CONFLICT');
    throw creatorError('The skill misses a held-out expected result.', 'CREATOR_SKILL');
  }
  const negative = (test) => recipe.kind === 'triage' ? test.expected.label === recipe.fallback : test.expected.ids.length === 0;
  if (recipe.kind !== 'program' && (!data.cases.some(negative) || data.cases.every(negative))) {
    throw creatorError('Verify both a matching case and a fallback case before activating this skill.', 'CREATOR_SKILL');
  }
  return { examples, revision: { recipe, profile: built.spec.profile, source: built.spec.mode, evidence: recordDigest(built.record),
    mission: built.verification.missionId, holdout: recordDigest(data.cases), checks: examples.length } };
}

export async function creatorAction(root, action, data = {}, runtime, { launchId } = {}) {
  const op = openOperator(root);
  if (action === 'creator-advise') return adviseAgentBuild(data);
  if (action === 'creator-profiles') return ['triage', 'search', 'program'].flatMap(creatorProfiles);
  if (action === 'creator-preview') return recommendations(op, data, runtime, launchId);
  if (action === 'creator-status') {
    readLocalRun(op, data.id);
    return operatorHistory(op, data.id)[0];
  }
  if (action === 'creator-review') {
    const { artifact, recipe, spec, ref, signed, verification, trust } = reviewCandidate(op, data.id);
    return { artifact, recipe, profile: spec.profile, ref, package: signed, verification, trust };
  }
  if (action === 'creator-skills') return op.config().creatorSkills ?? {};
  if (action === 'creator-repair-setup') {
    if (!creatorId(data.project) || !creatorId(data.experiment)) throw creatorError('Name the maintenance project and its pinned experiment.');
    return editOperator(root, (local, config) => {
      const record = createCreatorRepairPackage({ privateKey: local.identity.privateKey, experiment: data.experiment });
      const installed = configurePlatform(local, config, 'package-install', { record, publisherPin: local.pin });
      configurePlatform(local, config, 'package-approve',
        { ...scope(installed.ref, local, null, 'repair', ['evaluate'], true), project: data.project });
      return { ...installed, record, project: data.project, operation: 'repair', initialState: {} };
    });
  }
  if (action === 'creator-setup') {
    const model = data.model ?? null;
    if (!(model === null || isSlug(model))) throw creatorError('Choose an approved model ID.');
    if (runtime && model && !runtime.models.has(model)) throw creatorError('Register the chosen model on this Station first.');
    return editOperator(root, (local, config) => {
      const record = creatorPackage(local, model);
      const installed = configurePlatform(local, config, 'package-install', { record, publisherPin: local.pin });
      configurePlatform(local, config, 'package-approve', scope(installed.ref, local, model, 'build', ['build'], true));
      return { ...installed, record, project: CREATOR_PROJECT };
    });
  }
  if (action === 'creator-launch') return editOperator(root, (local, config) => launchCreator(local, config, data));
  if (action === 'creator-install') {
    const reviewed = reviewCandidate(op, data.id);
    if (data.artifact !== reviewed.artifact) throw creatorError('Approve the exact artifact shown in the signed build review.');
    const project = data.project === undefined ? CREATOR_PROJECT
      : (await workspaceAction(root, 'project-read', { projectId: data.project })).id;
    return editOperator(root, (local, config) => {
      const installed = configurePlatform(local, config, 'package-install', { record: reviewed.signed, publisherPin: local.pin });
      const policy = { ...scope(installed.ref, local, null, reviewed.compiled.operation, [], false), project };
      configurePlatform(local, config, 'package-approve', policy);
      return { ...installed, profile: reviewed.spec.profile, operation: reviewed.compiled.operation, project,
        initialState: reviewed.compiled.initialState, manifest: reviewed.compiled.manifest, policy };
    });
  }
  if (action === 'creator-skill-promote' || action === 'creator-skill-rollback') {
    if (!creatorId(data.skill) || !Number.isInteger(data.expectedRevision) || data.expectedRevision < 0) {
      throw creatorError('Name the skill and its expected revision before changing it.');
    }
    const before = op.config().creatorSkills?.[data.skill];
    if ((before?.revision ?? 0) !== data.expectedRevision) throw creatorError('Reload the Creator skills before applying this change.', 'CREATOR_CONFLICT');
    const next = action === 'creator-skill-promote' ? await checkSkillEvidence(op, data, before?.versions[before.active - 1]) : null;
    return editOperator(root, (local, config) => {
      const all = config.creatorSkills ??= {};
      const skill = all[data.skill] ?? { active: 0, revision: 0, versions: [] };
      if (data.expectedRevision !== skill.revision) throw creatorError('Reload the Creator skills before applying this change.', 'CREATOR_CONFLICT');
      if (next) {
        if (skill.versions.length >= 16 || (!own(all, data.skill) && Object.keys(all).length >= 32)) {
          throw creatorError('The Creator skill store has reached its version or entry limit.');
        }
        const validation = saveSkillChecks(local, next.examples);
        skill.versions.push({ ...next.revision, validation, revision: skill.versions.length + 1 });
        skill.active = skill.versions.length;
      } else {
        if (!Number.isInteger(data.revision) || data.revision < 0 || data.revision > skill.versions.length || !skill.revision) {
          throw creatorError('Choose a saved revision, or zero to disable this skill.');
        }
        skill.active = data.revision;
      }
      skill.revision++;
      all[data.skill] = skill;
      return { id: data.skill, ...skill };
    });
  }
  throw creatorError('Choose a supported Creator action.');
}
