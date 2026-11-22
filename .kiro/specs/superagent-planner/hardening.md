# Planner hardening

## Blocked visits

When an approved visitor has no viable plan and no pending operation, the receiving Station commits a signed pause decision bound to the original Passport, mission, Visa and completed turn count. The committed pause opens one safe Bridge return. The owner sees the reason after custody returns and can retry under a fresh Visa or cancel. A failed delivery retries the return without evaluating the same plan. An unresolved effect keeps the existing reconciliation and authority controls.

Verify a protected visitor held by a narrow Visa returns before expiry without invoking a native command. Change the Station approval and retry the same mission. Verify the pause, original mission and final result offline. Preserve signed route history through the return.

## Interrupted native writes

An outstanding effect blocks standby takeover. Show the original owner when Lighthouse still has an unresolved effect after the current holder loses contact. On reconnect, a supported durable host reconciles the original operation ID against its saved application receipt while the Visa permits it. An unknown outcome keeps authority fenced until reconciliation.

Cut the active Station's Lighthouse connection after SQLite commits a write and before the recovery checkpoint commits. Confirm the standby refuses to execute, the owner sees the reason, the durable receipt survives reopening the app, and recovery finishes with exactly one write. Verify the original Passport, mission ID, and result offline. Exercise the fault on separate authorized environments and record their power and network topology.

## Routine workload verification

Kiro owns `test/planner-workloads.test.js`. Build three automated workloads using the installed public SDK and ordinary procedure launch. Keep the backing data inside a private temporary directory. Verify a genuine local backup digest with a corrupt preferred copy and valid alternative, retrieve a real local file through an approved adapter, and reconcile a batch of transaction records with duplicates and a missing destination record. Verify actual persisted data and signed results. Keep applications and settings scoped to those fixtures.

For each case report authored action and adapter counts, operator interventions during execution, elapsed time, signed model calls and paid tokens, and whether the result verified. Raw benchmark evidence may use test diagnostics. The sample measures these workloads on the tested topology. Integration owns the visit protocol, interruption tests, packaging and documentation.

## Verification results

The product changes are in `5c4989f`. Kiro authored the three workload checks in `6bd9cd2` using Claude Opus 5.5. Codex reviewed the changes, confirmed the assertions by running the tests, and sent the results to Kiro. The IDE reported an estimated 22.50 credits for the assignment and feedback.

Both operating systems installed the same build from `6bd9cd2` and ran `node --test --test-concurrency=1` on Node.js 24.19.0. The archive SHA-256 was `2b26ea3dfb31cc2aa7c72c39f4d85cae363d37f5c12d88a4cedf27260788316a`.

| Environment | Clean install result |
| --- | --- |
| Windows 11 Pro x64 | 232 passed, one POSIX-only check skipped, zero failures. |
| Ubuntu 24.04.5 LTS x64 in the SuperAgent-Island guest | 233 passed, zero failures or skips. |

The blocked-visit case returned with its signed pause while the Visa was valid. The owner changed the approval and retried the original mission. The fresh Visa allowed the mission to finish, and the verifier accepted the preserved pause and final result.

The mixed-OS case ran an Ubuntu Active Station with a local SQLite store, plus a Windows Owner, Standby and Lighthouse. It used the installed runtime from `5c4989f` over independently pinned loopback SSH forwards. Closing the active Station's Lighthouse forward isolated its authority connection just after the database committed. Both the owner and standby reported `UNCERTAIN`. After the active Station reopened SQLite and reconciled its saved receipt, the standby took over under the original Passport and mission and confirmed one write. The returning active Station was fenced. The shipped CLI verified mission `b77c7fa0-9d24-4b12-a940-93a4d2910336` offline after the services closed. The host and guest shared physical power. The configured AWS profile denied EC2 discovery, so independent power-loss verification remains open.

| Sample workload | Authored actions | Approved adapters | Windows elapsed | Ubuntu elapsed |
| --- | ---: | ---: | ---: | ---: |
| Backup digest verification with a corrupt preferred copy | 3 | 2 | 2,092 ms | 2,235 ms |
| Approved file retrieval | 3 | 2 | 1,697 ms | 1,712 ms |
| Reconcile 100 unique transactions and 12 re-sent rows | 4 | 3 | 2,504 ms | 2,517 ms |

Each case used one loopback Station with a preapproved package and sample data. Each verified its signed result, persisted its expected local state, and recorded zero model calls, paid tokens and operator interventions after launch. The measurements include launch and execution. Developers authored the actions and adapters and the operator approved the package before timing the runs. The logs, measurements and mixed-OS verification evidence are under `dist/hardening-verification`.
