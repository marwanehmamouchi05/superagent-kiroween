# Second-round work ownership

| Work | Owner | Scope and independent gate |
| --- | --- | --- |
| S01 Guided setup and mission presentation | Kiro | `operator-console/index.html`, `console.js`, `station.css`, and new `station-setup.js`. Use the existing `pair`, `approve`, `standby-allow` and `recovery` actions. Keep advanced forms and current automation selectors working. Browser first-time and error-path checks are the gate. |
| S02 Structured agent authoring and run verification | Kiro | `operator-console/platform.js`, `creator.js`, `src/operator-service.js` and focused tests. Use manifest schemas and existing Creator recipes. A browser verification action checks a saved run against separately pinned local identities. Use a private console route and enforce the existing origin and authorization checks. |
| S03 Durable workflow comparison | Kiro with independent audit | A real LangGraph SQLite checkpointer and one synthetic restore benchmark. Equivalent fixture, failure and success criteria. Record two durable approaches and what each must add for separately administered Station policy. |
| S04 Packaging and topology | Supervisor | Isolated worktree, installed baseline and release tests, remote and fallback probes, exact test records and strict scoring. |

Kiro edits only the work order files. The supervisor independently evaluates results and asks Kiro to fix defects. Follow the repository steering on approved fixtures and authorization. Preserve the raw execution files outside the distributable archive.
