# Workspace and Airport interfaces

## Workspace

The existing operator service remains the local control plane. The workspace console has a loopback listener and an owner session. The Airport listener serves signed peer exchanges. Closing a browser does not close the Station process. A headless installation exposes the same peer protocol and runtime through the CLI without the local console listener. Operator status reports identity, pairing fingerprint, trusted peers, execution capability and configured authority.

Pairing uses an independently checked Station key fingerprint and records the owner’s approval for the requested peer. Each direction owns its own approvals. The Bridge uses the established signed exchanges and encrypted capsule delivery. Pairing grants connectivity. Policy grants Visa terms. Lighthouse grants exclusive execution authority. Peer revocation denies new exchanges and travel while retaining audit evidence. Upgrade fallbacks for older peers require explicit compatible protocol behavior.

Dot definitions are versioned owner records. They pin a signed package reference and version digest and can nominate an approved profile and capabilities. Preview and approval are distinct operations. Queueing a run links immutable versions; an edit creates a later revision. Bridge and runtime permissions remain authoritative.

## Kiro first assignment – intent and context engine

Kiro owns `src/workspace/context.js` and `test/workspace-context.test.js`. Implement a pure JSON-in/JSON-out engine with standard library only. Codex owns storage and integration. The exported functions and call shapes are:

- `createProject({ id, title }) → project`. A project has `format: 1`, `id`, `title`, `revision: 0`, and `entries: []`.
- `draftIntent({ request, objective, deliverable, mode, acceptance = [], constraints = [], assumptions = [] }) → brief`. Preserve the exact request text, trim/validate other fields, support `test`, `research`, and `build`, classify obvious test-only requests conservatively, and reject an incompatible mode. Omitted objective/deliverable may use the request. An unclassified request should raise a clear decision-required error. This is a draft; server approval creates the context entry.
- `recordProjectEntry(project, { expectedRevision, entry }) → { project, entry }`. Entry has `id`, `kind` (intent, decision, evidence, task, file, constraint, checkpoint), `text`, `source: { kind, ref }` (owner, mission, repository, tool), `scope: { kind, id? }` (project, agent, mission), optional `links` (entry IDs), `supersedes` (one previous entry ID), and `brief` (only for intent). Add assigned `revision`. Use strict IDs and size limits. Reject wrong revisions, duplicates, dangling links, source impersonation in owner-only kinds, and corrections in a different scope. Evidence may inform decisions but may not revise an approved intent. Preserve history.
- `retrieveProjectContext(project, { query = '', agentId, missionId, intentId, maxChars = 12000 } = {}) → { revision, entries, omitted, characters, estimatedTokens }`. Project scope is available by default. Agent and mission scope require matching IDs supplied by the authorized caller. Requesting a specific approved intent retrieves that revision for a pinned run. Ordinary retrieval uses the current revision. Give a selection rationale per entry. Enforce the budget including the serialized returned entries and inform the caller of omissions.
- `prepareProjectHandoff(project, { task, agentId, missionId, intentId, maxChars } = {}) → { projectId, revision, task, intent, context }`. Use the same scope checks and preserve the pinned or current intent plus relevant decisions/evidence. Report insufficient budget for mandatory intent instead of silently truncating it.

Focused tests cover immutable revisions, exact user wording including multisentence requests, user correction vs untrusted evidence, unauthorized scopes and linked entry leakage, stale writers, invalid identifiers and limits, prior pinned intent, and handoff after crowded context. Own source and tests only. Leave execution of terminal commands to Codex in this Windows IDE workstream.

## Integration

Use storage under the operator’s own root and atomic revision-protected updates. Local console operations derive their owner authority from the existing local operator entry point. Model calls require a configured provider and explicit context for the request. Provider keys are referenced through a local credential source and must stay out of records and logs.

