# Requirements Document

## Introduction

SuperAgent for Kiroween is one owner-authorized, portable agent that resumes a file-based mission. The local resident Station uses Node.js 24 built-in APIs and restores a signed checkpoint across CLI invocations. A signed passport preserves identity and controller integrity. The Station enforces separate Residence and Governor grants for an approved fixture folder. A destination Station can grant a single visit and resume the same mission from an encrypted capsule.

### Assumptions (chosen during clarify, not user-confirmed)

- Each Station keeps its own Ed25519 key file, generated with node:crypto, in a local state directory outside the repository. The directory is set explicitly with `--state-dir` or an environment variable, with no default. The key file is never committed or logged.
- The mission is a fixed sequence of deterministic steps over synthetic fixture notes. Each step reads one note and appends one section to a project report. The checkpoint records the next step.
- The deterministic adapter is the default. Cloud summarization requires explicit opt-in and a compatible HTTPS model configuration on each Station. The Station validates all proposed file actions independently.

### Out of Scope

Credentials, uploads, model training, publishing, purchases, recovery on a different device, and unrelated features.

## Glossary

- **Station**: The local host process that holds the signing key, grants, checkpoint, and execution authority for the agent.
- **Agent**: The portable mission-running entity identified by a stable Agent_ID.
- **Agent_ID**: The stable identifier of the Agent, recorded in the Passport.
- **Passport**: A document signed by the Station, as issuing authority, that binds the Agent_ID to the issuer and to the Controller_Digest.
- **Controller**: The portable mission control package that the Agent runs.
- **Controller_Digest**: The SHA-256 digest of the Controller package.
- **Issuer**: The Station identity, represented by its Ed25519 public key, that signed the Passport.
- **Residence_Grant**: A standing, signed local grant that permits the Agent to run on the Station and restore from the local checkpoint.
- **Governor_Grant**: A signed grant, separate from the Residence_Grant, that permits the Agent to read and write files inside one Approved_Folder.
- **Approved_Folder**: The single synthetic fixture folder named in the Governor_Grant.
- **Checkpoint**: The durable local record of Agent_ID, Controller_Digest, mission identifier, next step index, and completed work.
- **Mission**: The synthetic project-report task, made of ordered steps over fixture notes.
- **Model_Adapter**: The interface that proposes the next tool request. The default is a local fake implementation.
- **Tool_Request**: A file operation proposed by the Model_Adapter.
- **State_Directory**: The local directory outside the repository that holds the Station key file, Passport, grants, and Checkpoint.
- **CLI**: The command-line interface of the Station.
- **Fixture**: Synthetic project-note files stored in the repository.
- **Capsule**: The signed, encrypted portable package carrying the Controller, Agent_ID, mission state, and completed work between Stations.
- **Visa**: A destination-specific, expiring grant with a narrow file capability issued by a receiving Station.
- **Source_Station**: The Station that an Agent departs from.
- **Destination_Station**: The Station that receives an Agent.
- **Suspension_Record**: The saved record that the Source_Station has handed off execution authority.

## Requirements

### Requirement 1: Station key and state storage

**Status:** IMPLEMENTED SLICE

**User Story:** As a Station owner, I want the signing key kept outside the repository, so that secrets are never committed or exposed.

#### Acceptance Criteria

