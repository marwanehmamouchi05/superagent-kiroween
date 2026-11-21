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
- [ ] 19. Verify actual sign-in activation on the demo laptop
