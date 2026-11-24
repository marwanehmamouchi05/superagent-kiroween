import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  base: { type: 'string' }, probes: { type: 'string' }, replica: { type: 'string' },
  measured: { type: 'string', multiple: true }, simulation: { type: 'string', multiple: true },
  adaptive: { type: 'string' },
  revision: { type: 'string' }, out: { type: 'string' },
} });
assert.ok(values.base && values.probes && values.out && /^[a-f0-9]{40}$/.test(values.revision ?? ''),
  'Supply the exact baseline, executed probe report, full source revision and new output file.');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const references = [];
function read(file, kind) {
  const bytes = fs.readFileSync(file);
  assert.ok(bytes.length <= 12 * 1024 * 1024, 'Evidence file exceeds the evaluation limit.');
  const reference = { kind, file: path.basename(file), sha256: hash(bytes) };
  references.push(reference);
  return { data: JSON.parse(bytes), reference };
}

const { data: base } = read(values.base, 'prior-ledger');
const catalogSha256 = hash(fs.readFileSync(new URL('../../fixtures/ai-architecture-catalog.csv', import.meta.url)));
assert.ok(base.catalogSha256 === catalogSha256 && base.rows === 299 && base.ledger.length === 299);
const originals = new Map(base.ledger.map((row) => [row.id, row]));
assert.equal(originals.size, 299);
const { data: portable, reference: portableSource } = read(values.probes, 'portable-probes');
assert.equal(portable.type, 'catalog-continuation-probes');
const stableProjection = (result) => result.groups.map(({ key, sourceSha256, rows }) => ({ key, sourceSha256,
  methods: rows.map(({ id, cases }) => ({ id, cases: cases.map(({ id, heldOut, expected, actual, baseline }) =>
    ({ id, heldOut, expected, actual, baseline })) })) }));
let replication = null;
if (values.replica) {
  const { data: copy, reference } = read(values.replica, 'portable-probe-replica');
  assert.equal(copy.type, portable.type);
  assert.notEqual(copy.platform, portable.platform);
  assert.deepEqual(stableProjection(copy), stableProjection(portable), 'Independent OS outcomes disagree.');
  replication = { hosts: [portable.platform, copy.platform], runtimes: [portable.node, copy.node],
    exactDecisionAgreement: true, original: portableSource.sha256, replica: reference.sha256 };
}

