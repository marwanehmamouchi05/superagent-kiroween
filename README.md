# SuperAgent 2.0

Start with the [plain-language guide](docs/start-here.md) to choose a job, create an agent with your usual AI, and understand what happens when the work moves. The [standalone Station guide](docs/workspace-install.md) covers installation, a headless Airport, and pairing through the Bridge. The [Kiroween Resurrection quickstart](docs/kiroween-resurrection.md) uses this runtime.

The [quality verification guide](docs/kiroween-quality.md) reproduces a hard-stop recovery, an Airport admission refusal, the database restore and the browser acceptance checks.

The [goal planning guide](docs/goal-planning.md) covers signed action models, adaptive execution, and saved goal previews.

A SuperAgent carries its approved executable controller, Passport, mission checkpoint, completed work, and signed custody history between Stations. The source saves its departure before releasing the capsule. The destination independently admits the capsule, then executes the transferred controller under its own Visa. A resident uses a separate standing Residence and Governor grant.

The Station runs on Node.js 24. Jobs can use the built-in deterministic model or approved local or remote inference.

Try the [human Creator guide](docs/creator-quickstart.md) or the [SDK guide for coding assistants](docs/creator-sdk-for-assistants.md). Use [Customize](docs/workspace-design.md) to put your own workspace on the Station.

## Operator release

[Build a SuperAgent with Creator](docs/creator.md) covers task-specific build briefs for a developer or LLM, verified package review, learned recipes, and the catalog benchmark commands. It includes SDK entry points for typed programs, hierarchical plans, native app hosts, and multi-Station work.

Version 0.4 adds publisher-signed agent packages, a WebAssembly controller sandbox, scoped cooperation between agents, a native application SDK, and resource-aware routing and recovery. The installed sample builds independent agent packages and runs them through an editable project notebook. [SDK and app integration](docs/platform-sdk.md) · [CLI reference](docs/platform-cli.md) · [Platform demo and benchmarks](docs/platform-demo.md)

Run `npm run package` to produce the installable archive and its SHA-256 in `dist`. The operator console builds and schedules signed mission revisions from catalog, SQLite restore, and library search capabilities. Stations use scoped Visas and protected checkpoints for the approved steps. The release includes an offline verifier for signed run records and the standalone Station commands. [Operator guide](docs/operator-guide.md) · [Kiroween quickstart](docs/judge-quickstart.md) · [Release notes](docs/release-notes.md)

## Verify locally

```powershell
npm test
```

The tests cover unavailable source state, signed multi-hop custody, return after Visa expiry, a changed admission decision, model settlement, carried tools, and a saved checkpoint restored through the Lighthouse. The Airport rejects modified controller and suitcase bytes inside otherwise valid, sender-signed encrypted capsules.

## Run the backup routing demo

```powershell
node scripts/backup-routing-demo.mjs --interactive
```

Open the live view URL printed in the terminal. Once it shows three signed offers, press Enter in the terminal to take the preferred archive offline. The same SuperAgent visits the catalog and returns home with a signed manifest. It tries the preferred copy, records the failed connection, then requests a Visa from the mirror. The mirror grants local verification of one backup and a signed match result. The live view shows the current Station, the route history, the permitted action, and the signed result. Press Enter again to close the view and all demo listeners.

Use `--normal` to verify the preferred copy with both archives online, `--offline` for the automated outage, `--decline` for an admission refusal, or `--mismatch` for a corrupted preferred copy. Each run uses four independent Station identities and Bridge listeners on loopback, temporary state, and a synthetic compressed project backup. The archive hashes its own file. The sample uses zero model calls. The terminal's `RESULT` record includes the original Passport, signed custody hops and Visas, and signed findings for inspection.

### Run a mission with configured Stations

The home Station and each provider use their own state directory and approved folder. Run each provider with `bridge-listen --state-dir <state> --folder <folder> --backup-policy <policy>`. The home Station runs an ordinary Bridge listener for the approved returns. Use the `identity` command to obtain the Station fingerprint and verify it with the owner.

The trusted Station file is an array of objects with a verified `pin` and a Bridge `endpoint`. The home Station runs the mission with this file and the project ID.

```text
node src/cli.js backup-find --state-dir <home-state> --folder <home-folder> --project <project-id> --trusted <trusted.json> --events
```

