# Install and operate SuperAgent 1.0

Node.js 24 and npm are required on Windows and Ubuntu. Install the release archive with the command below. The package includes its sandbox dependencies for offline installs.

```text
npm install --global --offline --ignore-scripts PATH_TO_SUPERAGENT_ARCHIVE
superagent --help
superagent-platform-demo --out-dir ./platform-evidence
```

## Set up a Station

1. Run `superagent init --state-dir STATE --name NAME` then `superagent serve --state-dir STATE`. Choose a private state directory outside the source checkout. The listener prints its Bridge and the path to its private console link.
2. Share the peer identity from `superagent identity --state-dir STATE` over an approved channel. Confirm the fingerprint independently, then pair the identity file with `superagent pair --state-dir STATE --file PEER --pin PIN`. Repeat at both peers. Use TLS for Bridge endpoints outside loopback.
3. Install the digest and verify the publisher before approval. On a destination, approve the project, original owner and any delegated holder, operation, exact native commands, returned fields, and use of checkpoints. For recovery, pair a Lighthouse and standby and authorize the original owner at the standby. The operator console shows progress, route reasons, current custody, signed Visa terms, and usage. A run can download its signed record after it settles.
4. For a deterministic outage drill, open the demo's Home link, preview the approved actions, then send the Apollo recovery goal. Watch the active Editor save its draft. Press Enter in the demo to stop it. Open Standby and inspect the verified backup ID and ready note. `--automatic` runs the same drill without keyboard input.

Only authorized hosts may apply native commands. When the Lighthouse cannot establish current authority, work waits. A reserved native effect with an uncertain outcome requires reconciliation. Check the original Station's saved receipt and restore its connection before retrying. After settlement the former holder is fenced. A cancelled visit finishes its permitted return before final retirement.

## Develop or update a controller

Use `package-key`, `package-build`, `package-test`, and `package-inspect` before sharing a package. A test example includes `operation`, `project`, `input`, `state`, and optional `turn` and `last`. The test evaluates one bounded controller turn and validates its proposed action without performing it. The SDK exposes the same operations.

```text
superagent package-migrate --from PREVIOUS_PACKAGE --file NEW_PACKAGE --source MIGRATION_JS --example OLD_STATE_JSON
```

The migration is reviewed JavaScript with a `main({state,from,to})` function. It executes in the same bounded sandbox, validates the old and new state schemas, and emits the two exact references and candidate state. The operator can approve the new version independently and save a procedure revision using that state. The active mission continues with its original signature, package, and checkpoint. Keep the previous artifact installed for rollback. Revoking an approval prevents execution of that scope and leaves signed historical records verifiable.

`package-compose` compiles a versioned portable workflow using a manifest with declared native commands and worker contracts. Give the workflow an `operation`, `steps`, and `output`. Each step uses `{id,type,name,input}` with type `command` or `delegate`. Bind fields with `{value:...}`, `{input:"field"}`, or `{step:"earlier",field:"field"}`. An optional `when` compares a required scalar binding with `equals`. Bindings from previous results use the exact types of required fields. The runtime verifies signed worker findings before the controller uses them. Compose, inspect, and authorize the generated package as you would an authored controller.

## Embed into an existing application

Create a small trusted adapter module in a project you maintain. Export `nativeAdapter()` returning the application's ID and version, data schema, configured projects, and synchronous typed command reducers. Use existing domain operations to produce each change and return the new native project data, a typed result, and an event summary. Test actual reducers and verify the resulting application state.

```text
superagent app-integrate --project-dir APP_DIR --source native-adapter.mjs --out resident.patch
git apply --check resident.patch
git apply resident.patch
node --test superagent/resident.test.mjs
```

Run the Git commands from the application root. The generated files supply a host startup entry point, native project checks, procedure preview and launch, and approved event delivery. They add no dependencies to the existing application's manifest. Install the SDK in the application's npm project and call `startResident` from the application's existing startup or extension entry point. Authenticate the application's own UI. The shipped notebook is a working example, including a preview of its permitted goal actions and the saved note reopened after takeover.

The SQLite-backed host commits project objects, command receipts, and events together. `snapshot` reads local UI data. `checkpoint` returns a compact reference. `objectsSince` and `readObject` give trusted host code the missing material for a compatible replica. Keep larger project data in approved host state and transfer the authenticated parts over the protected path. The runtime encrypts recovery material to the approved standby. A matching durable receipt reconciles a lost response without reapplying the reducer. Keep an external side effect out of a reducer unless the application's supported integration can reconcile it under its own stable operation ID.