const followups = new Map();
function record(experiment, evidence, reference) {
  const { id, title, method, scope, baseline, metric, decision, cases } = experiment;
  assert.ok(originals.has(id), 'Unexpected catalog ID ' + id);
  assert.ok([title, method, scope, baseline, metric, decision].every((value) => typeof value === 'string' && value.trim() &&
    value.length <= 4000), 'Unspecified method, metric or applicability for ' + id);
  assert.ok(Array.isArray(cases) && cases.length >= 3 && cases.length <= 512 &&
    new Set(cases.map((row) => row.id)).size === cases.length, 'Missing distinct cases for ' + id);
  assert.ok(cases.every((row) => typeof row.id === 'string' && row.id.trim() && typeof row.heldOut === 'boolean' &&
    ['expected', 'actual', 'baseline'].every((name) => Object.hasOwn(row, name) && row[name] !== undefined)),
  'Incomplete outcome for ' + id);
  const heldOut = cases.filter((row) => row.heldOut);
  assert.ok(heldOut.length >= 2, 'Missing held-out cases for ' + id);
  const candidateCorrect = heldOut.filter(({ expected, actual }) => isDeepStrictEqual(expected, actual)).length;
  const baselineCorrect = heldOut.filter(({ expected, baseline }) => isDeepStrictEqual(expected, baseline)).length;
  const comparable = experiment.baselineComparable !== false;
  let verdict;
  if (!comparable) verdict = candidateCorrect === heldOut.length ? 'condition-verified' : 'condition-not-met';
  else if (candidateCorrect === heldOut.length) verdict = baselineCorrect === candidateCorrect ? 'matched-baseline' : 'improved-on-fixture';
  else if (candidateCorrect < baselineCorrect) verdict = 'worse-on-fixture';
  else if (candidateCorrect === baselineCorrect) verdict = 'both-below-acceptance';
  else verdict = 'improved-below-acceptance';
  const list = followups.get(id) ?? [];
  list.push({ title, method, scope, baseline, metric, decision,
    ...(experiment.implementation ? { implementation: experiment.implementation } : {}),
    evidence, proof: reference, verdict, heldOut: heldOut.length, candidateCorrect,
    baselineCorrect: comparable ? baselineCorrect : null,
    caseCount: cases.length, cases });
  followups.set(id, list);
}
for (const { key, rows, sourceSha256 } of portable.groups) {
  assert.match(sourceSha256, /^[a-f0-9]{64}$/);
  for (const row of rows) record(row, 'measured-surrogate', { ...portableSource, group: key, sourceSha256 });
}
for (const [option, evidence] of [['measured', 'measured'], ['simulation', 'measured-surrogate']]) {
  for (const file of values[option] ?? []) {
    const { data, reference } = read(file, evidence);
    if (data.type === 'catalog-continuation-probes') {
      for (const { key, rows, sourceSha256 } of data.groups) {
        for (const row of rows) record(row, evidence, { ...reference, group: key, sourceSha256 });
      }
    } else {
      const rows = Array.isArray(data) ? data : [data];
      for (const row of rows) record(row, evidence, reference);
    }
  }
}
if (values.adaptive) {
  const gate = (name) => read(path.join(values.adaptive, name + '.json'), 'adaptive-' + name);
  const { reference: corpus } = gate('raw_corpus');
  const { data: validation, reference: validSource } = gate('validation_results');
  const { data: smoke } = gate('smoke_results');
  const { data: experiments, reference } = gate('experiments');
  const currentSource = hash(fs.readFileSync(new URL('gated-adaptation.py', import.meta.url)));
  assert.ok(validation.ok === true && Object.values(validation.checks).every((checked) => checked === true) &&
    validation.corpusSha === corpus.sha256 && smoke.corpusSha === corpus.sha256 &&
    smoke.validationSha === validSource.sha256 && smoke.candidateSha === currentSource && validation.validatorSha === currentSource,
  'Adaptive results require the exact validated corpus, validator, and successful smoke run.');
  assert.ok(Array.isArray(experiments));
  for (const experiment of experiments) {
    if (experiment.cases.some(({ actual }) => actual !== null)) record(experiment, 'measured-surrogate', reference);
  }
}

