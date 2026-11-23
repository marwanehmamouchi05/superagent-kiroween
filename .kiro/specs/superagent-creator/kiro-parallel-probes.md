# Parallel Kiro catalog assignments

Each chat owns the source and test file named below. Export a function returning results keyed by exact CSV ID. Each method records the implemented scope, matched baseline, independent expected outcomes, case IDs, and replicated measurements from the existing `trials` helper. Include at least one held-out case and relevant controls. Keep negative and inconclusive results. Use only Node.js 24 standard APIs and existing read-only test utilities. Use native Kiro edits. Codex runs the commands, reviews the code, integrates the evidence, and packages the release. The fixtures are synthetic and use fixed parameters.

## Planning and verification

Files `scripts/catalog/kiro-planning-probes.mjs` and `test/kiro-planning-probes.test.js`. Export `planningProbes()`.

- 01-07 hierarchical statecharts with two nested mission regions. Compare checkpoint resume, manual cancellation, and duplicate evidence handling with a simple flat status.
- 02-11 interval abstract interpretation for a small bounded resource DSL. Compare interval decisions with an independent exhaustive oracle, including an imprecise correlated case that requires verification.
- 02-12 symbolic execution of the same harmless resource DSL. Enumerate branches and validate resulting feasibility with the independent oracle.
- 02-20 bounded CEGAR. Start with a coarse resource predicate, refine a spurious placement, and preserve a valid alternative. Prove equivalence to finite direct evaluation.
- 13-10 tool affordance inference from typed command descriptors. Check that capabilities are predicted from compatible types and explicit Station scope. Include deceptive names and ambiguous resources.

## Uncertainty and monitoring

Files `scripts/catalog/kiro-uncertainty-probes.mjs` and `test/kiro-uncertainty-probes.test.js`. Export `uncertaintyProbes()`.

- 05-19 compare a scalar Kalman filter and a bounded seeded particle filter with last-value estimates on sensor gaps and noisy measurements. Use known generated trajectories and preserve abrupt-shift cases where smoothing hurts.
- 05-20 compute Bayesian online reliability from a given prior and independently declared binary observations. Report calibration and estimation error versus a latest result and fixed prior. Keep model parameters fixed.
- 05-21 monitor finite stream drift with a comparison of two-window threshold and an adaptive split detector. Include stable, abrupt, and drift-with-noise held-out streams. Label any simplified ADWIN mechanics.
- 07-15 measure Brier score and calibration bins on fixed diverse probabilities and independently generated outcomes. Compare constant confidence and expected calibration.
- 07-16 implement a Wald likelihood-ratio test for two stated Bernoulli rates. Measure independent seeded controls at both endpoints and preserve undecided runs.
- 15-09 calculate the value of an additional observation in a finite decision problem. Test when costly inspection is worth doing and when it cannot change the optimal choice.

## Distributed coordination

Files `scripts/catalog/kiro-distributed-probes.mjs` and `test/kiro-distributed-probes.test.js`. Export `distributedProbes()`.

- 09-05 simulate seeded gossip dissemination across the same link graph with drops and a partition. Compare propagation and bytes with direct fan-out. Keep actual network availability out of conclusions.
- 09-13 aggregate local Station counters into exact cross-host totals. Demonstrate re-delivery, a stale signed-source-shaped counter, and a missing participant. Compare with a centralized synthetic oracle.
- 09-15 use disagreement across independent, policy-eligible observations to decide when to gather a new fact. Show a case where agreement is wrong and the value of an independent check.
- 09-16 evaluate a finite observation quorum given isolated witnesses and up to one faulty source. Include ties and a liveness failure with restricted capacity.
- 07-17 select an authorized observation that can falsify one of two causal explanations in a bounded simulated workload. Compare with the cheapest observation and expose an inconclusive case.
- 16-19 maintain competing explanations across stale data and justified retraction. Verify how the surviving hypotheses change. State the boundary of the fixed simulation.

Use cases with explicit expected values and capture correctness, abstention or disagreement, time and CPU as appropriate. Publish the tests alongside the probes. Work in parallel with the other two sessions and leave their files intact.
