# Executable Station batches

Build on the verified 1.1.0 scheduler preview and run worker. Use the existing Passport, Bridge, Visa and Lighthouse protocols. A batch is owned by its initiating Station. An authorized compact approval binds its UUID, the exact digest of normalized jobs, forecast placements, Station capacities, the recovery policy digest for protected jobs and expiry. The persisted batch allocates one job mission ID up front. A matching signed mission slot is the durable statement that dispatch happened. Store terminal evidence only after validating the existing signed run record.

The launcher queues ordinary portable-agent runs. The normal routing path honors the selected Station on the initiating holder. It negotiates fresh offers and Visas per mission. Protected recovery uses the user's previously approved standby and ordinary custody protocol. Capture the approved recovery policy at acceptance and require it when dispatching an unstarted child. Placement forecasts prioritize ready work. Actual dependency completion and resource reservations determine when it starts. Neither the estimated duration nor the end of a browser session proves completion. Live Station policy still governs admission.

## Kiro assignment

Own exactly `src/workspace/batch-progress.js` and `test/workspace-batch-progress.test.js`. Implement and test the pure selector below. Use standard JavaScript with explicit deterministic ordering. Do not edit other files. Codex owns signature verification, persistence, routing, operator UI, integration and packaging. Kiro may inspect existing code with its native file tools. Use native file edits. Leave terminal commands and external network access to Codex.

```js
deriveBatchProgress({
  jobs, // array of { id, missionId, after: [jobId], placement: {station, startMs, cpu, memoryMiB} }
  stations, // array of {id, slots, cpu, memoryMiB}
  runs, // array of {id: missionId, state, receipt?: verifiedRecordDigest, code?: string}
  reserved = [], // other batches' {station, cpu, memoryMiB} reservations
  cancelled = false,
  held = [] // ready job IDs awaiting an operator policy or package correction
}) // => { state, jobs: [{id, missionId, station, state, code?, blockedBy?, receipt?}], ready: [jobId], cancel: [missionId] }
```

Inputs from the authenticated store and run adapter are validated before this function. Jobs are distinct and may arrive out of topological order. Treat the inputs as immutable.

- An existing run keeps its state, unless `unverified` (maps to `failed`) or `completed` without an independently verified receipt (maps to `failed` with code `RUN_EVIDENCE`). A verified completed run exposes its receipt digest. The only row terminal states are completed, failed, blocked, and cancelled. Active rows including paused ones reserve their placement's slot, CPU and memory.
- A job with no existing run is cancelled if the batch is cancelled. Otherwise, a failed, blocked or cancelled direct prerequisite blocks it with `blockedBy` set to those dependency IDs even if it occurs before its prerequisite in input order. Without a successful receipt for every prerequisite the job waits.
- Take eligible unlaunched jobs in planned start time order and then lexicographic ID order, reserving actual free slots, CPU and memory as you select. Their rows use `ready`. Capacity misses use `waiting-capacity`. Other unlaunched rows use `waiting`. Return row order matching the input. Active rows and the externally reserved placements reduce capacity before selection.
- A policy-held job with satisfied dependencies reports waiting-approval and consumes no reservation. A cancelled batch has no ready jobs. Return IDs of existing nonterminal runs in `cancel`. If every job already succeeded, state is `completed`. Otherwise report `cancelling` until the active children settle, then `cancelled`. For a non-cancelled batch, use `completed` if all jobs succeeded, `failed` if every row is terminal and some did not succeed, `running` if any current run is active and not paused or any job is ready, `paused` if a run is paused and there is no such work, and `waiting` otherwise.
- Focus tests on capacity overruns, deterministic independent placement across Stations, actual receipt gated dependencies, out-of-order failures, cancellation while a run is active, and immutability. Describe any consequential edge case you find. 


## Independent Kiro review and integration

- The signed-in Kiro IDE used Claude Opus 5.5. Kiro implemented the selector and 14 focused checks in `3cd591e`. Codex independently ran and accepted both files before integration.
- Kiro reviewed the actual batch dispatcher, approvals, run worker and routing with its native file tools. It identified per-batch fault isolation, reservation starvation under a changed policy, stale pre-initialization recovery policy, and delayed cancellation. Codex isolated damaged child records, added a policy hold that consumes no reservation, rechecked recovery before minting the Passport, and made each child's run worker read a durable cancellation marker at its next safe turn. Codex also revalidated the normalized request before queueing, bound the verified child receipt to the original request and Passport, and implemented bounded discovery retry for temporarily unavailable approved Stations.
- The Kiro promotion dashboard rose from 233.39 to 249.56 used out of 4,000, with 40 days displayed at both readings. The observed increase was 16.17 bonus credits. Kiro estimated 5.58 for implementation and 10.58 for review. The original 1,000-credit target remains outstanding.