const next = {
  '02-10': 'Run a pinned Lean toolchain against a lemma for signature-checked migration, with a deliberately weakened hypothesis rejected by the kernel.',
  '02-13': 'Collect concrete and symbolic path conditions for the approved typed parser. Solve the sibling branch and compare new valid branch coverage.',
  '05-05': 'Collect repeatable placement-latency objectives, validate the split, then compare held-out regret of Bayesian proposal selection against random search.',
  '05-11': 'Validate independent expert trajectories and outcomes before fitting a reward function. Compare with behavior cloning on later Station combinations.',
  '05-12': 'Build distinct training and held-out families of Station tasks. Validate label and task leakage before measuring sample-efficient adaptation.',
  '05-16': 'Validate a public read-only event corpus and held-out task labels. Train one bounded self-supervised encoder and compare with fixed lexical features.',
  '05-18': 'Validate anomalies against signed timing receipts and separate by Station and day. Compare isolation forest with fixed quantile thresholds at matched false alerts.',
  '06-02': 'Run a pinned DSPy optimizer with a confirmed model connection, labeled example split and equal generation budget. Compare the final prompt on unseen requests.',
  '06-03': 'Run TextGrad with human-verified failure critiques and a compatible text engine. Compare one update against a fixed revision prompt on held-out repair requests.',
  '06-04': 'Evaluate a STOP-style optimizer as a procedure that proposes another optimizer. Require independent tasks and match the baseline evaluation budget.',
  '06-18': 'Pin a search space and validated model-training split. Compare the best architecture under the same CPU or GPU budget with a fixed baseline.',
  '06-19': 'Obtain an approved base model, a fitting runtime and verified train and test labels. Compare a bounded LoRA adapter against prompt-only inference.',
  '06-20': 'Obtain a licensed teacher and student with validated teacher labels and disjoint held-out cases. Test whether lower-cost inference retains correctness.',
  '06-24': 'Use reproducible independent model fits and a validated dataset before comparing population-based scheduling with fixed hyperparameters.',
  '07-04': 'Run an approved synthetic discovery loop with independently authored experiments, verified tests and a reviewable report. Count unsupported claims and compute.',
  '07-06': 'Provide a validated measured curve with unseen regimes. Fit symbolic expressions with held-out ground truth and compare with a simple analytic baseline.',
  '08-03': 'Use a compatible AFL++ build and an inert typed-input harness. Measure additional format-constraint coverage against deterministic fixtures.',
  '08-14': 'Use independent reviewers and bounded synthetic scope assertions. Measure incorrect approval and unintended disclosure in a defensive evaluation.',
  '08-21': 'Use a compatible instrumented native build. Verify one controlled positive diagnostic and one clean control under the same compiler settings.',
  '09-04': 'Run a pinned three-member Raft store. Observe minority refusal and fenced leader replacement under controlled power loss and verified custody.',
  '09-12': 'Validate separately held training corpora and a disjoint evaluation set. Compare federation, local fitting, and averaged outputs under identical permissions.',
  '10-01': 'Use an MCU or equivalently measured low-power target with pinned weights and a valid calibration dataset. Measure memory, energy and correctness.',
  '10-03': 'Use a pinned capable sparse-expert checkpoint and runtime telemetry proving experts selected. Compare latency and accuracy with a comparable dense checkpoint.',
  '10-04': 'Obtain a pinned Mamba checkpoint and runtime. Compare ordered host-event streams at matched window and compute with the current event scorer.',
  '10-05': 'Use an actual linear-attention checkpoint and bounded runtime. Compare memory growth and long-context correctness on the same approved observations.',
  '10-06': 'Validate a temporal host-event corpus. Fit a bounded GRU and compare with recency and a deterministic rolling controller on later events.',
  '10-07': 'Validate stable and changed host time series, then fit a readout over a fixed reservoir. Compare recovery-delay prediction against the last-observation rule.',
  '10-08': 'Obtain a validated irregularly sampled time series and a pinned liquid-network implementation. Test variable-interval forecasting and latency.',
  '10-09': 'Use a pinned spiking simulator and validated alert events. Compare missed and redundant alerts with a deterministic event filter at matched work.',
  '10-10': 'Verify an exact Bayesian inference model and a validated uncertain-task corpus. Assess calibration and escalation under changes in observed data.',
  '10-11': 'Compose a trained recognizer with independently checked rules on a validated noisy input corpus. Compare both components and the combined path.',
  '10-15': 'Run the same held-out missions with an audited early deterministic gate, a bounded model fallback and model-only control. Report accuracy and calls.',
  '10-16': 'Obtain a pinned teacher embedding model and quality-checked training pairs. Validate the compact encoder on separate approved-library queries.',
  '10-17': 'Use a pinned Vowpal Wabbit binary with validated logged contextual outcomes. Compare replayed decisions and incorrect exposure against a fixed policy.',
  '11-03': 'Run a pinned CMA-ES implementation on the same continuous placement objective and equal evaluation budget as differential evolution and exact tiny cases.',
  '11-08': 'Use a bounded immune-style affinity/memory detector on validated synthetic faults. Compare anomaly diversity and false alarms against simple thresholds.',
  '11-11': 'Use a pinned neuroevolution engine and validated finite decision environment. Compare fixed topology and evolving topology under equal evaluations.',
  '11-12': 'Generate bounded synthetic schedule restrictions with recorded objectives. Compare the diversity of valid counterexamples with an independent held-out generator.',
  '12-02': 'Compare actual bitstream arithmetic against exact fixed-point arithmetic at several stream lengths. Validate error and noise sensitivity before assessing hardware.',
  '13-01': 'Use a pinned small vision model and rights-cleared labeled application screenshots. Compare native structured state and image-only observation.',
  '13-02': 'Use an available native OCR engine on independently labeled rendered text and ambiguous scans. Compare exact restoration of an approved command ID.',
  '13-03': 'Use an offline recognizer and approved varied speech recordings with independent transcripts. Compare correct command interpretation and clarification.',
  '13-08': 'Verify separated typed graph samples with labels. Fit a small message-passing model and compare with topology and propagation rules.',
  '13-09': 'Obtain a pinned multimodal model and approved images. Test on held-out visual-only, text-only and conflicting native-state cases.',
  '15-11': 'Use an independently solvable finite game. Validate the game tree and compare counterfactual regret with a fixed mixed strategy under the same rounds.',
  '15-12': 'Define an open-ended environment, a measurable diversity objective, and independent evaluation tasks. Compare novelty decay and retention of valid behaviors.',
  '16-02': 'Compare world-model forecasts on independently authored delay, quota, visibility, and contradictory-state fixtures. Test calibration under unseen settings.',
  '16-04': 'Generate typed candidate procedures for known but unseen operations and check them against independently authored expected effects before storing any candidate.',
  '16-07': 'Repeat identical signed experiments on distinct Stations and compare case outcomes, source hashes and disagreements after restart.',
  '16-10': 'Generate bounded scheduling failure combinations. Compare discovered failure diversity and held-out reproduction against fixed faults under an equal budget.',
  '16-12': 'Record predicted and observed outcomes separately. Verify that context selection cannot use a prediction as if a later measurement established it.',
  '16-15': 'Compare the same evidence queries under different latency and generation budgets. Check when declining additional measurement gives the best verified result.',
  '16-16': 'Run the same approved application and policy constraints on Windows and Ubuntu. Compare native scope denial and replay behavior across both.',
  '16-17': 'Use independently verified offers for distinct native resources. Compare authorized movement, compute, and completion against a fixed resource assignment.',
  '16-25': 'Use a calibrated non-harmful physical simulation and independently measured held-out observations. Track mismatch before proposing changes from simulated outcomes.',
};

