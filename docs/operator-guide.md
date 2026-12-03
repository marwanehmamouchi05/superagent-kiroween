# SuperAgent operator guide

## Install and open a Station

Install the release archive with Node.js 24 and npm. The package includes the operator console, the standalone Station and Lighthouse commands, and the sample.

On Windows PowerShell, from the directory containing the release archive:

```powershell
$prefix = Join-Path $env:LOCALAPPDATA 'SuperAgentRuntime'
npm install --global --prefix $prefix .\superagent-station-2.0.4.tgz
$sa = Join-Path $prefix 'superagent.cmd'
$state = Join-Path $env:LOCALAPPDATA 'SuperAgent\operator-home'
& $sa init --state-dir $state --name 'Home'
& $sa serve --state-dir $state --port 23119
```

On Ubuntu:

```sh
npm install --global --prefix "$HOME/.local" ./superagent-station-2.0.4.tgz
export PATH="$HOME/.local/bin:$PATH"
export SUPERAGENT_STATE_DIR="$HOME/.local/state/superagent/home"
superagent init --name Home
superagent serve --port 23119
```

The service prints the location of `operator-link.txt`. Open the URL in that file on the Station. The console uses a private link on loopback and the link changes when the service starts. The separate Bridge listener receives signed messages and encrypted capsules. For a remote Bridge, use `--host`, `--cert`, and `--key` with a trusted TLS certificate. Supply the reachable HTTPS origin with `init --endpoint` or export it with `identity --endpoint`.

## Pair and approve capabilities

1. Export the peer identity with `superagent identity --state-dir <peer-state>` and verify the fingerprint with its owner. In **Station setup**, load the peer identity file and enter the checked fingerprint. For automation, use `superagent pair --file <peer.json> --pin <verified-fingerprint>`.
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

## Give a Bridge backup addresses

Supply addresses that reach the same running Station through different network paths. In **Station setup**, enter the backup addresses before downloading the identity file. Share the updated file and pair it under the independently confirmed fingerprint. With the CLI:

```sh
superagent identity --state-dir ARCHIVE --endpoint https://archive-lan.example --bridge-alternate https://archive-cellular.example --bridge-alternate https://archive-pan.example > archive-identity.json
superagent pair --state-dir HOME --file archive-identity.json --pin VERIFIED_ARCHIVE_FINGERPRINT
superagent bridge-check --state-dir HOME --pin VERIFIED_ARCHIVE_FINGERPRINT
```

Use up to three backup addresses in preference order. `bridge-check` reports the first reachable address that proves the paired Station identity and any unavailable addresses tried before it. Both Stations can advertise routes so that return traffic can switch paths too. Upgrade both peers before configuring backup routes.

