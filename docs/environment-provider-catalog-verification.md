# Environment provider and catalog verification

The installed runtime was SuperAgent Environment 1.4.0-preview.11 from `6e47255`. The verification source is `7e8fb9a` on `codex/superagent-environment`. The evidence is under `dist/private-release/evidence-environment`. Windows 11 and Ubuntu 24.04.5 LTS ran Node.js 24.19.0. Ubuntu was a two-vCPU VirtualBox guest on the same physical laptop. The public SDK and CLI exercised the installed runtime.

## Live models and cloud transports

Six held-out synthetic backup questions provided exact answer and abstention labels. The same approved question passed through the local signed agent with either empty context or current project evidence. The evidence covered a corrected approval, an unavailable private observation, a retracted premise, an independent premise, an approved result, and missing evidence.

| Live path | Correct decisions | Calls | Input tokens | Output tokens |
| --- | ---: | ---: | ---: | ---: |
| Qwen2.5-0.5B Instruct on two CPU threads with empty context | 2/6 | 6 | 433 | 62 |
| Same local Qwen with scoped project context | 5/6 | 6 | 493 | 43 |
| Signed-in Codex GPT-6.2 Sol with the same six grounded cases in one review | 6/6 | 1 | 12,666 | 32 |

Local Qwen made zero paid calls. One additional signed smoke mission verified inference under the saved local profile. The test verified model readiness, profile reuse when the Station started, exact weights, and disconnect. The Windows weights matched SHA-256 `74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db`.

Qwen returned the unrelated Ash backup code when asked about the private Pine backup. The retrieved context withheld the private record correctly. The model's error remains in its signed record. Codex reported 10,368 cached input tokens through the user's ChatGPT sign-in. The first readout attempted to read the response under the wrong field. The corrected readout verified and reused the original signed result and work ID.

