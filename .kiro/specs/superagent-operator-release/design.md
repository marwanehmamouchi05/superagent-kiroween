# Operator release design

An operator profile pins peer fingerprints and endpoints and grants folders to individually registered capabilities. The local console and automation CLI use the same profile and run service. Long-lived identity is kept separately from per-run resident or visiting state. Incoming capsules route by the exact encryption recipient, allowing successive Visas at one archive with durable replay records. Existing Station directories remain directly usable with the shipped CLI.

The built-in registry exposes a catalog, a SQLite restore verifier, and the existing library search. Each adapter defines typed input, one local operation, and bounded result data. A Visa carries the exact adapter version and scope. A restore request uses a signed catalog finding to bind its backup ID and checksum. A receiver maps IDs to its own files and can narrow a result to checks. The library adapter calls the approved file finder against its configured root.

The same portable controller routes both mission types. It persists each accepted Visa and outcome in a signed checkpoint. A restore leg commits an admitted checkpoint before staging. Trial files are kept in a unique archive-owned directory. A failed checksum or SQLite check is a signed outcome that leaves distinct backup IDs eligible.

The Lighthouse remains the recovery authority. A protected recovery records a signed custody transition to the standby. The standby uses the last committed checkpoint, records the interrupted attempt, and can negotiate a replica visit as the active holder. The returning prior Visit is fenced by its stale epoch. Verification uses an operator-controlled pause after the archive checkpoint so the outage occurs before the final trial result.

## Mission builder

Version 1 definitions declare an ordered set of catalog, restore, and library steps. Inputs are typed literals, earlier output references, or text templates composed of literals and earlier string fields. An equality condition reads one earlier step field. Only verified findings yield outputs. Restore derives its backup ID, checksum, and older-copy decision from the accepted restore and matching catalog.

The owner signs each plan revision and links it to its predecessor. Launch and schedule capture the signed revision. Existing standalone mission checkpoints and Passports keep their current formats. A plan checkpoint pins the revision and records accepted Visas, signed findings, step decisions, and the current step. The same portable controller routes each resolved step. A plan Visa includes the plan digest and step ID in its signed capability terms.

The last holder signs the completed run record. It includes the approved plan, Passport, mission ID, Visa and finding envelopes, signed custody chain, and signed Lighthouse authority for protected runs. Offline verification uses operator-supplied fingerprints and recomputes the decisions and typed bindings. Checkpoint files, backup bytes, and unapproved result fields stay outside the export.

Kiro owns `src/mission-definition.js` and `test/mission-definition.test.js`. Codex owns the console, CLI, signed plan storage, checkpoints, travel integration, report verification, and packaged acceptance runs.
