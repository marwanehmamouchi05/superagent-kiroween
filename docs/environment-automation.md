# Operate an Automation workflow

Automation runs approved read, create, and Dot steps in a Station. Each run keeps the approved workflow revision and its verified results. Connections belong to the Station owner. Dots keep their own mission ID, package approval, Visa, and recovery settings.

## Connect accounts

Start the Station with the account credential references available in its environment. Use a different `SUPERAGENT_ACCOUNT_` variable for each credential, supplied by your operating system's secret launcher. Enter the variable name in Automation. The Station uses the corresponding value as a bearer token for the exact collection URL. Account and workflow files contain the variable name or approval digest and no bearer value.

The JSON record adapter reads `GET {collection}/{record-key}`. Configure fixed approved scalar fields and their SDK schemas. Create on an approved account uses `PUT` with `If-None-Match: *` and a stable `Idempotency-Key`. The service must support conditional creation for that collection and immediately readable results. The Station confirms a create by reading the same record and matching the projected fields. An existing record with different approved values blocks the run for review. Use HTTPS for remote accounts. Local verification services may use loopback HTTP.

In **Automation**, approve each account and provide a known record to test its connection. Revoking a connection blocks further access on workflows pinned to that account. To move to a new account revision, review and approve the workflow again.

## Approve and run

- Create a workflow and choose Manual, Interval, or Named event.
- Choose the source account and exact fields to return. Select a destination when the workflow should copy those values and optionally add an approved Dot.
- Review the actions and approved fields. Approve the revision, then run it or activate its trigger.
- For an event, deliver its durable record key. A repeat of the same event on the same workflow returns the original run.
- Open Run history to see approved output, a child mission ID, or the reason a step is blocked. Retry after resolving the blocker. If an account response was lost after a write, the retry checks for the committed record first.

The runner only begins one automation step at a time per Station profile. Scheduled work stays pinned across edits and restarts. Missed intervals coalesce into one dispatch when the Station is available. Deactivating an interval or event stops new dispatches. Cancellation reconciles an in-flight write or Dot before it settles.

## Use the CLI

Use the same private Station profile with `--state-dir STATION_STATE` for account, workflow, and run commands.

~~~text
superagent automation-account-approve --file account.json --state-dir STATION_STATE
superagent automation-account-test --file account-test.json --state-dir STATION_STATE
superagent automation-preview --file plan.json --out reviewed.json --state-dir STATION_STATE
superagent automation-approve --file reviewed.json --state-dir STATION_STATE
superagent automation-activate --file activation.json --state-dir STATION_STATE
superagent automation-event --file event.json --state-dir STATION_STATE
superagent automation-list --state-dir STATION_STATE
superagent automation-export --id RUN_ID --out receipt.json --state-dir STATION_STATE
superagent automation-verify --file receipt.json --pin OWNER_FINGERPRINT
~~~

Approval, manual launch, activation, and deactivation use the exact workflow revision. The activation file contains `id` and `revision`. An event file contains `id`, `name`, and `key`. For example, a source read can use `"record": { "event": "key" }`. A create value can bind through `{ "from": "read", "field": "order" }` when the earlier step approved a compatible field. The console download and CLI export contain the same signed payload. Independently verify the owner fingerprint before checking the receipt. A child Dot receipt can be exported and verified through the existing mission commands.

Run the installed automation regressions with `node --test --test-concurrency=1 test/environment-automation.test.js` from the package directory. The tests use two independently authenticated loopback accounts, interrupt a write acknowledgment, restart the Station, and verify the pinned workflow and Dot receipts. The controlled account protocol tests do not require customer credentials.

For the console regression, run `node scripts/verify-environment-console.mjs --playwright PLAYWRIGHT_MODULE --channel chrome --out NEW_EVIDENCE.json` with a local Playwright installation. The check configures two accounts, approves and runs a workflow through the console, downloads and verifies its signed receipt, and measures overflow at two widths.
