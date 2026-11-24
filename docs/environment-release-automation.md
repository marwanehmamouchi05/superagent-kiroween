# Run the release verification team

The verification runner uses the public SDK from the installed release. It creates four SuperAgents with separate Passports. Each has one approved check for the artifact, Windows suite, Ubuntu suite, or signed recovery evidence. The runner verifies the four findings before signing the combined report. The verification batch uses zero model calls.

Run the following from the Environment integration worktree on the Windows verification host.

```powershell
node scripts/verify-environment-batch.mjs --profile PATH_TO_APPROVED_VERIFICATION_PROFILE
```

The profile is a local JSON file. Set these fields.

| Field | Value |
| --- | --- |
| `installed`, `archive`, `sha256` | Installed `superagent-station` package directory, corresponding archive, and its pinned SHA-256 |
| `stateDir`, `report` | Dedicated verification Station state and a new signed report path |
| `minimumTests` | The expected minimum number of tests for that exact package |
| `windowsLog`, `windowsUpgrade` | New Windows suite log path and existing signed upgrade evidence from `creator-upgrade-verification.mjs` |
| `ubuntuLog`, `ubuntuUpgrade` | Original Ubuntu suite log and signed upgrade evidence |
| `teamDir` | Windows and Ubuntu team evidence directory with `record.json`, `review-record.json`, `trust.json`, and `evidence.json` |

Use absolute file paths. The Windows job runs `node --test --test-concurrency=1` from the installed package. With `ubuntuRetry` configured, the Ubuntu job can start the suite on the authorized guest when the original log is absent or records a failed run. Supply its absolute SSH `executable`, private `key` path, `knownHosts` path, `port`, remote `node` and `installed` paths, and a new local `log` path. The connection uses the loopback endpoint and the pinned host key. The remote command checks the installed version before running the suite. The jobs share one execution slot on the verification Station.

The runner preserves raw logs and completed exit records. A repeated request for the same version and archive can use a completed log with a matching digest. If a log lacks a completion record, inspect the original test process and output before choosing a fresh log. The combined report preserves pass, skip, timeout, and failure results and is marked unsuccessful if any check fails.

Kiro ENV-V01 wrote the test-report parser and its focused tests. The parser requires a contiguous Node.js 24 test summary with all counters and rejects duplicate, incomplete, oversized, and contradictory evidence. Run the independent parser checks with `node --test test/environment/node-test-summary.test.js`.
