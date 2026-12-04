# Kiroween 2026 Resurrection

SuperAgent revives the mobile software agent from General Magic's 1990s Telescript work. Its portable controller and saved state can move to a trusted place to continue operating. SuperAgent adds an embedded native app SDK, owner-approved capabilities, durable project receipts, and verifiable protected recovery for Windows and Ubuntu. [General Magic Telescript language reference](https://www.bitsavers.org/pdf/generalMagic/Telescript_Language_Reference_Oct95.pdf)

## Submission description

SuperAgent lets compatible agents move among approved machines and applications. The Station console exposes the same send, scope review, custody and receipt workflow that developers can use from an application. The live example sends a notebook agent to a Station with the approved app. It saves a draft and gets a signed finding from a separately approved storage agent. When Editor stops after the checkpoint, Standby reuses the draft and finding under the original Passport and mission. Judges can verify the exported run offline.

Choose Resurrection in the submission form. The official submission window closes December 4, 2026 at 2 p.m. Pacific Time. The source project's Git history starts on November 21, 2026. Disclose the shipped third-party dependencies and any other pre-existing work used in the submission. The source repository must be public on GitHub with its open-source license visible and `.kiro` at the root. Include a functional testing link and a public YouTube video under three minutes. [Official Kiroween rules](https://kiroween.devpost.com/rules)

## Judge quickstart

Follow the quickstart to install the archive, select the destination, review the requested Visa, and follow the same Passport after sending. The demo stops the active Editor process. The separately powered laptop-shutdown result was recorded on 2.0.2. [Install and run the judge demo](judge-quickstart.md) · [Travel-first demo path](kiroween-travel-demo.md)

## Kiro write-up

MARWANE HMAMOUCHI leads SuperAgent. In Kiro IDE, specs defined the application SDK interfaces, file ownership, failure behavior, and acceptance tests before implementation. Kiro implemented the durable application host and receipt checks (commit a741169), guided Station admission and the recovery timeline (64669d0), and structured agent authoring and pinned result verification (65bbc00). Codex helped review and integrate that work, retest the installed release, and fix the Windows demo launch path (7314419). The [quality record](kiroween-quality.md) and [second-round report](kiroween-second-round.md) document the assignments and their verification.

For 2.0.6, Kiro CLI 3.8.1 authored the Station journey and responsive styles in b726fdc using the Claude Sonnet 5.5 selection. Codex integrated the signed offer review and destination-bound launch, clarified the arrival states, and exercised the packaged browser workflow. The [travel specification](../.kiro/specs/superagent-operator-release/agent-travel-flow.md) records the assigned files and acceptance criteria.

## Publication

Use a public GitHub release asset link for the functioning test build and a separately labeled public YouTube URL for the demo. The project uses the [MIT License](../LICENSE). The owner selects the repository and authorizes publication. The local release archive, quickstart, and demo can be reviewed together before publishing.
