// BM25 evidence scoring for the workspace project context reducer.
//
// Callers must enforce visibility and supersession before passing documents
// here, and must tokenize query terms with the reducer's existing tokenizer.
// A score only orders evidence that is already admitted. It never admits
// actions or raises trust.

const K1 = 1.2;
const B = 0.75;

/**
 * Score each document against the distinct query terms with BM25.
 *
 * @param {string[][]} documents Token arrays, already filtered for visibility and supersession.
 * @param {string[]} terms Query tokens. Duplicates are ignored after the first occurrence.
 * @returns {{ score: number, matchedTerms: string[] }[]} One entry per document, in input order.
 *   matchedTerms lists the distinct query terms found in the document, in first query order.
 */
export function scoreEvidenceTerms(documents, terms) {
  if (!Array.isArray(documents)) {
    throw new TypeError('documents must be an array of token arrays');
  }
  if (!Array.isArray(terms)) {
    throw new TypeError('terms must be an array of strings');
  }

  const queryTerms = [];
  const termIndex = new Map();
  for (let i = 0; i < terms.length; i += 1) {
    const term = terms[i];
    if (typeof term !== 'string') {
      throw new TypeError('terms must contain only strings');
    }
    if (!termIndex.has(term)) {
      termIndex.set(term, queryTerms.length);
      queryTerms.push(term);
    }
  }

  const documentCount = documents.length;
  const documentFrequency = new Array(queryTerms.length).fill(0);
  const lengths = new Array(documentCount);
  // Per document, a Map from query term index to term frequency, or null when
  // nothing matched. Only query terms are counted, so memory stays bounded by
  // the relevant terms rather than the full vocabulary.
  const counts = new Array(documentCount);
  let totalLength = 0;

  for (let d = 0; d < documentCount; d += 1) {
    const tokens = documents[d];
    if (!Array.isArray(tokens)) {
      throw new TypeError('each document must be an array of strings');
    }
    let documentCounts = null;
    for (let t = 0; t < tokens.length; t += 1) {
      const token = tokens[t];
      if (typeof token !== 'string') {
        throw new TypeError('document tokens must be strings');
      }
      const index = termIndex.get(token);
      if (index === undefined) continue;
      if (documentCounts === null) documentCounts = new Map();
      documentCounts.set(index, (documentCounts.get(index) ?? 0) + 1);
    }
    if (documentCounts !== null) {
      for (const index of documentCounts.keys()) documentFrequency[index] += 1;
    }
    lengths[d] = tokens.length;
    totalLength += tokens.length;
    counts[d] = documentCounts;
  }

  const idf = documentFrequency.map(
    (df) => Math.log1p((documentCount - df + 0.5) / (df + 0.5)),
  );
  // Any document with a match has at least one token, so averageLength > 0
  // whenever it is used.
  const averageLength = documentCount > 0 ? totalLength / documentCount : 0;

  const results = new Array(documentCount);
  for (let d = 0; d < documentCount; d += 1) {
    const documentCounts = counts[d];
    if (documentCounts === null) {
      results[d] = { score: 0, matchedTerms: [] };
      continue;
    }
    const lengthNorm = 1 - B + (B * lengths[d]) / averageLength;
    let score = 0;
    const matchedTerms = [];
    // Accumulate in first query order so the floating point sum is deterministic.
    for (let i = 0; i < queryTerms.length; i += 1) {
      const tf = documentCounts.get(i);
      if (tf === undefined) continue;
      score += idf[i] * ((tf * (K1 + 1)) / (tf + K1 * lengthNorm));
      matchedTerms.push(queryTerms[i]);
    }
    results[d] = { score, matchedTerms };
  }
  return results;
}