Each provider policy names its `project`, `operation`, approved `owners` (home Station pins and return Bridge endpoints), and Visa duration in `minutes`. A `catalog` lists `backups` with a `backupId`, expected SHA-256 under `expected`, and preferred Station fingerprints under `copies`. A `verify` policy lists trusted catalog fingerprints under `catalogs`, archive mappings as `archives` with `backupId` and an owner-approved relative `file`, and `report` set to `match-only` or `match-and-digest`. Each provider uses the existing Station visit slot for one admitted mission. The verifier streams regular files up to 512 MiB in its approved folder.

The mission checkpoint records the selected Stations, refusals, signed Visas, and findings. If a capsule was prepared and delivery is uncertain, rerun the same command with the same Station and trust file. The agent stays fenced until the Bridge returns the receipt or a signed closure for that capsule.

## Move between Stations with a capsule file

Use the same Station release on both devices. Prepare a directory for the Station and transfer records on each device.

```powershell
$travel = Join-Path $env:LOCALAPPDATA 'SuperAgent\travel-1'
New-Item -ItemType Directory -Path $travel -Force | Out-Null
$state = Join-Path $travel 'station'
```

**On Station A**, create the resident, process the first note, and export its Passport.

```powershell
node src/cli.js start --state-dir $state --max-steps 0
node src/cli.js resume --state-dir $state --max-steps 1
node src/cli.js inspect --state-dir $state
node src/cli.js passport --state-dir $state --out (Join-Path $travel 'passport.json')
```

Transfer `passport.json` to B and confirm A's Station fingerprint via a trusted channel. **On Station B**, issue a Visa for the approved visitor folder.

```powershell
$sourcePin = Read-Host 'Verified fingerprint from Station A'
node src/cli.js visa --state-dir $state --folder fixtures/visitor-notes --passport (Join-Path $travel 'passport.json') --pin $sourcePin --out (Join-Path $travel 'visa.json')
```

Transfer `visa.json` to A and verify B's Station fingerprint. **On Station A**, seal the controller and checkpoint to B. A saves the departure record before it writes the capsule.

```powershell
$destinationPin = Read-Host 'Verified fingerprint from Station B'
node src/cli.js depart --state-dir $state --visa (Join-Path $travel 'visa.json') --pin $destinationPin --out (Join-Path $travel 'capsule.json')
node src/cli.js inspect --state-dir $state
```

Transfer the encrypted `capsule.json` to B. **On Station B**, admit and resume the agent.

```powershell
node src/cli.js arrive --state-dir $state --folder fixtures/visitor-notes --capsule (Join-Path $travel 'capsule.json')
node src/cli.js resume --state-dir $state --folder fixtures/visitor-notes
Get-Content -LiteralPath 'fixtures/visitor-notes/REPORT.md'
```

The agent ID, mission ID, and controller digest follow the visitor. The source remains suspended after departure.

## Deliver directly through the Bridge

Run `bridge-listen` for an existing Station with its approved `--folder` and model profile. A receiving listener on another device uses `--host <bind-ip> --port <port> --cert <certificate> --key <private-key>` and an HTTPS origin that the sender trusts. The default listener binds to `127.0.0.1` on port 23119.

### Host several SuperAgents on one device

Give each SuperAgent its own Station state directory and approved workspace. Create the separate receiving identities and issue each Visa against the intended Passport. To serve them on one address, put the existing Stations in an operator-owned JSON file and run `node src/cli.js bridge-listen --stations <file>` with the usual listener and model options.

```json
[
  { "stateDir": "./librarian-station", "folder": "./library" },
  { "stateDir": "./guard-station", "folder": "./audit-logs" }
]
```

Relative paths resolve beside that file. Each path must be an existing, disjoint directory. Use the same Bridge origin for each departure and the receiving fingerprint printed by that agent's Visa. Each inbox verifies and acknowledges its own visits under its own lock. Run the approved job for each agent separately with its own `--state-dir` and `--folder`.

An entry can set `"model": { "mode": "local", "envPrefix": "LIBRARIAN_MODEL" }`. The Bridge reads `LIBRARIAN_MODEL_ENDPOINT`, `LIBRARIAN_MODEL_NAME`, and `LIBRARIAN_MODEL_DIGEST` from its environment. Use `remote` with the corresponding API key environment variable or `fixture` for the built-in model. Entries without a model use the listener's CLI model settings.

