# SuperAgent 0.3.0 release verification

The release started from `2785a88` on `codex/superagent-release` in the `kiro-mission-builder` integration worktree. The existing main, routing, and 0.2.0 release checkouts were preserved.

| Contribution | Commit | Verified work |
| --- | --- | --- |
| Codex specification | `c2ef74f` | Requirements, interfaces, file ownership and acceptance tests in the operator release Kiro spec |
| Kiro IDE | `24ab1fc` | Versioned mission definition, typed binding and condition resolution, signed-output derivation, and nine focused tests. The IDE used Claude Opus 4.8 after the Opus 5.5 fallback. Kiro made the bounds-check changes requested in review. |
| Codex integration | `e7531d3` | Console, CLI, immutable plans, protected checkpoint integration, Visa and run-record verification, and packaged regression coverage. Codex ran Kiro's tests during integration. |

## Install and verification

The release archive `dist/superagent-station-0.3.0.tgz` has SHA-256 `273ebc807d2e2045076741e8f51962b634dca1921bafcd9e02e3096b0a464d39`. Verification installed it offline into fresh npm prefixes and ran `node --test --test-concurrency=1` from the installed package. The release uses Node.js 24.

| Environment | Installed test results |
| --- | --- |
| Windows 11 Pro x64, build 26200, Node.js 24.19.0 | 168 passed, including the builder and recovery regressions. Windows denied the optional pre-existing symlink subcheck with EPERM. |
| Ubuntu 24.04.5 LTS x64, kernel 6.8.0-147, Node.js 24.19.0 | 168 passed in the SuperAgent-Island VirtualBox guest. |

The suite covers a newest successful restore, a mirror of the same newest backup, fallback to an older backup, scoped Visa denial, retry after an approval during standby custody, tampered records and untrusted identities, an edit during an active run, scheduling, restart, and legacy standalone cancellation. Separate installed-binary upgrade runs started 0.2.0 and switched to 0.3.0 with an active restore visit. On both operating systems the five Station fingerprints, active Visa, original Passport, and original mission ID survived. The upgraded service launched a new plan and a real 60-second schedule produced a distinct run under the pinned revision. The installed runtime rejected a cryptographically signed Visa that widened the search limit from one to five. The test logs and upgrade evidence are in `dist`.

## Browser judge rehearsal

Chromium built and previewed both steps in the installed Windows console, saved revision 1, and launched protected mission `2e3f6ddc-34c8-48a1-8f58-d24bc487b5ed` with Passport `b2e224dd-4be8-4277-b1bf-9113a4830181`. The Windows topology was six live loopback processes with distinct signing identities.

| Process | Observed loopback port | Role in the run |
| --- | ---: | --- |
| Home | 56875 | Plan approval, initial custody, and operator console |
| Catalog | 56877 | Signed backup IDs, timestamps and checksums |
| Archive | 56878 | Corrupt newest copy and checkpointed older copy |
| Replica | 64551 | Older SQLite copy, verification-only Visa, and approved library |
| Standby | 52245 | Recovered authority and completed both steps |
| Lighthouse | 58309 | Signed checkpoint authority, recovery hop, and final attestation |

Archive committed the older-backup checkpoint at `2026-11-22T03:02:08.687Z` and the demo stopped the process before its restore result. Standby recovered at epoch 7. It reused the signed catalog, visited Replica with a checks-only Visa, and verified the SQLite checksum, integrity, and approved probe. The conditional library lookup used the signed backup ID `older` and returned `older-recovery.txt`. The original Archive restarted and the console showed its signed `FENCED` retirement. The signed final authority was epoch 11 and revision 22. The original Passport and mission ID appear in all four findings.

The Home console downloaded the signed run record. With the demo Stations closed, the installed `verify-record` accepted it using the separate sample trust file and rejected a modified copy. The independent fingerprints and complete observed topology are recorded in `dist/release-judge-evidence/verification.json`, with the download, trust file, and console captures in that directory. All checks used sample data and zero model calls.

The installed Ubuntu `superagent-demo` npm command exercised the same six-process outage topology on loopback. Mission `21fd9c60-6177-4e67-a3db-a48c499dfa6a` used Passport `f920828d-d8bc-4c0b-97ca-544d52965b65`. The installed verifier accepted its exported record after the demo Stations closed. The record and trust file are in `dist/release-ubuntu-evidence`.

The Windows host and Ubuntu guest share physical power. Separately powered outage verification remains outstanding. The configured AWS identity was denied `ec2:DescribeInstances` during the read-only authorization check.

# SuperAgent 0.2.0 release verification

The integration worktree started from routing commit `0e44de8` on `codex/station-routing`. The main and routing checkouts were preserved. The operator release specification is recorded in `0ed986e`. Kiro IDE with Claude Opus 5.5 authored the capability registry and archive verifier in `4adfd87`, including the unavailable-result correction requested during review. Codex integrated the operator workflows, Bridge and Lighthouse changes, tests, package, and recording.

## Package and OS checks

The tested file is `dist/superagent-station-0.2.0.tgz` with SHA-256 `a76116231f298c05c23b82839eb368ec5999275ad06ffbcfb0da190bc9a32e94`. Each OS installed this archive into a fresh npm prefix. Both ran `node --test --test-concurrency=1` from the installed package, including the 148-case routing baseline and seven operator-release checks.

| Environment | Result |
| --- | --- |
| Windows 11 Pro x64, Node.js 24.19.0 | 155 passed. Windows denied the optional pre-existing symlink sub-check with EPERM. |
| Ubuntu 24.04.5 LTS x64 in the VirtualBox guest, Node.js 24.19.0 | 155 passed. |
| Windows Home Station and Ubuntu Catalog and Archive Stations | A real signed restore crossed the SSH-forwarded Bridge endpoints. The Ubuntu archive opened SQLite, returned the approved probe, and restored Home custody after four signed hops. |

The installed tests covered peer pin verification, approved scopes, modified and expired Visas, same-archive corrupt-backup fallback, repeat runs, service restart, cancellation at a committed archive checkpoint, library search, schedule idempotence, and upgrading a legacy Station without changing its signing identity or mission.

## Recorded outage

The installed demo ran five Station listeners and one Lighthouse. The recorded run kept mission `90b3a3cb-d37c-4098-867c-c2b0ad80da37` and Passport agent `e4dc602a-8dd0-460a-9c23-9ab488f1c6cd`. The primary archive committed a checkpoint at `2026-11-21T23:41:39.029Z` and then stopped. The standby acquired authority, reused the signed catalog result, and sent the original mission to the replica under a new Visa. The replica opened its local backup, passed SQLite integrity and the approved probe, and returned the signed result. The restarted primary archive produced a signed retirement with `FENCED` visible in the console.

The recording and signed evidence are in `dist/superagent-restore-demo.webm`, `dist/operator-demo-evidence.json`, and `dist/operator-mixed-os-evidence.json`. The automated routing and restore checks used zero model calls.

## Remaining acceptance check

The Windows host and Ubuntu VM share one physical computer. A rehearsal with separately powered machines remains outstanding. The configured AWS account denied EC2 instance discovery, and an authorized independent host was unavailable during these checks.