Recovery, hierarchy, and the independent maintainer follow the 1.1 contract. Extend versioned records compatibly and keep maintenance candidate execution inside the existing bounded sandbox. Operator verification owns acceptance inputs, policy, and signing.

## Kiro second assignment – planner semantics and hierarchy

Kiro owns `src/platform/planner.js`, `src/platform/hierarchy.js`, and `test/workspace-hierarchy.test.js`. Keep the existing planner package wire format and valid definitions working. Add explicit write invalidation of specified host facts. A failed read observing one of those facts is eligible again only after a relevant write with a matching verified result. Search must be able to plan the eligible repair followed by that same read. Other failed reads remain suppressed. Existing write idempotency, budgets and Visa scopes remain enforced.

Expose `compileHierarchicalPlan(definition) → { manifest, source, initialState }` through the same signed planner runtime. A versioned definition declares the root, bounded compound tasks with ordered methods, and leaves compiled with the existing verified action planner. Bind typed inputs to launch fields, constants or declared earlier outputs. Validate leaf contracts, cycles and ordering. Preserve chosen method, completed leaf outputs and unfinished planner state in typed portable checkpoints. Admit actions only through the approved planner context. Test normal and changed authority, reuse of a committed subtask, narrowing of command grants, rejected references and the full repair-and-recheck rule. Implementation may refine the authoring schema in the owned module. Codex owns CLI, SDK, authority and release wiring. Use IDE native file tools. Terminal verification runs independently.

## Verified skill provenance

Kiro owns `src/workspace/skill-evidence.js` and `test/workspace-skill-evidence.test.js`. Codex owns persistence, approvals and launch wiring.

`verifySkillEvidence({ record, trust, request, ownerPin })` verifies the signed portable run with the existing offline verifier. Require a completed run, exact digest binding to the validated agent request, the original owner fingerprint, and zero model calls for a model-free learned procedure. Return `{ missionId, agentId, recordDigest, packageRef, project, operation }`. The resulting procedure uses the existing approved package and keeps ordinary Visa and execution permissions. The evidence grants no authority of its own.

Use a real signed successful fixture and reject mismatched input, different owners, changed records, and unpaid-versus-model-free confusion. Keep implementation to precise integration with the existing schemas and verifier. Use Kiro native file tools in the owned paths. Codex runs commands through the normal test entry point.


## Conversation workspace

Codex and CodexMonitor group conversations by project and keep job evidence near the active conversation. Claude Code puts permission mode by the composer and activity in a collapsible rail. Hermes WebUI separates sessions, conversation, and workspace data with fast session filtering. OpenCode exposes model selection and commands through concise, keyboard-accessible controls. DeepSeek keeps its chat entry point simple. Cursor and VS Code make review and attached context inspectable. SuperAgent uses a compact project and chat rail, a single composer for planning or consulting, and a right inspector sourced from signed context and mission state.

- Interface sources: https://openai.com/index/introducing-the-codex-app/ , https://github.com/Dimillian/CodexMonitor , https://code.claude.com/docs/en/desktop , https://github.com/nesquena/hermes-webui , https://opencode.ai/desktop , https://chat.deepseek.com/ , https://cursor.com/learn/reviewing-testing , https://code.visualstudio.com/docs/chat/copilot-chat-context .
- Public feedback: https://github.com/anthropics/claude-code/issues/37354 asks for persistent sessions alongside the conversation. https://github.com/anthropics/claude-code/issues/71467 asks for collapsible tool output and quick navigation to the newest reply. https://github.com/nesquena/hermes-webui/issues/3418 asks to keep filtering by the list itself. https://github.com/openai/codex/issues/30385 reports local history absent from the sidebar. These reports inform the focused acceptance tests.
- Keep project, intent, and conversation thread markers in the existing signed project store. Link model question and answer evidence to the exact chat. Recover previous unthreaded records through an Earlier history entry. Store only navigation identifiers in browser session storage. Assemble bounded preceding turn pairs from that chat on the Station and keep broader context opt-in.
