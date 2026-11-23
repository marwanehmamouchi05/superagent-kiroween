# Creator 1.3.1 verification and catalog follow-up

The private installable release was built from 86a06c70062e467fe9f3a6685ee4774e4c4710b9. Its archive is dist/private-release/superagent-station-1.3.1.tgz. SHA-256 b81e8fe396b8183fff106e360e75ca5c4f54c4341866ffeb7f4b00510c7f72b0. The branch codex/superagent-creator also carries the later research and test source. The 1.3.1 archive was retained as tested.

## Installed verification

| Check | Result | Evidence in dist/private-release/evidence-1.3.1 |
| --- | --- | --- |
| Windows 11 Pro x64, Node.js 24.19.0 | 318 passed, one POSIX-only skip | windows-tests.txt |
| Ubuntu 24.04.5 LTS x64, Node.js 24.19.0 | 319 passed | ubuntu-tests.txt |
| Upgrade from 1.2.0 on each OS | Preserved Station identity, approval, project, and the original in-progress mission | creator-upgrade-windows.json and creator-upgrade-ubuntu.json |
| Installed workspace in Edge | Built and installed a BM25 package and inspected its signed eligible Station and exact source | creator-console.json |
| Cross-OS outage and offline verification | The Ubuntu active process stopped after a committed checkpoint. The Windows standby resumed and completed mission 59ce853d-eedd-45d9-9266-93d8b03df918 with the same Passport and one native revision. The returning active Station was fenced. | creator-mixed-evidence.json, creator-mixed-record.json and creator-mixed-trust.json |
| Local model learning and rollback | One CPU model call used 129 input and 24 output tokens, zero paid. A related held-out run reused the approved skill with zero calls. The version was rolled back. | creator-local-model.json |
| Signed repair experiment | Three bounded changes were checked independently. One signed candidate passed and its exact change passed 17 planner tests in a detached checkout. | creator-repair.json, creator-repair-ubuntu.json and ../evidence/creator-repair-planner-tests.txt |
| Kiro parallel research tests | 32 passed on Windows and 32 on Ubuntu, including the simulated adverse cases | kiro-parallel-windows.txt and kiro-parallel-ubuntu.txt |

The owner, standby, and Lighthouse ran on Windows. The active Station ran in an Ubuntu VirtualBox guest over pinned local SSH forwards. Both operating systems ran on one laptop. The recovery trace contains 2,988 transferred bytes with the package already cached. The cross-OS checkpoint and fencing checks are verified. An outage involving independently powered machines remains pending.

The installed Creator generates typed, signed phrase-classification and document-retrieval packages. It can request clarification, measure operator-supplied examples, reuse approved skills, and propose a bounded planner source repair. The repair and promotion paths keep the owner in control of the accepted versions.

## Catalog evidence

The catalog-evaluation.json index contains all 299 original IDs at research source dae52b15d42977da97be0b986fcc1f4b4c2a1234. 124 have executable evidence, including 46 measured experiments, 47 bounded surrogate experiments, 15 installed feature checks, and 16 narrow installed checks. 139 need a method-specific experiment. Seventeen have theoretical assessments and 19 require apparatus. The base reports and additions retain raw timings, contrary cases, and fixture digests.