1. WHEN the CLI starts and no key file exists in the State_Directory, THE Station SHALL generate an Ed25519 key pair with node:crypto and write the private key to a file in the State_Directory.
2. WHERE the environment variable SUPERAGENT_STATE_DIR is set, THE Station SHALL use its value as the State_Directory.
3. WHILE neither the `--state-dir` option nor SUPERAGENT_STATE_DIR is set, THE Station SHALL refuse to start and report that an explicit state directory is required (revised from an OS-profile default at the owner's request).
4. IF the State_Directory resolves to a path inside the repository, THEN THE Station SHALL refuse to start and report an error naming the configuration problem.
5. THE Station SHALL exclude private key material from CLI output, log output, and error messages.

### Requirement 2: Signed passport with stable identity

**Status:** IMPLEMENTED SLICE

**User Story:** As a Station owner, I want a signed passport with a stable agent ID, so that the same agent is recognized across CLI invocations.

#### Acceptance Criteria

1. WHEN a Mission is started and no Passport exists, THE Station SHALL create a Passport containing a generated Agent_ID, the Issuer public key, and the Controller_Digest, and sign the Passport with the Station private key.
2. WHEN the CLI is invoked and a Passport exists, THE Station SHALL reuse the Agent_ID recorded in the Passport.
3. WHEN the Station loads a Passport, THE Station SHALL verify the Passport signature against the Issuer public key and recompute the Controller_Digest of the Controller package before loading the Controller.
4. IF the Passport signature is invalid, the Agent_ID was altered, or the recomputed Controller_Digest differs from the Passport value, THEN THE Station SHALL reject the load, leave the Checkpoint unchanged, and report an identity verification error.
5. IF the Issuer in the Passport differs from the Station public key, THEN THE Station SHALL reject the load and report an issuer mismatch error.

### Requirement 3: Residence grant

**Status:** IMPLEMENTED SLICE

**User Story:** As a Station owner, I want a standing local residence grant, so that the Agent runs and restores only where I have authorized residence.

#### Acceptance Criteria

1. WHEN a Mission is started and no Residence_Grant exists, THE Station SHALL create a Residence_Grant bound to the Agent_ID and the Station identity, and sign the grant with the Station private key.
2. WHEN the Station is about to run or restore the Agent, THE Station SHALL verify the Residence_Grant signature, the Agent_ID binding, and the Station binding.
3. IF the Residence_Grant is missing, unsigned, invalid, or bound to a different Agent_ID, THEN THE Station SHALL refuse to run or restore the Agent and report a residence error.

### Requirement 4: Governor grant and folder boundary

**Status:** IMPLEMENTED SLICE

**User Story:** As a Station owner, I want a separate Governor grant for one approved folder, so that the Agent manages only files I approved.

#### Acceptance Criteria

1. WHEN a Mission is started, THE Station SHALL create a Governor_Grant, signed by the Station and distinct from the Residence_Grant, that names exactly one Approved_Folder and permits read and write operations only.
2. WHEN a Tool_Request is received, THE Station SHALL verify the Governor_Grant signature and scope before performing the file operation.
3. WHEN a Tool_Request names a path, THE Station SHALL resolve the path to its real path and permit the operation only if the real path lies inside the real path of the Approved_Folder.
4. IF a Tool_Request path contains parent-directory segments, is absolute and outside the Approved_Folder, or resolves outside the Approved_Folder, THEN THE Station SHALL deny the operation and record a denial event.
5. IF a Tool_Request path is, or traverses, a symbolic link or other link that resolves outside the Approved_Folder, THEN THE Station SHALL deny the operation and record a denial event.
6. IF the Governor_Grant is missing, invalid, or names a different Approved_Folder than the one configured, THEN THE Station SHALL deny every file operation.
7. THE Station SHALL support only the file operations list, read, and append within the Approved_Folder.
8. WHEN the Station denies an operation, THE Station SHALL leave all files unchanged by that request.

### Requirement 5: Synthetic project-report mission

**Status:** IMPLEMENTED SLICE

**User Story:** As a demo presenter, I want a deterministic project-report mission over fixture notes, so that progress is easy to inspect and repeat.

#### Acceptance Criteria

1. THE Station SHALL provide a Fixture folder of synthetic project notes in the repository to serve as the Approved_Folder.
2. WHEN the CLI start command is invoked, THE Station SHALL create a Mission whose steps each read one Fixture note and append one section derived from that note to a project report file in the Approved_Folder.
3. WHEN a step completes, THE Station SHALL write a Checkpoint recording the completed step and the next step index.
4. WHEN the final step completes, THE Station SHALL mark the Mission complete in the Checkpoint.
5. THE Station SHALL treat Fixture file contents as data and exclude them from any instruction, command, or path selection logic.
6. IF the CLI start command is invoked while an unfinished Mission exists for the Agent, THEN THE Station SHALL report the existing Mission and leave the Checkpoint unchanged.

### Requirement 6: Model adapter and tool checks

**Status:** IMPLEMENTED SLICE

**User Story:** As a Station owner, I want model output gated by Station checks, so that no proposed action runs without authorization.

#### Acceptance Criteria

1. THE Station SHALL define a Model_Adapter interface that accepts mission state and returns a Tool_Request.
2. THE Station SHALL provide a local fake Model_Adapter as the default, which returns deterministic Tool_Requests without network access.
3. WHEN the Model_Adapter returns a Tool_Request, THE Station SHALL validate the request schema, the Residence_Grant, and the Governor_Grant before executing the request.
4. IF a Tool_Request has an unknown operation or an invalid schema, THEN THE Station SHALL reject the request and report a validation error without executing any file operation.
5. THE Station SHALL execute Tool_Requests only through the Station file operation layer.
6. THE Station SHALL run synthetic fixtures without model-network access by default.
7. WHEN the owner enables cloud summarization, THE Station SHALL send only approved note text to the configured model and treat the result as report text.
8. IF the Station lacks the model profile declared in the Passport, THEN THE Station SHALL refuse the affected work or visit.

### Requirement 7: Durable checkpoint and local resume

**Status:** IMPLEMENTED SLICE

**User Story:** As a demo presenter, I want the mission to resume after the CLI ends and is invoked again, so that the same agent continues its unfinished work.

#### Acceptance Criteria

1. WHEN a Checkpoint is written, THE Station SHALL write it to a temporary file in the State_Directory, flush it to disk, and atomically rename it to the Checkpoint path.
2. THE Checkpoint SHALL record the Agent_ID, the Controller_Digest, the mission identifier, the next step index, and the completed work.
3. WHEN the CLI resume command is invoked, THE Station SHALL verify the Passport, Residence_Grant, and Governor_Grant, load the Checkpoint, and continue the Mission from the recorded next step index.
4. WHEN the Mission resumes, THE Station SHALL preserve the same Agent_ID and Controller_Digest and the work completed before the CLI ended.
5. IF the Checkpoint is missing, unparseable, or fails its integrity check, THEN THE Station SHALL refuse to resume and report a checkpoint error without altering the report file.
6. IF the Checkpoint Agent_ID or Controller_Digest differs from the Passport values, THEN THE Station SHALL refuse to resume and report an identity verification error.
7. WHEN a step is replayed after an interruption between report append and Checkpoint write, THE Station SHALL avoid duplicating the report section for that step.

### Requirement 8: CLI and README

**Status:** IMPLEMENTED SLICE

**User Story:** As a judge, I want a short README and simple commands, so that I can run and inspect the demo quickly.

#### Acceptance Criteria

1. THE CLI SHALL provide commands to start the Mission, resume the Mission, and inspect the Agent_ID, Controller_Digest, and Checkpoint contents.
2. WHEN the inspect command is invoked, THE CLI SHALL print the Agent_ID, Controller_Digest, next step index, and completed step count, and exclude private key material.
3. THE repository root README SHALL list the commands to start a synthetic project-report mission, inspect the stable Agent_ID and Checkpoint, and resume after ending and reinvoking the CLI.
4. THE repository root README SHALL document the file exchange required for the planned visit.
5. THE Station SHALL run on Node.js 24 as ES modules and import only Node.js built-in modules.
6. IF an unknown CLI command is given, THEN THE CLI SHALL print usage text and exit with a nonzero status.

### Requirement 9: Focused tests

**Status:** IMPLEMENTED SLICE

**User Story:** As a developer, I want focused tests for the core guarantees, so that restore, identity, and access control are verified.

#### Acceptance Criteria

1. THE test suite SHALL include a test that starts a Mission, ends the process state, resumes, and verifies the same Agent_ID, the same Controller_Digest, and the prior completed work after restore.
2. THE test suite SHALL include a test that tampers with the Passport identity and verifies the Station rejects the load.
3. THE test suite SHALL include tests that verify denial of a parent-directory escape, an absolute path outside the Approved_Folder, and a link resolving outside the Approved_Folder.
4. THE test suite SHALL use the node:test runner and Fixtures only.
5. THE test suite SHALL use a temporary State_Directory outside the repository and remove it after each test.

### Requirement 10: Safety boundaries

**Status:** IMPLEMENTED SLICE

**User Story:** As a Station owner, I want the demo confined to synthetic notes and previously approved resources.

#### Acceptance Criteria

1. THE Station SHALL use only synthetic Fixtures and in-repository work for Mission data.
2. THE Station SHALL keep signing keys and optional model credentials local. A capsule carries approved work state and the verified controller.
3. THE Station SHALL exclude recovery on a different device from its functions.

### Requirement 11: Source suspension before departure

**Status:** Verified with separate CLI processes on one Windows computer.

**User Story:** As a Station owner, I want the source copy suspended durably before any destination activation, so that two copies never run at once.

#### Acceptance Criteria

1. WHEN a transfer is requested, THE Source_Station SHALL flush and save a Suspension_Record before exporting its capsule. The Destination_Station SHALL activate a visit only from a validated capsule.
2. WHILE a Suspension_Record exists for the Agent, THE Source_Station SHALL refuse to run the Agent.
3. IF the transfer outcome is ambiguous, THEN THE Source_Station SHALL keep the Agent paused.
4. IF reactivation of the Source_Station copy is requested after departure, THEN THE Source_Station SHALL require the signed return or verified closure for that exact departure and current recovery authority when applicable.

### Requirement 12: Signed capsule and airport validation

**Status:** Verified with separate CLI processes on one Windows computer.

**User Story:** As a Destination_Station owner, I want incoming capsules validated, so that only authentic, compatible agents arrive.

#### Acceptance Criteria

1. THE Source_Station SHALL produce a signed Capsule encrypted to the approved receiver, containing the Controller, Agent_ID, Passport, mission state, and completed work.
2. WHEN a Capsule arrives, THE Destination_Station SHALL validate the Capsule signature, Passport, Agent_ID, Controller_Digest, and controller compatibility.
3. IF the Capsule has been modified, THEN THE Destination_Station SHALL reject the Capsule.
4. IF the Capsule Passport issuer is not recognized, THEN THE Destination_Station SHALL reject the Capsule.

### Requirement 13: Destination visa and offline completion

**Status:** Verified with separate CLI processes on one Windows computer.

**User Story:** As a Destination_Station owner, I want a narrow, expiring visa, so that the visiting agent finishes the report using only my approved notes.

#### Acceptance Criteria

1. WHEN the destination owner approves a verified Passport, THE Destination_Station SHALL issue a Visa with an expiry and a narrow file capability for one folder.
2. WHEN the Destination_Station has accepted the Capsule against that Visa and saved its arrival record, THE Destination_Station SHALL permit the Agent to run.
3. WHEN the Agent performs any operation, THE Destination_Station SHALL check the current Visa.
4. IF the Visa is expired or invalid, THEN THE Destination_Station SHALL reject the operation.
5. IF a request names a path outside the Visa folder, THEN THE Destination_Station SHALL reject the request.
6. WHILE the Source_Station is offline, THE Destination_Station SHALL continue from the imported checkpoint and its approved notes when the Visa, model, and any required Lighthouse authority are available.
7. WHEN the Mission completes at the Destination_Station, THE Destination_Station SHALL show the same Agent_ID, the same Controller_Digest, and the prior completed work.

### Requirement 14: Migration design and evidence record

**Status:** Local evidence recorded. Physical-device rehearsal is pending.

**User Story:** As a judge, I want the migration design and evidence recorded, so I can reproduce the handoff.

#### Acceptance Criteria

1. THE repository SHALL contain a document recording the two-Station signed Capsule and migration design.
2. THE document SHALL record evidence for modified Capsule, expired grant, out-of-folder request, and source reactivation.
3. THE document SHALL distinguish automated process-level tests from a physical two-device rehearsal.

### Requirement 15 — Multiple SuperAgents on one receiving device

1. WHEN several Station identities share a Bridge origin, THE Bridge SHALL authenticate the selected recipient by its own fingerprint and key.
2. WHEN two distinct Passports are delivered to that origin, THE Bridge SHALL admit each only against its matching Visa, workspace, state directory, and lock.
3. A replay or incorrectly routed capsule SHALL preserve the checkpoint and grants of each other Station.

### Requirement 16 — Protected Visa visits and recovered findings

1. WHEN a Passport specifies a Lighthouse, THE Bridge SHALL authorize each protected trip and return against the exact capsule and current recovery epoch.
2. WHEN the approved standby claims a newer epoch during a protected visit, THE Lighthouse SHALL fence the source and visitor from further execution and retain the same Passport and latest committed work.
3. WHEN the old Station reconnects with a result from the superseded compute reservation, THE Lighthouse SHALL retain it as signed findings while preserving the active checkpoint.
4. WHILE an external effect has an unresolved outcome, THE Lighthouse SHALL keep standby activation paused.
5. WHEN an active visitor moves onward, THE new Visa SHALL fit within the sending visit and THE Lighthouse SHALL retain the original standby policy through each signed return.

### Requirement 17 — Model relocation and resident restart

1. WHEN both owners approve settlement and the visitor requests matching weights, THE Bridge SHALL transfer the signed model's bytes and permit retry from the durable receiving offset.
2. THE destination SHALL verify the complete file before installing it and check local inference before granting Citizenship.
3. WHEN a standing resident is registered with its operating system, THE Station SHALL resume its approved mission or ongoing job when the user task or service starts.
4. WHEN a destination owner approves a local inference executable, THE Station SHALL start it using the installed model and authenticate the loopback service for the approved profile.

### Requirement 18 — Native collaboration

1. WHEN a worker owner issues an invitation, THE Station SHALL bind one order to the approved coordinator Passport, its Station key, the worker's Passport and grant, and an expiry.
2. WHEN the coordinator dispatches a plan, THE Station SHALL save the exact sealed requests and result decryption keys in its portable checkpoint before delivery.
3. WHEN the worker executes an order, THE Station SHALL recheck its own grant and commit a signed, bounded finding before acknowledging completion. Retries SHALL return the saved finding for the original order.
4. WHEN the coordinator recovers, THE Station SHALL collect results for the same approved orders. Exported reports SHALL disclose the typed findings and their signatures.

### Requirement 19 — Autonomous backup routing

1. GIVEN one project and a list of trusted Bridge origins and Station fingerprints, THE agent SHALL discover signed, expiring catalog and archive offers and choose its route using the catalog's backup IDs, expected SHA-256 checksums, and copy locations.
2. WHEN the agent asks for a Visa, THE destination SHALL apply its owner's policy and sign approval, narrower terms, or refusal. THE granted action SHALL bind the Passport, mission, destination, approved scope, and expiry.
3. WHEN a Station offers verification with a signed match result and withholds the observed digest, THE agent SHALL accept the grant if it still names the requested backup and expected checksum.
4. WHEN the destination admits the signed capsule, THE same agent and mission SHALL execute the authorized action locally. THE archive SHALL hash the real approved file and return signed metadata through the Bridge. Backup contents SHALL stay on the archive.
5. IF a candidate is offline or declines before handoff, THE current Station SHALL record the reason and choose another eligible candidate. IF a handoff is uncertain, THE source SHALL reconcile the exact transfer before work continues elsewhere.
6. THE runnable sample SHALL show a catalog and two archives with a way to stop the preferred archive after discovery. THE live view SHALL show real routing decisions, Visa scope, current custody, and the signed result.
7. THE verification SHALL cover normal routing, offline and refused candidates, narrower terms, invalid and expired grants, checksum mismatch, and the existing regression suite.
