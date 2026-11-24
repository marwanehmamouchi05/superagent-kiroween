import { creatorError, creatorProfiles, creatorTask } from './profiles.js';

const builders = {
  triage: {
    profile: 'rules-v1', method: 'Ordered classification rules', sdk: 'compileCreatorRecipe',
    rationale: 'Use explicit labels and an inspectable order of priority.',
    requires: ['Labels, matching phrases, and a fallback label'],
    checks: ['Test each label, overlapping phrases, and the fallback.'],
  },
  search: {
    profile: 'bm25-v1', method: 'Lexical retrieval with BM25', sdk: 'compileCreatorRecipe',
    rationale: 'Rank approved documents by matching terms. Compare distinct-term overlap on the same expected matches.',
    alternative: 'overlap-v1', requires: ['Readable document scope and independently expected matches'],
    checks: ['Check the exact expected ranking, no-result queries, and exclusion of unapproved data.'],
  },
  program: {
    profile: 'quickjs-program-v1', method: 'Typed sandboxed program', sdk: 'compileCreatorRecipe',
    rationale: 'Compute a known transformation from typed data, using bounded local execution.',
    requires: ['Closed input and output schemas, a compute function, and independent examples'],
    checks: ['Test expected outputs, boundary inputs, and a case the author held back during implementation.'],
  },
  workflow: {
    profile: 'typed-workflow-v1', method: 'Typed workflow composition', sdk: 'composeAgentPackage',
    rationale: 'Use a known sequence and bind later steps to earlier permitted results.',
    requires: ['Ordered steps, typed result bindings, and approved native commands or workers'],
    checks: ['Exercise each conditional branch and resume after a committed step.'],
  },
  planning: {
    profile: 'bounded-planning-v1', method: 'Bounded goal-oriented action planning', sdk: 'compileAgentPlan',
    rationale: 'Choose among approved actions and replan when verified facts or availability change.',
    requires: ['A typed goal, action preconditions and effects, and turn and cost bounds'],
    checks: ['Test the preferred route, unavailable work, and replanning without duplicating a committed write.'],
  },
  hierarchy: {
    profile: 'hierarchical-planning-v1', method: 'Hierarchical planning with bounded leaves', sdk: 'compileHierarchicalPlan',
    rationale: 'Decompose a larger goal into approved subtasks and carry verified results forward.',
    requires: ['A task hierarchy, typed bindings, and approved leaf actions'],
    checks: ['Check input bindings, alternate subtasks, and reusing committed leaves after takeover.'],
  },
  coordination: {
    profile: 'station-batch-v1', method: 'Resource-aware Station scheduling', sdk: 'scheduleStationBatch',
    rationale: 'Assign dependent jobs to eligible hosts with local data, tools, and compute.',
    requires: ['Job dependencies, capacity, resource estimates, trusted Stations, and approved packages'],
    checks: ['Test a scarce host, an unavailable Station, and preserving completed jobs after restart.'],
  },
  application: {
    profile: 'durable-app-v1', method: 'Durable native application commands', sdk: 'createDurableApplicationHost',
    rationale: 'Let a resident agent change approved native objects and resume from a portable project checkpoint.',
    requires: ['An authorized app integration, declared commands, and a compatible standby'],
    checks: ['Interrupt a write after it commits, reconcile the receipt, and verify exactly one native effect.'],
  },
};

export function adviseAgentBuild({ goal, workload, memory = false } = {}) {
  if (typeof goal !== 'string' || !goal.trim() || goal.length > 900 || goal.includes('\u0000') ||
      typeof memory !== 'boolean' || (workload !== undefined && !Object.hasOwn(builders, workload))) {
    throw creatorError('Give Creator a goal and choose a supported workload if you know it.', 'CREATOR_ADVICE');
  }
  const signals = [
    ['coordination', /\b(?:batch of jobs|parallel jobs|across several stations|schedule agents)\b/i],
    ['application', /\b(?:native (?:objects|commands|application)|embed an agent|app integration)\b/i],
    ['hierarchy', /\b(?:subtasks|decompose|hierarchical|multi-stage mission)\b/i],
    ['planning', /\b(?:replan|fallback route|fall back to another|corrupt backup|alternate route|unavailable station)\b/i],
    ['workflow', /\b(?:fixed workflow|fixed sequence|conditional steps|known steps)\b/i],
    ['program', /\b(?:calculate|compute|convert|normalize|transform)\b/i],
  ].filter(([, pattern]) => pattern.test(goal));
  const choose = workload ?? (signals.length === 1 ? signals[0][0] : signals.length === 0 ? creatorTask(goal) : null);
  if (!choose) return { state: 'clarification', workloads: Object.keys(builders),
    question: 'Is the task a fixed workflow, replanning around failures, coordinating several jobs, using an app, or processing data?' };
  const selected = structuredClone(builders[choose]);
  const profiles = creatorProfiles(choose);
  return {
    state: 'recommended', version: 1, goal: goal.trim(), workload: choose, ...selected,
    ...(profiles.length ? { profiles } : {}),
    authoring: 'A developer or approved model can implement this brief. Supply independently expected checks and review the signed package before installing.',
    execution: { defaultModel: null, approval: 'Pin the package digest, commands, data scope, and returned fields through the receiving Station.' },
    ...(memory ? { memory: {
      profile: 'workspace-lexical-v1',
      strategy: 'Retrieve relevant project evidence and carry only current, authorized findings into the mission.',
      optionalProfile: 'workspace-minilm-v1',
      requirement: 'Select local semantic retrieval when an approved encoder is available and held-out relevance warrants it.',
    } } : {}),
  };
}
