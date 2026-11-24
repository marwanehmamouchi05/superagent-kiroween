// Creator recipes compile into QuickJS packages without host commands or model access.
// Built-in recipes embed rules as data. A program recipe supplies sandboxed controller code.
import { isSlug, platformError } from '../platform/contracts.js';
import { validatePackageManifest } from '../platform/packages.js';
import { validateSchema } from '../platform/schemas.js';

const CODE = 'CREATOR_RECIPE';
// Unicode control, format, surrogate, private-use, unassigned, and line or paragraph separators.
const UNPRINTABLE = /[\p{C}\p{Zl}\p{Zp}]/u;
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
const RANKINGS = ['overlap', 'bm25'];
const MAX_RULES = 8;
const MAX_TERMS = 6;
const MAX_TERM = 64;
const MAX_LABEL = 64;
const MAX_TEXT = 2048;
const MAX_QUERY = 256;
const MAX_DOCUMENTS = 24;
const MAX_DOCUMENT = 1024;
const MAX_ID = 64;
const MAX_LIMIT = 8;

// ---------- controller functions (embedded verbatim in the signed source) ----------
// These functions reference only each other and ECMAScript built-ins, so they behave
// identically in Node and in the QuickJS sandbox.

// Deterministic, engine-independent tokenizer over UTF-16 code units.
// - Removes invisible joiners and formatting marks (soft hyphen, zero-width and bidi
//   controls, variation selectors, BOM) so they cannot split or disguise a word.
// - Folds case for ASCII, Latin-1, Latin Extended-A, basic Greek and Cyrillic, and
//   maps fullwidth ASCII letters and digits to ASCII.
// - Splits on ASCII non-alphanumerics, Latin-1 punctuation and symbols, the general
//   punctuation, symbol and supplemental punctuation blocks, CJK punctuation,
//   private use, compatibility forms, fullwidth punctuation, specials and every
//   astral or lone surrogate code point.
// - Keeps every other BMP code point, including combining marks, as part of a word.
function creatorTokens(text) {
  const tokens = [];
  let current = '';
  for (let index = 0; index < text.length; index += 1) {
    let code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) index += 1;
      code = -1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      code = -1;
    }
    if (code === 0xad || code === 0x34f || (code >= 0x200b && code <= 0x200f) || (code >= 0x202a && code <= 0x202e) ||
        (code >= 0x2060 && code <= 0x206f) || (code >= 0xfe00 && code <= 0xfe0f) || code === 0xfeff) continue;
    if (code >= 0x41 && code <= 0x5a) code += 0x20;
    else if (code >= 0xff21 && code <= 0xff3a) code -= 0xfec0;
    else if ((code >= 0xff10 && code <= 0xff19) || (code >= 0xff41 && code <= 0xff5a)) code -= 0xfee0;
    else if ((code >= 0xc0 && code <= 0xde && code !== 0xd7) || (code >= 0x391 && code <= 0x3ab && code !== 0x3a2) ||
        (code >= 0x410 && code <= 0x42f)) code += 0x20;
    else if (code >= 0x400 && code <= 0x40f) code += 0x50;
    else if (code === 0x3c2) code = 0x3c3;
    else if (code === 0x178) code = 0xff;
    else if (code >= 0x100 && code <= 0x17e && code !== 0x130 && code !== 0x131 && code !== 0x138 && code !== 0x149) {
      const oddUpper = (code >= 0x139 && code <= 0x148) || code >= 0x179;
      if ((code % 2 === 1) === oddUpper) code += 1;
    }
    const word = (code >= 0x30 && code <= 0x39) || (code >= 0x61 && code <= 0x7a) ||
      (code >= 0xc0 && code !== 0xd7 && code !== 0xf7 && !(code >= 0x2000 && code <= 0x2bff) &&
        !(code >= 0x2e00 && code <= 0x2e7f) && !(code >= 0x3000 && code <= 0x303f && (code < 0x3005 || code > 0x3007)) &&
        !(code >= 0xe000 && code <= 0xf8ff) && !(code >= 0xfe10 && code <= 0xfe6f) &&
        !(code >= 0xff00 && code <= 0xff65) && code < 0xfff0);
    if (word) {
      current += String.fromCharCode(code);
    } else if (current !== '') {
      tokens.push(current);
      current = '';
    }
  }
  if (current !== '') tokens.push(current);
  return tokens;
}

// True when phrase occurs as consecutive whole tokens.
function creatorContains(tokens, phrase) {
  if (phrase.length === 0) return false;
  for (let start = 0; start + phrase.length <= tokens.length; start += 1) {
    let offset = 0;
    while (offset < phrase.length && tokens[start + offset] === phrase[offset]) offset += 1;
    if (offset === phrase.length) return true;
  }
  return false;
}

