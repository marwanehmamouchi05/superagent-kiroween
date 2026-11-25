# SuperAgent 2.0.0 release verification

The standalone extraction is `296e1b5`, based on `f971839`. Commit `13bb03e` makes the provider-outage test portable to one-core hosts. The release archive is `dist/superagent-2.0/superagent-station-2.0.0.tgz`. Its SHA-256 is `1b95fe6be8ee1a3f92fb60fc0c39f141846be9b56e934ca2aa214c5ac8890d4a`. The archive contains the Station console, Creator, Airport, Bridge, Lighthouse, SDK, and the current planning, memory, skills, and batch modules. The extraction carries over these intelligence modules directly from the source baseline.

## Installed checks

Install the archive with `npm install --offline --ignore-scripts --no-audit --no-fund --package-lock=false --prefix PREFIX ARCHIVE`. Run `node --test --test-concurrency=1` from `PREFIX/node_modules/superagent-station`.

| Environment | Result |
| --- | --- |
| Windows 11 Pro x64, build 26200, Node.js 24.19.0 | 533 passed, zero failed, one POSIX-only check skipped. |
| Ubuntu 24.04.5 LTS x64, one vCPU, Node.js 24.19.0 | 534 passed, zero failed or skipped. |

The first Ubuntu run used two test workers on a one-vCPU guest and timed out in the protected-plan case. That case passed in a single-worker rerun. The provider test also originally reserved the only core for the paused model job. The revised fixture gives the independent work a second Station with a distinct approval and one advertised slot on each Station. The initial logs remain in `dist/superagent-2.0/evidence`. A comparison of both installed archives confirmed that the only changed files were the outage fixture and the 2.0 acceptance spec.

The Windows browser opened the standalone Station, downloaded a Creator brief with `compileAgentPlan`, and reviewed and installed a typed program through the signed build. A fresh launch returned 35 on the held-out input, and the run record verified with zero model calls. The browser verified the layout at 720 pixels. The Windows install also completed the interactive product's underlying notebook and restore workflows through their unattended launch commands. Both receipts verified offline.

The isolated upgrade from `1.4.0-preview.16` preserved its Station fingerprint, package approval, project, Passport, and unfinished mission ID. The mission settled under 2.0 and its signed output verified.

## Mixed Windows and Ubuntu

Windows hosted Home, the active Editor, and Lighthouse. Ubuntu 24.04.5 in the SuperAgent-Island VM hosted Library and Standby. Both used the same 2.0.0 package, with authenticated SSH forwards between their loopback endpoints. They shared a physical Windows host.

Windows Editor stopped at the committed turn-2 checkpoint. Ubuntu Standby finished mission `ca12373e-0288-4bf4-96d5-2a3d0548819c` under Passport `40b5b865-fe4b-42ff-8cfc-fccfa288037d`. It reused the signed finding, saved one completed note at revision 2, and reopened it after a restart. The returning Windows Editor was fenced. The final package accepted the original receipt offline on both operating systems. The verifier also rejected an altered copy.

This run stopped a Station service. A test with two independently powered devices remains outstanding.

The sample brief, browser results, test logs, original receipts, and trust files are in `dist/superagent-2.0/evidence`. Follow the [Station guide](docs/workspace-install.md), [Creator guide](docs/creator.md), and [Kiroween restore quickstart](docs/judge-quickstart.md).

## Kiro contribution provenance

The extraction retains Kiro's durable application host and receipt checks from `a741169`, typed mission definitions from `24ab1fc`, bounded planner from `591b401`, and context relevance engine from `165f27b`. Their requirements and acceptance evidence remain under the root `.kiro`. Codex implemented the standalone interface and Creator build briefs and ran the 2.0 verification on the installed archive.

## Kiroween handoff

The primary Resurrection case is the [portable notebook mission](docs/kiroween-resurrection.md). It shows the agent's Passport before the Station stops, the committed application change, the standby resuming the same mission, and the verified result. Use the [SQLite restore drill](docs/judge-quickstart.md) to show a second workload with a narrower Visa, an older verified backup, and signed recovery instructions. Use the [Creator guide](docs/creator.md) to show how an author chooses the intelligence for another task.

| Submission material | Local handoff |
| --- | --- |
| Functional test build | The standalone archive and checksum in `dist/superagent-2.0`, with the install guide and sample commands. |
| Source and Kiro write-up | The `codex/superagent-2.0` branch, its root `.kiro` specifications, and the contribution commits above. |
| Proof of execution | The output records and separate trust files under `dist/superagent-2.0/evidence`. |

