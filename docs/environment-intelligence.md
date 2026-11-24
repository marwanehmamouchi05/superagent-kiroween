# Environment intelligence foundation

This engineering milestone starts at Creator 1.3.1 and retains the prior 299-method evidence index. The Environment integration profile distinguishes the existing lexical path, the BM25 comparison, and an optional approved local semantic encoder. Rankers use only current, readable project entries. Authoritative intent and decisions retain priority, and the signed continuation carries its exact selected profile and project revision.

## Use the local encoder

Install the Environment package with Node.js 24. Prepare an operator-approved Python environment with ONNX Runtime 1.23.2 and Tokenizers 0.22.2. Obtain the pinned CPU MiniLM model and tokenizer and use their verified SHA-256 values below. The Python process automatically checks both files before each uncached inference. It uses CPUExecutionProvider with one thread. [Pinned MiniLM artifacts](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/tree/855bcf54d21334332f75db10bdd48970ff0ef547)

| Artifact | SHA-256 |
| --- | --- |
| onnx/model_quint8_avx2.onnx | b941bf19f1f1283680f449fa6a7336bb5600bdcd5f84d10ddc5cd72218a0fd21 |
| tokenizer.json | be50c3628f2bf5bb5e3a7f17b1f74611b2561a3a27eeab05e5aa30f411572037 |

Supply a local profile JSON with absolute python, model, and tokenizer paths. The optional dependencies field points at a reviewed absolute Python dependency directory. The profile and credentials are owned by the Station operator. The encoder receives candidate text through a local process pipe. It caches numeric results for the exact admitted inputs within one configured process. Large evidence sets can use the established keyword profile or a smaller approved project scope.

Start the normal console with the profile and select Local semantic in the Project context continuation form. A direct CLI project-context or project-handoff request can select workspace-minilm-v1 through selection.profile and pass the same --semantic-profile file.

## Verified evidence

The Windows source baseline passed 350 tests with one platform-only skip. In an independent comparison of 14 held-out approved-procedure queries, keyword retrieval found 8 of 14, the BM25 candidate 6 of 14, and the local semantic profile 13 of 14. The cached benchmark recorded a median first semantic lookup of about 514 ms and a median identical repeat of about 3.4 ms. The benchmark made zero paid generative model calls. The result is evidence for those fixtures and that laptop. The keyword profile is the default. The BM25 comparison remains available for reproducing the experiment.

The native Kiro IDE ran Claude Opus 5.5 for the relevance module and focused tests. Codex independently checked the scores and corrected one test constant to its documented value of ln(2) × 22/31. The implementation and evaluation inputs retain their original expected behavior.

On the clean `1.4.0-foundation.1` package, Windows passed 370 tests with one platform skip. Ubuntu initially passed 369 with two recovery timeouts during concurrent validation. The two affected test files passed all five checks in a separate run. The full records preserve both results. Node.js 24.19.0 ran on Windows 11 and the Ubuntu 24.04.5 VirtualBox guest.

Installed Creator learned a recipe with one local Qwen call using 129 input and 24 output tokens. It then completed held-out work using the approved recipe with zero model calls. The standalone model-free recovery check stopped the Ubuntu Station after its committed build checkpoint. The Windows standby completed the original mission, the restarted Ubuntu Station was fenced, and offline verification accepted the signed result with one recovery hop. Windows hosted the owner, standby, and Lighthouse. The guest shared the same laptop's power supply.

Kiro also wrote the signed continuation retry logic and ten focused tests in ENV-I03, integrated in `0477d2e`. Kiro's ACP transport and tests in ENV-I02 were preserved at `7d9d0f7` and integrated in `ea06be2`. The live CLI review ENV-I04 diagnosed the delayed rejection fixture. The integration passed 67 transport, budget and continuation checks on Windows. The independent evidence for test failures, fixes, native Kiro edits and the live review is retained with the private release artifacts.

## Retain verified mission findings

In Activity, open a completed agent mission and choose **Save finding to project**. The review shows the fields returned under that run's approved scope. Choose the original agent, the original mission, or the shared project for visibility. The Station verifies the receipt, binds the selected fields to its original Passport and request, and records the mission ID and receipt digest in the context entry. The same approved publication can be reapplied after a restart without creating a duplicate. Retrieval applies the existing scope and context budget to these entries.

Use `project-finding-preview --file request.json` through the CLI with `projectId`, `sourceRun`, `fields`, and `scope` set to `agent`, `mission`, or `project`. To approve it, use `project-finding-approve --file approval.json` with `projectId` and the signed `preview` returned by the first command.

## Keep derived evidence current

When recording project evidence through `project-entry`, the owner can include a `support` field under `entry`. For example, `"support": [["catalog-check", "integrity-check"], ["independent-restore"]]` keeps the evidence current while both checks in the first group are current or while the independent restore is current. Cite entry IDs that already exist in the same or a wider readable scope. Each evidence entry can carry up to four alternatives with up to four IDs in each.

Record a correction with `supersedes` set to the corrected ID. The Station reevaluates dependent evidence before preparing context or a new continuation. An invalidated conclusion disappears from selection while its signed entry stays in project history. To use the replacement as a premise, record new evidence citing the replacement ID. Ordinary `links` still provide references. Retain a state backup when upgrading so a previous runtime can reopen its matching state.

The benchmark uses 20 synthetic histories across five dependency patterns. It compares both lexical profiles over matched histories, checks the documents sent to the ranker, and reopens a signed handoff in a fresh CLI process. A supplied `--legacy-package` directory tests reading project state created by the earlier installed release. The run uses no generative model.

~~~text
node scripts/verify-environment-context-support.mjs --out NEW_DIRECTORY --legacy-package PRIOR_INSTALLED_PACKAGE
~~~

Run these checks from the installed package directory. Use a new output name for each benchmark.

~~~text
node --test --test-concurrency=1 test/environment-intelligence.test.js test/workspace-context-relevance.test.js test/kiro-budget.test.js
node scripts/environment-intelligence-benchmark.mjs --semantic-profile LOCAL_PROFILE.json --out NEW_RESULTS.json
~~~

## Kiro budget accounting

The production CLI exposes kiro-budget-status and kiro-budget-update. The signed Station ledger represents credit amounts as hundredths of a credit. An opening record establishes a single account bucket and an additional allowance. Work orders take stable reservations. Delayed or duplicate account readings cannot silently release outstanding credits. An operator reconciles posted work orders against the account's confirmed increase. The ledger stops new admissions when usage is stale or the reserve exceeds the approved allowance. A fresh reading from the same account is needed before more paid work.

The authorized run opened at 392.45 used out of 4,000 bonus credits, with an additional allowance of 2,000. Track the account's settled usage separately from estimates during ongoing work.
