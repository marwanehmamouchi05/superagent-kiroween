# Kiroween mission builder quickstart

Install the standalone 2.0.0 package with Node.js 24 and npm. Start the restore drill with the following command.

```text
superagent-demo --mode builder --out-dir ./judge-evidence
```

The sample starts Home, Catalog, Archive, Replica, Standby, and Lighthouse as separate processes on loopback. Each has its own signing identity and temporary state. The newest SQLite copy on Archive is corrupt. Archive and Replica both have the valid older backup. The sample uses synthetic data and zero model calls.

1. Open the URL in the printed Home private console link file. In **Mission builder**, name the mission `Restore and find recovery instructions`.
2. Add **Restore newest usable backup**. Enter project `kiroween`, probe ID `release`, and expected value `SQLite restore verified`. Request **Checks and probe record**.
3. Add **Search approved library**. Select `restore.backupId` as **Search query source**. Set **Run when** to `restore.older` and **Equals** to **True**. Set the match limit to one.
4. Check **Protect with Lighthouse standby**. Choose **Preview plan**, inspect the offers and fields, then **Save revision** and **Launch saved revision**. Record the mission ID and Passport ID from Home.
5. When the terminal reports the older-backup checkpoint, open the Archive private console link and inspect its checkpointed visit. Press Enter in the terminal to stop Archive.
6. Home shows the same mission and Passport under Standby authority. Open the signed Visa granted by Replica. It grants checks only. The restore finding shows that SQLite opened, integrity passed, and the probe matched. The search uses the signed ID `older` and attaches `older-recovery.txt`. The terminal restarts Archive and checks its signed retirement. Reopen the Archive private link file to see its renewed console URL and the fenced visit.
7. Download the signed run record from Home or use the copy in `judge-evidence`. The terminal prints the verification command with the run-specific record and trust files. Press Enter to close the temporary processes. The evidence files remain accessible for verification.

```text
superagent verify-record --file ./judge-evidence/run-<mission-id>.json --trust ./judge-evidence/trust-<mission-id>.json
```

The demonstration trust file comes from the sample Stations' identities. Compare those independently to the identity fingerprints printed in the final topology. A real deployment supplies fingerprints checked with each Station owner and its Lighthouse operator.

For unattended checks use `superagent-demo --mode builder --automatic --out-dir ./judge-evidence`. The standalone `--mode outage`, `--mode fallback`, and `--mode search` demos remain available.