// The first rule, in recipe order, with any matching term decides the label.
function creatorTriage(recipe, text) {
  const tokens = creatorTokens(typeof text === 'string' ? text : '');
  for (const rule of recipe.rules) {
    for (const term of rule.terms) {
      if (creatorContains(tokens, creatorTokens(term))) return { label: rule.label };
    }
  }
  return { label: recipe.fallback };
}

// Overlap scores the number of distinct query terms present in a document.
// BM25 sums, over distinct query terms, idf * tf * (k1 + 1) / (tf + k1 * (1 - b + b * dl / avgdl))
// with idf = ln(1 + (N - n + 0.5) / (n + 0.5)), k1 = 1.2 and b = 0.75.
// Rows without a query term are omitted. Ties order by ID code units, then input position.
function creatorSearch(recipe, query, documents) {
  const k1 = 1.2;
  const b = 0.75;
  const terms = [];
  for (const token of creatorTokens(typeof query === 'string' ? query : '')) {
    if (!terms.includes(token)) terms.push(token);
  }
  const wanted = new Set(terms);
  const list = Array.isArray(documents) ? documents : [];
  const frequency = new Map();
  const rows = [];
  let total = 0;
  for (let index = 0; index < list.length; index += 1) {
    const tokens = creatorTokens(typeof list[index].text === 'string' ? list[index].text : '');
    const counts = new Map();
    for (const token of tokens) {
      if (wanted.has(token)) counts.set(token, (counts.get(token) || 0) + 1);
    }
    for (const term of counts.keys()) frequency.set(term, (frequency.get(term) || 0) + 1);
    total += tokens.length;
    rows.push({ id: list[index].id, index, length: tokens.length, counts });
  }
  const average = rows.length > 0 ? total / rows.length : 0;
  const scored = [];
  for (const row of rows) {
    if (row.counts.size === 0) continue;
    let score = 0;
    if (recipe.ranking === 'overlap') {
      score = row.counts.size;
    } else {
      const norm = k1 * (1 - b + b * (average > 0 ? row.length / average : 0));
      for (const term of terms) {
        const tf = row.counts.get(term) || 0;
        if (tf === 0) continue;
        const n = frequency.get(term);
        const idf = Math.log(1 + (rows.length - n + 0.5) / (n + 0.5));
        score += idf * (tf * (k1 + 1)) / (tf + norm);
      }
    }
    scored.push({ id: row.id, index: row.index, score });
  }
  scored.sort((left, right) => right.score - left.score ||
    (left.id < right.id ? -1 : left.id > right.id ? 1 : left.index - right.index));
  const ids = [];
  for (const row of scored) {
    if (ids.length >= recipe.limit) break;
    if (!ids.includes(row.id)) ids.push(row.id);
  }
  return { ids };
}

// One model-free turn: compute the typed result and finish.
function creatorRun(recipe, context) {
  const input = context.input;
  const output = recipe.kind === 'triage' ? creatorTriage(recipe, input.text)
    : creatorSearch(recipe, input.query, input.documents);
  return { type: 'finish', output, state: {} };
}

// Function.prototype.toString returns the checkout's bytes, so normalize CR LF and lone CR
// to LF. Windows and Ubuntu checkouts then sign the same source and package digest.
const CONTROLLER = [creatorTokens, creatorContains, creatorTriage, creatorSearch, creatorRun]
  .map((fn) => fn.toString().replace(/\r\n?/g, '\n')).join('\n\n');

// ---------- validation ----------

function fail(message) {
  return platformError(CODE, message);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// Reads exactly the named own data fields without invoking accessors.
function dataFields(value, keys, label) {
  if (!isPlainObject(value)) throw fail(`${label} must be a plain object`);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') throw fail(`${label} has an unsupported symbol field`);
    if (!keys.includes(key)) throw fail(`${label} has an unsupported field ${JSON.stringify(key.slice(0, 64))}`);
  }
  const result = {};
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor) throw fail(`${label} is missing the field ${key}`);
    if (!Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) throw fail(`${label}.${key} must be a plain data field`);
    result[key] = descriptor.value;
  }
  return result;
}

function dataList(value, min, max, label) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) throw fail(`${label} must be an array`);
  if (value.length < min || value.length > max) throw fail(`${label} must list ${min} to ${max} entries`);
  if (Reflect.ownKeys(value).length !== value.length + 1) throw fail(`${label} must be a plain list without extra fields`);
  const items = [];
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) {
      throw fail(`${label} must be a plain list without holes or accessors`);
    }
    items.push(descriptor.value);
  }
  return items;
}

function requireLabel(value, label) {
  if (!isSlug(value) || value.length > MAX_LABEL || RESERVED.has(value)) {
    throw fail(`${label} must be a lowercase slug of at most ${MAX_LABEL} characters`);
  }
  return value;
}

function normalizedTerm(term, label) {
  if (typeof term !== 'string' || term.length < 1 || term.length > MAX_TERM) {
    throw fail(`${label} must be a string of 1 to ${MAX_TERM} characters`);
  }
  if (!term.isWellFormed() || UNPRINTABLE.test(term)) throw fail(`${label} must be printable text`);
  const tokens = creatorTokens(term);
  if (tokens.length === 0) throw fail(`${label} must contain a letter or digit`);
  return tokens.join(' ');
}

