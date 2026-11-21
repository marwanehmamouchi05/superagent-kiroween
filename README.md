# SuperAgent

A SuperAgent carries its approved executable controller, Passport, mission checkpoint, completed work, and signed custody history between Stations. The source saves its departure before releasing the capsule. The destination independently admits the capsule, then executes the transferred controller under its own Visa. A resident uses a separate standing Residence and Governor grant.

The reference implementation runs on Node.js 24. Its demo works with synthetic fixtures and the built-in deterministic model. Optional inference runs through an approved local or remote model.

## Verify locally

```powershell
npm test
```

The tests cover unavailable source state, signed multi-hop custody, return after Visa expiry, a changed admission decision, model settlement, carried tools, and a saved checkpoint restored through the Lighthouse. The Airport rejects modified controller and suitcase bytes inside otherwise valid, sender-signed encrypted capsules.

## Run the two-device demo

Use the same project files on both devices. In PowerShell, open the project directory on each, then create a new demo folder with the same label on each device. For another rehearsal, choose a fresh label.

```powershell
$demo = Join-Path $env:LOCALAPPDATA 'SuperAgent\demo-1'
New-Item -ItemType Directory -Path $demo -Force | Out-Null
$state = Join-Path $demo 'station'
```

**On Station A**, create the resident and save its initial mission. Start a fresh terminal or restart A to demonstrate local residence. Set the variables above again and process the first note.

```powershell
node src/cli.js start --state-dir $state --max-steps 0
# Reopen the terminal or restart A here, then set $demo and $state again.
node src/cli.js resume --state-dir $state --max-steps 1
node src/cli.js inspect --state-dir $state
node src/cli.js passport --state-dir $state --out (Join-Path $demo 'passport.json')
```

Copy `passport.json` to B's demo folder. Show A's printed Station fingerprint to B's owner via a trusted channel. **On Station B**, issue a 30-minute visa for the visitor notes folder.

```powershell
$sourcePin = Read-Host 'Verified fingerprint from Station A'
node src/cli.js visa --state-dir $state --folder fixtures/visitor-notes --passport (Join-Path $demo 'passport.json') --pin $sourcePin --out (Join-Path $demo 'visa.json')
```

Copy `visa.json` to A's demo folder. Verify B's printed fingerprint with its owner. **On Station A**, seal the controller and checkpoint to B. A saves the departure record before it writes the capsule.

```powershell
$destinationPin = Read-Host 'Verified fingerprint from Station B'
node src/cli.js depart --state-dir $state --visa (Join-Path $demo 'visa.json') --pin $destinationPin --out (Join-Path $demo 'capsule.json')
node src/cli.js inspect --state-dir $state
```

Copy the encrypted `capsule.json` to B's demo folder and turn A off. **On Station B**, admit and resume the agent.

```powershell
node src/cli.js arrive --state-dir $state --folder fixtures/visitor-notes --capsule (Join-Path $demo 'capsule.json')
node src/cli.js resume --state-dir $state --folder fixtures/visitor-notes
Get-Content -LiteralPath 'fixtures/visitor-notes/REPORT.md'
```

Compare the agent ID, mission ID, and controller digest from A and B. B's report contains A's completed section and two visitor notes. The Station ID changes, and A's `resume` command reports `DEPARTED` if it comes back.

## Resume a resident at Windows sign-in

After creating a resident on A, preview its optional sign-in task.

```powershell
.\scripts\Register-Residence.ps1 -StateDir $state -Folder .\fixtures\project-notes -WhatIf
```

To opt in, run that command without `-WhatIf`. The task uses the current Windows user and the fixture model. It is named `SuperAgent-Resume-Resident` in Task Scheduler, where you can disable or remove it.

## Inference

The default fixture model runs without a model account. For a remote model, configure `SUPERAGENT_MODEL_ENDPOINT` with an approved HTTPS Chat Completions URL, `SUPERAGENT_MODEL_NAME`, and `SUPERAGENT_MODEL_API_KEY` in each Station's environment. A cloud provider or another computer can serve the remote model. Use the same endpoint and model name and add `--remote-model` to the Station commands. The API key stays on its Station. [Request format](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)

For local inference, use `--local-model` with a loopback HTTP endpoint, the approved model name, and `SUPERAGENT_MODEL_DIGEST` set to the SHA-256 of the model weights. Local endpoints can use different ports if their verified weights and model names agree. Passport citizenship, the immediate sender, and inference location are independent.

## Admission, field jobs, and return

The Airport verifies the pinned sender, signed Visa and custody chain, encrypted capsule, checkpoint signature, and approved controller release digest. The Visa records the destination Shield with its OS, architecture, and runtime. Use an owner-controlled directory for each job. The shipped controllers and Station are trusted software, and the path checks assume stable directory links during an operation.

