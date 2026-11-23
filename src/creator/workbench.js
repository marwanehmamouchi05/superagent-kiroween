import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { recordDigest } from '../custody.js';
import { createDurableApplicationHost } from '../platform/durable-application-host.js';
import { signAgentPackage } from '../platform/packages.js';
import { testAgentPackage } from '../platform/package-tools.js';
import { isDigest, same } from '../platform/contracts.js';
import { openOperator } from '../operator-store.js';
import { withStationLock } from '../station-lock.js';
import { writeAtomic } from '../station.js';
import { compileCreatorRecipe, validateCreatorRecipe } from './recipes.js';
import { creatorError, creatorProfiles, creatorSpec } from './profiles.js';

const string = (maxLength) => ({ type: 'string', maxLength });
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const integer = (max) => ({ type: 'integer', min: 0, max });
export const CREATOR_PROJECT = 'creator';
export const CREATOR_APP = Object.freeze({ id: 'superagent-creator', version: '1.0.0' });
const operationInput = object({ spec: string(4096) });
const buildInput = object({ spec: string(4096), proposal: string(4096) });
const buildOutput = object({ artifact: string(64), recipe: string(4096), cases: integer(6), passed: integer(6), issue: string(180) });

export function createCreatorPackage({ privateKey, model = null }) {
  const manifest = {
    id: model ? 'creator-model' : 'creator', title: 'SuperAgent Creator', version: '1.0.0', role: 'agent',
    runtime: 'quickjs-v1', checkpoint: 1, operations: { build: { input: operationInput, output: buildOutput } },
    state: object({ phase: integer(2) }), hosts: { app: CREATOR_APP, data: [], cpu: 1, memoryMiB: 128, gpu: false, model },
    commands: { build: { mode: 'write', input: buildInput, output: buildOutput } }, delegates: {},
    limits: { turns: 4, scriptMs: 150 },
  };
  const source = [
    'function main({input, state, last}) {',
    '  if (state.phase === 2) return {type:"finish",output:last.output,state};',
    '  const spec=JSON.parse(input.spec);',
    '  if (spec.mode === "model" && state.phase === 0) {',
    '    const instructions = spec.kind === "triage"',
    '      ? \'Write a triage recipe using exactly the labels and phrases in the actual goal. Example goal: Matching phrase: "account locked". Matching label: access. Fallback label: general. Example answer: {"kind":"triage","rules":[{"label":"access","terms":["account locked"]}],"fallback":"general"}. Now answer the actual goal with just its JSON.\'',
    '      : \'Return ONLY JSON {"kind":"search","ranking":"bm25","limit":3}. Follow the requested result count.\';',
    '    return {type:"infer",prompt:instructions+"\\nGoal: "+JSON.stringify(spec.goal),state:{phase:1}};',
    '  }',
    '  const answer=state.phase === 1 ? last.output : null;',
    '  const proposal=answer===null ? "" : (typeof answer==="string" ? answer : typeof answer.text==="string" ? answer.text : JSON.stringify(answer));',
    '  return {type:"command",name:"build",input:{spec:input.spec,proposal:proposal.slice(0,4096)},state:{phase:2}};',
    '}',
  ].join('\n');
  return signAgentPackage({ manifest, source, privateKey });
}

function recipeFromReply(value) {
  const text = value.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return validateCreatorRecipe(JSON.parse(text)); }
  catch { throw creatorError('The model did not propose a valid recipe. Review the goal or supply explicit rules.', 'CREATOR_RECIPE'); }
}

export function candidateFor(spec, recipe) {
  const profile = creatorProfiles(spec.kind).find(({ id, version }) => id === spec.profile?.id && version === spec.profile?.version);
  if (!profile || recipe.kind !== profile.task || (profile.ranking && recipe.ranking !== profile.ranking)) {
    throw creatorError('The proposed recipe conflicts with the approved intelligence profile.', 'CREATOR_PROFILE');
  }
  const compiled = compileCreatorRecipe({ id: spec.id, title: spec.title, version: spec.version, recipe });
  return { compiled, artifact: recordDigest([profile.id, profile.version, compiled.manifest, compiled.source]) };
}

async function prepareCandidate(op, input) {
  let spec;
  try { spec = JSON.parse(input.spec); }
  catch { throw creatorError('The approved build specification is malformed.'); }
  creatorSpec(spec);
  if (!['recipe', 'model'].includes(spec.mode)) throw creatorError('Choose a supported recipe source.');
  const disposition = { artifact: '', recipe: '', cases: spec.cases.length, passed: 0, issue: '' };
  let recipe;
  let candidate;
  try {
    recipe = spec.mode === 'model' ? recipeFromReply(input.proposal) : validateCreatorRecipe(spec.recipe);
    candidate = candidateFor(spec, recipe);
  } catch (error) {
    if (!['CREATOR_RECIPE', 'CREATOR_PROFILE'].includes(error.code)) throw error;
    return { ...disposition, issue: error.message.slice(0, 180) };
  }
  const { compiled, artifact } = candidate;
  const child = signAgentPackage({ ...compiled, privateKey: op.identity.privateKey });
  for (const { input, expected } of spec.cases) {
    try {
      const result = await testAgentPackage(child, {
        operation: compiled.operation, project: CREATOR_PROJECT, input, state: compiled.initialState,
      }, op.pin);
      if (result.action.type === 'finish' && same(result.action.output, expected)) disposition.passed++;
    } catch (error) {
      if (!error.code) throw error;
    }
  }
  const issue = disposition.passed === disposition.cases ? '' : 'The candidate missed independent expected outputs. Review the checks and revise the recipe.';
  return { ...disposition, artifact, recipe: JSON.stringify(recipe), issue };
}

export function createCreatorHost(root) {
  const op = openOperator(root);
  const stateDir = path.join(op.storage, 'creator-workbench');
  const execution = new AsyncLocalStorage();
  const base = createDurableApplicationHost({
    ...CREATOR_APP, stateDir, dataSchema: object({ artifact: string(64) }), projects: { [CREATOR_PROJECT]: { artifact: '' } },
    commands: { build: {
      mode: 'write', input: buildInput, output: buildOutput,
      apply() {
        const output = execution.getStore();
        if (!output) throw creatorError('Resume the approved Creator workbench operation.');
        return { data: { artifact: output.artifact }, output, event: 'Checked a Creator package against independent examples' };
      },
    } },
  });
  return { ...base, async execute(request) {
    if (request?.project !== CREATOR_PROJECT || request.command !== 'build' || !isDigest(request.key)) {
      throw creatorError('Choose an approved Creator workbench operation.');
    }
    if (base.receipt(request.project, request.key)) return base.execute(request);
    const file = path.join(stateDir, 'attempts', request.key + '.json');
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    return withStationLock(file, async () => {
      const binding = recordDigest([request.actor, request.input]);
      let output;
      if (fs.existsSync(file)) {
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!op.identity.verifies(saved) || saved.payload.binding !== binding) {
          throw creatorError('The saved tool result belongs to another authorized operation.');
        }
        output = saved.payload.output;
      } else {
        // Validate the inputs before evaluating user or model data.
        if (typeof request.input?.spec !== 'string' || request.input.spec.length > 4096 ||
            typeof request.input?.proposal !== 'string' || request.input.proposal.length > 4096) {
          throw creatorError('The workbench requires the bounded approved specification.');
        }
        output = await prepareCandidate(op, request.input);
        writeAtomic(file, JSON.stringify(op.identity.sign({ binding, output })), 0o600, { exclusive: true });
      }
      return execution.run(output, () => base.execute(request));
    });
  } };
}