Every remote address uses HTTPS with a certificate trusted by the caller. Ethernet, Wi-Fi, a WAN or cellular connection, and a VPN can carry the Bridge when the OS can reach the configured address. For a nearby Bluetooth path, pair the devices and establish a Bluetooth Personal Area Network in the OS, then use the reachable PAN address or hostname. Use an address that matches the certificate. [Windows Bluetooth PAN setup](https://support.microsoft.com/en-us/windows/hardware/bluetooth/connect-to-a-bluetooth-network-in-windows) · [NetworkManager Bluetooth profiles](https://networkmanager.dev/docs/api/latest/nmcli-examples.html#example-17)

After a transport interruption the Bridge can retry the same sealed handoff over another verified route. A prepared transfer retains its addresses across restarts. If all paths are unavailable, it waits for a reachable route. Protected execution also requires a reachable Lighthouse and current authority. Configure recovery separately for loss of the entire Station.

## Authorize a standby

Run `superagent-lighthouse --state-dir <independent-state> --owner-pin <home-pin>` at the owner-approved Lighthouse. Use its pinned identity and HTTPS origin outside loopback. Pair the Lighthouse at Home and the standby. Pair the catalog and archives at the standby so it can reach eligible replicas.

On the standby, authorize the original owner's fingerprint in the console or run `superagent standby-allow --file <approval.json>` with `{"owner":"home-fingerprint"}`. At Home, set the recovery policy with `superagent recovery --file <recovery.json>`. Use the paired `standby` and `lighthouse` fingerprints and `leaseSeconds` from 2 to 120. A protected launch obtains its own signed standby approval and saves its initial checkpoint with the Lighthouse.

## Run and maintain missions

### Build a mission

Open **Mission builder** in the Station console. Name the plan, add up to eight ordered steps, and set each capability's inputs. A source selector lists compatible fields from earlier signed findings. A search query can combine text and signed fields. Use **Run when** to test a previous field for equality.

Choose **Preview plan** to see the requested actions, signed offers from eligible paired Stations, inputs and conditions, and fields available to later steps. Offers expire. The receiving owner reviews scope again when the agent requests its Visa. **Save revision** signs the plan with the operator Station's key. Pick a saved mission to edit it and save a new revision. **Launch saved revision** and **Schedule revision** use the revision you previewed and saved. A schedule retains that revision until you replace the schedule. Each launch has a fresh mission ID. Retry, service restart, and standby takeover keep that ID and the approved revision.

For the conditional restore drill, add a restore step and a search step. Select `restore.backupId` as the search query source and `restore.older` equals `True` as the condition. `older` compares the restored backup's creation time to the newest entry in the signed catalog. Another copy of the same newest backup has the same version. As restricted facts become available, the console shows step decisions, granted Visas, custody, and matching paths. A denial pauses a step with the policy or connection to check. Retry after resolving it. A step whose required input was skipped needs a new revision that changes its condition or input.

For automation, save a version 1 definition in this format.

```json
{
  "version": 1,
  "name": "Restore and find instructions",
  "steps": [
    { "id": "restore", "kind": "restore", "input": { "project": "example", "probe": { "id": "release", "value": "ready" }, "report": "record" } },
    { "id": "search", "kind": "search", "input": { "query": { "from": "restore", "field": "backupId" }, "limit": 1 },
      "when": { "from": "restore", "field": "older", "equals": true } }
  ]
}
```

```text
superagent plan-preview --file definition.json --protected
superagent plan-save --file definition.json
superagent plan-list
superagent plan-read --id <plan-id> --revision 1
superagent launch --plan <plan-id> --revision 1 --protected --wait
superagent schedule --plan <plan-id> --revision 1 --interval 3600 --protected
```

Use `plan-save --id <plan-id> --revision <current-revision>` to publish a new revision from the existing plan. Restore steps use a catalog and an archive visit, with additional visits for failed copies. A plan can use up to 16 scoped visits within the Passport's custody limit. Protected runs use the one standby approved by the Passport. Keep the standby, Lighthouse, and at least one eligible replica available during an archive outage.

### Verify a signed run record

Open a settled builder mission and choose **Download signed run record**, or use `superagent export-run --id <mission-id> --out run.json`. Supply the participating Station fingerprints and the Lighthouse fingerprint in a separate `trust.json` that you have checked with their owners. Use `{"stations":["<home-pin>","<archive-pin>"],"lighthouses":[]}` as the shape for an unprotected run, adding each participating Station. For protected runs add the trusted Lighthouse fingerprint to `lighthouses`.

```text
superagent verify-record --file run.json --trust trust.json
```

Verification works without a running Station or network connection. It checks the Passport, plan revision, scoped Visas, signed results, authority and recovery signatures, and step inputs and decisions. The record includes approved results and the signed scopes needed to verify them. A checks-only restore includes checksum, integrity and probe checks. A search includes approved relative paths and scores. Backup files and the trial directory stay at the archive.

### Run a standalone mission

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

For an existing 0.3.0 deployment, keep a backup of the Station and Lighthouse directories, stop the service processes, and install 0.4.0. Start with the same directories and Bridge addresses. Confirm the Station fingerprints, approvals and current missions in `identity`, `history` and the console. The platform records new approvals and packages in the existing signed profile and package store. [Platform CLI and upgrade reference](platform-cli.md)

For a 0.2.0 deployment, stop `serve` and Lighthouse, keep an operator-owned backup of each state directory, and install the 0.3.0 package. Start the new binaries with the same state directories and Bridge ports. Confirm the Station fingerprint with `identity` and existing history with `history`. The 0.2.0 profile, approvals, schedules, and standalone checkpoints use the same formats. Builder plans are added when first saved. Upgrade all participants before launching protected builder missions so each can honor plan-scoped Visas and the Lighthouse run attestation.

For a Station that predates the operator profile, run the new `superagent init` with the existing state directory to reuse its fingerprint. Use `superagent-station resume --state-dir <old-state> --folder <approved-folder>` for a legacy standalone mission.
