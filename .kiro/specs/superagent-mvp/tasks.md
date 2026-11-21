# Implementation Plan

Kiro authored the original spec, local Station, and capsule cryptography with tests. Codex integrated the handoff and model checks. On Windows with Node.js 24.19.0, `npm test -- --test-concurrency=1` passed all 21 tests after the reboot.

- [x] 1. Project setup (`package.json`, `.gitignore`, synthetic fixtures)
  - _Requirements: 5.1, 8.9_
- [x] 2. Station key custody and explicit state directory outside the repository
  - _Requirements: 1.1-1.8_
- [x] 3. Signed passport with stable agent ID and controller digest check
  - _Requirements: 2.1-2.7_
- [x] 4. Residence grant and separate folder-scoped Governor grant
  - _Requirements: 3.1-3.5, 4.1, 4.2, 4.6_
- [x] 5. Gated file operations: schema, grants, path and link scope, denial log
  - _Requirements: 4.3-4.8, 6.3-6.7_
- [x] 6. Deterministic controller and opt-in cloud summarization
  - _Requirements: 6.1, 6.2_
- [x] 7. Mission loop, atomic signed checkpoint, retry-safe report sections
  - _Requirements: 5.2-5.8, 7.1-7.8_
- [x] 8. CLI `start`, `resume`, `inspect`, usage on unknown command
  - _Requirements: 8.1-8.6, 8.10_
- [x] 9. README commands
  - _Requirements: 8.7, 8.8_
- [x] 10. Focused tests: restore, tampered identity, denied parent / absolute / link access
  - _Requirements: 9.1-9.7_
- [x] 11. Verify with sequential tests (21 passed, 0 failed, 0 skipped)
- [x] 12. Save source suspension before capsule export (Requirement 11)
- [x] 13. Sign and encrypt the capsule and validate it at arrival (Requirement 12)
- [x] 14. Enforce the destination Visa and continue with the source state unavailable (Requirement 13)
- [x] 15. Record migration evidence and describe the two-device rehearsal (Requirement 14)
- [ ] 16. Verify on two physical computers with the source powered off
- [ ] 17. Verify with an approved, live cloud model
- [x] 18. Add the opt-in sign-in helper and verify its `-WhatIf` preview and departure check
- [ ] 19. Verify actual sign-in activation on Windows

## Extended travel and settlement

- [x] 20. Kiro IDE implemented the ordered, signed custody chain and its focused tests.
- [x] 21. Add the Airport's approved-release screening, destination Shield, one-file delivery, and scoped Guard, appearance, and coding missions.
- [x] 22. Verify the live Ubuntu-to-Windows Desktop delivery and return on Visa expiry.
- [x] 23. Verify the live Windows-to-Ubuntu Qwen handoff with the guest network detached, then return to the original Windows Station after an unsafe admission decision.
- [x] 24. Verify the separate Guard baseline and drift cases, the app theme edit, and execution of the edited sample code in the guest.
- [x] 25. Kiro IDE implemented capacity checks and the size, format, and SHA-256 checks for an atomic GGUF import, with tests.
- [x] 26. Verify a signed model request and the Residence and Citizenship transition in Windows and Linux tests.
- [x] 27. Verify the actual Qwen transfer after arrival, standing Residence after Visa expiry, and mission execution after a guest reboot.
- [x] 28. Kiro IDE implemented one-child owner permits bound to a specific parent, mission, destination, job, and expiry. Station tests verified destination approval, a single inactive child identity, and ordinary Visa denial.
- [x] 29. Verify completed mission history survives a later trip.
- [ ] 30. Verify an independent cloud Station and off-device recovery after hardware loss.

## Full build acceptance tests

- [x] 31. Kiro IDE implemented the Guard audit tool, file-finder tool, and Field Notes service in three release suitcases, with focused tests.
- [x] 32. Verify signed suitcase admission and rejection of altered tool policy inside a sender-signed capsule.
- [x] 33. Verify that an offline Ubuntu librarian runs the transferred search tool and returns the matching files from its approved folder.
- [x] 34. Verify that a Lighthouse stores encrypted checkpoints, grants a single execution epoch, pauses on ambiguous effects, and retires the old Station after takeover.
- [x] 35. Verify a Windows-to-Ubuntu HTTPS standby recovery when the source checkpoint directory is unavailable.
- [x] 36. Verify the combined case where the librarian recovers its original lookup and suitcase, then finds and exports a new file while the guest's external network is unavailable.
- [x] 37. Verify an offline setup agent configures a fresh Ubuntu service, rejects an occupied port without writing service files, and verifies the same running service on retry.
- [x] 38. Kiro IDE implemented the carried log detector, audit policy, and 12 focused tests. The Station reads only the approved audit logs, emits signed incident reports, and retains their history through travel.
- [x] 39. Correlate a login sequence across log rotation and identify two unapproved events with the Ubuntu network detached. The guard reported all four in 21–101 ms with zero false positives and zero model calls. An identical Windows snapshot detector reported all four after reconnection in 24.6–25.7 seconds. Individual-record rules caught two. The same agent returned the four reports after its Visa expired.
- [x] 40. Verify continuous monitoring across two watch windows. Run all 104 automated checks on both Windows and Ubuntu.

## Program integration

