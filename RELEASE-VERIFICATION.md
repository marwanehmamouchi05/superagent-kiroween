# SuperAgent 0.2.0 release verification

The integration worktree started from routing commit `0e44de8` on `codex/station-routing`. The main and routing checkouts were preserved. The operator release specification is recorded in `0ed986e`. Kiro IDE with Claude Opus 5.5 authored the capability registry and archive verifier in `4adfd87`, including the unavailable-result correction requested during review. Codex integrated the operator workflows, Bridge and Lighthouse changes, tests, package, and recording.

## Package and OS checks

The tested file is `dist/superagent-station-0.2.0.tgz` with SHA-256 `a76116231f298c05c23b82839eb368ec5999275ad06ffbcfb0da190bc9a32e94`. Each OS installed this archive into a fresh npm prefix. Both ran `node --test --test-concurrency=1` from the installed package, including the 148-case routing baseline and seven operator-release checks.

| Environment | Result |
| --- | --- |
| Windows 11 Pro x64, Node.js 24.19.0 | 155 passed. Windows denied the optional pre-existing symlink sub-check with EPERM. |
| Ubuntu 24.04.5 LTS x64 in the VirtualBox guest, Node.js 24.19.0 | 155 passed. |
| Windows Home Station and Ubuntu Catalog and Archive Stations | A real signed restore crossed the SSH-forwarded Bridge endpoints. The Ubuntu archive opened SQLite, returned the approved probe, and restored Home custody after four signed hops. |

The installed tests covered peer pin verification, approved scopes, modified and expired Visas, same-archive corrupt-backup fallback, repeat runs, service restart, cancellation at a committed archive checkpoint, library search, schedule idempotence, and upgrading a legacy Station without changing its signing identity or mission.

## Recorded outage

The installed demo ran five Station listeners and one Lighthouse. The recorded run kept mission `90b3a3cb-d37c-4098-867c-c2b0ad80da37` and Passport agent `e4dc602a-8dd0-460a-9c23-9ab488f1c6cd`. The primary archive committed a checkpoint at `2026-11-21T23:41:39.029Z` and then stopped. The standby acquired authority, reused the signed catalog result, and sent the original mission to the replica under a new Visa. The replica opened its local backup, passed SQLite integrity and the approved probe, and returned the signed result. The restarted primary archive produced a signed retirement with `FENCED` visible in the console.

The recording and signed evidence are in `dist/superagent-restore-demo.webm`, `dist/operator-demo-evidence.json`, and `dist/operator-mixed-os-evidence.json`. The automated routing and restore checks used zero model calls.

## Remaining acceptance check

The Windows host and Ubuntu VM share one physical computer. A rehearsal with separately powered machines remains outstanding. The configured AWS account denied EC2 instance discovery, and an authorized independent host was unavailable during these checks.
