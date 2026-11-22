# Platform CLI reference

Install the 0.4.0 runtime archive with Node.js 24. Use `--state-dir DIRECTORY` or `SUPERAGENT_STATE_DIR` when a command needs a Station. Automation receives JSON from state, policy and mission operations.

| Command | Purpose |
| --- | --- |
| `init --name NAME` and `serve` | Initialize a Station and open its Bridge and private console |
| `identity` and `pair --file PEER --pin FINGERPRINT` | Verify and pair peer identities |
| `package-key`, `package-build`, `package-inspect` | Sign, build and inspect exact package versions |
| `package-install --file PACKAGE --pin FINGERPRINT` | Cache a publisher-verified artifact |
| `package-approve --file POLICY` and `package-revoke --file POLICY` | Set or remove package scope for a project |
| `resource-policy --file CONFIG` | Set approved data labels and Station capacity |
| `worker-reside --file WORKER` | Activate a resident worker Passport for a package and project |
| `standby-allow --file POLICY` and `recovery --file POLICY` | Authorize the original owner and configure Lighthouse |
| `launch --file REQUEST [--wait]` and `schedule --file REQUEST` | Start or schedule a mission |
| `history`, `status --id ID`, `visits` | Inspect progress, routes, Visas, or recovery |
| `retry --id ID` and `cancel --id ID` | Resume a paused run or request cancellation |
| `export-run --id ID --out RECORD` | Export the signed run record |
| `verify-record --file RECORD --trust IDENTITIES` | Verify a run offline against independently confirmed fingerprints |
| `app-scaffold --out DIRECTORY` | Generate a reviewable application starter in a new directory |

An agent launch file is shaped as `{kind:"agent",protected:true,input:{ref,operation,project,input,initialState,budget}}`. `ref` is the exact reference returned by `package-inspect`. The nested `input` and `initialState` use the package schemas. `budget` can override `turns`, `seconds`, `transferBytes`, `modelCalls`, `inputTokens`, and `outputTokens`. Transfer limits apply to package and delegated payloads. The benchmark separately measures serialized Bridge and Lighthouse traffic, including protocol overhead. A schedule adds `interval` in seconds.

A package approval has `ref`, `publisherPin`, `project`, `owners`, `operations`, `commands`, `delegates`, `model`, `returns`, `snapshots`, and `holdAfter`. `owners` contains approved Station fingerprints. `model` is null or the model ID declared by the package. `returns` lists approved output fields or uses null for the declared whole output. `snapshots` opts into encrypted project portability. Set `holdAfter` to zero during ordinary use. The sample uses it to stop at an inspected committed checkpoint. Revocation needs `digest` and `project`. `worker-reside` needs `ref` and `project`. `resource-policy` needs a `data` array and integer `capacity`.

An offline verifier uses `{"stations":["..."],"lighthouses":["..."]}`. Confirm each fingerprint separately with its owner. The demo emits separate files populated from its sample identities. The runtime checks the custody chain, signed Visas, work orders, package references, and authorized final result. Save active state and package approvals during an upgrade from 0.3.0. Stop the Station and Lighthouse services, install 0.4.0, and restart with the existing state folders, TLS configuration and Bridge addresses. The installer adds package metadata alongside the existing signed profiles and records.