Devpost requires a public GitHub repository with a visible open-source license and root `.kiro`, a functional testing URL, a description and Kiro write-up, and a public YouTube demonstration under three minutes. The repository, license, public test-build URL, and final video are publication items. [Official Kiroween rules](https://kiroween.devpost.com/rules)

# SuperAgent 1.0.0 release verification

The release worktree is `kiro-v1-release` on `codex/superagent-1.0`, based on `037ff6a`. All pre-existing worktrees were preserved. The tested archive is `dist/superagent-station-1.0.0.tgz`, with 220 entries and SHA-256 `ad4bfccf18b8b52e86574aa6e348b08a824602ea0fec611b7ebd0bfe56a0b2fa`.

| Contribution | Commit | Evidence |
| --- | --- | --- |
| Codex specification | `87ed5d5` | Root `.kiro` requirements, interfaces, acceptance cases, and file ownership committed before implementation. |
| Kiro IDE with Claude Opus 5.5 | `a741169` | SQLite application host, immutable project objects, legacy import, durable receipts, 300-edit and delta tests, and review fixes. Codex ran the existing SDK cases, reported two rollback diagnostic failures and a receipt-index integrity issue, and reviewed the Kiro changes that resolve them. The combined SDK run passed 29 checks and skipped one POSIX-only check on Windows. The POSIX check passed on Ubuntu. |
| Codex release integration | `codex/superagent-1.0` | Signed authority-store pinning, etcd quorum and failover, compact reply transport, protected native restore, operator workflows, SDK integration tooling, and installed release verification. |

The Kiro dashboard showed 121.18 of 4,000 bonus credits used at the start, leaving 3,878.82. The IDE estimated 27.67 credits for the initial implementation assignment before the separate review pass.

## Install and regression tests

```text
npm install --offline --ignore-scripts --no-audit --no-fund --package-lock=false --prefix PREFIX PATH_TO_ARCHIVE
node --test --test-concurrency=1
```

Run the test command from `PREFIX/node_modules/superagent-station`. Both installs used the same verified release archive.

| Installed environment | Full suite | Active upgrade from 0.4.0 |
| --- | --- | --- |
| Windows 11 Pro x64 build 26200, Node.js 24.19.0 | 204 passed, one POSIX-only case skipped, 0 failed. Elapsed 100.6 s. The existing symlink subcheck reported `EPERM`. | Preserved the Station approvals, active Visa, Passport, mission ID, and app-native receipts. Reopened the v1 draft at revision 1 and saved revision 2 in the durable host. Both the resumed run and an existing 0.4.0 export verified offline. |
| Ubuntu 24.04.5 LTS x64, Node.js 24.19.0 | 205 passed, 0 failed, 0 skipped. Elapsed 127.5 s. | Preserved the same state and verified both exports. |

The focused application checks cover 300 distinct edits, restart and duplicate delivery, old receipt lookup, legacy import, a larger native project, cold and delta transfer, rollback and divergence rejection, and refusal of tampered bytes and indexed receipts. An end-to-end fault test suppressed the second project-object acknowledgment after the upload committed. The retry reconciled the durable edit, returned a single ready note at revision 2, and preserved the signed worker result.

The independent Field Notes project used the installed CLI to generate a patch, checked and applied it with Git, ran the generated test, and authored its own signed package. An approved native event queued the mission once across duplicate delivery. The resident changed its own project, reopened its durable receipt, and verified the signed run after closing the Station. The patch and export are in `dist/windows-sdk-consumer`. This rehearsal was performed by Codex in a fresh consumer project.

## Native application and authority topology

The same installed application and two independently signed packages ran on Windows loopback, Ubuntu loopback, and across both OS environments.

| Mixed host role | Actual OS and transport |
| --- | --- |
| Home, active Editor, Lighthouse | Windows 11 Pro host |
| Library worker and approved Standby | Ubuntu VirtualBox guest |
| Stations and browser-app traffic | Localhost endpoints connected using authenticated SSH forwards |

The mixed run used mission `350667b4-43ad-4241-8b79-842aeaf21c63` and Passport `ba0d2df5-8193-4c5c-a1b4-d2cba6acced6`. Windows Editor stopped after its signed turn-2 checkpoint. Ubuntu Standby restored the native draft, reused the scoped Library finding for `apollo-r17`, and produced one ready note at revision 2. The restarted Windows Editor was fenced. Standby reopened the same native state after restart. The verifier accepted the final record after the Station processes closed. The evidence, run, and independent trust file are in `dist/mixed-1.0-evidence`.

The installed quorum rehearsal used two Lighthouse gateways with the same signing identity and three actual etcd 3.6.16 Raft processes on each OS. It stopped a gateway and one replica, continued through the alternate, cut the TCP peer links between the remaining replicas, and waited while quorum was unavailable. After restoring the links, an unresolved effect blocked takeover. The rehearsal reconciled the reserved test operation, advanced its test lease clock, and raced two standby claims. One committed. The stale holder was fenced and a mismatched authority-store fingerprint was refused. See `dist/windows-quorum-1.0.json` and `dist/ubuntu-1.0-evidence/ubuntu-quorum.json`. [etcd API guarantees](https://etcd.io/docs/v3.6/learning/api_guarantees/)

The Windows host and Ubuntu guest shared physical power. Separately powered failure testing remains open. AWS denied EC2 discovery for the authorized account. The rehearsals used loopback transports and sample credentials.

## Equivalent successful mission traffic

Both installed releases ran the same four-turn notebook and one-delegation result on Windows with no outage, model calls, or paid tokens. Each row sums the four Stations' serialized request and response bytes. The counts cover Bridge and Lighthouse message bodies. The separate project and model rows measure raw objects and disk copies. The traffic trials used the standalone ledger.

| Installed version and package placement | Bridge bytes | Lighthouse bytes | Total bytes | Controller CPU | Elapsed |
| --- | ---: | ---: | ---: | ---: | ---: |
| 0.4.0 cold | 66,849 | 5,367,291 | 5,434,140 | 32 ms | 3,724 ms |
| 1.0.0 cold | 64,798 | 1,936,006 | 2,000,804 | 16 ms | 3,276 ms |
| 0.4.0 warm | 61,111 | 5,240,191 | 5,301,302 | 64 ms | 3,303 ms |
| 1.0.0 warm | 59,038 | 1,976,393 | 2,035,431 | 61 ms | 3,415 ms |

Total traffic was 63.2% lower in the cold pair and 61.6% lower in the warm pair. Compact authority replies and conditional checkpoint fetches cut repeated Lighthouse payloads. The new cold route transferred 3,128 approved package bytes. The warm route reused the installed package. The 1.0.0 cold pair finished 448 ms sooner. The warm pair took 112 ms longer. The evidence in `dist/windows-v04-comparison` and `dist/windows-v1-comparison` contains the signed runs and route metrics.

## Project data, model reuse, and prompt caching

| Measurement | Cold | Reuse or one-edit delta |
| --- | ---: | ---: |
| Objects for the 262,350-byte native project | 315,187 bytes in 85 objects | 31,140 bytes in five objects |
| Windows SDK restore wall time | 10 ms | 4 ms |
| Ubuntu SDK restore wall time | 29 ms | 9 ms |
| Windows GGUF import | 396,705,472 bytes in 653 ms | 0 copied bytes in 259 ms |
| Ubuntu GGUF import | 396,705,472 bytes in 2,259 ms | 0 copied bytes in 413 ms |

The portable project checkpoint was 203 bytes in both project trials. The delta transferred 90.1% fewer raw bytes and reproduced the exact current data and earlier receipt. The approved 396,705,472-byte GGUF copied from the Ubuntu guest to Windows over SSH in 25.593 s and passed digest verification. The two model import trials measure copying and hashing. Accelerator inference is unmeasured. CPU and elapsed results are in `dist/windows-project-state-1.0.json`, `dist/model-transfer-1.0.json`, `dist/windows-model-reuse-1.0.json`, and the corresponding Ubuntu files.

The installed Anthropic fixture completed the identical two-call result on each OS in both cache modes. With caching it recorded 64 uncached, 1,718 written, and 1,718 read input tokens. With caching disabled it recorded 3,500 uncached input tokens. Both modes produced eight output tokens. At published five-minute cache weights, the fixture models 31.9% lower input cost including the cold write. Windows first-text-token times were 3.701 and 3.558 ms with caching and 4.915 and 3.538 ms without. Ubuntu captured 5.441 and 5.335 ms with caching and 10.090 and 4.851 ms without. These timings are from the local simulated provider stream. See the fixture comparison files in `dist/windows-cache-1.0` and `dist/ubuntu-1.0-evidence`. Live billing and provider latency remain open because no approved Anthropic credential was configured. [Anthropic prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)

## Judge materials

The install and owner workflow are in `docs/platform-1.0.md`. Run `superagent-platform-demo --out-dir ./platform-evidence` and inspect the original Passport, native draft, and takeover. Verify the downloaded run offline with `superagent verify-record --file RECORD --trust TRUST`. The 52-second 1080p recording `dist/superagent-1.0.0-kiroween-demo.mp4` shows the live Windows browser rehearsal of the installed release with synthetic sample data. Its mission was `97bd37af-76a3-4429-bc0e-99d3de16bf0b`. The publication draft is in `docs/kiroween-resurrection.md`.

The functional public build link, approved source license and GitHub destination, and public YouTube link await the owner's publication decisions. [Official Kiroween rules](https://kiroween.devpost.com/rules)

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
