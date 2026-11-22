# SuperAgent operator release

The operator manages Windows and Ubuntu Stations, approves peers and capabilities, and owns where a mission can work or recover. The release keeps committed Station, travel, and recovery workflows available.

## Acceptance criteria

1. A clean install supports Station setup, fingerprint pairing, approved capability folders, standby approval, and a mission launch from the console or CLI. The operator can see current authority, approvals, run history, signed results, and next actions after a failure.
2. A Station advertises an approved, versioned capability under a signed expiring offer. Its Visa binds the exact capability, inputs, output scope, Passport, mission, Station and expiry. The receiver applies its own policy and the runtime enforces the registered input and output schemas.
3. Restore and approved-library search use the same discovery, negotiation, travel, and checkpoint path. The restore mission checks catalog entries newest first and tracks attempts by Station and backup ID. An older copy on the same archive remains eligible after a corrupt newer copy.
4. A restore trial verifies the checksum, copies the approved SQLite backup into fresh private staging, opens it, checks database integrity, and queries the operator-approved probe. The signed receipt names the exact backup and permitted result. The archive keeps the backup and staging data local.
5. A protected restore commits an archive checkpoint before the trial. After that Station shuts down, the approved standby acquires a new Lighthouse epoch, retains the original Passport and mission ID, and completes through a replica under a fresh Visa. Restarting the former holder must yield a signed authority denial.
6. Fresh launches have independent mission IDs. A retry or service restart resumes a saved run. Scheduled work creates a fresh run, and cancellation stops future authorized work while an outstanding visit is reconciled. Existing state remains readable on upgrade.
7. Package the runtime, operator guide, release notes, quickstart, and sample-based demo recording. Run the baseline and release tests on Windows and Ubuntu and record the observed topology. Verify separately powered hardware when authorized hosts are available.

## Operator-defined missions

1. The console and CLI let an operator create, validate, preview, save, revise, launch, and schedule a mission of approved capability steps. A saved revision is immutable. An active run and a due schedule use their pinned revision.
2. A step can bind a typed field from an earlier signed finding and can run under an explicit equality condition. Reject unknown fields, mismatched types, forward references, unregistered actions, and malformed conditions before launch.
3. Restore determines whether its verified backup is older using the matching signed catalog and timestamp. A different Station holding the same backup ID and checksum produces the same version decision. A conditional library search uses the actual verified backup ID and attaches its signed finding.
4. Preview shows each step, required capabilities, eligible paired Stations, requested input and result fields. Run history shows pending, running, skipped, blocked, or complete steps, issued Visas and scope narrowing, and the operator action needed to unblock a run.
5. The signed checkpoint preserves the approved plan, previous results, and decisions under the original Passport and mission ID. After archive shutdown, Lighthouse recovery continues the first unfinished step and fences the former holder.
6. Export a signed run record from the console and CLI. Offline verification uses independent Station and Lighthouse fingerprints and checks the plan, Passport, mission, custody, relevant Visas, scoped findings, and the recorded step decisions. Modified, untrusted, or mismatched records fail verification.
7. Verify a console-built corrupt-newest restore with older-replica recovery and conditional search, a successful newest copy, a mirror of that same backup, a denied scope, editing during a run, scheduling, restart, modified records, and upgrade from 0.2.0. Run the baseline and focused checks from clean releases on Windows and Ubuntu and record the actual topology.
