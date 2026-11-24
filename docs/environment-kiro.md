# Connect the signed-in Kiro CLI

Install Kiro CLI and sign in with the Google account you authorized for reviews. Confirm the usage bucket through the Kiro account dashboard. The Environment uses Kiro's OAuth session and its ACP V3 process. Use `kiro-probe` to check the account provider, available models and selected model before dispatching a paid turn. [Kiro ACP V3](https://kiro.dev/docs/cli/v3/acp-migration/)

The probe file contains `executable` with the absolute Kiro CLI path and `model` with the exact model ID. The verified connection is saved to that Station. In Connections, open **Review with Kiro**. Enter the exact brief, model, and credit reservation. Review the proposal and select **Approve and run in Kiro**. You can see response updates, request cancellation, or reopen a saved work ID.

For direct CLI execution, the review file also contains `id`, `bucket`, `limit`, and `brief`. Set `timeoutMs` when a longer assignment needs more than the default two minutes. To use the same two-step approval as the console, use `kiro-review-preview` with `id`, `model`, `brief`, `limit` and optional `guidance`. Submit the signed preview through `kiro-review-submit`.

Use a unique work ID and record the allocation and a fresh usage observation in the signed Station budget. CLI reservation amounts are hundredths of a credit. Send the code or evidence you have reviewed for this turn. Review turns run in the Station's dedicated directory with discretionary tool approvals cancelled. The result is a signed, inspectable proposal for an operator to review and apply.

~~~text
superagent kiro-probe --state-dir STATION_STATE --file kiro-profile.json
superagent kiro-budget-status --state-dir STATION_STATE
superagent kiro-review-preview --state-dir STATION_STATE --file review-request.json --out approval.json
superagent kiro-review-submit --state-dir STATION_STATE --file approval.json
superagent kiro-review --state-dir STATION_STATE --file reviewed-work.json
superagent kiro-review-status --state-dir STATION_STATE --id WORK_ID
superagent kiro-review-cancel --state-dir STATION_STATE --id WORK_ID
~~~

Keep the signed work result with the patch review and test outcome. A resumed operator can inspect the original work ID. An interrupted turn remains marked for reconciliation and its credit reservation is retained. Reconcile the account's actual posted charges before releasing outstanding capacity. A reservation is an operator allocation. Kiro's own metering determines the charge.

## Environment preview contributions

Kiro work orders ENV-C01 and ENV-T02 ran on Claude Opus 5.5 through the signed-in CLI with the approved Ponytail guidance. ENV-C01 returned the Codex JSONL transport and 21 tests in `fc0d5d6`. Codex integrated the transport, tightened output and environment bounds, and wired the review into the console and CLI. The original 21 tests passed. The installed Windows console completed an actual subscription-backed review and replayed the same signed result under its original review ID.

ENV-T02 proposed the loopback provider outage workload in `845fe7f`. Its original test failed because it did not initialize a real Station and used incompatible SDK calls. Codex adapted the fixture to the installed SDK. The adapted test exposed that CLI batch previews could miss models loaded by the running Station. The fixed preview reads the Station's signed live offer. The verified outage test leaves independent work intact and completes the recovered branch with one model-fixture invocation under the original Passport.

ENV-V01 wrote the Node test evidence parser and ten focused tests in `a746538`, integrated in `9b6a635`. All ten passed. The installed preview.9 release verification team used this parser for the actual Windows and Ubuntu test logs and produced independently verified findings under four distinct Passports.

ENV-W01 used Claude Opus 5.5 to implement the signed review approval boundary in `cbddc44`, integrated in `99aaa2f`. All eight focused checks passed. The installed preview.10 Windows console approved a Claude Haiku 5.5 work order under the verified Google bonus account, denied a modified preview, and reopened the same signed review after restarting the Station. The account reading increased by 0.02 credits for the installed check.

ENV-T03 used Claude Opus 5.5 to write inventory reconciliation against verified findings. The original helper and 32 passing checks are in `e003803`. Codex aligned the shard type with the package's numeric schema, rejected sparse input, and built the two-Station verification.

ENV-I05 used Claude Opus 5.5 to implement current evidence support and supply eight tests. Codex integrated the engine and adapted the tests to the existing context interface in `82d3015`. The focused gate passed 75 checks, including older signed-record behavior and tests for pinned intent and malformed stored support. The before and after readings for the two work orders were 425.78 and 434.15 credits used of 4,000.
