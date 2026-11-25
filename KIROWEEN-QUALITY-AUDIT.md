# SuperAgent 2.0 quality audit

Baseline `ebee997` on `codex/superagent-2.0`. Work proceeds on the isolated `codex/superagent-kiroween-quality` branch. The official rubric assigns 20% each to Potential Impact, Technological Implementation, Design, Innovation, and Presentation. This technical phase scores the first four. The official Implementation criterion specifically asks how effectively Kiro contributed. [Kiroween rules](https://kiroween.devpost.com/rules)

## Initial assessment

| Criterion | Initial score | Observed baseline and gaps |
| --- | ---: | --- |
| Potential Impact | 6.5/10 | The installed notebook and restore tests showed a practical recovery scenario. Evidence came from synthetic workloads and one physical test host. The operator had to piece together the relevant checkpoint and approval details. |
| Technological Implementation | 7/10 | The baseline archive matched its recorded hash. Eleven focused tests passed independently, including Airport trust, Creator, cryptographic records and lost native-write acknowledgement. Source review found that cancellation after retry could select the original visit slot. The notebook command used ordinary process shutdown on POSIX. |
| Design | 5.5/10 | The Station and Creator worked in the installed product, with the Passport, operation and evidence available. The first run lacked a clear next action and the mission view exposed terms and progress as fields an operator had to interpret. |
| Innovation | 7.5/10 | The latest package already carried code, identity and application state across Stations. The baseline verified a Windows-to-Ubuntu takeover under the same Passport. The audit still needed a receiver-signed admission refusal and direct evidence of the original native write receipt surviving hard termination. |

## Kiro compliance checkpoint

Spec and custom Kiro agent profiles were committed as `b8739a0` before implementation. The CLI reported a Google session and listed Claude Opus 5.5. The assignments explicitly selected that model. Local logs include Kiro tool calls and execution end events. The isolated branches and synthetic Station roots protect the user's separate work.

| Work order | Kiro work so far | Independent review |
| --- | --- | --- |
| Q01 | Session `sess_754711fc-100f-48c8-adbb-0fdb95082352` authored exact-slot cancellation and a signed closure regression in `7610ac1`. | Both the new regression and the Airport test passed. The first Kiro profile declined shell execution. |
| Q02 | Session `sess_3b218e3b-8de1-4ddf-bd44-d6e3d34073bc` authored next-action guidance, mission status and Visa summaries. Work resumed after the first turn was interrupted. | Check the actual browser, permission text and focus stability before sign-off. |
| Q03 | Session `sess_36dd812b-8906-45f9-aa75-fa79fbdac123` reviewed the actual shutdown and receipt paths. The interrupted session was resumed for the patch. | Check the real hard exit, exact native receipts, original identity, fencing and offline evidence. |
| Q04 | Codex owned the independent protocol and browser runners, the small Bridge error-evidence change, and packaging. | The source admission runner produced a receiver-signed refusal, absence of an arrival, a suspended sender and signed resolution. Repeat from the installed archive. |

The evidence directory `dist/kiroween-quality/evidence` holds the actual assignments, raw Kiro JSONL, independent commands and results. Removing the original shell exclusion let the next Kiro session request the exact profile-approved commands. Browser, packaging and cross-OS verification run independently of Kiro's self-report.

## Architecture comparison

General Magic's Telescript already described mobile agents, destination places, identifiable authorities and permits. SuperAgent carries an approved controller package and an explicit application checkpoint. The historically grounded contribution in this release is the combination of destination-owned admission, package and Passport binding, Lighthouse takeover, and offline verification over the transferred work. [General Magic Telescript Language Reference](https://www.bitsavers.org/pdf/generalMagic/Telescript_Language_Reference_Oct95.pdf)

LangGraph documents persisted checkpoints and returns recorded task results when it resumes a graph. Temporal documents event history replay and returns completed Activity results to a replacement worker. Those mechanisms can solve durable orchestration. The additional problem exercised here is allowing independently administered recipients to verify a transferred package, grant narrow local access, and audit which Station held authority. A centralized implementation can meet that goal by adding equivalent admission, identity and recovery controls. [LangGraph durable execution](https://docs.langchain.com/oss/python/langgraph/functional-api) · [Temporal event history](https://docs.temporal.io/workflow-execution/event)

The reference audience is an operations team with an approved archive and a second machine that can continue a recovery procedure. The backup remains under the archive's local policy while the agent returns signed checks and approved metadata. The test evidence measures results on controlled fixtures. Field adoption, organization-level time savings and production deployment costs remain to be measured.
