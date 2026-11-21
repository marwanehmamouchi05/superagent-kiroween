# SuperAgent

A resident software agent can resume its project report on the same Station or carry its controller, identity, and unfinished work to an authorized visitor Station. The demo uses Node.js 24 and synthetic project notes.

## Verify locally

```powershell
npm test
```

The tests exercise two independent Station state directories and separate CLI processes. The travel test makes the source state and notes unavailable at their original paths before the destination resumes. It also covers a failed export, tampering, a rejected folder, visa expiry, and transfer retries.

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

The default fixture model runs without a model account. For the optional cloud demonstration, configure `SUPERAGENT_MODEL_ENDPOINT` with an approved HTTPS Chat Completions URL, `SUPERAGENT_MODEL_NAME`, and `SUPERAGENT_MODEL_API_KEY` in each Station's environment. Set the last value through your own secret configuration. Use the same endpoint and model name on both Stations and add `--cloud` to `start`, `visa`, `depart`, `arrive`, and `resume` for a fresh demonstration. The adapter sends approved synthetic note text for summarization. The key stays on its Station. [Request format](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)

## Prototype scope

The Bridge exchanges explicitly selected files for one planned visit. If an export fails after A saves its departure, repeat `depart` with the same visa and a writable output path. If the active device shuts down, restart the same Station with its saved directory and a valid grant. Use owner-controlled fixture folders. The path checks assume that other processes leave directory links stable during each operation.

The local test suite covers the protocol using two Stations on one Windows computer. The sign-in helper passed its `-WhatIf` preview and rejected a departed Station. A rehearsal on two physical computers, actual sign-in activation, and a live cloud inference run are still to be verified.

## How Kiro was used

Kiro created the [feature spec](.kiro/specs/superagent-mvp), wrote the local Station, controller, CLI, and its first tests, implemented the signed, encrypted capsule helpers and their tests, and drafted the Windows sign-in helper. Codex verified restart, fixed report regeneration and Windows test discovery, and integrated the visa, handoff, and model checks. The [task list](.kiro/specs/superagent-mvp/tasks.md) records the test evidence.
