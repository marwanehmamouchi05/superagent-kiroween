# SuperAgent platform release

## Purpose

An operator can install independently authored agents, approve their scopes, and recover an active run across compatible Stations. A developer can embed a resident agent in an application they control and issue a goal in the application. The existing operator and standalone workflows remain usable.

## Acceptance

1. The SDK signs and verifies version 1 packages, including source, publisher, versioned capability contracts, checkpoint schema, resource requirements, and permission limits. Operators inspect, install, and approve a digest independently. A changed byte, unapproved operation, or mismatched version is denied.
2. Custom controllers run with bounded memory, time, and typed state in a sandbox without direct operating system I/O. Owner-approved commands are mediated by the Station and application host. Launch, travel, negotiation, and recovery preserve the signed package identity.
3. Two independently authored agents cooperate using a signed and bounded work order. The worker has its own Passport, publisher, capability scope, and owner approval. A duplicate order reuses the signed finding. The mission can export the approved outcome without exporting the project or controller source.
4. An application created and maintained by the developer embeds the SDK, persists native project objects and their events, and offers a goal input. The active host is stopped after a real native change and mission checkpoint commit. An eligible compatible host continues the same Passport and mission, preserves the committed change exactly once, and finishes under current Lighthouse authority. An uncertain write blocks takeover until reconciled. The former host is fenced on return.
5. Discovery signs expiring offers naming live registered apps, data scopes, capability versions, installed packages, compute, and available capacity. Routing considers these and the owner policy, reuses a local compatible host or cached package where possible, and records the choices and actual transfer costs. Only verified hardware or inference facts appear as measured results.
6. Run the baseline and focused acceptance suite from clean Windows and Ubuntu packages. Check installed CLI and independent SDK consumers, 0.3.0 upgrade with an active mission, ordinary restart, and tampered records. Use separately powered authorized hardware if available and record the actual topology and any unsatisfied checks.
7. The Anthropic model adapter applies a five-minute breakpoint to an eligible reusable prefix by default. Stable tools, instructions, and reusable history precede changing observations. Record provider-reported writes, reads, uncached input, output and time to first text token. Compare successful paired workloads with caching enabled and disabled. A cache miss continues in the ordinary response stream. Distinguish live provider evidence from protocol fixtures.
