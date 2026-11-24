import { boundedJson, isSlug, platformError } from '../platform/contracts.js';

const taskProfiles = Object.freeze({
  triage: [
    { id: 'rules-v1', version: '1.0.0', task: 'triage', method: 'Ordered whole-token rules',
      evidence: ['02-01', '13-11'], rationale: 'Use explicit labels and inspectable priority. The child uses zero model calls.' },
  ],
  search: [
    { id: 'bm25-v1', version: '1.0.0', task: 'search', ranking: 'bm25', method: 'BM25 lexical relevance',
      evidence: ['04-09'], rationale: 'Use term rarity and document length as well as matching words. The child uses zero model calls.' },
    { id: 'overlap-v1', version: '1.0.0', task: 'search', ranking: 'overlap', method: 'Distinct term overlap',
      evidence: ['04-09'], rationale: 'Use simple term counting when its rankings are sufficient. The child uses zero model calls.' },
  ],
  program: [
    { id: 'quickjs-program-v1', version: '1.0.0', task: 'program', method: 'Typed QuickJS controller',
      evidence: [], rationale: 'Build a custom transformation or decision rule with typed examples and zero model calls at runtime.' },
  ],
});

export function creatorError(message, code = 'CREATOR') {
  return platformError(code, message);
}

export function creatorProfiles(kind) {
  return structuredClone(Object.hasOwn(taskProfiles, kind) ? taskProfiles[kind] : []);
}

export function creatorTask(goal) {
  const patterns = {
    triage: /\b(?:classify|triage|categorize|categorise|label|sort into categories)\b/i,
    search: /\b(?:search|find|rank|retrieve)\b/i,
  };
  const matches = Object.entries(patterns).filter(([, pattern]) => pattern.test(goal)).map(([kind]) => kind);
  const uncertain = /\b(?:not|never|instead|except|unless|rather than|or)\b/i.test(goal);
  return matches.length === 1 && !uncertain ? matches[0] : null;
}

export function draftCreatorRecipe(goal, kind) {
  if (kind === 'program') return null;
  if (kind === 'search') {
    const numbers = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
    const count = /\b(?:top|best)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/i.exec(goal)?.[1];
    const limit = count === undefined ? 3 : /^\d+$/.test(count) ? Number(count) : numbers.indexOf(count.toLowerCase()) + 1;
    if (limit < 1 || limit > 8) throw creatorError('Choose a search result count from one to eight.', 'CREATOR_PROFILE');
    return { kind, ranking: 'bm25', limit };
  }
  const fallback = /\botherwise\s+(?:label\s+)?["']?([a-z0-9._-]+?)["']?[.!]?\s*$/i.exec(goal);
  const clauses = [...goal.matchAll(/\b(?:when|if)\s+["“]([^"”]+)["”]\s+(?:label(?:\s+(?:it|as))?|as)\s+["']?([a-z0-9._-]+?)["']?(?=[;,.](?:\s|$)|\s|$)/gi)];
  return fallback && clauses.length
    ? { kind, rules: clauses.map(([, term, label]) => ({ label: label.toLowerCase(), terms: [term] })), fallback: fallback[1].toLowerCase() }
    : null;
}

export function creatorSpec(data) {
  if (!data || !boundedJson(data, 32 * 1024) || typeof data.goal !== 'string' || !data.goal.trim() || data.goal.length > 900 ||
      !isSlug(data.id) || typeof (data.version ?? '1.0.0') !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(data.version ?? '1.0.0') ||
      typeof (data.title ?? data.id) !== 'string' || !(data.title ?? data.id).trim() || (data.title ?? data.id).length > 80 ||
      !(data.model === undefined || data.model === null || isSlug(data.model))) {
    throw creatorError('Supply a goal, package ID, version, and an optional approved model.');
  }
  if (!Array.isArray(data.cases) || data.cases.length < 2 || data.cases.length > 6 ||
      data.cases.some((test) => !test || Object.keys(test).sort().join(',') !== 'expected,input' ||
        !boundedJson(test.input, 3400) || !boundedJson(test.expected, 650))) {
    throw creatorError('Provide two to six independent checks with typed inputs and expected outputs.');
  }
  return { goal: data.goal.trim(), id: data.id, title: (data.title ?? data.id).trim(),
    version: data.version ?? '1.0.0', cases: data.cases };
}