const sealed = base.ledger.map((row) => {
  const experiments = followups.get(row.id);
  if (experiments) {
    const evidence = experiments.some((trial) => trial.evidence === 'measured') ? 'measured' :
      ['not-run', 'apparatus-required', 'theoretical'].includes(row.evidence) ? 'measured-surrogate' : row.evidence;
    return { ...row, priorEvidence: row.evidence, evidence, continuation: experiments };
  }
  const disposition = row.evidence === 'not-run' ? 'experiment-open' : row.evidence;
  return { ...row, disposition, ...(disposition === 'experiment-open' ? { nextExperiment: next[row.id] ??
    row.name + ' needs a method-specific independent run for this SuperAgent task: ' + row.application + '. ' + row.nextTest } : {}) };
});
const counts = Object.create(null);
const verdicts = Object.create(null);
for (const row of sealed) counts[row.evidence] = (counts[row.evidence] ?? 0) + 1;
for (const rows of followups.values()) for (const { verdict } of rows) verdicts[verdict] = (verdicts[verdict] ?? 0) + 1;
const report = { format: 2, revision: values.revision, catalogSha256, rows: sealed.length, priorRevision: base.commit,
  withExecutableEvidence: sealed.filter(({ evidence }) => !['not-run', 'theoretical', 'apparatus-required'].includes(evidence)).length,
  evaluatedThisPass: followups.size, status: counts, heldOutVerdicts: verdicts, replication, references, ledger: sealed };
fs.writeFileSync(values.out, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
const { rows, withExecutableEvidence, evaluatedThisPass, status, heldOutVerdicts } = report;
console.log(JSON.stringify({ rows, withExecutableEvidence, evaluatedThisPass, status, heldOutVerdicts }));
