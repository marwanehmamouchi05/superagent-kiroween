# SuperAgent 0.2.0

The operator release adds a local console and automation command for pairing, approval, protected missions, scheduling, history, cancellation, and retry. The existing Station, Bridge, and Lighthouse commands are included in the package.

The registered catalog, SQLite restore, and library search adapters share signed discovery, scoped Visas, travel, and checkpoints. A restore can try an older backup at the same archive after a mismatch. A protected mission can continue through a replica after its approved standby acquires a new Lighthouse epoch. Recovery uses the one standby authorized in the Passport.

The installer uses Node.js 24 and npm. Existing Station keys and standalone missions are supported through the upgrade path in the operator guide. Archive owners configure the approved file mappings and staging retention.

Kiro IDE with Claude Opus 5.5 implemented the capability registry and SQLite restore verifier. Kiro revised the verifier's unavailable-result handling after Codex reviewed it. The integration branch records the spec, module review, and verification in separate commits.
