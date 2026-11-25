# Acceptance design

Use existing Passport, Visa, capsule signatures, custody and Lighthouse records as evidence. Use the durable app receipts to distinguish restoring a completed write from issuing it again. Read only the fields necessary to explain a route, current authority and intended operator action. Keep signed JSON available for detailed inspection.

## Work ownership

| Work | Owner | Acceptance evidence |
| --- | --- | --- |
| Q01 Exact Visa cancellation | Kiro CLI | Actual paired negotiation, a retried reservation, a signed closure for the retried Visa and unchanged first reservation. Scope `src/operator-peer.js` and `test/operator-visit-cancel.test.js`. |
| Q02 Mission console and first run | Kiro CLI | Existing console and Creator continue working. Readable mission stage, holder and approval details. Scope `operator-console/index.html`, `console.js`, `platform.js` and `station.css`. |
| Q03 Process failure and native receipt checks | Kiro CLI | Installed `superagent-platform-demo --automatic` writes explicit termination evidence and proves committed receipt preservation. Scope `scripts/platform-demo.mjs` only. |
| Q04 Independent Bridge admission and release audit | Codex | Capture the receiver's signed peer-revocation refusal and healthy-visit evidence. Review Kiro's changes, exercise real package paths, cross-OS recovery, Creator in Chromium and final audit. |

Use the existing Kiro steering rules for authorized data and roles. Record command and model output, observed Kiro usage, correction requests and commit hashes. A skipped scenario cannot substantiate an acceptance claim.
