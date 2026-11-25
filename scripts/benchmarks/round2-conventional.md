# Round 2 restore comparison: SuperAgent and a durable LangGraph workflow

`scripts/benchmark-round2-restore.mjs` runs the shipped SuperAgent builder mission and a durable LangGraph fixed-worker workflow (`scripts/benchmarks/round2_langgraph.py`) against the same synthetic fixtures. Data is local and synthetic. Listeners bind to loopback only.

## Run

```
node scripts/benchmark-round2-restore.mjs --trials 1 --out-dir dist/round2-kiro-benchmark [--runtime <installed copy>]
```

`SUPERAGENT_BENCH_PYTHON` must point to a Python with the pins in `round2-requirements.txt`. The runner refuses other versions. `--runtime` loads SuperAgent modules from an installed copy for release evidence.

`--out-dir` must name a directory that does not exist yet. The runner creates it exclusively and refuses to start if it exists, so earlier evidence, failed trials and other files are never deleted or overwritten. Without `--out-dir`, the runner creates a fresh `dist/round2-benchmark-XXXXXX` directory with `mkdtemp`. The only thing it cleans up is the shipped sample's own temporary Station directory, which `startOperatorSample` removes after confirming it sits in the OS temp folder.

## Shared fixture and success criteria

Each trial starts `startOperatorSample({ mode: 'builder' })` and copies its files: `newest.sqlite` and `older.sqlite` for checksums, `archive-approved/newest.sqlite` (corrupt), `archive-approved/older.sqlite`, `replica-approved/older.sqlite`, and `approved-library/`. Each copy is hash-checked. Both workflows get the same catalog entries, ordering (newest first), copies and probe. Both must:

1. Start before the catalog read.
2. Read the catalog once and reject the corrupt newest backup once.
3. Restore and query the older SQLite backup, matching the `release` probe.
4. Match `older-recovery.txt`.

## Scenarios

| | SuperAgent | LangGraph baseline |
| --- | --- | --- |
| Hold point | Archive older-backup checkpoint (`holdBackupId: 'older'`) | `interrupt_before=["restore_older"]` in SqliteSaver |
| Healthy | `operatorAction(archive, 'release-visit')` | release line on worker stdin |
| Crash | Stop only the Archive listener. Standby recovers through the Lighthouse. The old Archive is restarted to check fencing. | Kill the worker. A second worker process resumes the same thread from the checkpoint file. |
| Result check | Signed run record verified against `builderSampleTrust`, plus findings and restored artifacts | Harness opens the restored database read-only and checks hash, probe and backup ID |

The LangGraph restore copies through a temp file and rename. An existing restore with a matching checksum is reused, so a resume does not repeat the effect. The worker journal records the process ID for every node run, so the runner can count re-executed work.

## Local supervision and Lighthouse recovery

The baseline has no failure detector. In this benchmark the runner acts as the supervisor: it kills the worker and starts the replacement immediately. In practice, recovery time depends on whatever process manager does that job. Any process that can open the shared SQLite file can resume the thread. Nothing here checks which host is allowed to.

SuperAgent recovery needs no operator step. The Lighthouse holds the protected Passport lease and the latest encrypted checkpoint. When the Archive stops, the lease expires (3 s in the sample), and the owner-approved Standby claims authority under a new epoch. The restarted Archive is fenced by signed custody. Every Station enforces its own approval and Visa, and the result is a signed record verified against pinned identities. The fencing restart is a test probe, not a recovery step.

LangGraph deployments can add authentication, leases, signing, fencing and per-host policy. This baseline does not include them, and each would need to be built and administered separately. The comparison does not claim LangGraph cannot do these things.

## Measurements

The output directory contains:

- `trials/<n>-<scenario>/{superagent,langgraph}.json` and `raw-trials.jsonl`: one record per trial, including failures.
- `summary.json`: environment and versions, then aggregates per approach and scenario with pass counts, every failure, median timings, interventions and duplicate totals.

Timing runs from launch or worker spawn to a verified result. Setup, fencing, signature verification and teardown are reported separately. SuperAgent completion is observed by the shipped 150 ms polling helper. No sleeps were added to either workflow.

Interventions are labelled as operator (a scripted approval), injected (a fault or test probe) or supervisor (the runner restarting a worker).

Bytes:

- **Approved result bytes.** SuperAgent: the signed run record JSON. LangGraph: the unsigned `result.json`.
- **SuperAgent traffic.** The sum of each Station's product counters `traffic.bridge.sent` and `traffic.lighthouse.sent` (payload bytes), read through its private `/api/state`. The token is read in memory and never logged. Snapshots are taken before launch, at the held checkpoint and at the end. Excluded: HTTP headers, TCP/IP framing, Lighthouse process replies and the console reads. In the crash case, Archive bytes sent between the checkpoint snapshot and the stop are lost, and the restarted Archive counts from zero.
- **LangGraph IPC.** Bytes on worker stdout (JSON events) and stdin (release lines). Shared SQLite and fixture file I/O is excluded.
- **On-disk state.** Station and Lighthouse state directory sizes, and SqliteSaver database, WAL and SHM sizes.

## Known limits

- SuperAgent runs first in every trial, because LangGraph uses that trial's copied fixtures.
- With `--trials 1` there is no spread around the medians.
- After a crash, SuperAgent restores from the Replica copy. The LangGraph worker reads the first verified shared copy.
- Results are published as measured, including where SuperAgent is slower.
