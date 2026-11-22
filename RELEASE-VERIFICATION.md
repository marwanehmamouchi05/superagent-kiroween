# SuperAgent 0.4.0 release verification

The release is on `codex/superagent-platform` in the isolated `kiro-platform` worktree. It started from `b30ce92` and preserves the existing checkouts and their state.

| Contribution | Commit | Verified work |
| --- | --- | --- |
| Codex specification | `cd8e45e` | Defined the package, host, and recovery contracts and acceptance tests before implementation. |
| Kiro IDE with Claude Opus 5.5 | `6649395` | Implemented the signed package format, bounded schemas, native application host, and 22 focused tests. Kiro tightened sparse and accessor JSON validation and corrected the positive test expectations after review. Codex reviewed and ran the SDK tests independently. |
| Codex release integration | `codex/superagent-platform` | Integrated the runtime sandbox, package and operator workflows, signed work orders, routing and recovery, SDK examples, Anthropic adapter, and packaging. Ran the installed verification below. |

Kiro showed estimated bonus-credit use of 92.48 before the work and 121.18 after it, a difference of 28.70 credits. The final balance was 3,878.82 of the original 4,000 bonus credits.

## Install and upgrade

The self-contained `dist/superagent-station-0.4.0.tgz` has SHA-256 `318c0aaf96ee9b4d59bc425e3a8c33a02805143d3461882f19a3f0524772265f`. Both OS runs installed this exact archive offline with npm in a fresh prefix. Run the last command from `CLEAN_PREFIX/node_modules/superagent-station`.

```text
npm install --offline --ignore-scripts --no-audit --no-fund --package-lock=false --prefix CLEAN_PREFIX PATH_TO_RELEASE.tgz
node --test --test-concurrency=1
```

| Environment | Clean-install results | Active upgrade from 0.3.0 |
| --- | --- | --- |
| Windows 11 Pro x64, build 26200, Node.js 24.19.0 | 194 passed in 87.0 s. The existing optional symlink subcheck reported `EPERM`. | Preserved Station approvals, the active Visa, immutable plan, Passport, and mission ID. Finished the run and verified its export. |
| Ubuntu 24.04.5 LTS x64, Node.js 24.19.0, `SuperAgent-Island` VirtualBox guest | 194 passed in 106.4 s. | Preserved the same state fields and verified the resumed run. |

Each suite included the 168 release baseline checks, 22 SDK checks, and four focused platform checks. The platform checks cover sandbox limits, scoped cooperation and application takeover, offline record verification, stable cache placement, and an ordinary inference response after a cache miss. The installed `superagent` CLI also built, approved, ran, and exported a third package called `lab.transform`, authored separately from the reference agents. Its record verified offline. The test logs, upgrade evidence, and independent-agent record are in `dist`.

## Application and outage rehearsal

Run `superagent-platform-demo --out-dir ./platform-evidence` and follow the printed notebook links. Use `--automatic` for the same outage without interactive pauses. From an offline environment, run `superagent verify-record --file RECORD --trust TRUST` with the exported record and separately confirmed Station and Lighthouse fingerprints.

| Rehearsal | Actual topology | Result |
| --- | --- | --- |
| Installed Windows browser | Home, Editor, Library, Standby, and Lighthouse on Windows loopback | The browser goal submitted the mission, showed the native draft, and displayed the final note on Standby. The restarted former holder was fenced and the offline record verified. |
| Installed Ubuntu launch command | The same five roles using Ubuntu guest loopback | The shipped command completed the automatic outage, reopened the native result, and verified the original mission and Passport offline. |
| Mixed operating systems | Home, Editor, and Lighthouse on Windows. Library and Standby on the Ubuntu guest. Bridge and application traffic used loopback-only SSH forwards. | Windows Editor committed at turn 2 and stopped. Ubuntu Standby finished under the same Passport and mission ID and retained the native project on restart. Windows Editor restarted and was fenced. |

