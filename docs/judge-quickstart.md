# Kiroween restore quickstart

Install the packaged build with Node.js 24, then run:

```text
superagent-demo --mode outage
```

The sample starts Home, Catalog, Archive, Replica, Standby, and a Lighthouse with independent identities and private temporary folders. It uses synthetic SQLite data and zero model calls.

1. Open the URL in the printed Home private console link file. The run shows its Passport, mission ID, and current authority.
2. Open the Archive console link to see its checkpointed visit. Press Enter in the terminal when prompted to stop the archive.
3. Watch the standby acquire a new epoch. The Replica opens the backup and checks both integrity and the approved probe. The console shows the same mission ID and the signed result. The terminal also checks the stale archive's denial after restarting it.
4. Press Enter to shut down the temporary Stations and console servers.

Use `superagent-demo --mode fallback --automatic` to see a corrupt newest backup followed by an older successful restore on the same archive. Use `superagent-demo --mode search --automatic` to run the approved-library mission through the same routing and Visa path. The final `RESULT` record includes signed evidence and the observed topology.
