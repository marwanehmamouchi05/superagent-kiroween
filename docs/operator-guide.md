# SuperAgent operator guide

## Install and open a Station

Install the release archive with Node.js 24 and npm. The package includes the operator console, the standalone Station and Lighthouse commands, and the sample.

On Windows PowerShell, from the directory containing the release archive:

```powershell
$prefix = Join-Path $env:LOCALAPPDATA 'SuperAgentRuntime'
npm install --global --prefix $prefix .\superagent-station-0.2.0.tgz
$sa = Join-Path $prefix 'superagent.cmd'
$state = Join-Path $env:LOCALAPPDATA 'SuperAgent\operator-home'
& $sa init --state-dir $state --name 'Home'
& $sa serve --state-dir $state --port 23119
```

On Ubuntu:

```sh
npm install --global --prefix "$HOME/.local" ./superagent-station-0.2.0.tgz
export PATH="$HOME/.local/bin:$PATH"
export SUPERAGENT_STATE_DIR="$HOME/.local/state/superagent/home"
superagent init --name Home
superagent serve --port 23119
```

The service prints the location of `operator-link.txt`. Open the URL in that file on the Station. The console uses a private link on loopback and the link changes when the service starts. The separate Bridge listener receives signed messages and encrypted capsules. For a remote Bridge, use `--host`, `--cert`, and `--key` with a trusted TLS certificate. Supply the reachable HTTPS origin with `init --endpoint` or export it with `identity --endpoint`.

## Pair and approve capabilities

1. Export the peer identity with `superagent identity --state-dir <peer-state>` and verify the fingerprint with its owner. In **Station setup**, paste the peer JSON and enter the checked fingerprint. For automation, use `superagent pair --file <peer.json> --pin <verified-fingerprint>`.
2. At the receiving Station, paste the capability policy under **Approved capabilities** or use `superagent approve --file <policy.json>`. Owner entries are fingerprints of paired Stations. A protected replica visit requires approval for both the original owner and the standby.
3. A provider maps each approved backup ID to a file in its own directory. Use a closed, self-contained SQLite backup. The archive keeps trials in the staging folder. Each trial gets its own private directory, including a trial interrupted by shutdown.

The library policy has this structure:

```json
{
  "id": "library.search.v1",
  "folder": "/srv/superagent/library",
  "owners": ["verified-owner-fingerprint"]
}
```

For backup catalog approval, use `backup.catalog.v1` with `folder`, `owners`, `project`, and `backups`. Each backup has `backupId`, `checksum` (SHA-256), `createdAt` (UTC), and `copies` (archive fingerprints). The mission considers the newest first.

For archive approval, use `backup.restore.sqlite.v1` with `folder`, `owners`, `project`, `staging` (an existing subdirectory), `catalogs` (approved paired catalog fingerprints), and `archives` (objects with `backupId` and relative `file`). Configure the allowed `probe` as `{"id":"release","value":"ready"}` and `report` as `checks` or `record`. The database needs the ordinary table `restore_probe` with `id` and `value` columns. The verifier reads one approved record from the verified copy. The current trial size limit is 128 MiB.

## Authorize a standby

Run `superagent-lighthouse --state-dir <independent-state> --owner-pin <home-pin>` at the owner-approved Lighthouse. Use its pinned identity and HTTPS origin outside loopback. Pair the Lighthouse at Home and the standby. Pair the catalog and archives at the standby so it can reach eligible replicas.

On the standby, authorize the original owner's fingerprint in the console or run `superagent standby-allow --file <approval.json>` with `{"owner":"home-fingerprint"}`. At Home, set the recovery policy with `superagent recovery --file <recovery.json>`. Use the paired `standby` and `lighthouse` fingerprints and `leaseSeconds` from 2 to 120. A protected launch obtains its own signed standby approval and saves its initial checkpoint with the Lighthouse.

## Run and maintain missions

Launch from the console or use `superagent launch --file <mission.json> --wait`. A restore input has this structure:

```json
{
  "kind": "restore",
  "protected": true,
  "input": {
    "project": "example",
    "probe": { "id": "release", "value": "ready" },
    "report": "checks"
  }
}
```

For a search, use `"kind":"search"` and `"input":{"query":"backup rotation","limit":5}`. The finding contains approved relative paths and scores. Every launch creates a fresh ID. `history` lists saved runs and `status --id <mission-id>` includes the Passport, signed Visas, custody chain, and signed findings. The console renders the same data.

Use `retry --id <mission-id>` after restoring a peer, approval, or service. The saved run keeps its mission ID. Use `cancel --id <mission-id>` to stop future work. For an active visit, the service asks the receiver to close the Visa and uses the signed return or closure to reconcile custody. Cancellation stays pending while the receiving Station is unreachable.

Schedule a mission from its launch form or pass a mission file with `interval` in seconds to `schedule --file <schedule.json>`. The service checks schedules while running. After downtime, it queues one due run and moves the schedule to its next future interval. Use `unschedule --id <schedule-id>` to remove it.

Restart `serve` with the same state directory and Bridge port to resume saved work. Run it as your account under your normal Windows Task Scheduler or Ubuntu systemd user service if you want automatic startup. Keep the node runtime, state directory, approved folders, and TLS configuration accessible to that account.

## Upgrade existing Station state

Keep an operator-owned backup of the state directory before an upgrade. Run the new `superagent init` on the existing state directory to reuse its Station fingerprint. The operator stores its profile and run slots beside the legacy files. Use `superagent-station resume --state-dir <old-state> --folder <approved-folder>` for a pre-existing legacy mission. Its Passport, controller release, and checkpoint continue to use the standalone CLI.