- `start --job delivery --max-steps 0` prepares a one-file mission for `First SuperAgent Journey.txt`.
- `--job guard` reads only the approved configuration fixture and records its comparison with the baseline.
- `--job appearance` edits the demo app's theme configuration. `--job code` edits an approved sample file if its prior content matches the expected baseline.
- `admission --status occupied` refuses new visits. `admission --status unsafe` pauses work. The Station operator sets these statuses.
- Add `--return-on-expiry` when issuing the Visa to approve the home return. At the visitor Station, `return --wait --out <return-capsule>` seals the work after expiry or closed admission. Copy it to the home Station and run `reenter --capsule <return-capsule>`.
- A work Visa does not grant child creation. The original owner must sign `birth-offer --approve` for one parent mission, child, and destination. A separate `birth-admit --approve` registers the child at that destination. The child starts with its own Passport and needs a separate operator action to acquire working grants.

## Settle a local model

Both Stations explicitly approve `--settlement` during Visa issuance and departure. The Visa also carries an approved fallback return. The home owner signs a `model-offer` for a specific model and receiving Station. After arrival, `model-request` checks the destination's memory and disk and signs a request when they meet the offer. On the source Station, `model-send` verifies that request and the approved source asset.

The Bridge operator transports the approved file to the path printed by `model-request`. The destination's `model-import` verifies and installs the model. Start the configured local inference runtime using the verified file. After inference succeeds, the destination owner can issue standing Residence and local Citizenship through `naturalize --approve`. The agent keeps its original Passport and mission history. An unsuccessful visit can use its fallback return.

## Carry a suitcase

The Passport binds the published suitcase fingerprint, and the destination explicitly approves that release when it issues the Visa. The encrypted capsule carries the executable tool and its policy files. The Airport screens those bytes and the Station mediates all local filesystem operations. Installed Station code contains the approval fingerprints so the destination can validate a release it has never installed.

| Job | Suitcase | Approved capability |
| --- | --- | --- |
| `guard` | `guard-audit` | Read one configuration file and compare it with the carried policy |
| `librarian` | `file-finder` | Search an approved folder and its subfolders for text files |
| `server-setup` | `service-setup` | Install and verify the carried Field Notes service in an approved folder |
| `log-guard` | `log-watch` | Correlate approved audit files and emit signed incident alerts |
| `interface-designer` | `program-kit` | Reorganize the Framehouse studio workbench |
| `game-rival` | `program-kit` | Control the rival in an approved Relay Run playtest |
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

Framehouse is a runnable studio workbench with an original game, Relay Run. Each SuperAgent program job can act in one approved instance of that application. The target remains bound to the signed Visa or Governor grant. The suitcase carries the planner, while the destination exposes the specific state and actions that planner can use.

```powershell
node examples/framehouse/server.js --folder $programFolder
```

Open the printed loopback address. To try a resident interface designer, use a separate Station state directory and the same program folder.

```powershell
node src/cli.js start --job interface-designer --state-dir $state --folder $programFolder
node src/cli.js program-approve --program framehouse --approve --state-dir $state --folder $programFolder
node src/cli.js program --state-dir $state --folder $programFolder
```

For a visitor, the receiving owner adds `--program framehouse --suitcase program-kit` to `visa` and approves the Framehouse folder. The same Passport carries the authorized planner to the target. The application authenticates local requests, checks the job and the expected program revision, and recognizes retries of completed actions. If the approved instance changed before arrival, a visitor with a return route can go home with its checkpoint.

- The interface designer moves awaiting reviews to the top, rearranges the entire panel order, and switches to larger review cards and rows. The live browser shows the new layout without a reload.
- For Relay Run, approve `game-rival`, choose **SuperAgent** in the game, then run `program --wait`. The game asks the travelling planner to take legal rival turns. An absent rival falls back to the classic patrol after four seconds.
- The `studio-governor` reads the workbench status, review archive, and export queue. Run `program --wait` to publish a structured staff brief on changes and clear recovered exceptions. A Station with the approved local model can add an on-device note. The model settlement flow verifies the weights and checks the running local model before the host issues Citizenship and standing Residence. The program grant follows that transition.

In the Ubuntu rehearsal, three agents arrived from Windows on separate Visas with their program planners in their suitcases. While the network was detached, the designer reordered the active workspace, the game rival caught the same scripted courier in six moves that escaped the classic patrol in eight, and the studio governor recorded an export-queue outage and recovery. The application and game integrations in this release are Framehouse and Relay Run.

On the model-capable guest, a studio resident used the existing verified Qwen 3 0.6B weights. After a guest reboot and restart of the app and model runtime, the same resident kept its earlier brief. With its network detached, it watched the studio and published an export-queue outage and recovery using two local model calls. The Windows and Ubuntu suites each passed 139 checks, including the studio Citizenship transition with a test inference endpoint.

