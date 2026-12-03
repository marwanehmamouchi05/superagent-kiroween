# Creator for first-time operators and agent authors

## Baseline

SuperAgent Station 2.0.4 at 728a91b verified the signed Creator and typed model-free execution. In the browser the operator found technical fields before the Shift Hours starter, manually checked the signed build, then navigated to Agents to run and Activity for the result. The out-of-app assistant flow required pasting JSON into the advanced builder.

## Operator flow

1. Introduce two actions at the top of Creator, **Start from a template** and **Describe an agent**. Use the three screenshots in dist/creator-usability/mockups as layout direction. Keep the established Station navigation, charcoal surfaces, mint accent, and responsive shell. Show only functional templates and controls.
2. Make Shift Hours a complete model-free template with editable days, hours per day and independent expected totals. Give it suitable names, package ID and version defaults. Present optional advanced controls separately from the regular flow. Preserve existing typed recipe, classification and retrieval authoring surfaces. Offer Find Documents and Sort Requests as shortcuts only if their form and launch path work.
3. Describe an agent with a goal and optional connected model or copyable request for an external assistant. Reuse the existing recommendation and JSON build brief. Surface setup and fallback actions in the current step. Use the existing validators, approvals and request limits.
4. In **Test & review** show inputs and comparable expected and actual outputs when available, pass/fail, the execution mode and data access. Provide a clear reason and correction path on a bad example. Sign the build and show human-readable scope before the explicit **Approve and install** action. Expose exact artifact, source and schema under Advanced details.
5. After installing, give users **Try your agent** with structured inputs for the Shift Hours or other scalar recipe, and render the actual result in Creator. Use the ordinary launch operation and approved local project, and display the current run status, measured model calls and the signed result verification/download where exposed. Build and execution are separate observations. Set the UI label to verified only after the verifier accepts the record. Keep other typed inputs accessible through their existing advanced controls.
6. Use a narrow responsive layout, keyboard-operable controls, clear labels and no unrelated navigation or feature changes. Reuse the existing package schemas and runtime. Keep local UI edits reversible in this worktree.

## Acceptance

- Fresh Station and template path using ordinary fields. Test 5 days at 7 hours with expected 35 and 0 days at 6 hours with expected 0. A test with expected 34 visibly fails. After correction, approve and install the signed package and run a new input of 6 days at 7 hours. Creator displays 42 hours under that run, and the exported signed result verifies with zero build and run model calls.
- Export the build brief and use the model handoff to draft Packing Labels with independent examples of 2 boxes at 3 labels and 0 boxes at 4 labels. Preview and review a real build, approve and install, then verify an unseen case of 7 boxes at 5 labels. Keep the choice of a connected model separate from pasting a draft. A disconnected provider leaves the local/template path and copyable handoff usable.
- An unapproved native command or project stays blocked by the existing Station policy. Current standalone Creator, application recovery, and operator flows continue to pass from an installed package.
- Capture actual Creator screens from the package and compare both authoring perspectives. Kiro and Codex each attempt the LLM role from the public handoff and the first-time operator role with the intended user materials. Record observed actions, results, and any limitation.

## File ownership

Kiro owns the first UI implementation and grouped regression in operator-console/index.html, operator-console/creator.js, operator-console/station.css, operator-console/console.js, src/creator/operator.js and test/creator-usability.test.js. Limit the changes to Creator and narrow integration with existing run actions. Codex owns the SDK guides, release, browser acceptance, integration, review and verified contribution record. Kiro reports actual edits and checks. Codex handles commits.
