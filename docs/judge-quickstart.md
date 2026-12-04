# Kiroween judge quickstart

To judge the portable-agent experience through the Station console, use the [travel-first demo path](kiroween-travel-demo.md). It opens on Send a SuperAgent and follows the same Passport across Stations.

Run the **notebook recovery** demo first. It saves a draft and a signed finding, stops the active Editor process, and finishes the same note on Standby. The sample uses synthetic data, separate local processes, and zero model calls.

Download the `superagent-station-*.tgz` archive and its matching `.sha256` file from the same release into an empty test folder. Run the commands below from that folder. Use Node.js 24 or later, npm, and a machine that permits local services on `127.0.0.1`.

### Windows PowerShell

```powershell
$archives = @(Get-ChildItem -File -Filter 'superagent-station-*.tgz')
if ($archives.Count -ne 1) { throw 'Use a test folder with one SuperAgent release archive' }
$archive = $archives[0].FullName
$expected = ((Get-Content -Raw -LiteralPath ($archive + '.sha256') -ErrorAction Stop).Trim() -split '\s+')[0]
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ine $expected) { throw 'Archive checksum mismatch' }
npm.cmd install --offline --ignore-scripts --no-audit --no-fund --prefix .\superagent-judge $archive
if ($LASTEXITCODE -ne 0) { throw 'Installation failed' }
.\superagent-judge\node_modules\.bin\superagent-platform-demo.cmd --automatic --out-dir .\notebook-evidence
```

### Ubuntu

```bash
archives=(./superagent-station-*.tgz)
if [ "${#archives[@]}" -eq 1 ] && [ -f "${archives[0]}" ]; then
  archive="${archives[0]}"
  sha256sum --check -- "$archive.sha256" &&
    npm install --offline --ignore-scripts --no-audit --no-fund --prefix ./superagent-judge "$archive" &&
    ./superagent-judge/node_modules/.bin/superagent-platform-demo --automatic --out-dir ./notebook-evidence
else
  printf '%s\n' 'Use a test folder with one SuperAgent release archive.' >&2
fi
```

The terminal reports the original mission and Passport, the saved draft, the Editor process exit, and Standby's takeover. It checks that the former Editor is fenced and that the final notebook contains one ready note for `apollo-r17`. The terminal prints the offline verification command using your installed path and exact record and trust filenames. Run that command after the demo has exited.

To follow the Station screens in a browser, replace `--automatic` with `--station-console`. Open the address from the Home Station private link file printed by the launcher and follow the [travel-first steps](kiroween-travel-demo.md). The terminal pauses at the saved draft so you can inspect Editor before stopping it. The next pause lets you open the completed note on Standby. If the host blocks localhost networking, use a machine that permits local sockets or verify a recorded receipt with its separately confirmed trust file. The offline verifier starts no Station.

## Second exercise — restore an older SQLite backup

On Windows use `.\superagent-judge\node_modules\.bin\superagent-demo.cmd`. On Ubuntu use `./superagent-judge/node_modules/.bin/superagent-demo`. Pass these options to run the prepared mission.

```text
--mode builder --automatic --out-dir ./restore-evidence
```

The sample starts Home, Catalog, Archive, Replica, Standby, and Lighthouse as separate processes on loopback. Each has its own signing identity and temporary state. The newest SQLite copy on Archive is corrupt. Archive and Replica both have the valid older backup. The sample uses synthetic data and zero model calls.

Remove `--automatic` to build the restore mission in the console and observe the checkpoints yourself.

1. Open the URL in the printed Home private console link file. In **Mission builder**, name the mission `Restore and find recovery instructions`.
2. Add **Restore newest usable backup**. Enter project `kiroween`, probe ID `release`, and expected value `SQLite restore verified`. Request **Checks and probe record**.
3. Add **Search approved library**. Select `restore.backupId` as **Search query source**. Set **Run when** to `restore.older` and **Equals** to **True**. Set the match limit to one.
4. Check **Protect with Lighthouse standby**. Choose **Preview plan**, inspect the offers and fields, then **Save revision** and **Launch saved revision**. Record the mission ID and Passport ID from Home.
5. When the terminal reports the older-backup checkpoint, open the Archive private console link and inspect its checkpointed visit. Press Enter in the terminal to stop Archive.
6. Home shows the same mission and Passport under Standby authority. Open the signed Visa granted by Replica. It grants checks only. The restore finding shows that SQLite opened, integrity passed, and the probe matched. The search uses the signed ID `older` and attaches `older-recovery.txt`. The terminal restarts Archive and checks its signed retirement. Reopen the Archive private link file to see its renewed console URL and the fenced visit.
7. Download the signed run record from Home or use the copy in `restore-evidence`. The terminal prints the verification command with the run-specific record and trust files. Press Enter to close the temporary processes. The evidence files remain accessible for verification.

```text
superagent verify-record --file ./restore-evidence/run-<mission-id>.json --trust ./restore-evidence/trust-<mission-id>.json
```

The demonstration trust file comes from the sample Stations' identities. Compare those independently to the identity fingerprints printed in the final topology. A real deployment supplies fingerprints checked with each Station owner and its Lighthouse operator.
