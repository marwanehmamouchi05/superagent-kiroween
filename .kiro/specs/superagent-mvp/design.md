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

## Prototype boundaries

The demo uses one planned visit and manual exchange of three files. Its folder checks assume owner-controlled fixture directories and stable filesystem links. The optional cloud adapter was checked with a mocked provider. Physical-device and live-provider runs remain to be verified.