### Send and receive

After exchanging the Passport and Visa, the source runs `depart --visa <file> --pin <receiver-fingerprint> --bridge <origin>`. The sender verifies the receiver's Station signature before preparing the departure. The receiver applies its existing Visa, Airport, and custody checks, then signs a receipt for the persisted arrival. Run `resume` or the approved job command on the receiving Station to start work.

For an approved home return, use `return --bridge <home-origin>`. The visitor verifies the home Station from its signed arrival record. A new direct departure saves the verified Bridge origin with the sealed capsule. After a connection drop or restart, `bridge-send` can retry that capsule using the saved origin. Supply `--bridge <origin>` if the address changed or the departure used a capsule file. Add `--wait` to return or retry when the receiving Bridge is temporarily unavailable. A recorded delivery can be acknowledged again, and the sender stores the verified receipt. Older departures without a saved receiver key can supply the original `--visa`.

### Resolve an interrupted visit

The source's `inspect` shows the capsule's transfer ID and whether the Station has a verified delivery receipt or has reclaimed a closed visit. Run `bridge-resolve` with the saved Bridge origin or supply `--bridge <receiver-origin>` to ask for the outcome without delivering the capsule again. An already-recorded arrival yields a receipt and keeps the source suspended. An unused offer can close when its Visa expires. Add `--wait` to wait for the receiving Bridge and a final outcome.

The receiving Station records the closure before it signs the response, so later copies of the capsule cannot use that Visa. The source checks the receiver's closure against the exact Visa, Passport, and Station keys before restoring its original authority. It keeps the same checkpoint. Run the usual `resume` or approved job command to continue.

The receiving owner can also run `visa-close --folder <approved-folder> --out <closure-file>` to close an unused offer early. Carry that record to the source and run `bridge-resolve --closure <closure-file>`. An older departure without a saved receiver key can supply its original `--visa`. A source that lacks a receipt or a signed closure stays suspended while the receiving Station is unavailable.

## Resume a resident at Windows sign-in

After granting a standing Residence, preview its optional sign-in task for the Governor's approved folder.

```powershell
.\scripts\Register-Residence.ps1 -StateDir $state -Folder .\fixtures\project-notes -WhatIf
```

To opt in, run that command without `-WhatIf`. The helper verifies the standing Residence, Governor folder, checkpoint, and model profile. Its task runs under the current Windows user and uses the resident's mission, log watch, or program job. Task Scheduler shows a separate `SuperAgent-Resume-<station-id>` entry for each registered resident.

Use `-Model Local` or `-Model Remote` and make the approved inference configuration available in the sign-in user's environment. Configure the corresponding program adapter or local model server to start when needed. The resident waits for temporarily unavailable inference, programs, or Lighthouse service before continuing its approved work.

## Resume a resident on Linux

