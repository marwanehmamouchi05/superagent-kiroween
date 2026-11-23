# Connect the signed-in Kiro CLI

Install Kiro CLI and sign in with the Google account you authorized for reviews. Confirm the usage bucket through the Kiro account dashboard. The Environment uses Kiro's OAuth session and its ACP V3 process. Use `kiro-probe` to check the account provider, available models and selected model before dispatching a paid turn. [Kiro ACP V3](https://kiro.dev/docs/cli/v3/acp-migration/)

The probe file contains `executable` with the absolute Kiro CLI path and `model` with the exact model ID. The review file also contains `id`, `bucket`, `limit`, and `brief`. Set `timeoutMs` when a longer assignment needs more than the default two minutes. Use a unique work ID and record the allocation and a fresh usage observation in the signed Station budget. Amounts are hundredths of a credit. The reviewed brief contains the code or evidence you intend to send to the selected account. Review turns run in the Station's dedicated directory with discretionary tool approvals cancelled. The result is a signed, inspectable proposal for an operator to review and apply.

~~~text
superagent kiro-probe --state-dir STATION_STATE --file kiro-profile.json
superagent kiro-budget-status --state-dir STATION_STATE
superagent kiro-review --state-dir STATION_STATE --file reviewed-work.json
superagent kiro-review-status --state-dir STATION_STATE --id WORK_ID
superagent kiro-review-cancel --state-dir STATION_STATE --id WORK_ID
~~~

Keep the signed work result with the patch review and test outcome. A resumed operator can inspect the original work ID. An interrupted turn remains marked for reconciliation and its credit reservation is retained. Reconcile the account's actual posted charges before releasing outstanding capacity. A reservation is an operator allocation. Kiro's own metering determines the charge.