- The installed search fixture favored BM25 over distinct-term overlap, 5/6 to 1/6. A later approved-library trial compared the shipped BM25 against an actual CPU MiniLM encoder. On 14 held-out queries, BM25 matched the first record 7 times, dense retrieval 13, and fusion 11. All three matched the six exact queries. Dense retrieval found 7 of the 8 paraphrases, compared with one for BM25. All three abstained when no current procedure was approved. The pinned model took 23,046,789 bytes. The measured cold load plus index took about 329 ms. This small English trial supports a second trial of the dense profile. The ranking transport and deployment cost differ by method. The shipped release uses BM25 or term overlap. The earlier run indexed the full synthetic corpus before filtering at query time. The final comparison indexes only approved, current documents and preserves both runs. [MiniLM model artifacts](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/tree/855bcf54d21334332f75db10bdd48970ff0ef547) · [ONNX Runtime CPU execution](https://onnxruntime.ai/docs/api/python/api_summary.html)
- OpenNARS revised one claim correctly in all four independent-evidence fixtures. Latest observation matched one fixture. This tests a scoped reasoning primitive on Ubuntu. [OpenNARS for Applications](https://github.com/opennars/OpenNARS-for-Applications/tree/dc4efd0abd520cdb79bf53bfa3c285ebb24f2e8a)
- The fixed rule passed 70 of 72 later synthetic scheduling outcomes. A fitted decision tree passed 64, a random forest 65, and incremental Gaussian Naive Bayes 62. The deterministic eligibility check denied all unapproved actions before scoring. The training artifacts preserve the exact validated corpus, separated splits, proof hashes, smoke run, and seven fail-closed checks.
- In three held-out backup selections, typed rules passed all three. On the same fixed Qwen2.5-0.5B weights the single-call, revise, learned-text, and same-model debate variants scored 1, 1, 2, and 1 respectively. These three controlled cases favor deterministic selection for the task and preserve the model failure cases.
- Kiro's six checkpoint traces favored nested state tracking, 6/6 versus 3/6. Its typed affordance probe returned no ungranted command in six cases. A simplified drift detector found a gradual shift and reacted more slowly to abrupt changes. Quorum and disagreement probes document when more independent evidence is required, including missed agreement errors and cases that could not reach a quorum.

## Kiro contribution record

Claude Opus 5.5 in the signed-in Kiro IDE authored the recipe compiler and focused tests at e5798d1 and the original five cognitive probes at 2d132de. Three dedicated chats then authored the parallel probes and tests with explicit file ownership. Codex reviewed native edits and independently executed the committed checks.

| Kiro assignment | Commit | Probes | Tests on each OS | Session estimate |
| --- | --- | ---: | ---: | ---: |
| Planning and verification | 94b04e4 | 5 | 6 | 29.77 |
| Uncertainty and monitoring | 589eae9 | 6 | 15 | 2.26 + 33.09 |
| Distributed coordination | 69188a3 | 6 | 11 | 29.58 |

On 2026-11-23 the bonus meter moved from 297.72 to 392.45 of 4,000 during these parallel sessions, an observed increase of 94.73 credits. The 94.70 sum is Kiro's per-session estimate. The account showed 3,607.55 bonus credits remaining at the last check.

## Reproduce

Set ARCHIVE to the exact local archive above and install into a new directory. On Windows PowerShell use the following.

~~~powershell
$repo = 'C:/Users/marwa/OneDrive/Documents/ChatGPT/kiro-creator'
$archive = Join-Path $repo 'dist/private-release/superagent-station-1.3.1.tgz'
$prefix = Join-Path $env:LOCALAPPDATA 'SuperAgent/Creator131'
$station = Join-Path $prefix 'station'
npm install --prefix "$prefix" --offline --ignore-scripts "$archive"
$sa = Join-Path $prefix 'node_modules/.bin/superagent.cmd'
& $sa init --state-dir "$station" --name 'Creator Station'
& $sa creator-setup --state-dir "$station"
& $sa serve --creator --state-dir "$station" --port 0
~~~

On Ubuntu set ARCHIVE to the transferred archive's absolute path.

~~~bash
prefix="$HOME/superagent-creator-131"
station="$prefix/station"
npm install --prefix "$prefix" --offline --ignore-scripts "$ARCHIVE"
sa="$prefix/node_modules/.bin/superagent"
"$sa" init --state-dir "$station" --name 'Creator Station'
"$sa" creator-setup --state-dir "$station"
"$sa" serve --creator --state-dir "$station" --port 0
~~~

Run the packaged checks from the new node_modules/superagent-station directory on each OS. Set BEFORE to a clean installed 1.2.0 package directory, AFTER to the corresponding 1.3.1 directory, and EVIDENCE to a path containing the signed evidence files. Use newly named output files for subsequent trials.

~~~bash
node --test --test-concurrency=1
node scripts/creator-upgrade-verification.mjs --before "$BEFORE" --after "$AFTER" --out new-upgrade.json
node scripts/creator-repair-verification.mjs --out new-repair.json
node src/operator-cli.js verify-record --file "$EVIDENCE/creator-mixed-record.json" --trust "$EVIDENCE/creator-mixed-trust.json"
~~~

Run the Kiro-specific regressions from the follow-up source checkout, or overlay the six committed research files into an isolated copy of a clean 1.3.1 installation. Its runtime and dependencies are the installed release.

~~~bash
node --test --test-concurrency=1 test/kiro-planning-probes.test.js test/kiro-uncertainty-probes.test.js test/kiro-distributed-probes.test.js
~~~

Run the combined index from that checkout. The following is the PowerShell command. The required files are beside the index. Catalog baseline reproduction and model and repair verifier options are covered in [Creator's operator guide](creator.md).

~~~powershell
$e = 'dist/private-release/evidence-1.3.1'
$revision = (git rev-parse HEAD).Trim()
node scripts/catalog-followup.mjs --base "$e/catalog-windows.json" --ona "$e/catalog-ona-ubuntu.json" --adaptive "$e/adaptive" --local-reasoning "$e/catalog-local-reasoning.json" --memory "$e/catalog-memory-approved.json" --probe-group planning --probe-group uncertainty --probe-group distributed --commit "$revision" --out "$e/catalog-reproduced.json"
~~~

Use the pinned MiniLM weights and tokenizer with Python 3.13, ONNX Runtime 1.23.2 and Tokenizers 0.22.2 to reproduce the dense trial. Set SDK to the shipped sdk/index.js absolute path and MODEL and TOKENIZER to the verified files. Use the saved adaptive evidence as input to the gate test. The Python gate test runs without fitting.

~~~bash
node scripts/catalog/memory-lexical.mjs --sdk "$SDK" --fixture fixtures/creator-retrieval-evaluation.json --out new-lexical.json
python -B scripts/catalog/memory-retrieval.py --fixture fixtures/creator-retrieval-evaluation.json --lexical new-lexical.json --model "$MODEL" --tokenizer "$TOKENIZER" --out new-dense.json
python -B scripts/catalog/verify-adaptive-gates.py --folder "$EVIDENCE/adaptive" --out new-gate-replay.json
~~~
