# SuperAgent private workspace

SuperAgent uses Node.js 24 or later. The same release archive contains the full workspace, a headless Airport entry point, Lighthouse, and the SDK. The package bundles the controller sandbox and can install offline.

```sh
npm install --offline --ignore-scripts --no-audit --no-fund --prefix ./superagent-release ./superagent-station-1.1.0.tgz
```

Use the launchers in `superagent-release/node_modules/.bin` or invoke the installed files with Node. PowerShell can invoke `superagent.cmd` and `superagent-airport.cmd` from that directory.

## Workspace on your computer

```sh
superagent init --state-dir /absolute/private/workspace-state --name "My workspace"
superagent serve --state-dir /absolute/private/workspace-state --port 23119
```

Open the private console link from `operator-link.txt` inside the state directory. The console listens on loopback. Keep the link private. The Station process runs missions independently of the browser tab. Its state directory should live outside source checkouts and outside folders approved for agent access.

Start a chat from the left rail. Choose a project or let the first message create Personal. Use Plan in the composer to review a local intent draft, and open Scope to add requirements or correct an earlier interpretation. Approve the scope before selecting a mission or Dot. Existing pinned runs keep their approved revision. Choose Ask to consult a connected model. The selected chat supplies recent turns. Select Project context to include relevant material from the project. Saved chats can be reopened from the left rail, including unthreaded exchanges under Earlier history. Press Ctrl or Command and K for Quick open. In the inspector, choose Manage context to record a decision or review a signed continuation.

Install a signed agent package in Airport under Portable agents and approve its exact operation and project. Under Dots, choose the installed package and operation, review the requested scope, and approve a revision. Launching a pinned revision uses its saved input. The console shows the mission ID, custody, Visas and signed findings.

Use a completed, signed model-free agent run to preview and approve a skill. A skill reuses the demonstrated package and operation under the regular host policy. Its evidence records the original Passport and mission. A new run can supply another input that matches the pinned contract.

## Standalone Airport

```sh
superagent-airport init --state-dir /absolute/private/airport-state --name "Archive Airport"
superagent-airport serve --state-dir /absolute/private/airport-state --port 23120
```

Run the command under the host's existing service supervisor for automatic startup, with a private state directory and an unprivileged service account. The headless launcher binds only the Bridge. The same Station identity can switch between launch modes after the running service stops.

For a Bridge across devices, use authenticated loopback forwards or supply an HTTPS bind with a trusted certificate and key. Configure an advertised endpoint reachable by the other Station. Start the services and export the identity from each side using `identity --state-dir ...`. Verify the fingerprints with the owners through an independent channel. Pair on both Stations.

```sh
superagent pair --state-dir /absolute/private/workspace-state --file airport.json --pin VERIFIED_AIRPORT_FINGERPRINT
superagent-airport pair --state-dir /absolute/private/airport-state --file workspace.json --pin VERIFIED_WORKSPACE_FINGERPRINT
```

Use `airport-status` for the Station fingerprint, Bridge address, peer list and recovery configuration. `unpair --pin FINGERPRINT` closes new admission from that peer. Historical signed records can still be verified using the previously pinned keys. The destination issues each Visa under its own policy. Approve capabilities, folders, and exact package operations on the host where they run.

## Inference

In Model settings, connect a local llama-server or an approved OpenAI or Anthropic API profile. Keys entered into the private console live in the running Station process. For a headless process, supply `--model-profile profile.json` and configure its key environment variable in the service environment.

```json
{
  "id": "local-notebook",
  "provider": "llama",
  "model": "approved-local-model",
  "endpoint": "http://127.0.0.1:8080",
  "chatTemplate": true,
  "weights": "replace-with-the-64-character-sha256-of-the-approved-weights"
}
```

For the OpenAI or Anthropic API, set the provider to `openai` or `anthropic`, specify an exact model, and use the default `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` environment variable or set `keyEnvironment` to its alternate name. The chat action sends project context only when you select it. Anthropic uses eligible five-minute prompt caching by default. Built-in model-free planner packages work with an empty model list.

Model exchanges are saved as evidence in the selected project. In a later session, review those exchanges and include relevant context only when the mission and data owner allow it.

## SDK and maintenance

`compileAgentPlan` compiles typed actions, observations and goal conditions. Verified writes can declare affected host observations for repair and recheck. `compileHierarchicalPlan` composes bounded tasks with exact typed input and output bindings. Sign the returned controller and manifest with `signAgentPackage` or use `package-hierarchy` from the CLI. `scheduleStationBatch` plans a bounded set of eligible jobs and reports its placement baseline, selected assignment, dependency times, estimated transfer and search limits. The receiving Station remains responsible for live admission.

Use `batch-preview --file jobs.json` to gather signed offers and plan a group of dependent agent jobs. Each job has an `id`, optional `after` list, positive `estimatedMs`, and an approved portable-agent `request`. Treat the preview as valid until its signed expiry. Launch intended jobs through the normal mission controls.

`maintenance-evaluate` evaluates candidate replacements of an explicitly pinned source fragment in the bounded controller VM. Give it the baseline digest and independent verification input digest. It prepares a reviewable patch and signed finding. Verify the finding with `maintenance-verify --file finding.json --pin VERIFIED_STATION_FINGERPRINT`.

Use `serve --maintenance-profile approved-experiments.json` to register the maintenance application adapter at a Station. The profile has a project ID and an `experiments` array of the approved experiment records. An approved agent can request the adapter's `evaluate` operation for a named experiment. The signed run contains the selected variation and a digest of its detailed finding. The patch stays in the Station's evidence directory for operator review.

## Upgrade and rollback

Stop the current service cleanly. Copy the private state directory while it is stopped, including identity keys, operator profile, queued runs, and access records. Install the new archive in a separate prefix. Restart with the same state path and launch options. The original Station identity and signed run records carry forward. Keep the previous prefix and the stopped state snapshot together. Roll back by stopping the new service and restoring the matched old prefix and snapshot. Confirm authority with Lighthouse before resuming any run modified after that snapshot.

## Check an exported result offline

```sh
superagent export-run --state-dir /absolute/private/workspace-state --id MISSION_ID --out run.json
superagent verify-record --file run.json --trust verified-fingerprints.json
```

The trust file has `stations` and `lighthouses` arrays of independently verified SHA-256 fingerprints. A working Bridge and model are unnecessary for verification.