Run `node scripts/project-state-benchmark.mjs --out project-state.json` from the installed package to measure a cold restore and a one-edit delta of a quarter-megabyte sample project.

## Reuse a procedure or authorize an assistant

A procedure file has `id`, `title`, and a normal launch `request`. On editing, include the expected current `revision`. An optional `event` matches the exact `app`, `version`, `project`, and event `name`. The trusted app delivers the event with a stable SHA-256 `id` derived from its committed event receipt. Repeated delivery reuses the same mission. Rules, procedure versions, and schedules live in signed Station state.

```text
superagent procedure-save --file PROCEDURE_JSON --state-dir STATE
superagent procedure-preview --id PROCEDURE --state-dir STATE
superagent launch --procedure PROCEDURE --revision 1 --state-dir STATE
superagent schedule --procedure PROCEDURE --revision 1 --interval 3600 --state-dir STATE
```

For Codex, Claude Code, or another shell client, use the same scoped profile. Give the agent the exact procedure name and the path to its profile from a process that cannot read the Station's private state. Put only that path and the allowed CLI commands in the project's Codex or Claude Code instructions. Never put a credential's contents in project notes or Git. An approval file has an `id` and a `procedures` array of exact `{id,revision}` entries.

```text
superagent assistant-grant --file APPROVAL_JSON --out PRIVATE_PROFILE --state-dir STATE
superagent assistant --profile PRIVATE_PROFILE --operation preview --id PROCEDURE
superagent assistant --profile PRIVATE_PROFILE --operation launch --id PROCEDURE
superagent assistant --profile PRIVATE_PROFILE --operation status --id MISSION
superagent assistant --profile PRIVATE_PROFILE --operation export --id MISSION --out SIGNED_RECORD
```

Start the local console on a fixed port for persistent profile endpoints. Profiles allow preview and launch of approved revisions and status or export for their own runs. Station scheduling and execution continue after the assistant exits. Use `assistant-revoke --id PROFILE` to revoke the scoped credential.

## Redundant authority

Use a healthy three-member etcd v3.6 cluster on distinct approved hosts. Configure its client and peer TLS as documented by etcd. Pin the cluster's decimal ID and configure each Lighthouse gateway with its approved owner pins, the same namespace and private Lighthouse identity, and reachable etcd endpoints. Provision the identity through your approved secret transfer workflow. Treat the signing key and etcd credentials as authority secrets. The supported backend uses linearizable reads and revision compare-and-swap. [etcd API guarantees](https://etcd.io/docs/v3.6/learning/api_guarantees/)

A quorum file contains `{endpoints,namespace,clusterId,tls}`. Endpoints are HTTPS or loopback HTTP. For client TLS, `tls` takes local `ca`, `cert`, and `key` paths. Start each gateway with `superagent-lighthouse --state-dir STATE --owner-pin OWNER --quorum QUORUM_JSON`. Pair its primary origin plus up to two `alternates` in the Lighthouse peer JSON. Supply the verified signing `pin` and the shared `authority` fingerprint printed by the gateways. The Passport pins both so a gateway pointed at a different store cannot participate. All replicas use the same owners and clock synchronization.

Loss of one gateway or one etcd replica leaves an available majority. If a reachable majority cannot commit, the Lighthouse pauses decisions. Use `superagent-quorum-rehearsal --etcd VERIFIED_ETCD_BINARY --out quorum.json` to exercise gateway and replica loss, a peer-network partition, quorum recovery, and competing claims with synthetic data.

## Upgrade from 0.4.0 and verify

Back up private Station, application, Lighthouse, and package approval state. Stop services gracefully, install 1.0, and restart on the same state directories and advertised endpoints. Retain the original Lighthouse mode and keys during the upgrade. Run the standalone authority in disk mode for existing local ledgers. Provision quorum for new protected missions in a separate authority state directory. Keep version 1 application files during migration. The durable host imports their history on opening while continuing to read the older checkpoint from an active run.

The installer preserves exact signed package references. Check `superagent history`, export or reuse a prior signed receipt, and run the verifier offline with independently confirmed identity fingerprints.

```text
superagent verify-record --file SIGNED_RECORD --trust TRUST_JSON
```

For the clean-install checks, install the archive into a fresh prefix with `npm install --offline --ignore-scripts --no-audit --no-fund --package-lock=false --prefix PREFIX ARCHIVE`. Change to `PREFIX/node_modules/superagent-station` and run `node --test --test-concurrency=1`.
