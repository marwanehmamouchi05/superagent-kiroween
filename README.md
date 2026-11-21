# SuperAgent

A SuperAgent carries its approved executable controller, Passport, mission checkpoint, completed work, and signed custody history between Stations. The source saves its departure before releasing the capsule. The destination independently admits the capsule, then executes the transferred controller under its own Visa. A resident uses a separate standing Residence and Governor grant.

The reference implementation runs on Node.js 24. Its demo works with synthetic fixtures and the built-in deterministic model. Optional inference runs through an approved local or remote model.

## Verify locally

```powershell
npm test
```

The tests cover unavailable source state, signed multi-hop custody, return after Visa expiry, a changed admission decision, and model settlement. The Airport also rejects modified controller bytes inside an otherwise valid, sender-signed encrypted capsule.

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

## Lab evidence

- The Ubuntu 24.04 VirtualBox guest sent a visitor to the Windows Desktop. The visitor wrote the approved text file, returned the receipt after its one-minute Visa expired, and lost its work permissions on Windows.
- A Windows resident transferred one completed Qwen report step to Ubuntu. The guest finished the report using the transferred controller and its own matching Qwen weights while its network link was down. The Windows model was stopped and the source state was moved out of reach. The same agent returned to the original Station when the guest was marked unsafe.
- Four additional Windows-to-Ubuntu visits verified the Guard's clean and changed fixtures, the theme configuration edit, and an executable change to the approved sample code.
- A settlement visitor requested its approved Qwen weights after arrival, verified and installed them, and received standing Residence and Citizenship. It ran after its Visa expired. After an actual guest reboot and restart of the local inference runtime, the same resident completed another mission.

The lab used one physical computer and a headless guest. The current Bridge exchanges explicitly selected files. The independent cloud Station and cross-device hardware-loss recovery remain future deployment work.

## How Kiro was used

Kiro IDE authored the [initial feature spec](.kiro/specs/superagent-mvp), the first Station, controller, CLI, and local tests, the Bridge cryptography and tests, and the Windows sign-in helper. In the expanded build, Kiro wrote the signed custody, model-package, and birth-permit implementations and their focused tests. Codex integrated those pieces into the Station, ran the tests, and verified the live lab journeys. The [task list](.kiro/specs/superagent-mvp/tasks.md) records their acceptance evidence.

Kiroween requires substantive Kiro use, the root `.kiro` directory, a Kiro write-up, a public open-source GitHub repository, a functioning project link, and a public YouTube demo within the three-minute judging window. The repository documents the Resurrection entry through its Telescript-inspired portable agents. [Kiroween 2026 rules](https://kiroween.devpost.com/rules)
