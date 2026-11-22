# Goal-oriented SuperAgents

Use `compileAgentPlan` from `superagent-station/sdk` or the `superagent package-plan` command to compile a goal and action models into a versioned agent package. The publisher signature covers the controller and manifest. Install the package by publisher fingerprint and approve its exact digest, project, actions and result fields through the usual Station workflow. Use the returned `initialState` for a fresh run. A saved procedure or schedule pins the signed package version through the normal launch path.

## Planner definition

| Field | Contract |
| --- | --- |
| `manifest` | Agent package manifest with the typed operation, application host requirements, command and worker declarations, and runtime limits. The compiler supplies `role`, `runtime` and `state`. Set `hosts.model` to `null`. |
| `operation` | One declared launch operation. Inputs and outputs used by the planner are closed object schemas. |
| `facts` | Up to 16 named observations, each with `mission` or `host` scope. Absent observations are unknown. |
| `slots` | Up to eight named values with `{scope, schema}`. Use a mission slot for confirmed data that may travel with the checkpoint. |
| `actions` | Up to 16 action models. Each has `id`, `type`, `name`, `cost`, `requires`, `input`, `observe` and `save`. Type is `command` or `delegate`. Name refers to an operation declared in the manifest. List order settles otherwise equal paths. |
| `goal` | Required boolean observations on declared facts. |
| `output` | Bindings for result fields. The receiving Station's grant controls which fields leave the Station. |
| `costLimit` | Maximum total declared action cost per mission. Costs are positive integers from 1 to 100 and the limit is 1 to 2400. |

Use `{value}` for a constant, `{input}` for a required launch field, and `{slot}` for a saved value. A binding must match its destination schema. An action's `requires` maps fact names to boolean values. Each `observe` entry compares a required scalar output field using `{field, equals, expected}`. `expected` gives the planner its predicted truth value. `save` maps a slot name to a required output field. When a value's validity depends on an observation, require that observation in steps that consume the value.

The compiler checks that the expected effects can reach the goal in the approved package's turn and cost bounds. At runtime, the planner searches the current approval and runs the first eligible action. It recomputes the rest from signed observations. A missing live worker is recorded before preparation of a work order and triggers a new search. Plan search reserves a turn for the final finding and considers at most 256 states. An operator can inspect failures in existing run status and signed records.

## Recovery and authority

Mark mutable application and Station observations as host-scoped. Record durable observations about the mission as mission-scoped. Host observations are cleared after a native write, on grant changes, at takeover and on an explicit retry. Adapters should also validate their own live preconditions before changing data. The sandbox has access to typed operations mediated by the Station.

Each committed write action ID runs once per mission. Native receipts and Lighthouse operation tickets protect unfinished writes and prepared work orders. After takeover, the original Passport, mission ID, verified history and saved application checkpoint follow the agent. The new Station's approval decides eligible next actions. An explicit retry can reconsider failed reads and unavailable workers under its current approval. Review receipts before launching a new mission after a partly completed run.

When a visiting agent runs out of approved actions between operations, the receiving Station signs the pause and returns the checkpoint through the Bridge. The owner can review the reason and retry the original mission with a fresh Visa, or cancel it. Use updated Stations and verifiers for signed pause records.

If a protected write loses its connection before the checkpoint commits, the owner may see `UNCERTAIN`. The active Station still holds the outstanding operation. Reconnect it while the Visa and mission budget allow reconciliation against the native application's durable receipt. The standby waits for a known result before taking over. Inspect the former Station's receipt and recovery state if the operation stays unresolved.

## Preview a saved goal

`goal-preview --file <goal.json>` uses the procedure ID or exact title offline. The file contains `text` and optionally `candidates`, a list of saved `{id, revision}` pairs. A proposal includes the pinned revision and the existing procedure access preview. Use `launch --procedure <id> --revision <number>` once the operator confirms it. The same saved procedure works in the console and scheduler.

`goal-preview --file <goal.json> --anthropic <selector.json>` can interpret an unmatched goal. The selector specifies `id`, the exact `model` and token limits `inputTokens` and `outputTokens`. It uses `ANTHROPIC_API_KEY` from the environment. The SDK's `previewAgentGoal` accepts a provider with `countTokens` and `invoke` and the same token budget, so a local model adapter can also propose a saved revision. The interpreter receives the goal text and candidate IDs and titles. It can return one candidate or request clarification. The operator confirms the revision through the normal launch operation. Mission execution uses deterministic planning and can run with the model disconnected.
