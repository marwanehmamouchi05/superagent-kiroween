# Creator contributions and verification

The guided Creator design started from the 2.0.4 install at 728a91b. The acceptance requirements and scoped Kiro assignment are committed in 4fd2319. The two implementation sessions are recorded together in 1cde97b.

- Kiro CLI 3.6.2 signed in through the user's Google account. Claude Opus 5.5 built the new markup, example tests in the preview, and first run integration. A transient connection reset interrupted that session after it wrote those files.
- Claude Sonnet 5.5 picked up the saved work and completed the Creator interaction and styles. The two implementation sessions reported 30.398 credits.
- In a clean assistant session Sonnet 5.5 designed the Studio Control workspace and drafted the Packing Labels recipe from the installed handoffs. The Station accepted the workspace and rejected the first recipe because independent cases were placed inside it. Kiro generated a corrected recipe. The docs and handoff now identify the exact recipe keys and where cases belong.
- Kiro then operated the installed Creator via its actual browser controls as a simulated first-time user. It chose Shift Hours, approved installation, entered eight days at three hours per day, and verified the 24-hour result. The recorded run used zero model calls. The independent trials and repair reported 1.459 credits.
- Codex integrated the work, tested the installed workflows, created both SDK references, and implemented the workspace design editor and versioned layout contract. It used the Kiro operator feedback to clarify setup, run labels and the signed result action.

## Reproduce the installed checks

Install the checksummed archive in a fresh prefix using Node.js 24 or later. The browser verification uses the locally installed Chrome and Playwright for driving the UI. Provide the path to Playwright's module on your machine and choose a new evidence folder.

~~~text
node INSTALL_PREFIX/node_modules/superagent-station/scripts/verify-creator-usability.mjs --browser-module PLAYWRIGHT_MODULE --out-dir EVIDENCE_DIRECTORY
~~~

To include an independently authored external draft, provide **--kiro-result FILE** with **recipe** and **layout** objects. The script validates those objects against the installed SDK, runs the packaged workflows, exports the receipts and public trust fingerprints, and saves screenshots. Its connected-model test uses a fixture provider so the test can run locally. The Kiro authoring run uses the real Kiro environment.

From the installed package directory use **node --test --test-concurrency=1** for the regression suite.