The mixed run kept mission `86b340ee-8f2b-4994-b704-427f40c9529e` and Passport `79863132-ab43-4bd0-86c8-e1211e969997`. The Ubuntu Library worker checked its local sample backup files and signed the scoped `apollo-r17` finding after rejecting the corrupt newer copy. The restored notebook contained one ready note at revision 2. The verifier accepted four signed turns, one delegation, and one recovery hop after all Stations closed. The worker's private audit field was absent from the export. The record, trust file, and verification are in `dist/mixed-platform-evidence`. The loopback results and browser captures are in `dist/windows-platform-demo` and `dist/ubuntu-platform-evidence`.

The Windows host and Ubuntu guest shared physical power. Separately powered outage verification remains outstanding. The authorized AWS discovery check was denied `ec2:DescribeInstances`.

## Package and model reuse

The installed `superagent-platform-demo --benchmark --out-dir ./platform-benchmark` ran two equivalent successful Windows missions and recorded the following. The runtime used zero model calls and zero paid tokens in both. Bridge and Lighthouse columns sum app-level serialized JSON sent and received by the four Stations during the run, including request and response overhead. The controller CPU column excludes transport and service CPU.

| Package placement | Package bytes sent | Approved package and delegation bytes | Bridge bytes | Lighthouse bytes | Controller CPU | Elapsed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Cold | 3,098 | 7,650 | 66,844 | 5,216,634 | 32 ms | 3,253 ms |
| Warm | 0 | 4,552 | 61,102 | 5,249,585 | 78 ms | 3,390 ms |

Reusing the approved package saved its full transfer. This pair measured slightly longer elapsed time on the warm route. The signed results and measured traffic are in `dist/package-benchmark/package-cache-comparison.json`.

The already authorized 396,705,472-byte GGUF transferred from Windows to the Ubuntu guest in 16.429 s over SSH. Both ends verified SHA-256 `ac2d97712095a558e31573f62f466a3f9d93990898b0ec79d7c974c1780d524a`. `superagent-model-cache-benchmark` measured a fresh local import and a verified cached reuse of these same bytes. The warm trial copied zero bytes.

| OS | Cold wall time | Warm wall time | Cold CPU | Warm CPU |
| --- | ---: | ---: | ---: | ---: |
| Windows | 693 ms | 299 ms | 437 ms | 297 ms |
| Ubuntu guest | 1,935 ms | 378 ms | 1,392.476 ms | 374.846 ms |

The local model measurements used no inference. GPU inference was unmeasured. See `dist/model-transfer.json`, `dist/windows-model-cache.json`, and `dist/ubuntu-platform-evidence/ubuntu-model-cache.json`.

## Anthropic prefix caching

The installed `superagent-cache-benchmark --fixture --out-dir ./platform-benchmark` completed the same two-call mission on each OS with caching enabled and disabled. The fixture emitted a cold cache write followed by a read. Both modes returned the same successful approved result. Time to first token below measures the local fixture stream.

| Cache | Uncached input | Cache writes | Cache reads | Output | Windows first token by call | Ubuntu first token by call |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| Enabled | 64 | 1,718 | 1,718 | 8 | 4.609, 4.611 ms | 7.144, 7.020 ms |
| Disabled | 3,500 | 0 | 0 | 8 | 21.370, 5.351 ms | 6.865, 5.085 ms |

At the published five-minute cache rates, the simulated input cost was 2,383.3 ordinary-input token equivalents with caching versus 3,500 without it, a 31.9% reduction. Both workloads used 3,500 total logical input tokens. The artifacts are `dist/prompt-cache/prompt-cache-comparison.json` and `dist/ubuntu-platform-evidence/prompt-cache-comparison.json`. [Anthropic prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)

Live billing and latency verification remains outstanding because the session had no approved Anthropic API credential. With a credential configured, repeat the paired run with `superagent-cache-benchmark --out-dir ./platform-benchmark-live`.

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
