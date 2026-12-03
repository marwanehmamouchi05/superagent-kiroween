# SuperAgent Creator

Creator helps choose how an agent should reason from its task. It exports a build brief that a developer or an LLM can implement with the SDK. For typed recipes, Creator also builds and checks the candidate in QuickJS under its own Passport. The Station owner reviews the source and approves the exact artifact for installation.

Start with the [first agent walkthrough](creator-quickstart.md) for the guided template or the [reference for coding assistants](creator-sdk-for-assistants.md) for the SDK and automation.

## Design the agent

Open **Creator** and enter the goal under **Design an agent**. Choose the workload when a goal spans several methods. Creator recommends a typed program for known computations, lexical retrieval for approved documents, a bounded planner for replanning, or a hierarchical planner for larger goals with typed subtasks. For multi-Station jobs it points to scheduling, and for native application work it gives the durable host entry point. The brief names the SDK method, prerequisites, permission boundaries, and independent checks.

Download the brief for your developer or model. A project-memory choice adds the current approved evidence profile and its requirements. Use `superagent creator-advise --state-dir STATION --file goal.json --out build-brief.json` for the same result from automation. The request is `{"goal":"Restore a usable backup and replan if a Station is unavailable.","memory":true}`. The SDK exposes `adviseAgentBuild` for use by other apps.

## Install and start

Use Node.js 24 or later and a new npm prefix. The archive includes its runtime dependencies. Choose the existing Station state directory to upgrade from 1.2.0. Keep an ordinary backup of the private state directory while its service is stopped. Existing keys, approvals, and run history use the same format.

```powershell
npm install --prefix "$installPrefix" --offline --ignore-scripts "$archive"
$superagent = Join-Path $installPrefix "node_modules/.bin/superagent.cmd"
& $superagent init --state-dir "$station" --name "Creator Station"
& $superagent creator-setup --state-dir "$station"
& $superagent serve --creator --state-dir "$station" --port 0
```

On Ubuntu use `"$install_prefix/node_modules/.bin/superagent"` with the same arguments. Use `init` for new Station state. Open the private console link printed by `serve` and choose **Creator**. Set up Creator, enter a goal and independent expected outputs, then preview the build. **Load an example** supplies a typed program and its test inputs. For a project-specific install, create its project in **Projects** before approving the package. Check the mission ID to inspect the signed evidence, permissions, source, and exact digest.

The package builder supports ordered phrase classification, retrieval over supplied documents, and custom typed programs. The search profile compares BM25 and distinct-term overlap on the submitted examples. For a program, provide a recipe with `kind: "program"`, a JavaScript `function compute(input)`, and closed `input` and `output` schemas. **Draft recipe** can ask a selected Station model for the recipe after you enter independent examples. Review and test the resulting candidate through the usual build flow. A completed typed package can run with its authoring model disconnected.

Use **Profile and permissions → Use ChatGPT, Claude, or another chat assistant** to prepare the same recipe request for a chat you already use. Review the request before copying it and paste the returned recipe into **Recipe JSON**. Choose **Preview build** to check the draft against your own examples. **Connect a model** opens the Station model setup directly from Creator. [Plain-language guide](start-here.md#create-an-agent-with-your-usual-ai)

## CLI and SDK

`creator-setup` installs the workbench package and grants the local owner the build command for that exact package. `creator-preview --file request.json --out preview.json` returns a signed preview. Supply its `preview` value as the `preview` field of the input to `creator-launch`. `creator-status --id MISSION` inspects progress. `creator-review --id MISSION` returns the generated signed package, profile, and verification evidence. Pass `{ "id": "MISSION", "artifact": "REVIEWED_DIGEST" }` to `creator-install --file install.json` to grant the child local run permission. A subsequent ordinary `launch` of the child's `run` operation creates the child Passport.

The SDK exposes these actions through `stationAction`. It also exports `createCreatorPackage`, `createCreatorHost`, `creatorProfiles`, `compileCreatorRecipe`, and `validateCreatorRecipe`. Use `startStation(root, { creator: true })` to register the local workbench. Agents built by this version have empty checkpoint state and finish without application commands, delegations, or model inference.

Search accepts `{ "query": "backup", "documents": [{ "id": "manual", "text": "backup instructions" }] }` and returns `{ "ids": ["manual"] }`. Triage accepts `{ "text": "label printed" }` and returns the approved label. Use the package manifest as the typed contract. Export signed Creator records through `export-run` and verify against independently pinned Station and Lighthouse identities using `verify-record`.

## Learning and recovery

Use `--model-profile` with an explicitly configured provider. Run `creator-setup --file model.json` with `{ "model": "approved-model-id" }` for the model-specific Creator package and choose that ID in the build request. For compatible local llama-server deployments, a model profile can pin a `jsonSchema` for constrained output. The model receives the goal and instructions for a typed recipe. The Station retains the independent examples and verifies the result.

`creator-skill-promote --file promotion.json` takes the completed mission `id`, a `skill` ID, its `expectedRevision`, and distinct new `cases`. Include a successful match and a fallback example. A replacement replays the active skill's signed prior checks and surfaces a contradiction. Use the `skill` name in a future preview to reuse its selected revision. `creator-skill-rollback --file rollback.json` takes the skill ID, `expectedRevision`, and target `revision`. Use revision `0` to deactivate it. The signed snapshot in a queued build retains the original recipe.

For protected builds, pair trusted Stations and configure the owner-approved standby and Lighthouse. Enable the Creator workbench on each compatible host and approve the originating publisher and exact package, project `creator`, `build` operation and command, and checkpoint scope. The workbench uses the existing application snapshot lineage. A recovering Station applies the committed snapshot before finishing.

## Generate a source repair candidate

The maintenance workbench can synthesize planner changes using the `planner-action-equivalence-v1` strategy. Pin the exact source file, fragment and verifier digest in the existing maintenance profile. Set `approval.synthesis` to the strategy name. Supply separate target and independent cases in the verifier. Start `superagent serve --maintenance-profile PROFILE` and run `creator-repair-setup` with the maintenance project and experiment ID. Launch the returned package's `repair` operation with an empty input and checkpoint. The signed finding records all trial results and an accepted patch if one passes. Review its digest and apply it in an isolated checkout using the ordinary change procedure.

## Reproduce the verification

Run the checks from the installed `node_modules/superagent-station` directory.

```text
node --test --test-concurrency=1
node scripts/catalog-benchmark.mjs --out CATALOG.json
node scripts/creator-model-verification.mjs --llama LLAMA_SERVER --weights GGUF --sha256 WEIGHTS_SHA256 --out MODEL.json
node scripts/creator-repair-verification.mjs --out REPAIR.json
```

For the OR-Tools and Z3 measurements, pass `--solver-python` and `--solver-deps` to the catalog runner. Pass `--classical-deps` for Pyperplan and clingo. Install the engines into dedicated dependency directories. The report records their versions. Attach regression results with `--release-log` and signed trials with `--model-evidence` or `--repair-evidence`. The report links measurements to source and runner SHA-256 hashes and records every catalog ID.

Benchmark conclusions are scoped to the workloads and settings in the report. For search score ties the Creator defaults to BM25. The operator can choose the alternate profile. The current learner stores tested recipes and signed evidence. The local trial uses model inference with fixed weights.
