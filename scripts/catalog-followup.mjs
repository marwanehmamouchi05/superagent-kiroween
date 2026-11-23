import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    base: { type: 'string' },
    ona: { type: 'string' },
    adaptive: { type: 'string' },
    memory: { type: 'string' },
    'local-reasoning': { type: 'string' },
    'probe-group': { type: 'string', multiple: true },
    commit: { type: 'string' },
    out: { type: 'string' },
  },
});
if (!values.base || !values.out || !/^[0-9a-f]{40}$/.test(values.commit ?? '')) {
  throw new Error('Provide --base, --commit with a full source revision, and --out with a new file.');
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const references = {};
function readEvidence(name, file) {
  const bytes = readFileSync(file);
  references[name] = { name: path.basename(file), sha256: sha256(bytes) };
  return JSON.parse(bytes);
}
const base = readEvidence('baseline', values.base);
const catalog = readFileSync(new URL('../fixtures/ai-architecture-catalog.csv', import.meta.url));
const entries = new Map(base.ledger.map((entry) => [entry.id, entry]));
if (entries.size !== base.rows || entries.size !== base.ledger.length || sha256(catalog) !== base.catalogSha256) {
  throw new Error('The base report must account for unique IDs from the pinned catalog.');
}

const followups = {};
function record(id, evidence, observation, measurement, source, baseline) {
  const prior = entries.get(id);
  if (!prior || Object.hasOwn(followups, id)) throw new Error('Unexpected or repeated catalog ID ' + id);
  followups[id] = { evidence, observation, measurement, source, baseline };
}

if (values.ona) {
  const ona = readEvidence('ona', values.ona);
  record('03-03', 'measured', 'Actual OpenNARS engine on four independent-evidence fixtures. Scope covers revision of one claim.',
    { cases: ona.fixtures.length, corrected: ona.fixtures.filter(({ passed }) => passed).length,
      latestCorrect: ona.fixtures.filter(({ decision, lastObservation }) => decision === lastObservation).length,
      engineCommit: ona.commit, binarySha256: ona.binaryHash, os: ona.os },
    'ona', 'Most recent observation');
}

if (values.adaptive) {
  const load = (name) => readEvidence('adaptive/' + name, path.join(values.adaptive, name + '.json'));
  const { dataset_sha256: digest, methods, baseline, validation_sha256: validationHash, smoke_sha256: smokeHash } = load('results');
  const gates = load('gate-checks');
  const validation = load('validation');
  const smoke = load('smoke');
  load('corpus');
  if (validation.dataset_sha256 !== digest || smoke.dataset_sha256 !== digest ||
      gates.actual_dataset_sha256 !== digest || references['adaptive/corpus'].sha256 !== digest ||
      references['adaptive/validation'].sha256 !== validationHash || references['adaptive/smoke'].sha256 !== smokeHash) {
    throw new Error('The adaptive results do not match the validated corpus, validation, and smoke run.');
  }
  for (const [id, method, description] of [
    ['05-01', 'tree', 'Decision tree'],
    ['05-02', 'forest', 'Random forest'],
    ['05-03', 'incremental', 'Incremental Gaussian Naive Bayes'],
  ]) {
    record(id, 'measured', description + ' on later held-out synthetic Stations behind the same deterministic eligibility check.',
      { model: methods[method].score, baseline: baseline.score, fitMicros: methods[method].fit_micros },
      'adaptive/results', 'Fixed eligibility and checksum/latency rule');
  }
}

if (values['local-reasoning']) {
  const reasoning = readEvidence('localReasoning', values['local-reasoning']);
  const score = (key) => reasoning.outcomes.filter((row) => row[key] === row.expected).length;
  for (const [id, field, description, suffixes] of [
    ['06-09', 'reflectionMemory', 'Reuse a verified textual lesson with fixed weights', ['/memory']],
    ['06-10', 'refine', 'Critique and revise a prior proposal with fixed weights', ['/one', '/refine']],
    ['09-14', 'debate', 'Reconcile two roles of the same local model', ['/one', '/second', '/judge']],
  ]) {
    const protocols = reasoning.protocols.filter(({ label }) => suffixes.some((suffix) => label.endsWith(suffix)));
    const sum = (metric) => protocols.reduce((total, row) => total + row[metric], 0);
    record(id, 'measured-surrogate', description + '. Three held-out backup selections, fixed sub-billion-parameter model.',
      { cases: reasoning.outcomes.length, correct: score(field), directCorrect: score('direct'),
        deterministicCorrect: score('deterministic'), calls: protocols.length, inputTokens: sum('inputTokens'),
        outputTokens: sum('outputTokens'), elapsedMs: sum('millisecond'), paidInputTokens: sum('paidInputTokens'),
        paidOutputTokens: sum('paidOutputTokens') }, 'localReasoning', 'One model call and deterministic typed selection');
  }
}

if (values.memory) {
  const memory = readEvidence('memory', values.memory);
  const { bm25, dense, fusion } = memory.summary;
  for (const [id, score, description] of [
    ['04-08', dense, 'Exact vector retrieval with pinned MiniLM ONNX embeddings on the CPU, tested on a small approved library.'],
    ['04-10', fusion, 'Reciprocal rank fusion of installed BM25 and exact MiniLM cosine rankings on the same approved library.'],
  ]) {
    record(id, 'measured', description,
      { candidate: score, bm25, modelBytes: memory.modelBytes, provider: memory.provider, paidTokens: memory.paidTokens,
        coldLoad: memory.coldLoad, coldIndex: memory.coldIndex }, 'memory', 'Installed Creator BM25');
  }
}

const groups = {
  planning: ['planningProbes', ['01-07', '02-11', '02-12', '02-20', '13-10']],
  uncertainty: ['uncertaintyProbes', ['05-19', '05-20', '05-21', '07-15', '07-16', '15-09']],
  distributed: ['distributedProbes', ['09-05', '09-13', '09-15', '09-16', '07-17', '16-19']],
};

const simulations = {};
for (const name of values['probe-group'] ?? []) {
  if (!Object.hasOwn(groups, name) || Object.hasOwn(simulations, name)) throw new Error('Unexpected probe group ' + name);
  const [exportName, ids] = groups[name];
  const modulePath = new URL('./catalog/kiro-' + name + '-probes.mjs', import.meta.url);
  const result = await (await import(modulePath))[exportName]();
  if (Object.keys(result).length !== ids.length || !ids.every((id) => Object.hasOwn(result, id) && (result[id].id ?? id) === id)) {
    throw new Error('Unexpected probe IDs from ' + name);
  }
  references[name] = { name: 'kiro-' + name + '-probes.mjs', sha256: sha256(readFileSync(modulePath)) };
  simulations[name] = result;
  for (const id of ids) {
    const probe = result[id];
    const { scope, method, title, boundary, summary, baseline, samples } = probe;
    const rows = samples?.result;
    const caseIds = probe.caseIds ?? rows?.map(({ id }) => id);
    const heldOut = probe.heldOut ?? rows?.filter((row) => row.heldOut).map(({ id }) => id);
    if (!caseIds?.length || !heldOut?.length || !baseline) throw new Error('Incomplete evidence from ' + id);
    record(id, 'measured-surrogate', [scope ?? method ?? title, boundary].filter(Boolean).join(' '),
      { summary, caseIds, heldOut }, name, baseline);
  }
}

const ledger = [...entries.values()].map((row) => {
  const evidence = followups[row.id];
  if (!evidence) return row;
  return { ...row, ...evidence, priorEvidence: row.evidence, priorBaseline: row.baseline,
    originalResult: row.evidence === 'not-run' ? undefined : row };
});
const byStatus = {};
for (const row of ledger) byStatus[row.evidence] = (byStatus[row.evidence] ?? 0) + 1;
const withExecutableEvidence = ledger.filter(({ evidence }) =>
  !['not-run', 'apparatus-required', 'theoretical'].includes(evidence)).length;
const report = { format: 1, commit: values.commit, releaseCommit: base.commit, catalogSha256: base.catalogSha256,
  rows: ledger.length, byStatus, withExecutableEvidence, references, simulations, ledger };
writeFileSync(values.out, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ rows: report.rows, byStatus, withExecutableEvidence, followups: Object.keys(followups).length }));
