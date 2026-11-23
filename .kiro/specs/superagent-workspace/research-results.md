# Workspace engineering evidence

## Implementation ownership

Kiro in supervised IDE mode with Claude Opus 5.5 implemented the project memory and intent engine in `31bc43e` and the verified skill evidence checks in `dc61f6a`. Codex reviewed the diffs, ran 16 context checks and 5 evidence checks, integrated both modules with the operator workflow, and added a real cancellation and a new-input skill run to test admission and reuse. The ownership plan assigned Codex the Airport, control plane, authority and release work. Codex also implemented the hierarchy and repair-and-recheck after the context assignment was underway.

The signed-in Kiro account dashboard showed 192.77 used of 4,000 bonus credits at the start and 233.39 after integration. The observed difference was 40.62 credits. The snapshot showed 3,766.61 remaining and approximately 40 days to expiry. This before-and-after estimate is for the account. The 1,000-credit development allocation was larger than usage in this run.

## Main experiments

| Experiment | Measured finding |
| --- | --- |
| Planning after a failed check | The planner suppressed the failed read while observations held. A verified write that declared the relevant host fact invalidated made the same read eligible. A write with an unrelated invalidation and a repair with a failed verification left it suppressed. |
| Hierarchical native recovery | A compound controller carried its selected method, a committed native write and a typed output into a protected takeover. The standby verified through a narrower Visa, the write occurred once, and the former holder was fenced. |
| Bounded scheduling | On a 20-job dependency and capacity fixture, the greedy placement scheduled 1 job and missed the exclusive host's deadline. The bounded search scheduled all 20, with a simulated makespan of 340 ms and 4,096 estimated transfer bytes. This is a constraint counterexample and does not estimate production fleet throughput. |
| Intent and evidence | A test-only intent stayed distinct from a build request. The owner could supersede it and continue with the corrected intent. A run pinned to the earlier revision retained it. Project scope retrieval stopped private mission and agent entries from reaching a wider reader. |
| SuperAgent maintenance | The installed CLI evaluated two changes to the actual planner search. A shortcut passed the small state-cap regression and failed the distinct-prerequisite counterexample. The second patch passed both independent cases and the targeted check. Codex applied it to a detached candidate checkout and ran all 17 planner-search regressions. The portable maintenance mission exercised the same verification through a scoped native command and returned a signed finding digest. |
| Local inference | Qwen2.5-0.5B-Instruct Q4_K_M ran on the Windows CPU with two threads and a verified GGUF digest. On three identical newest-usable-backup metadata cases, typed selection returned the right IDs with zero model calls. The raw and native chat-template prompts each failed all three cases. With the chat template, the model used 284 input tokens and 25 output tokens, 0 paid tokens, and 370, 533 and 442 ms for its three requests. This is a narrow comparison against the tested small model. |

The first mixed Windows and Ubuntu archive experiment used the 1.1.0 package built from `f7077b0`. The verified starting baseline was `f55d271`, included in `f35887a`. That baseline passed 232 Windows tests with one POSIX-only skip and all 233 Ubuntu tests. The first packaged workspace build passed 257 Windows tests with one POSIX-only skip and all 258 Ubuntu tests.

In the mixed check, the Windows workspace, catalog, standby, replica, and Lighthouse used a headless Ubuntu 24.04.5 VirtualBox Airport over authenticated loopback SSH forwards. The laptop and VM shared physical power. The newest archive failed checksum validation. After the Ubuntu Airport committed the checkpoint for the older backup, the test stopped its service. The Windows standby took authority under the same Passport and mission and completed the confirmed SQLite restore on the replica. The original Ubuntu holder was fenced on restart. The signed record independently verified three findings and one recovery hop.

## Research boundaries

The implemented methods are hierarchical decomposition with bounded goal planning, scoped observation revision, evidence-based skill reuse, bounded dependency scheduling, and independent evaluation of code candidates. Further experiments can compare production-quality scheduling solvers, truth maintenance over larger project histories, and adaptive strategy selection across independently held-out workloads. A result from a selected fixture should advance only the claim it directly tests.

The release exercises the provider cache protocol with repeatable fixtures. A live Anthropic enabled/disabled cost comparison requires an approved provider account. Current records distinguish model calls, tokens, native work, reported cache counters and transferred data. A comparison with a premium hosted agent requires an equivalent successful run and a verified billing context.