Preview the resident's systemd user unit with `node scripts/Register-Residence.mjs --state-dir <state> --folder <folder>`. Add `--local-model` or `--remote-model` and `--env-file <file>` when the resident needs a saved model configuration. `--apply` enables the unit under the resident's user account. It verifies the grants again when it starts. A user manager starts at sign-in or at boot if the operator has enabled lingering for that user. [systemd loginctl documentation](https://www.freedesktop.org/software/systemd/man/latest/loginctl.html#enable-linger%20%5BUSER%E2%80%A6%5D)

## Inference

The default fixture model runs without a model account. For a remote model, configure `SUPERAGENT_MODEL_ENDPOINT` with an approved HTTPS Chat Completions URL, `SUPERAGENT_MODEL_NAME`, and `SUPERAGENT_MODEL_API_KEY` in each Station's environment. A cloud provider or another computer can serve the remote model. Use the same endpoint and model name and add `--remote-model` to the Station commands. The API key stays on its Station. [Request format](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)

For local inference, use `--local-model` with a loopback HTTP endpoint, the approved model name, and `SUPERAGENT_MODEL_DIGEST` set to the SHA-256 of the model weights. Local endpoints can use different ports if their verified weights and model names agree. Passport citizenship, the immediate sender, and inference location are independent.

## Admission, field jobs, and return

The Airport verifies the pinned sender, signed Visa and custody chain, encrypted capsule, checkpoint signature, and approved controller release digest. The Visa records the destination Shield with its OS, architecture, and runtime. Use an owner-controlled directory for each job. The shipped controllers and Station are trusted software, and the path checks assume stable directory links during an operation.

- `start --job delivery --max-steps 0` prepares a one-file mission for `First SuperAgent Journey.txt`.
- `--job guard` reads only the approved configuration fixture and records its comparison with the baseline.
- `--job appearance` changes an approved theme configuration file. `--job code` edits an approved sample file if its prior content matches the expected baseline.
- `admission --status occupied` refuses new visits. `admission --status unsafe` pauses work. The Station operator sets these statuses.
- Add `--return-on-expiry` when issuing the Visa to approve the home return. At the visitor Station, `return --wait --out <return-capsule>` seals the work after expiry or closed admission. Copy it to the home Station and run `reenter --capsule <return-capsule>`.
- A work Visa does not grant child creation. The original owner must sign `birth-offer --approve` for one parent mission, child, and destination. A separate `birth-admit --approve` registers the child at that destination. The child starts with its own Passport and needs a separate operator action to acquire working grants.

## Settle a local model

Both Stations explicitly approve `--settlement` during Visa issuance and departure. The Visa also carries an approved fallback return. The home owner signs a `model-offer` for a specific model and receiving Station. After arrival, `model-request` checks the destination's memory and disk and signs a request when they meet the offer. On the source Station, `model-send` verifies that request and the approved source asset.

Add `--bridge <receiver-origin>` to `model-send` to transfer encrypted chunks to the exact signed request. After an interruption, repeat the command to resume at the verified receiver's last saved offset. Alternatively, put the approved file at the path printed by `model-request`. On the destination, run `model-import` to verify the complete GGUF and install it by digest. After inference succeeds, the destination owner can issue standing Residence and local Citizenship through `naturalize --approve`. The agent keeps its original Passport and mission history. An unsuccessful visit can use its fallback return.

To let the Station start local inference, the destination owner can run `model-runtime-approve --local-model --runtime <installed-llama-server> --runtime-sha256 <verified-digest> --approve`. Configure a numeric loopback Chat Completions endpoint. `model-start --local-model` starts the approved executable with the imported file, CPU and context limits, and a Station-generated loopback credential. `naturalize` and the resident's sign-in or boot job can start it automatically. A Station can also use a separately managed model endpoint. [llama-server documentation](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)

## Carry a suitcase

The Passport binds the published suitcase fingerprint, and the destination explicitly approves that release when it issues the Visa. The encrypted capsule carries the executable tool and its policy files. The Airport screens those bytes and the Station mediates all local filesystem operations. Installed Station code contains the approval fingerprints so the destination can validate a release it has never installed.

| Job | Suitcase | Approved capability |
| --- | --- | --- |
| `guard` | `guard-audit` | Read one configuration file and compare it with the carried policy |
| `librarian` | `file-finder` | Search an approved folder and its subfolders for text files |
| `server-setup` | `service-setup` | Install and verify the carried Field Notes service in an approved folder |
| `log-guard` | `log-watch` | Correlate approved audit files and emit signed incident alerts |
| `interface-designer` | `program-kit` | Apply a scoped layout change in an approved program |
| `game-rival` | `program-kit` | Choose the rival's next move in an approved game |
| `studio-governor` | `program-kit` | Supervise studio services and post staff briefs |

Select a job with `start --job <job> --suitcase <release>`, and include `--suitcase <release>` on the destination's `visa` command. The guard can still use its built-in baseline with no suitcase. The librarian, server setup, and log guard jobs pack their respective releases by default.

Ask a resident or admitted librarian for a document by its contents.

```powershell
node src/cli.js find --state-dir $state --folder $approvedFolder --query "Which file says backup rotation runs every Wednesday?"
node src/cli.js find --state-dir $state --folder $approvedFolder --query "Which file says backup rotation runs every Wednesday?" --out $newOutputPath
```

The librarian searches text, Markdown, CSV, TSV, JSON, and log files. A search examines up to 500 documents, with a 256 KiB limit per file. It skips directory links, keeps results inside the approved library, and reports when a search stops at a resource limit. Export requires a unique best match and preserves existing files. The search runs without inference.

For a fresh server, bootstrap Node.js and the Station runtime, then approve a dedicated installation folder. Admit the `server-setup` visitor and run `arrive --run` or `resume`. It installs the two verified service files, checks the expected instance and release over loopback port 28476, and reuses a healthy instance on retry. An occupied port blocks installation before any service files are written.

## Supervise server audit logs

Prepare the visitor with `start --job log-guard --suitcase log-watch`. The destination approves `--suitcase log-watch` and its own log directory when issuing the Visa. The Visitor reads newline-delimited audit events from `security.jsonl` and `security.1.jsonl` in that directory. The pinned rules correlate authentication failures and a subsequent login across rotation, flag privilege or integrity events without an approved change ticket, and deduplicate event IDs. Each log file is bounded at 256 KiB and the signed alert history at 512 entries.

```powershell
node src/cli.js monitor --state-dir $state --folder $approvedLogs --seconds 12 --poll-ms 100
node src/cli.js monitor --state-dir $state --folder $approvedLogs --wait
```

The guard emits each alert to standard output as soon as it records it. It saves a signed report locally, carries the alert history in its checkpoint, and preserves it through an authorized return. A visitor can keep watching locally during a network outage while its Visa and the destination's admission remain valid. An off-site recipient receives the report when the link permits delivery. The current input contract is normalized audit JSONL as shown in the test fixture.

### Offline security lab

The [labeled fixture](fixtures/security-watch/incident-plan.json) adds 180 routine health events, approved maintenance, an unrelated failure, log rotation, a duplicate, and a malformed row. Its four expected alerts were fixed before replay. The Ubuntu Station arrived with the monitoring code carried from Windows. The lab detached the guest link and ran eight unsuccessful remote collection attempts. The remote collector ran the same detector on the first snapshots it could retrieve after reconnecting.

| Measure | Local SuperAgent | Remote snapshot collector |
| --- | ---: | ---: |
| Alerts during the outage | 4 of 4 | 0 of 4 |
| Alerts after catch-up, false alerts | 4 of 4, 0 false | 4 of 4, 0 false |
| Event-to-report delay | 21–101 ms | 24.6–25.7 s |
| Data to bring the findings off the server | 1,461-byte signed report | 21,261 bytes of raw logs |
| Model calls | 0 | 0 |

The full encrypted return capsule was 4,324 bytes and restored the same Passport and four reports after the Visa expired. Running the same rules on individual log records caught two alerts and missed both correlated authentication incidents. The local watcher used 276.9 ms of process CPU over the 12-second test. The measurements describe this controlled outage and compare application payload size. Human review, service pricing, and long-running production workloads are outside these measurements.

Use `node scripts/stream-security-fixture.mjs <empty-log-folder> fixtures/security-watch/incident-plan.json` to replay the fixture. Run `node scripts/compare-security-watch.mjs baseline <evidence-folder>` as soon as the remote collector receives the two logs and save its JSON as `remote-report.json`. The `compare` mode checks the signed ledger against the destination Visa, the live and repeat output, the interruption interval, the snapshot hashes, and the labels.

## Work inside a named program

A program job uses the destination's registered adapter. The receiving owner sets `--program <name> --suitcase program-kit` when issuing the Visa, or approves the adapter locally with `program-approve --program <name> --approve` for a resident. The grant binds one named program, instance, and loopback port. The suitcase carries the planner.

The adapter stores its registration in `program-registration.json` in the approved folder with an `id`, instance UUID, port, and shared 32-byte secret encoded as hex. The Station signs requests to the adapter's loopback `/superagent` endpoint. Each job can inspect state and request its scoped action. The adapter authenticates requests, checks the current program revision, and deduplicates applied actions. A visit with an approved return route can go home if the program instance changes.

## Collaborate through signed work orders

A coordinator can ask up to eight approved specialists to contribute to a plan. A librarian shares relative match paths, and a log guard shares incident rules, severities, and timestamps. Each worker uses its own Passport, tools, and approved workspace. Both jobs run on the worker with their existing local tools.

1. Run `work-identity --out <identity-file>` on the coordinator. A Lighthouse-protected coordinator includes a short-lived proof of its current Station, including after recovery.
2. On each worker, run `work-invite --passport <identity-file> --pin <coordinator-station-fingerprint> --bridge <worker-origin> --out <invitation> --approve`. Use its approved `--state-dir` and `--folder`. Each invitation authorizes one order for the named Passport and job. Its expiry bounds when the work can be completed.
3. At each worker, run its Bridge listener and `work-run --wait`. Several workers can share one listener. The coordinator's plan file names the signed invitations and the worker fingerprints verified with their owners. Invitation paths resolve beside the plan file.

```json
{
  "orders": [
    {
      "invitation": "library-invitation.json",
      "pin": "<librarian-station-fingerprint>",
      "input": { "query": "last good Atlas animation export" }
    },
    {
      "invitation": "audit-invitation.json",
      "pin": "<log-guard-station-fingerprint>",
      "input": { "since": "2026-11-21T10:00:00.000Z", "until": "2026-11-21T11:00:00.000Z" }
    }
  ]
}
```

Run `work-plan --plan <file> --wait --out <report>` on the coordinator. The signed report includes the individual worker findings. After a restart, visit, or recovery, use `work-status --wait --out <report>` to continue the saved plan from the coordinator's checkpoint. The plan carries the sealed orders and reply keys. An authenticated retry retrieves each worker's saved result.

Run `work-close --order-id <id> --approve` on a worker to close its unused or pending invitation. The invitation binds the receiving Station and the worker's current local grant. A worker can issue a fresh invitation at its new Station for later orders.

## Recover on an approved standby

The Lighthouse holds the active Station's lease, an authority epoch, and encrypted Lifeboat checkpoints. Each completed step is saved to the Lighthouse before the Station continues. The standby receives the same Passport, controller, mission history, and suitcase. When it claims a newer epoch, the prior Station loses permission to run. A file operation whose result is uncertain keeps the agent paused so that a surviving Station can finish or reconcile that operation.

1. Run `identity --state-dir <source>` and verify the owner's Station fingerprint. On a separate, approved Station, run `standby --state-dir <backup> --folder <approved-folder> --pin <owner-fingerprint> --out <standby-file>`. Match the source's job and approved inference configuration on both Stations.
2. Start `node src/lighthouse-cli.js --state-dir <coordinator-state>` for a loopback test. For an independent Lighthouse, bind with `--host`, serve HTTPS using `--cert` and `--key`, and provide the permitted `--owner-pin` fingerprints. Preserve the coordinator's state directory and identity key.
3. Add `--lighthouse <origin> --lighthouse-pin <fingerprint> --standby <standby-file> --standby-pin <fingerprint>` on the source's first `start`. Use `pulse --wait` in a foreground process to keep the active resident's lease while it is idle.
4. On the standby, run `recover --wait --lighthouse <origin> --lighthouse-pin <fingerprint> --agent-id <id> --state-dir <backup> --folder <approved-folder>`. Add `--run` to resume immediately. A planned move to this same standby can use `release` on the source to stop it without waiting for its lease.

A missing Lighthouse pauses new protected work. A recovery policy approves one standby at Passport issuance. For a protected visit, issue a Visa with `--return-on-expiry` at a separate receiving Station. Use `depart --bridge <receiver-origin>` and `return --bridge <previous-station-origin>` on the corresponding devices. An active visitor can export its Passport and onward custody. Each onward Visa expires within the sending visitor's current Visa, and each return leads back to the Station that approved that departure. The Lighthouse keeps the original standby policy throughout the itinerary and authorizes each handoff under a new epoch.

When the prior Station comes back, run `reconcile` to deliver any saved result and check whether its authority has moved. A result that the same authority can still safely commit goes to the active checkpoint. A result from the interrupted compute reservation of a superseded Station becomes signed evidence. The new Station or original owner can run `findings --out <file>` to read it. Work whose external effect remains ambiguous continues to block takeover until the original Station resolves it.

## Lab evidence

- The Ubuntu 24.04 VirtualBox guest sent a visitor to the Windows Desktop. The visitor wrote the approved text file, returned the receipt after its one-minute Visa expired, and lost its work permissions on Windows.
- A Windows resident transferred one completed Qwen report step to Ubuntu. The guest finished the report using the transferred controller and its own matching Qwen weights while its network link was down. The Windows model was stopped and the source state was moved out of reach. The same agent returned to the original Station when the guest was marked unsafe.
- Four additional Windows-to-Ubuntu visits verified the Guard's clean and changed fixtures, the theme configuration edit, and an executable change to the approved sample code.
- A settlement visitor requested its approved Qwen weights after arrival, verified and installed them, and received standing Residence and Citizenship. It ran after its Visa expired. After an actual guest reboot and restart of the local inference runtime, the same resident completed another mission.
- A librarian carried its executable search tool and policy into a runtime that lacked them. With the guest network detached, it found and returned two exact files from a six-document synthetic corpus and excluded a link outside the approved library.
- The HTTPS Lighthouse restored the same Windows report agent on Ubuntu with its original state directory unavailable. It resumed from the one saved step and retired the old Station when it returned.
- In the combined failure case, Windows completed a first lookup. With the Windows state unavailable and access to the guest's HTTPS endpoint cut, the standby recovered its Passport, first receipt, and suitcase over the guest's local Lighthouse. It found and returned a new file from its own library while its network was still detached.
- A fresh Ubuntu VM bootstrapped with Node and the Station accepted the server setup suitcase. With its network detached, the agent refused an occupied port, installed the service once the port was free, verified its content and health, and used the same service process on retry. A separate reboot rehearsal verified that the same visitor could restart the service from its unchanged installed files while its Visa remained valid.
- The same model-backed studio resident kept its Passport and saved brief after a guest reboot. With the network detached, it reported an export-queue outage and recovery using the local Qwen runtime.
- Two Windows SuperAgents arrived concurrently at one Ubuntu Bridge. A protected agent continued from Windows to Ubuntu and on to a second Windows Station, then returned to the previous Ubuntu visitor with three completed steps. With that visitor's state unavailable, the standby finished step four and the prior copy retired when it reconnected.
- A Windows studio governor queued work for a librarian and a log guard sharing one Ubuntu Bridge. After the coordinator's state was made unavailable, its Ubuntu standby recovered the same plan, collected the librarian's saved file match, and added the log guard's signed incident finding. The prior coordinator was fenced when it reconnected. The workflow ran without model calls.
- The Windows sender delivered the 396,705,472-byte Qwen GGUF. A second send resumed from a staged 198,352,736-byte prefix. Ubuntu verified the complete digest, launched the pinned llama-server, ran inference, and granted standing Residence. After a guest power cycle, the user service started the runtime at first login and finished the same mission from its saved first step. Windows Task Scheduler also completed an isolated resident's mission when started through the registered task.
- The 138-case suite and two authenticated model readiness checks passed on Windows and Ubuntu. The final 140-case Windows run also verified retries after a missing onward or return acknowledgment.
- The 141-case suite passed on Windows and Ubuntu after native work orders were added. It checks cross-worker misrouting, closure, coordinator recovery, and reuse of a completed finding after the worker restarts.

The lab used one physical computer and headless Ubuntu guests. The recovery tests simulated the loss of an individual Station. A cloud Station running on independent hardware and a full physical-device-loss test remain to be verified.

## How Kiro was used

Kiro IDE authored the [initial feature spec](.kiro/specs/superagent-mvp), the first Station, controller, CLI, and local tests, the Bridge cryptography and inbox transport, and the Windows sign-in helper. In the expanded build, Kiro wrote the signed custody, model-package, and birth-permit implementations, plus the portable Guard tool, file finder, Field Notes service, log detector, and program planners. Kiro's Opus 5.5 sessions authored the shared Bridge's Station configuration reader, the bounded llama-server launcher with authenticated readiness checks, and the streaming backup archive verifier. Kiro's Opus 4.8 session authored the work invitation, order, and finding validators. Codex integrated the Station, Lighthouse, Bridge delivery, collaboration, program, and backup routing workflows. The [task list](.kiro/specs/superagent-mvp/tasks.md) records the acceptance evidence.

Kiroween requires substantive Kiro use, the root `.kiro` directory, a Kiro write-up, a public open-source GitHub repository, a functioning project link, and a public YouTube demo within the three-minute judging window. The repository documents the Resurrection entry through its Telescript-inspired portable agents. [Kiroween 2026 rules](https://kiroween.devpost.com/rules)
