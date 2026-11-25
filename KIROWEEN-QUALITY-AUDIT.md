# SuperAgent 2.0 quality audit

Baseline `ebee997` on `codex/superagent-2.0`. Work proceeds on the isolated `codex/superagent-kiroween-quality` branch. The official rubric assigns 20% each to Potential Impact, Technological Implementation, Design, Innovation, and Presentation. This technical phase scores the first four. The official Implementation criterion specifically asks how effectively Kiro contributed. [Kiroween rules](https://kiroween.devpost.com/rules)

## Initial assessment

| Criterion | Initial score | Observed baseline and gaps |
| --- | ---: | --- |
| Potential Impact | 6.5/10 | The installed notebook and restore tests showed a practical recovery scenario. Evidence came from synthetic workloads and one physical test host. The operator had to piece together the relevant checkpoint and approval details. |
| Technological Implementation | 7/10 | The baseline archive matched its recorded hash. Eleven focused tests passed independently, including Airport trust, Creator, cryptographic records and lost native-write acknowledgement. Source review found that cancellation after retry could select the original visit slot. The notebook command used ordinary process shutdown on POSIX. |
| Design | 5.5/10 | The Station and Creator worked in the installed product, with the Passport, operation and evidence available. The first run lacked a clear next action and the mission view exposed terms and progress as fields an operator had to interpret. |
| Innovation | 7.5/10 | The latest package already carried code, identity and application state across Stations. The baseline verified a Windows-to-Ubuntu takeover under the same Passport. The audit still needed a receiver-signed admission refusal and direct evidence of the original native write receipt surviving hard termination. |

## Kiro compliance checkpoint

Spec and custom Kiro agent profiles were committed as `b8739a0` before implementation. The CLI reported a Google session and listed Claude Opus 5.5. The assignments explicitly selected that model. Local logs include Kiro tool calls and execution end events. The isolated branches and synthetic Station roots protect the user's separate work.

| Work order | Kiro work so far | Independent review |
| --- | --- | --- |
| Q01 | Session `sess_754711fc-100f-48c8-adbb-0fdb95082352` authored exact-slot cancellation and a signed closure regression in `7610ac1`. | Both the new regression and the Airport test passed. The first Kiro profile declined shell execution. |
| Q02 | Session `sess_3b218e3b-8de1-4ddf-bd44-d6e3d34073bc` authored next-action guidance, mission status and Visa summaries. Work resumed after the first turn was interrupted. | Check the actual browser, permission text and focus stability before sign-off. |
| Q03 | Session `sess_36dd812b-8906-45f9-aa75-fa79fbdac123` reviewed the actual shutdown and receipt paths. The interrupted session was resumed for the patch. | Check the real hard exit, exact native receipts, original identity, fencing and offline evidence. |
| Q04 | Codex owned the independent protocol and browser runners, the small Bridge error-evidence change, and packaging. | The source admission runner produced a receiver-signed refusal, absence of an arrival, a suspended sender and signed resolution. Repeat from the installed archive. |

The evidence directory `dist/kiroween-quality/evidence` holds the actual assignments, raw Kiro JSONL, independent commands and results. Removing the original shell exclusion let the next Kiro session request the exact profile-approved commands. Browser, packaging and cross-OS verification run independently of Kiro's self-report.

## Architecture comparison

General Magic's Telescript already described mobile agents, destination places, identifiable authorities and permits. SuperAgent carries an approved controller package and an explicit application checkpoint. The historically grounded contribution in this release is the combination of destination-owned admission, package and Passport binding, Lighthouse takeover, and offline verification over the transferred work. [General Magic Telescript Language Reference](https://www.bitsavers.org/pdf/generalMagic/Telescript_Language_Reference_Oct95.pdf)

LangGraph documents persisted checkpoints and returns recorded task results when it resumes a graph. Temporal documents event history replay and returns completed Activity results to a replacement worker. Those mechanisms can solve durable orchestration. The additional problem exercised here is allowing independently administered recipients to verify a transferred package, grant narrow local access, and audit which Station held authority. A centralized implementation can meet that goal by adding equivalent admission, identity and recovery controls. [LangGraph durable execution](https://docs.langchain.com/oss/python/langgraph/functional-api) · [Temporal event history](https://docs.temporal.io/workflow-execution/event)

The reference audience is an operations team with an approved archive and a second machine that can continue a recovery procedure. The backup remains under the archive's local policy while the agent returns signed checks and approved metadata. The test evidence measures results on controlled fixtures. Field adoption, organization-level time savings and production deployment costs remain to be measured.

## Improvements and independent review

| Work order | Integrated change | Kiro's check and independent challenge |
| --- | --- | --- |
| Q01 | Exact reservation lookup uses the receiving Station's signed address, verifies the saved offer under the slot lock and closes only the Visa presented. `7610ac1` | Kiro later ran the paired-Stations regression with the corrected command allowlist. It passed. The independent check also passed the installed Airport travel and peer-revocation regression. |
| Q02 | The Station offers a next action. Activity shows the holder, custody change, checkpoint progress, Visa expiry and approved return fields. `c9171ce` | Independent Chromium found that a live refresh removed focus from an open Visa. Kiro retained the record DOM element and ran the previously failing browser check. The final independent browser check verified the approved output fields and the settled Standby holder. |
| Q03 | The notebook now terminates the active Editor after a committed checkpoint, measures the actual exit and compares its draft receipt with the recovered copy. `ce7e678` | The independent run confirmed `SIGKILL`, the Editor pin and exact draft receipt reuse. Kiro tightened the acceptance predicate to require actual signal delivery and exit and then ran the full automatic sample. |
| Q04 | The Bridge client preserves the verified rejection. The admission runner binds refusal evidence to the actual signed reservation and checks absence of a refused-Visa finding. `4c2e5a2`, `52afb86` | Kiro found that the first runner could inspect the wrong slot and still see an absent arrival. Kiro corrected the proof to require the destination-signed address, matching offer, and zero findings before and after reconciliation. Kiro ran the corrected exercise. It passed. |

Codex made the small Bridge reply-evidence change, the independent harnesses, package verification and final console copy edits in `3090990`. Kiro authored the main operational fixes and exercised the Visa regression, browser, notebook and hardened Bridge checks. [Kiro execution index](dist/kiroween-quality/evidence/kiro-executions.json)

Kiro CLI 3.5.0 reported Claude Opus 5.5 and loaded the repository steering in all nine observed run records. The CLI reported 34.65 credits across its seven turns with completion-meter events. The two interrupted runs had no completion-meter event, so this is the metered subtotal. The JSONL files, assignments, hashes, and Kiro test artifacts are under `dist/kiroween-quality/evidence`.

## Local release and commands

The production files in the offline archive come from `3090990`. Archive `dist/kiroween-quality/superagent-station-2.0.1.tgz` contains 414 files and has SHA-256 `d62bbbf999897fba696a8f086a56dd370eb8f0cb6bc62346e6d2d68561bebc3b`.

```text
npm install --offline --ignore-scripts --no-audit --no-fund --package-lock=false --prefix PREFIX ARCHIVE
node --test --test-concurrency=1
superagent-platform-demo --automatic --out-dir NOTEBOOK
superagent-demo --mode builder --automatic --out-dir RESTORE
superagent verify-record --file RECORD --trust TRUST
node scripts/verify-kiroween-admission.mjs --out FILE
node scripts/verify-kiroween-admission.mjs --refusal FILE --pin ARCHIVE_PIN --transfer TRANSFER_DIGEST
node scripts/verify-kiroween-console.mjs --playwright PLAYWRIGHT --channel chrome --out-dir CONSOLE
node scripts/creator-console-verification.mjs --install PACKAGE --playwright PLAYWRIGHT_ESM --channel chrome --out CREATOR_RECEIPT
node scripts/creator-upgrade-verification.mjs --before BASELINE --after PACKAGE --out UPGRADE_RECEIPT
```

Run the Node checks inside the installed `node_modules/superagent-station` directory. Launchers come from the installed `node_modules/.bin` directory. The installed README links to the detailed steps and explains input paths. [Reproduction guide](docs/kiroween-quality.md)

## Acceptance demonstrations

| Demonstration | Observed result | Evidence under `dist/kiroween-quality/evidence` |
| --- | --- | --- |
| Survivor notebook | The installed Windows and Ubuntu notebook missions terminated their active Editor at turn 2. Original draft receipt persisted, then one final native save completed the same Passport and mission. A single ready note, one delegated result, two distinct native receipts, one recovery hop and zero model calls were verified. Post-restart state and offline signatures matched. | `windows-final/notebook`, `ubuntu-final/notebook`, and each `notebook-offline.log` |
| Cross-OS takeover | Windows Home, Editor and Lighthouse ran beside Ubuntu Standby and Library across authenticated loopback SSH forwards. Windows Editor received `SIGKILL`. Ubuntu completed mission `9ca0875e-bfaa-46df-8d10-d857cfe9d67e` under Passport `49eb5de7-0865-4d06-82ec-7f730a74c4b3`. The original draft receipt survived, the restarted Editor was fenced, and the project reopened on Ubuntu. The signed result verified after closing the services. | `mixed-final/verification.json`, matching run and trust files, `verify-mixed-windows-ubuntu.mjs` |
| Secure travel | Each installed release sent an agent under the destination's search Visa. When that Archive revoked a separately booked pairing before arrival, it signed a `TRUST` refusal. Its signed visit address and matching offer were present. The sender remained suspended and stayed at zero findings until signed reconciliation reclaimed the exact permit. Both refusal signatures verified with their expected pins and transfer digests. | `windows-final/admission.json`, `ubuntu-final/admission.json`, both `admission-offline.log` files |
| Operations restore | Home, Catalog, Archive, Replica, Standby, and Lighthouse ran as six sample processes. The newest copy was corrupt. An older SQLite copy was verified and opened at the eligible replica under a checks-only Visa. The approved probe matched and the library returned `older-recovery.txt`. The original Archive was fenced after restart. Both offline records verified. | `windows-final/restore`, `ubuntu-final/restore`, each `restore.log` and `restore-offline.log` |
| Creator and SDK | On a clean Windows browser, Creator recommended a bounded planner for an adaptive restore goal. It built and installed a BM25 search agent and a typed QuickJS program. The second package returned 35 on a new input, with zero model calls and a verified Passport. The notebook examples use the public SDK from an external project directory on the installed runtime. | `windows-final/creator.json`, notebook package and trust records |
| Console | Chromium used the primary action by keyboard, inspected live Passport, holder and the Editor checkpoint, expanded the destination's Visa, kept focus through the refresh and downloaded a verified recovered run. The Visa displayed approved return fields and Activity named the recorded Standby. The 720-pixel capture stayed within its viewport and reported zero runtime errors. | `windows-final/console/console-acceptance.json` and four PNGs |
| Upgrade | Each packaged OS check upgraded an in-progress 2.0.0 mission to 2.0.1, retaining the signed Station, project, approval and Passport. The same mission completed. Ubuntu's first attempt referenced an old temporary install cleared by a VM restart. The rerun installed the baseline archive afresh with its verified checksum and passed. | `windows-final/upgrade.json`, `ubuntu-final/upgrade.json`, `ubuntu-final/baseline-install.log` and `upgrade-initial.log` |

The Windows notebook cold/warm comparison transferred 3,128 package bytes on the cold run and zero package bytes when the same package was already installed at the destination. Elapsed times were 3.607 and 3.583 seconds in one paired sample. The two runs verify the same approved result and each uses zero model calls. The measurement covers package reuse in this workload. [Raw comparison](dist/kiroween-quality/evidence/windows-final/cache-notebook/package-cache-comparison.json)

The installed Windows verifier also rejected a deliberately changed signature with `BAD_SIGNATURE`. The separately pinned trust file was unchanged. [Verification output](dist/kiroween-quality/evidence/windows-final/tampered-signature.log)

## Security and reliability review

The exact-visit cancellation defect is resolved. The receiving Station authenticates the caller, locates the intended visit through its signed address, and compares the submitted Visa with the saved signed offer under the visit lock. Repeating closure reuses the same signed closure. The test verifies that a different paired caller is refused and that the earlier reservation remains byte-for-byte intact.

The practical admission run verifies authenticity, approved routing, current pairing, safe suspension, and signed reconciliation. The installed verifier also refused the correct record under an unrelated expected signer fingerprint. A Bridge refusal proves the signed decision and capsule digest. Its timing comes from the observed test sequence. [Admission artifacts](dist/kiroween-quality/evidence/windows-final)

For protected writes, unresolved effects keep takeover paused. The installed regression forces a lost application-object acknowledgement and checks that the durable native edit is applied once. It also exercises Lighthouse interruption after a write, reconciliation after Visa expiry, and archive loss after a plan checkpoint. The hard-stop notebook evidence independently checks two ordered receipts, a single ready note and a fenced former Editor. Offline verification assumes separately confirmed Station and Lighthouse keys. Production key theft, hostile administrators and a permanently lost Lighthouse authority store remain outside this release's verified threat model.

## Remaining limitations

- The Windows host and Ubuntu guest share a physical machine. A test that powers off a separately powered device remains open. AWS discovery for the authorized test instance names was denied by the configured account.
- The demonstrations use real SQLite files, real application saves and synthetic operational data. The project still needs a pilot with independent operators to measure field usability and recurring value.
- Advanced Station approvals, some pairing flows and custom mission inputs still require manual configuration or JSON. Browser usability was verified in Windows Chromium, including a 720-pixel layout.
- The strength of the implementation comes from the documented combination of portable permissions, checkpoints, recovery and attestations. The framework comparison cites documented behavior. It supplies no comparative workload performance data.

## Installed regression results

Both clean installs used the same verified 2.0.1 archive. The Windows host was Windows 11 Pro x64. The Ubuntu 24.04.5 LTS x64 VirtualBox guest had one vCPU. Both used Node.js 24.19.0 and `node --test --test-concurrency=1`.

| Environment | Passed | Failed | Skipped | Elapsed |
| --- | ---: | ---: | ---: | ---: |
| Windows | 534 | 0 | 1 | 222.0 s |
| Ubuntu | 535 | 0 | 0 | 307.9 s |

The skipped Windows check measures initial POSIX file modes. It passed in the Ubuntu suite. The Windows evidence file is `windows-final/tests.log` and the Ubuntu evidence file is `ubuntu-final/tests.log`. After the mixed-run processes closed, both installed verifiers accepted the original mixed-OS run record against the same separate trust file. [Windows log](dist/kiroween-quality/evidence/windows-final/tests.log) · [Ubuntu log](dist/kiroween-quality/evidence/ubuntu-final/tests.log) · [Mixed offline verifier](dist/kiroween-quality/evidence/mixed-final/offline-ubuntu.json)

## Final scores

| Criterion | Initial | Final | Basis and remaining gap |
| --- | ---: | ---: | --- |
| Potential Impact | 6.5/10 | **8/10** | The installed restore completes real SQLite and library operations under separate owner approvals, and the native notebook survives a hard stop. A field pilot would establish recurring demand and operational savings. |
| Technological Implementation | 7/10 | **8.5/10** | Kiro authored the core improvements and ran focused tests. Both installed suites pass. Admission, cancelled retries, lost acknowledgements, hard termination, stale authority and offline verification received specific checks. Separate physical-power coverage and deployment-scale evidence remain open. |
| Design | 5.5/10 | **7.5/10** | The console now guides the first action and shows progress and permissions with working keyboard focus, signed download and a tested narrow layout. Advanced trust setup and some inputs still require manual configuration. |
| Innovation | 7.5/10 | **8.5/10** | The real cross-OS test demonstrates the combination of movable code, scoped destination grants, one recovered Passport, exact native checkpoint reuse and an offline-verifiable result. Creator and the public SDK reproduced independent authoring. The comparison shows where the approach builds on existing mobile-agent and durable-execution concepts. |

## Verdict

**READY for Kiroween technical submission preparation.** The package passed the clean-install, upgrade, secure travel, restore, Creator, and protected recovery gates on the recorded environments. The initial Visa defect, browser focus issue, and weak refusal assertion were corrected and independently retested. The remaining limitations are recorded above.