function recipeKind(recipe) {
  if (!isPlainObject(recipe)) throw fail('the recipe must be a plain object');
  const descriptor = Object.getOwnPropertyDescriptor(recipe, 'kind');
  const kind = descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
  if (!['triage', 'search', 'program'].includes(kind)) throw fail('choose a classification, search, or typed program recipe');
  return kind;
}

function checkTriage(recipe) {
  const { rules, fallback } = dataFields(recipe, ['kind', 'rules', 'fallback'], 'the triage recipe');
  const labels = new Set();
  const seen = new Set();
  const checked = dataList(rules, 1, MAX_RULES, 'rules').map((rule, ruleIndex) => {
    const { label, terms } = dataFields(rule, ['label', 'terms'], `rule ${ruleIndex + 1}`);
    requireLabel(label, `rule ${ruleIndex + 1} label`);
    if (labels.has(label)) throw fail(`rule ${ruleIndex + 1} repeats the label ${label}`);
    labels.add(label);
    const list = dataList(terms, 1, MAX_TERMS, `rule ${label} terms`).map((term, termIndex) => {
      const normalized = normalizedTerm(term, `rule ${label} term ${termIndex + 1}`);
      if (seen.has(normalized)) throw fail(`rule ${label} term ${termIndex + 1} repeats a normalized term`);
      seen.add(normalized);
      return term;
    });
    return { label, terms: list };
  });
  requireLabel(fallback, 'fallback');
  if (labels.has(fallback)) throw fail('the fallback repeats a rule label');
  return { kind: 'triage', rules: checked, fallback };
}

function checkSearch(recipe) {
  const { ranking, limit } = dataFields(recipe, ['kind', 'ranking', 'limit'], 'the search recipe');
  if (!RANKINGS.includes(ranking)) throw fail('ranking must be overlap or bm25');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw fail(`limit must be an integer from 1 to ${MAX_LIMIT}`);
  return { kind: 'search', ranking, limit };
}

export function validateCreatorRecipe(recipe) {
  const kind = recipeKind(recipe);
  if (kind === 'triage') return checkTriage(recipe);
  if (kind === 'search') return checkSearch(recipe);
  const { source, input, output } = dataFields(recipe, ['kind', 'source', 'input', 'output'], 'the program recipe');
  if (typeof source !== 'string' || !source.isWellFormed() || !/^\s*function compute\s*\(/.test(source) ||
      source.includes('\u0000') || Buffer.byteLength(source) > 2200 || input?.type !== 'object' || output?.type !== 'object') {
    throw fail('supply function compute(input) and closed input and output object schemas');
  }
  try {
    validateSchema(input, 'program input');
    validateSchema(output, 'program output');
  } catch (error) {
    if (error.code !== 'SCHEMA') throw error;
    throw fail(error.message);
  }
  return { kind, input, output, source: source.replace(/\r\n?/g, '\n').trim() };
}

// ---------- compilation ----------

const string = (maxLength) => ({ type: 'string', maxLength });
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });

function operationContract(recipe) {
  if (recipe.kind === 'program') return { input: recipe.input, output: recipe.output };
  if (recipe.kind === 'triage') {
    return { input: object({ text: string(MAX_TEXT) }), output: object({ label: string(MAX_LABEL) }) };
  }
  return {
    input: object({
      query: string(MAX_QUERY),
      documents: { type: 'array', maxItems: MAX_DOCUMENTS, items: object({ id: string(MAX_ID), text: string(MAX_DOCUMENT) }) },
    }),
    output: object({ ids: { type: 'array', maxItems: recipe.limit, items: string(MAX_ID) } }),
  };
}

export function compileCreatorRecipe(definition) {
  const { id, title, version, recipe } = dataFields(definition, ['id', 'title', 'version', 'recipe'], 'the Creator recipe definition');
  const checked = validateCreatorRecipe(recipe);
  const manifest = {
    id, version, title, role: 'agent', runtime: 'quickjs-v1', checkpoint: 1,
    operations: { run: operationContract(checked) },
    state: { type: 'object', properties: {}, required: [] },
    hosts: { app: null, data: [], cpu: 1, memoryMiB: 16, gpu: false, model: null },
    commands: {}, delegates: {}, limits: { turns: 1, scriptMs: 250 },
  };
  validatePackageManifest(manifest);
  const source = checked.kind === 'program'
    ? checked.source + '\n\nfunction main({ input }) {\n  return { type: "finish", output: compute(input), state: {} };\n}\n'
    : `${CONTROLLER}\n\nfunction main(context) {\n  return creatorRun(${JSON.stringify(checked)}, context);\n}\n`;
  return { manifest: JSON.parse(JSON.stringify(manifest)), source, initialState: {}, operation: 'run' };
}