The OpenAI transport fixture exercised credential references, model discovery, token preflight, Responses output, replay, and rejection of invalid usage. The Anthropic fixture used the installed signed workload, stable five-minute cache prefix and provider response parsing. It reported 1,718 cache-write and 1,718 cache-read input tokens in the controlled comparison. The live API credentials were unavailable in the Station environment. [llama.cpp server](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) · [Codex App Server](https://developers.openai.com/codex/app-server)

The installed provider and connection regression retry passed all 26 checks. The original log preserves an outage-fixture timeout during Windows standby. The serial retry used a temporary Windows power request. [Windows power request behavior](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-powersetrequest)

## External applications and quorum

The adapter invoked the real Git and SQLite executables from independent supervised processes. The fixture repository held changes in two directories. An agent saw the approved Git directory only. The Station denied the second declared command before that native code could run.

SQLite wrote a native operation receipt inside its own database transaction. A fresh adapter journal replayed the same authorized actor and operation. The native database still reported one effect, one increment and a valid integrity check. The Station reopened both signed application records and withheld fields the owner omitted from the final result.

| Platform | Git | SQLite | Result |
| --- | --- | --- | --- |
| Windows 11 | 2.53.0.windows.1 | 3.51.0 | Approved scope, blocked private operation, and one database effect |
| Ubuntu 24.04.5 LTS | 2.43.0 | 3.45.1 | Approved scope, blocked private operation, and one database effect |

An installed three-member etcd 3.6.16 rehearsal exercised two Lighthouse gateways on loopback. It retained authority after gateway and member loss, paused in a minority, resumed with quorum, and admitted one contender. The earlier holder returned fenced. The lab records three separate etcd processes. [SQLite CLI documentation](https://www.sqlite.org/cli.html) · [etcd documentation](https://etcd.io/docs/v3.6/)

## Catalog scope and use

The full ledger retains all 299 original IDs and their original evidence. This pass added executable evidence for 97 IDs. The catalog now has 221 entries with executable evidence, including 133 bounded surrogates. It also retains 42 open experiments, 17 theoretical assessments and 19 apparatus requirements. Portable comparisons reproduced the same decisions for 70 IDs across Windows and Ubuntu. Seven follow-up rows that completed an interrupted Kiro work order ran on Windows.

The 98 new experiment records include two separate tests for the temporal-logic ID. Sixty-one met the exact held-out target and beat the comparator on at least one held-out case. Four improved below the exact target. Six matched the baseline. Seven were worse, 18 were below the target in both arms, and two checked an invariant without a matched comparator. Each row preserves its actual scope, baseline, result, and observed tradeoff.

| Method | Evidence and applicable job |
| --- | --- |
| Mixed-integer placement | SciPy 1.16.3 with HiGHS matched exhaustive enumeration on five cases. It completed three versus two jobs when one Visa was scarce and reduced transfer objective from eight to six units in a separate case. Useful for contested approved capacity. [SciPy MILP implementation](https://github.com/scipy/scipy/blob/main/scipy/optimize/_milp.py) |
| Temporal checking | Actual TLC accepted the finite good custody model and rejected both malformed handoff variants. The trace where the old holder returned distinguishes this from checking only the first takeover state. [TLC release](https://github.com/tlaplus/tlaplus/releases/tag/v1.8.0) |
| Lossless context consolidation | Repeated eligible evidence shrank from 2,012 to 553 serialized bytes. A single note stayed at 273 bytes. Identifiers, scope, revisions and order expanded exactly in all three fixtures. |
| Model-free early exit | Replaying recorded outputs projected three model calls in place of six at the same 5/6 quality. This is an estimate for canonical approved note formats. |
| CPU speculative decoding | The two repetitive prompts produced identical outputs and ran about 30 percent faster, with 83 and 84 accepted draft tokens. A prose prompt changed output, so the exact-output gate failed across the full set. |
| Native perception | OCR matched raw-size OCR on all five synthetic images. Grammar-constrained speech got two of three held-out choices right versus one with dictation and missed the fast review utterance. Exact action and confidence gates still apply. |
| CPU bitstream arithmetic | Independent streams met a 0.03 absolute error target. Correlated inputs estimated 0.5045 against a true 0.25. The exact fixed-point baseline met the target in every case. |
| Adaptive policies | The experiments used a 492-record synthetic corpus with 480 usable receipts and independent train, development, test, adaptation and final evaluation partitions. Reward and transition labels matched their independently reconstructed reference table. The exact corpus, validator and smoke hashes were checked before fitting. Five controls rejected missing checks, a changed reward, leaked evaluation data, or a changed smoke proof before fit. The first nearest-neighbor LabelSpreading run generated invalid probabilities. That result was quarantined and the accepted RBF rerun labels remained identical. |

## Reproduce and inspect

Run the supplemental verification scripts from this worktree with the exact installed preview.11 directory. The app check uses known native executables and newly generated data.

```text
node scripts/verify-environment-native-apps.mjs --installed INSTALLED_PACKAGE --git ABSOLUTE_GIT --sqlite ABSOLUTE_SQLITE --out NEW_DIRECTORY
node scripts/verify-environment-cloud-protocols.mjs --installed INSTALLED_PACKAGE --out NEW_DIRECTORY
node scripts/verify-environment-live-models.mjs --installed INSTALLED_PACKAGE --llama LLAMA_SERVER --weights APPROVED_GGUF --sha256 APPROVED_SHA256 --out NEW_DIRECTORY
node scripts/catalog/run-continuation-probes.mjs --group symbolic --group search --group evidence --group cognition --group platform --group platform-tail --out NEW_REPORT
python scripts/catalog/gated-adaptation.py prepare --folder NEW_DIRECTORY
python scripts/catalog/gated-adaptation.py validate --folder NEW_DIRECTORY
python scripts/catalog/gated-adaptation.py smoke --folder NEW_DIRECTORY
python scripts/catalog/gated-adaptation.py compare --folder NEW_DIRECTORY
```

The optional signed-in review uses both `--codex-profile` with an approved native executable and `--codex-model gpt-6.2-sol`. Record the account type and exact model without copying credentials. The private evidence preserves the six-question prompts and their signed local and Codex outputs.

| Evidence | File |
| --- | --- |
| Full ID ledger with prior evidence and new measurements | `preview11-catalog-evaluation-final.json` |
| Readable method-level results and open experiments | `preview11-catalog-findings.md` |
| Local Qwen and live Codex | `preview11-live-providers-windows/verified-evidence.json` |
| OpenAI and Anthropic transport fixtures | `preview11-cloud-protocols/evidence.json` |
| Native application outcomes | `preview11-native-apps-windows-r2/evidence.json` and `preview11-native-apps-ubuntu.json` |
| Exact portable reproduction | `preview11-catalog-probes-windows.json` and `preview11-catalog-probes-ubuntu.json` |
| Validated adaptive fitting and controls | `preview11-catalog-adaptation-r2/validation_results.json`, `smoke_results.json`, `experiments.json` and `gate-controls-r2/results.json` |
| Installed focused regressions | `preview11-provider-focused-tests-r2.tap` |

## Kiro contribution record

Claude Opus 5.5 through signed Kiro work orders produced the first 49 comparisons in `e5a63fc`, another 13 cognitive comparisons in `ec610a6`, and the eight complete portions of the interrupted work order in `3525f31`. Kiro also authored the adaptive comparison. Codex reviewed the actual source, split adaptive data from evaluation data, strengthened the dataset gate, completed the remaining seven probes and integrated the installed comparisons in `aa042a8` and `7e8fb9a`.

The observed bonus meter moved from 434.15 to 506.05 credits used of 4,000. The increase was 71.90 credits. The signed work-order IDs are ENV-R01 through ENV-R06.
