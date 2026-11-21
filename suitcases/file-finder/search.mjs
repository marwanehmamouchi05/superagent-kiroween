// File finder: a pure, ranked search over documents the Station has already authorized
// and read. This module has no imports and uses only language built-ins. It reads nothing
// but its three arguments, treats all text as data, and returns paths and scores only.

const MAX_QUERY_CHARS = 512;
const MAX_DOCUMENTS = 500;
const MAX_TEXT_CHARS = 262144;
const MAX_PATH_CHARS = 260;
const MAX_RESULTS = 5;
const MAX_TERMS = 32;
const MAX_STOP_WORDS = 512;
const MAX_STOP_WORD_CHARS = 32;
const PATH_CHARS_RE = /^[^\\:\u0000-\u001f\u007f]+$/;
const TOKEN_RE = /[\p{L}\p{N}]+/gu;

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Case folding plus accent folding, so "Cafe", "CAFE" and "caf\u00e9" match.
function fold(text) {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

// Light singular/plural normalization applied to both the query and the documents.
function stem(word) {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(sses|shes|ches|xes|zes)$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !/(ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

function words(text) {
  return fold(text).match(TOKEN_RE) ?? [];
}

// Folded tokens with stop words dropped, then stemmed.
function terms(text, stop) {
  const out = [];
  for (const word of words(text)) {
    if (!stop.has(word)) out.push(stem(word));
  }
  return out;
}

function checkPolicy(policy) {
  if (!isPlainObject(policy)) throw new TypeError('policy must be a plain object');
  const keys = Object.keys(policy).sort();
  if (keys.length !== 2 || keys[0] !== 'stopWords' || keys[1] !== 'version') {
    throw new TypeError('policy must contain exactly "version" and "stopWords"');
  }
  if (policy.version !== 1) throw new RangeError('unsupported policy version');
  const list = policy.stopWords;
  if (!Array.isArray(list)) throw new TypeError('policy.stopWords must be an array');
  if (list.length > MAX_STOP_WORDS) throw new RangeError(`policy.stopWords exceeds ${MAX_STOP_WORDS} entries`);
  const stop = new Set();
  for (const entry of list) {
    if (typeof entry !== 'string' || entry.length < 1 || entry.length > MAX_STOP_WORD_CHARS) {
      throw new TypeError('policy.stopWords entries must be short non-empty strings');
    }
    stop.add(fold(entry));
  }
  return stop;
}

function checkPath(path) {
  if (typeof path !== 'string' || path.length < 1 || path.length > MAX_PATH_CHARS || !PATH_CHARS_RE.test(path)) {
    throw new TypeError('document path must be a safe relative path');
  }
  if (path.startsWith('/') || path.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    throw new TypeError('document path must be a safe relative path');
  }
}

function checkDocuments(documents) {
  if (!Array.isArray(documents)) throw new TypeError('documents must be an array');
  if (documents.length > MAX_DOCUMENTS) throw new RangeError(`documents exceed ${MAX_DOCUMENTS} entries`);
  const paths = new Set();
  for (const doc of documents) {
    if (!isPlainObject(doc)) throw new TypeError('each document must be a plain object');
    const keys = Object.keys(doc).sort();
    if (keys.length !== 2 || keys[0] !== 'path' || keys[1] !== 'text') {
      throw new TypeError('each document must contain exactly "path" and "text"');
    }
    checkPath(doc.path);
    if (typeof doc.text !== 'string') throw new TypeError('document text must be a string');
    if (doc.text.length > MAX_TEXT_CHARS) throw new RangeError(`document text exceeds ${MAX_TEXT_CHARS} characters`);
    if (paths.has(doc.path)) throw new TypeError('document paths must be unique');
    paths.add(doc.path);
  }
}

function containsSequence(haystack, needle) {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  const last = haystack.length - needle.length;
  for (let start = 0; start <= last; start += 1) {
    if (haystack[start] !== needle[0]) continue;
    let k = 1;
    while (k < needle.length && haystack[start + k] === needle[k]) k += 1;
    if (k === needle.length) return true;
  }
  return false;
}

function sameSequence(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function baseName(path) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

// Score parts, highest weight first: a contiguous phrase match in the content, every term
// present, an exact file-name match, then per-term coverage, name hits, and a small
// frequency bonus. Ties keep the input order. Output holds only { path, score }.
export function findFiles(query, documents, policy) {
  if (typeof query !== 'string') throw new TypeError('query must be a string');
  if (query.length > MAX_QUERY_CHARS) throw new RangeError(`query exceeds ${MAX_QUERY_CHARS} characters`);
  const stop = checkPolicy(policy);
  checkDocuments(documents);

  const sequence = terms(query, stop);
  const wanted = [...new Set(sequence)];
  if (wanted.length === 0) return [];
  if (wanted.length > MAX_TERMS) throw new RangeError(`query exceeds ${MAX_TERMS} distinct terms`);

  const ranked = [];
  documents.forEach((doc, order) => {
    const content = terms(doc.text, stop);
    const counts = new Map();
    for (const token of content) counts.set(token, (counts.get(token) ?? 0) + 1);
    const nameTokens = words(doc.path).map(stem);
    const nameSet = new Set(nameTokens);

    let matched = 0;
    let nameHits = 0;
    let extra = 0;
    for (const term of wanted) {
      const count = counts.get(term) ?? 0;
      const inName = nameSet.has(term);
      if (count > 0 || inName) matched += 1;
      if (count > 1) extra += count - 1;
      if (inName) nameHits += 1;
    }
    if (matched === 0) return;

    let score = matched * 10 + nameHits * 6 + Math.min(extra, 5);
    if (matched === wanted.length) score += 50;
    if (sequence.length > 1 && containsSequence(content, sequence)) score += 100;
    if (sameSequence(words(baseName(doc.path)).map(stem), sequence)) score += 40;
    ranked.push({ path: doc.path, score, order });
  });

  ranked.sort((a, b) => b.score - a.score || a.order - b.order);
  return ranked.slice(0, MAX_RESULTS).map(({ path, score }) => ({ path, score }));
}
