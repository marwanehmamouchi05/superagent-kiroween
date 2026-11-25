# SuperAgent standalone Station

SuperAgent uses Node.js 24 or later. The 2.0 archive contains the Station console, Creator, the headless Airport, Lighthouse, and the SDK. Its controller sandbox is bundled for offline installation.

```sh
npm install --offline --ignore-scripts --no-audit --no-fund --prefix ./superagent-release ./superagent-station-2.0.2.tgz
```

Use the launchers in `superagent-release/node_modules/.bin` or invoke the installed files with Node. PowerShell can invoke `superagent.cmd` and `superagent-airport.cmd` from that directory.

## Create a Station

```sh
superagent init --state-dir /absolute/private/station-state --name "My Station"
superagent serve --state-dir /absolute/private/station-state --port 0
```

Open the private console link from `operator-link.txt` inside the state directory. The console listens on loopback. Keep the link private. The Station process runs missions independently of the browser tab. Its state directory should live outside source checkouts and outside folders approved for agent access.

Open **Stations** to download your identity file, import peers, and confirm their fingerprints through a separate channel. Approve the catalog, archive, and library scopes on the Stations that host their data. Pair the Lighthouse and standby first, authorize the owner on the standby, then select both in the origin Station’s recovery policy. [Guided restore verification](kiroween-second-round.md)

**Overview** shows Station identity, capacity, peers, and active missions. Use **Creator** to generate a build brief from a goal. Use **Projects** to record decisions and retrieve current evidence. From **Activity**, save the permitted fields from a verified signed finding to its project.

Install a signed package in **Agents** and approve its operation and project. Use **Saved work** to pin a repeatable job as a Dot. Launching a revision uses its approved input. Inspect the mission ID, Passport, authority holder, Visas, and signed findings in **Activity**. [Creator build guide](creator.md)

Use a completed, signed model-free agent run to preview and approve a skill. A skill reuses the demonstrated package and operation under the regular host policy. Its evidence records the original Passport and mission. A new run can supply another input that matches the pinned contract.

## Standalone Airport

```sh
superagent-airport init --state-dir /absolute/private/airport-state --name "Archive Airport"
superagent-airport serve --state-dir /absolute/private/airport-state --port 23120
```

Run the command under the host's existing service supervisor for automatic startup, with a private state directory and an unprivileged service account. The headless launcher binds only the Bridge. The same Station identity can switch between launch modes after the running service stops.

For a Bridge across devices, use authenticated loopback forwards or supply an HTTPS bind with a trusted certificate and key. Configure an advertised endpoint reachable by the other Station. Start the services and export the identity from each side using `identity --state-dir ...`. Verify the fingerprints with the owners through an independent channel. Pair on both Stations.

```sh
superagent pair --state-dir /absolute/private/station-state --file airport.json --pin VERIFIED_AIRPORT_FINGERPRINT
superagent-airport pair --state-dir /absolute/private/airport-state --file station.json --pin VERIFIED_STATION_FINGERPRINT
```

Use `airport-status` for the Station fingerprint, Bridge address, peer list and recovery configuration. `unpair --pin FINGERPRINT` closes new admission from that peer. Historical signed records can still be verified using the previously pinned keys. The destination issues each Visa under its own policy. Approve capabilities, folders, and exact package operations on the host where they run.

## Inference

In **Connections**, add a local llama-server or an approved OpenAI or Anthropic API profile. Keys entered into the private console live in the running Station process. For a headless process, supply `--model-profile profile.json` and configure its key environment variable in the service environment.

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

For the OpenAI or Anthropic API, set the provider to `openai` or `anthropic`, specify an exact model, and use the default `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` environment variable or set `keyEnvironment` to its alternate name. Creator's optional drafting action sends the entered goal and examples to the selected model. Model-free planner packages work with an empty model list.

## SDK and maintenance

`compileAgentPlan` compiles typed actions, observations and goal conditions. Verified writes can declare affected host observations for repair and recheck. `compileHierarchicalPlan` composes bounded tasks with exact typed input and output bindings. Sign the returned controller and manifest with `signAgentPackage` or use `package-hierarchy` from the CLI. `scheduleStationBatch` plans a bounded set of eligible jobs and reports its placement baseline, selected assignment, dependency times, estimated transfer and search limits. The receiving Station remains responsible for live admission.

### Run an approved batch

In Missions, add jobs from approved Dots, set their estimates and dependencies, and review the proposed placements. Approve the review while its signed offers are current. The owner Station records one mission ID per job and queues ready jobs through the normal Bridge and Visa flow. It releases a dependency only after independently verifying that child's signed result. Running and paused jobs reserve the planned Station's capacity within this owner Station's batches. The signed placement is a forecast. The destination's current policy still controls execution, and other owners can use capacity independently.

For automation, prepare a JSON object with a `jobs` array and optional `name`. Each job has `id`, positive `estimatedMs`, an optional `after` array of job IDs, and a normal portable-agent `request` with `kind: "agent"`, typed package inputs and an optional protection choice.

Start the Station before previewing a batch that uses local applications or models. The CLI reads the running Station's signed offers, including its loaded models and available capacity. A Creator build job can also include `creatorPreview` set to the signed `preview` returned by `creator-preview`. Use the same Creator package, `spec`, protection and budget in the job request. After the batch finishes, use `creator-review --id CHILD_MISSION_ID` and approve the exact artifact with `creator-install`.

```sh
superagent batch-preview --state-dir STATE --file jobs.json --out review.json
superagent batch-launch --state-dir STATE --file jobs.json --approval review.json
superagent batch-status --state-dir STATE --id BATCH_ID
superagent batch-cancel --state-dir STATE --id BATCH_ID
```

Review the assignments and any unscheduled jobs before launch. Runtime placement starts on the approved Station. For protected runs, the preapproved standby can resume using the original custody and recovery rules. After a coordinator restart, a repeated launch of the same approved review resolves to the existing batch. A child waiting for a temporarily offline or busy selected Station retries discovery within its approved time budget. Resolve an approval-related pause and retry the child using its existing mission ID. Cancel a batch to suppress waiting jobs and request cancellation of existing runs. Use Activity to inspect each child's Visa and download its signed result.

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
