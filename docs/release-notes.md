# SuperAgent 2.0.6

The Station opens on **Send a SuperAgent**. Select an installed package, fill its operation inputs, choose a Station and review the requested Visa against signed offers. After sending, Stations follows the original Passport, the signed arrival, the actual grant, and any takeover.

The notebook sample can now be launched from this flow with `superagent-platform-demo --station-console`. [Travel-first demo path](kiroween-travel-demo.md)

## 2.0.5

Creator starts with a template or a goal, shows expected and actual test results, and guides the operator through exact package approval and the first signed result. The Shift Hours path runs with zero model calls. The human guide and versioned assistant reference ship together.

The console composes a workspace from an operator request or an imported model draft. The owner can preview sections, navigation, theme and shortcuts, apply them, and restore the previous design. [Creator walkthrough](creator-quickstart.md) · [Workspace customization](workspace-design.md)

## SuperAgent 2.0.4

The installed notebook demo opens the SDK from a disposable example app using regular files. The demo checks local network access before starting its Stations and prints a verification command for the exported receipt. If the SQLite drill stops before the expected checkpoint, it reports Home's last known state and the visits it observed. [Judge quickstart](judge-quickstart.md)

The Station console includes Learn and supports a Creator request you can copy to a chat assistant. Connect an approved model to draft inside Creator. Both paths use the same build review and approval. [Start with SuperAgent](start-here.md)

## SuperAgent 2.0.3

Paired Stations can use a preferred Bridge address and up to three backup addresses. The Bridge verifies the same Station fingerprint on each path, preserves the sealed handoff across a connection change, and reconciles a saved receipt after an interrupted reply. Existing single-address peers and saved missions retain their formats. Use `bridge-check` after pairing to check the available path. [Setup and supported network paths](operator-guide.md#give-a-bridge-backup-addresses)

## SuperAgent 2.0.2

The Station console guides owners through pairing with an independently confirmed fingerprint, approving exact backup and library scopes, and configuring standby recovery. Activity shows the last recorded holder, intended destination, the signed chain of authority, and why a returning Station is fenced. Verify a saved record against the Station's pinned trust and download the signed record for offline review.

Creator includes a structured typed recipe and examples. The portable agent launcher renders the fields of supported primitive input schemas and keeps the advanced JSON entry available. Existing Station state can be reopened with the same paths and fingerprints. [Upgrade and verification](kiroween-second-round.md)

## SuperAgent 2.0.1

The Station guides an owner to Creator, an active mission, or a signed result. Mission history displays the change in authority, checkpoint progress and the approved Visa scope. The Airport closes a retried visit under its exact Visa. The notebook exercise records hard termination of the active process and verifies that the original draft receipt survives takeover. [Verification commands](kiroween-quality.md)

## SuperAgent 2.0.0

The standalone Station console includes Creator, agent packages and approvals, protected missions, saved work, project evidence, and trusted Stations. Creator exports task-specific build briefs for developers and models. The current runtime supplies bounded and hierarchical planning, reusable signed skills, typed programs, application recovery, and resource-aware batches. [Install and use the Station](workspace-install.md) · [Creator guide](creator.md)

## SuperAgent 1.0.0

Application developers can embed the SQLite-backed durable host in an existing product with a generated integration patch and tests. Protected missions save compact project checkpoints and move the authenticated objects needed by an approved standby. Durable receipts make a retry safe when the application changed but its completion response was interrupted.

The CLI adds package dry runs and state migration, typed workflow composition, versioned procedures with rollback, and scoped assistant profiles. Operators can preview, launch, schedule, and revoke through the existing Station workflow. Procedures can respond to approved application events.

Lighthouse keeps the existing standalone ledger for upgrades and supports a quorum-backed mode for new deployments. Stations pin the signing identity and shared authority store when using alternate gateways. Routine authority checks carry compact replies. The recovery path fetches changed checkpoints and approved project objects as needed. The five-minute Anthropic cache remains automatic when the provider is configured.

See [platform install and upgrade](platform-1.0.md) and [resurrection quickstart](kiroween-resurrection.md) for the packaged workflows.

## SuperAgent 0.4.0

The platform release adds a public SDK for signed custom agent packages and embedded application hosts, scoped cooperation, resource-aware placement and project checkpoint recovery. Package digests bind the Passport and Visas to the exact approved source. The installed notebook and storage agents demonstrate collaboration and reuse of native work after takeover.

The optional Anthropic adapter enables five-minute prompt caching for a stable prefix by default and records provider usage and first-token latency. The paired benchmark identifies fixture and live measurements. See the platform SDK guide, CLI reference and demo for installation and operation.

## 0.3.0 mission builder

## Operator-defined missions

Build a mission in the existing console or CLI from catalog, SQLite restore, and approved-library search steps. Bind later inputs and conditions to typed fields from signed findings. Preview live offers and requested scopes, then save a signed revision. Fresh runs and schedules pin that revision. Restart and recovery reuse its committed decisions and retain the original mission ID and Passport.

The Kiroween drill restores the newest usable copy. When the signed catalog identifies the successful copy as older, the agent searches for instructions using the signed backup ID. In the staged outage, Archive stops before the restore completes. Lighthouse transfers authority to Standby, which verifies the eligible replica and returns the library finding. The archive owner can narrow the restore to checks only.

The console and `export-run` produce a signed run record. `verify-record` checks the evidence offline against independently verified Station and Lighthouse fingerprints. The record includes the approved plan, Visa terms, custody, and findings.

Upgrade from 0.2.0 with the same state directories and Bridge ports. Profile version 1 and standalone mission records are supported. Upgrade the participating Stations and Lighthouse before running a protected plan. See the operator guide for setup and the judge quickstart for the runnable sample.

Kiro IDE authored the typed mission definition, resolution, and focused tests in `24ab1fc`. The IDE used Claude Opus 4.8 after its Opus 5.5 attempt fell back. Kiro incorporated Codex's review feedback on definition bounds. Codex integrated the console, versioned plans, checkpoints, offline verification, and packaged workflows.

## 0.2.0 operator release

The operator release adds a local console and automation command for pairing, approval, protected missions, scheduling, history, cancellation, and retry. The existing Station, Bridge, and Lighthouse commands are included in the package.

The registered catalog, SQLite restore, and library search adapters share signed discovery, scoped Visas, travel, and checkpoints. A restore can try an older backup at the same archive after a mismatch. A protected mission can continue through a replica after its approved standby acquires a new Lighthouse epoch. Recovery uses the one standby authorized in the Passport.

The installer uses Node.js 24 and npm. Existing Station keys and standalone missions are supported through the upgrade path in the operator guide. Archive owners configure the approved file mappings and staging retention.

Kiro IDE with Claude Opus 5.5 implemented the capability registry and SQLite restore verifier. Kiro revised the verifier's unavailable-result handling after Codex reviewed it. The integration branch records the spec, module review, and verification in separate commits.
