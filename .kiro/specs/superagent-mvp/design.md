# Design Document

## Overview

SuperAgent uses Node.js 24 built-in modules for local residence and one authorized visit. The default fixture mode runs without network inference.

## Architecture

| File | Role |
| --- | --- |
| `src/station.js` | Key custody, passport, residence and Governor grants, gated file operations, atomic checkpoint, mission loop |
| `src/cli.js` | Resident and travel commands |
| `src/station-lock.js` | OS lock for one CLI command per local state directory |
| `src/travel.js` | Passport export, Visa issuance, source suspension, and Airport admission |
| `src/bridge-crypto.js` | Signed envelopes encrypted to the destination |
| `src/model.js` | Default fixture mode and opt-in Chat Completions summarization |
| `scripts/Register-Residence.ps1` | Opt-in Windows sign-in task with a preview |
| `controller/controller.js` | Portable deterministic controller with a CRLF-normalized SHA-256 digest |
| `fixtures/project-notes` and `fixtures/visitor-notes` | Independent synthetic note sets for the home and visitor Stations |
| `test/*.test.js` | Restart, grants, capsule, transport, ownership, and inference coverage |

State directory (explicit, outside the repo): `station-key.pem` (Ed25519 PKCS8, mode 0600), `passport.json`, `residence-grant.json`, `governor-grant.json`, `checkpoint.json`, `denials.log`.

## Components

- **Signing.** Every document is `{payload, signature}`. The signature covers the canonical (sorted-key) JSON of the payload, made with `crypto.sign(null, ...)` over Ed25519. The Station's own public key is the trusted issuer key.
- **Passport.** The issuer establishes citizenship. The signed agent ID, controller digest, and independent model profile are stable for the demo. A visitor Station pins the home issuer key during admission. The Station imports the controller bytes it verified.
- **Grants.** Residence permits local execution across commands. Governor permits operations in an approved real directory. A visitor uses the separately approved Visa. The active grant is checked for every file operation.
- **Gate.** Tool requests pass schema, grant, and resolved path checks. The Station records denied path requests in `denials.log`.
- **Mission.** Each step reads a note through the Gate and creates a report section. The signed checkpoint stores the section before the Gate updates the report. Report writes replace the file atomically. Saved sections can rebuild the report after a failure, with a unique marker per mission step.
- **Checkpoint.** Written to a temp file, fsynced, renamed. Includes an `integrity` Ed25519 signature over the other fields.

## Bridge and Airport

1. A exports its public passport. B verifies A's fingerprint and signs an expiring Visa bound to that agent, model profile, controller digest, and B's X25519 receiving key. B saves the local folder authorization.
2. A validates B's fingerprint and Visa, seals the approved controller and checkpoint to B, and saves the departure record before exporting the capsule. If export fails, retry exports the same capsule while A stays suspended.
3. B verifies A's signature, decrypts the capsule, checks the passport and checkpoint, and confirms the approved controller release and model profile. It saves the incoming controller and a locally signed checkpoint, then commits the arrival record. A replay of the same arrival preserves B's newer work.

## Verification

On Windows with Node.js 24.19.0, 21 tests passed with sequential execution. The travel test used separate CLI processes and isolated state. It made the source state and fixtures unavailable before B accepted and resumed. It verified unchanged agent identity, mission identity, and controller digest, along with preserved and destination-local report sections. Rejected cases included tampering, an expired Visa, an unapproved folder, a mismatched model, and source resume after departure. The sign-in helper's preview quoted paths with spaces, left Task Scheduler unchanged, and refused a departed Station.

## Extended Station and recovery design

One Bridge origin can serve multiple Station identities. The sender selects the destination by the fingerprint on the signed Visa. The listener uses that Station's key and lock to authenticate the request and acknowledge the durable arrival. Each configured Station holds one Passport, its own grants, and its own checkpoint. Configured state and work directories are disjoint.

For a protected visit the original Passport fixes the Lighthouse and approved standby. The sender persists its departure, then the Lighthouse reserves the Visa and exact capsule for the receiver under a newer epoch. The receiver durably screens and records the arrival before the Lighthouse permits new work. Onward visits carry signed custody and fit within their parent Visa. Each return moves authority to the previous Station. The Lighthouse preserves the previous visitor's encrypted checkpoint during onward reservation so a verified closure can restore it. The standby can recover the latest encrypted checkpoint if the lease expires and every external effect has a known outcome.

Each recoverable operation holds a signed reservation. The Station saves the encrypted result before sending its commit, allowing a retry after a lost acknowledgement. If the standby takes over an unfinished compute reservation, the prior Station can submit its signed result to the findings archive. Reading that archive leaves the active checkpoint unchanged.

Model settlement uses a signed request for one GGUF digest, size, and destination capacity. The Bridge can accept that file in authenticated encrypted chunks and report the saved offset. The installer checks the complete digest and format before committing the file. The operator can approve a local llama-server executable by digest and set its CPU and context limits. The Station authenticates its loopback inference process. A Windows task or Linux user unit starts each registered standing resident's approved job and restores its local model when needed.

## Agent collaboration

Each specialist issues its own single-use invitation for a configured job and requester. A Lighthouse signature can attest the current requester Station after takeover. The Bridge exchanges sealed orders, durable queue acknowledgments, and encrypted signed results. A worker confirms its original grant and runs its existing local read-only tool. The checkpoint holds the completed receipt before the local inbox reports completion, allowing a retry to recover the receipt after a restart. The coordinator carries the exact requests and reply keys in its checkpoint, so an approved successor can collect the same orders from their pinned workers.

## Verification boundaries

Folder checks assume owner-controlled directories and stable filesystem links. Physical-device, independent cloud, and combined recovery and residence rehearsals remain pending. See the task list for the scope of verified runs.

## Backup routing

The backup-finder has a deterministic controller and a portable signed checkpoint. Owners give it a project ID and pin the origins and keys of trusted Stations. A catalog advertises its capability and returns a signed list of candidate backups in copy preference order. Archives advertise the backup IDs they can verify. A Station publishes an expiring signed offer and evaluates a signed request against local policy. An archive can narrow its grant to a match result for one backup and withhold the measured digest.

Each accepted request issues a normal destination Visa with additional mission and scope terms. The source uses the existing Bridge departure and custody records. Catalog and archive visitors run their admitted action, save a signed bounded result, and return the same Passport and mission to the home Station. The archive maps the approved ID to an owner-configured file and hashes it locally. The home Station checks the signed result and uses the catalog and available archive offers when preparing the next leg.

The signed checkpoint keeps route decisions, accepted Visas, and completed findings. A failure before departure permits a new candidate. Once the source has prepared a capsule, it uses the existing Bridge receipt and signed closure reconciliation to resolve the active leg. The demo's loopback view reads execution events. Stopping the preferred archive changes a real listener's availability.
