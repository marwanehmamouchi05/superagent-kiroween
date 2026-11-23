# SuperAgent self-improvement with Codex and Kiro

## Objective

Act as SuperAgent's lead engineer and release owner. Build the integration that lets the installed workspace use Kiro as an engineering worker. Have SuperAgent Creator use that integration to prioritize, implement, measure, and verify improvements to SuperAgent itself. Deliver an installable candidate and evidence that another operator can reproduce. Use the credit budget to solve real problems and finish verified work.

Start in C:/Users/marwa/OneDrive/Documents/ChatGPT/kiro-creator. Verify the commits, current worktrees, and applicable AGENTS.md instructions. The last verified package is Creator 1.3.1 at 86a06c7. Begin with the catalog evidence at dae52b1, which accounts for 299 IDs and has executable evidence for 124. Preserve local experiments and the archive. Create an isolated integration worktree and put the interface contract, acceptance criteria, and ownership in the existing .kiro specs before editing product code.

## Connect Kiro through the supported interface

Use Kiro CLI's Agent Client Protocol (ACP) as the main integration. Verify the native executable, version, real CLI sign-in and the credit bucket the account will use. Start the documented ACP engine explicitly, negotiate session capabilities, and validate the lifecycle against the live CLI. Use normal Kiro credential handling. Select Claude Opus 5.5 for hard implementation and review when the signed-in session offers it. Select a suitable cheaper model for routine work. Record the model actually selected for every assignment. [Kiro ACP](https://kiro.dev/docs/cli/acp/)

Give each worker a scoped work order, an isolated source snapshot, and its own session. Implement session creation, prompts, progress, permission decisions, cancel, timeout, and clean shutdown. Persist enough state to reconcile an interrupted session. Keep Kiro engineering sessions distinct from ordinary model inference. Use API-key headless mode as an optional transport when the plan supports it and the sandbox is active. Use a local replay transport for acceptance tests and label its results as simulated. [Headless mode](https://kiro.dev/docs/cli/headless/) · [Account authentication](https://kiro.dev/docs/getting-started/authentication/)

## Have Creator run the loop

Reuse Creator's Passport, signed packages, maintenance workbench, Station permissions, checkpoint lineage, and offline verifier. Expose start, inspect, pause, resume, and cancel through the workspace and stable CLI JSON.

1. Save the owner's goal, expected outcome, costs, permitted scope, and unresolved decisions as a versioned brief. Ask about ambiguities that would change the work, access, or cost. Bind each work order to the approved brief by digest.
2. Rank open work from reproducible failures, operator friction, measured model use, and missing catalog evidence. Every job needs a named baseline, an expected benefit, a file ownership boundary, and an independent way to disprove the benefit.
3. Begin with one small verified job. Once the live connection and budget accounting pass, run up to three disjoint Kiro assignments in parallel. Give each worker a separate checkout and explicit source, fixture, and output scope. Wait for an authorized action or ask the owner if the job exceeds its permission. Keep the laptop responsive and bound work by CPU, duration, and concurrency.
4. Independently evaluate each proposed change. Compare the same workload and permission scope before and after. Reuse the existing regression suite. Pin the verifier and the held-out fixtures before starting the worker. Preserve negative results and side effects. Sign the evidence for the exact work order, source digest, candidate, test inputs, and verifier version. Keep rejected changes out of the integration branch.
5. Present passed candidates with measured gains, regressions, residual uncertainty, and rollback. Keep credentials, promotion policy, budget controls, signing keys, and the accepted release under the owner's authority. Use only the approved source and evidence in worker sessions. Run candidate code in the job sandbox with scoped files and controlled access to approved services.
6. Checkpoint decisions, work orders, reservations, verified results, and candidate branch tips as each step settles. Reconcile execution, charges, and authority on restart. Resume with the original identity and budget. Reuse committed results and keep duplicate work and duplicate charges visible.

Build a small live view in the existing workspace that shows active Kiro sessions, the next decision, actual versus estimated usage, verified changes, and work that needs approval. Retain a concise project record linking owner intent, decisions, source hashes, and evidence. Test that a newly opened session sees the same intent and unresolved questions after context compaction or a restart.

## Enforce the credit budget outside the prompt

Interpret 1,500 as total bonus credits consumed on the account. The last observed account total was 392.45 of 4,000, leaving 1,107.55 credits to the ceiling at that reading. Refresh the total before a live run. Preserve billing settings and use the approved account only.

Keep the account total and its freshness timestamp, observed session charges, unsettled usage, and in-flight reservations in a durable ledger controlled by the supervisor. Reconcile the sources without counting a charge twice. Admit a job only when observed spend plus unreconciled usage, existing reservations, a conservative reserve for delayed charges, and the new reservation fit under the ceiling. Use bounded turns, duration, and retries for each work order. Pause dispatch if usage is stale, a charge is unexplained, or there is too little verified headroom. Recover the ledger before restarting any worker.

Verify what the actual Kiro usage interface reports after a small live pilot. Test spending controls with delayed, duplicated, and out-of-order simulated usage. When the account cannot enforce a verified upper bound on outstanding requests, use supervised batches with fresh readings and stop early enough to keep the reserve. Treat an exact unattended ceiling as a separate acceptance condition that requires an enforceable provider limit or an independently bounded charge. [Kiro pricing and usage](https://kiro.dev/pricing/) · [CLI usage reporting](https://kiro.dev/docs/cli/reference/slash-commands/)

Continue while there are valuable verified jobs and adequate headroom. Finish when the objective is met, the safe dispatch cutoff is reached, or the owner cancels. Report settled spend, the amount attributable to the loop, outstanding reservations, and the stop reason.

## Allocate the engineering effort

- First prove an end-to-end improvement to an actual SuperAgent defect through the installed workspace. Assign Kiro implementation, give Codex independent integration and verification, and keep their commits and actual usage records.
- Improve Creator's profile selection using the catalog. Prioritize new evidence about conflicting or stale memory, planning, tool choice, resource scheduling, and repeated tasks that can run without model calls. Compare a method against the strongest available baseline, then measure combinations and ablations on held-out fixtures. Test the promising local semantic retrieval profile against the shipped lexical baseline on a larger approved library before promotion.
- Improve the workspace context record and continuation across multiple chats. Make the user's confirmed goal, required output, decisions, evidence, and open choices available to each worker without re-reading the entire history. Keep the stable prompt and tool definitions consistent where provider caching can use them. Measure calls, paid tokens, verified credit use, bytes, cold and warm time, and local compute on equivalent successful jobs.
- Improve portable execution and operator recovery using already approved Stations. Review the Passport, Visa, package signature, and Lighthouse boundaries defensively. Test after interruption, restart, old holder return, and offline verification. Keep proposed capabilities within their Station owner's permissions.
- Apply the AGENTS.md dataset, labels, split, hash, and smoke-run gates before any model training. Use existing validated rules and fixed-weight methods when they answer the question. Preserve all prior test cases, labels, and evidence.

## Acceptance and handoff

Prove a real Kiro-assisted improvement, a candidate rejected by an independent holdout, a resumed run with no repeated completed work, a stopped run with preserved budget accounting, and rollback to a known-good version. Verify the work with the installed product on Windows and Ubuntu and test an upgrade from 1.3.1. Record which Stations and operating systems actually ran and the checks that depend on further hardware or authorization.

Deliver the release commit, package, normal launch commands, Kiro transport and budget setup, tests, raw benchmark records, offline verification command, and Kiro's actual contributions and credits. Keep the artifacts private. Account for all catalog IDs with accurate evidence labels. Keep experiments that missed their acceptance threshold visible and out of the promoted release.