## Recover on an approved standby

The Lighthouse holds the active Station's lease, an authority epoch, and encrypted Lifeboat checkpoints. Each completed step is saved to the Lighthouse before the Station continues. The standby receives the same Passport, controller, mission history, and suitcase. When it claims a newer epoch, the prior Station loses permission to run. A file operation whose result is uncertain keeps the agent paused so that a surviving Station can finish or reconcile that operation.

1. Run `identity --state-dir <source>` and verify the owner's Station fingerprint. On a separate, approved Station, run `standby --state-dir <backup> --folder <approved-folder> --pin <owner-fingerprint> --out <standby-file>`. Match the source's job and approved inference configuration on both Stations.
2. Start `node src/lighthouse-cli.js --state-dir <coordinator-state>` for a loopback test. For an independent Lighthouse, bind with `--host`, serve HTTPS using `--cert` and `--key`, and provide the permitted `--owner-pin` fingerprints. Preserve the coordinator's state directory and identity key.
3. Add `--lighthouse <origin> --lighthouse-pin <fingerprint> --standby <standby-file> --standby-pin <fingerprint>` on the source's first `start`. Use `pulse --wait` in a foreground process to keep the active resident's lease while it is idle.
4. On the standby, run `recover --wait --lighthouse <origin> --lighthouse-pin <fingerprint> --agent-id <id> --state-dir <backup> --folder <approved-folder>`. Add `--run` to resume immediately. A planned move to this same standby can use `release` on the source to stop it without waiting for its lease.

A missing Lighthouse pauses new protected work. A recovery policy approves one standby. Planned Visa trips and Lighthouse standby moves are separate paths in the current release. Ordinary Visa trips can move through multiple Stations using signed custody.

## Lab evidence

- The Ubuntu 24.04 VirtualBox guest sent a visitor to the Windows Desktop. The visitor wrote the approved text file, returned the receipt after its one-minute Visa expired, and lost its work permissions on Windows.
- A Windows resident transferred one completed Qwen report step to Ubuntu. The guest finished the report using the transferred controller and its own matching Qwen weights while its network link was down. The Windows model was stopped and the source state was moved out of reach. The same agent returned to the original Station when the guest was marked unsafe.
- Four additional Windows-to-Ubuntu visits verified the Guard's clean and changed fixtures, the theme configuration edit, and an executable change to the approved sample code.
- A settlement visitor requested its approved Qwen weights after arrival, verified and installed them, and received standing Residence and Citizenship. It ran after its Visa expired. After an actual guest reboot and restart of the local inference runtime, the same resident completed another mission.
- A librarian carried its executable search tool and policy into a runtime that lacked them. With the guest network detached, it found and returned two exact files from a six-document synthetic corpus and excluded a link outside the approved library.
- The HTTPS Lighthouse restored the same Windows report agent on Ubuntu with its original state directory unavailable. It resumed from the one saved step and retired the old Station when it returned.
- In the combined failure case, Windows completed a first lookup. With the Windows state unavailable and access to the guest's HTTPS endpoint cut, the standby recovered its Passport, first receipt, and suitcase over the guest's local Lighthouse. It found and returned a new file from its own library while its network was still detached.
- A fresh Ubuntu VM bootstrapped with Node and the Station accepted the server setup suitcase. With its network detached, the agent refused an occupied port, installed the service once the port was free, verified its content and health, and used the same service process on retry. A separate reboot rehearsal verified that the same visitor could restart the service from its unchanged installed files while its Visa remained valid.

The lab used one physical computer and headless Ubuntu guests. The recovery tests simulated the loss of an individual Station. A cloud Station running on independent hardware and a full physical-device-loss test remain to be verified.

## How Kiro was used

Kiro IDE authored the [initial feature spec](.kiro/specs/superagent-mvp), the first Station, controller, CLI, and local tests, the Bridge cryptography and tests, and the Windows sign-in helper. In the expanded build, Kiro wrote the signed custody, model-package, and birth-permit implementations, plus the portable Guard tool, file finder, Field Notes service, log detector, and Framehouse planners. Kiro wrote the rival's interception strategy and focused tests for those components. Codex integrated the Station, Lighthouse, and program workflows and verified the lab journeys. The [task list](.kiro/specs/superagent-mvp/tasks.md) records the acceptance evidence.

Kiroween requires substantive Kiro use, the root `.kiro` directory, a Kiro write-up, a public open-source GitHub repository, a functioning project link, and a public YouTube demo within the three-minute judging window. The repository documents the Resurrection entry through its Telescript-inspired portable agents. [Kiroween 2026 rules](https://kiroween.devpost.com/rules)