- [x] 41. Kiro IDE implemented the portable layout, game rival, and studio planners, then revised the rival to intercept the courier. The integration preserves the scripted route for both opponents.
- [x] 42. Bind program authority to the signed Visa or Governor grant and to the registered destination instance. Reject unrelated roles and authenticate each local program action.
- [x] 43. Verify named-program travel from Windows to Ubuntu without a preinstalled suitcase. With the guest link detached, verify the live layout, six-move capture versus eight-move escape, and the studio report and recovery.
- [x] 44. Verify that a studio citizen can issue a staff brief with its local profile after Visa expiry in the automated settlement test.
- [x] 45. Verify the same studio resident and its saved program grant across a real guest reboot. With the network detached, the resident used the installed verified Qwen weights to report the export queue outage and recovery without operator commands between events.
- [x] 46. Record the program integration results and remove the sample application used in the lab.
- [x] 47. Verify that a service setup visitor can restart the service after a guest reboot under the same active Visa, with the same installed bytes and service response.

## Direct Bridge delivery

- [x] 48. Add an authenticated Bridge inbox and direct visit and return transport. Preserve the prepared capsule across connection failures and record the signed receiver acknowledgment.
- [ ] 49. Verify direct delivery and duplicate receipts across physical devices during the final verification phase.
- [x] 50. Resolve interrupted outbound visits against recorded arrival or signed Visa closure. Preserve the approved Bridge origin across source restarts and show verified handoff status. Restore source authority over the original checkpoint after a closed offer blocks late delivery.
- [ ] 51. Verify interrupted resolution, closure-file recovery, and concurrent arrival and closure during the final verification phase.
- [x] 52. Kiro IDE with Claude Opus 5.5 authored the shared Bridge Station configuration reader. Route visits, returns, and resolution by the signed recipient fingerprint, with independent state directories, workspaces, and locks.
- [x] 53. Verify simultaneous delivery and independent execution of distinct Passports on one receiving device. Exercise misrouting in the automated suite.
- [x] 54. Use the Lighthouse's execution epoch for protected outbound visits, admission, return, and signed closure reconciliation. Keep the original standby authorized during the trip.
- [x] 55. Persist results before committing them to the Lighthouse. Accept a superseded compute result only from its prior signed operation reservation, and expose the encrypted findings to the current holder and owner.
- [x] 56. Send authorized model weights through signed, encrypted Bridge chunks with offset-based resumption. Verify the whole model through the existing GGUF importer before settlement.
- [x] 57. Extend the Windows sign-in helper to verified residents with persistent model settings and approved folders, including a separate task for each resident.
- [x] 58. Verify Windows-to-Ubuntu protected travel, an onward Windows visit and its return, and standby takeover from the latest checkpoint. Verify late findings, unresolved effects, and an undelivered onward visit in the automated suite.
- [x] 59. Transfer a Qwen GGUF to Ubuntu, verify resumed delivery from a staged partial file, and check the whole digest before starting inference. Verify that the registered Linux user unit resumes the same resident and model on first login after a power cycle.
- [x] 60. Kiro IDE with Claude Opus 5.5 implemented the bounded llama-server startup and authenticated readiness probes. Integrate the pinned executable, installed model receipt, and isolated runtime owner record.
- [x] 61. Verify an isolated Windows resident using the real Task Scheduler action and remove the temporary task after completion.
- [x] 62. Pass the 138-case suite and two runtime authentication checks on Windows and Ubuntu. Verify missing-acknowledgment retries in the final 140-case Windows run.
- [ ] 63. Rehearse sustained availability and a missed handoff acknowledgment on separately powered physical hardware and an independently hosted cloud Station.

## Native work orders

- [x] 64. Kiro IDE with Claude Opus 4.8 authored the signed invitation, order, and finding validators. Integrate them with the shared Bridge and the Station's existing local grants.
- [x] 65. Verify scoped collaboration from Windows to two Ubuntu specialists. Restore the coordinator on its approved Ubuntu standby and collect both signed findings under the original plan ID.
- [x] 66. Verify that an order aimed at the wrong worker is rejected, a closed invitation stays closed, and a worker restart reuses the saved finding. Export bounded findings with the worker signatures.
- [x] 67. Pass all 141 automated checks on Windows and Ubuntu.

## Autonomous backup routing

- [x] 68. Add signed capability offers and validate scoped Visa negotiation against the destination owner policy. Kiro IDE with Claude Opus 5.5 drafted the streaming archive verifier. Codex integrated it with Visa scope and local file checks.
- [x] 69. Run the portable backup mission with catalog and archive visits, durable routing choices, signed verification results, and custody reconciliation. Verify that a prepared transfer remains fenced until the matching signed closure restores custody.
- [x] 70. Run the normal, offline, refused, and mismatch samples through the standard mission command. In an interactive browser check, stop the preferred archive after three signed offers and verify the mirror's signed match under the original Passport and mission. The four independent Bridge listeners ran on one Windows computer.
- [x] 71. Pass the 141 baseline tests and seven routing tests on Windows with Node.js 24.19.0. Verify invalid and expired grants, rejection of an out-of-scope file, and acceptance of the narrower match-only Visa. The backup tests used zero model calls.

## Kiroween release requirements

- [x] Keep the Resurrection entry's Kiro specs and steering under the tracked root `.kiro` directory, and record Kiro's substantive build contributions.
- [ ] Provide the functional application link and installation and judging instructions after final verification.
- [ ] Publish the judgeable repository on GitHub with an open-source license and the required source, assets, and root `.kiro` directory.
- [ ] Record a device demonstration under three minutes and include its public YouTube link, feature description, and Kiro write-up in the Resurrection entry once the build is approved for submission.
