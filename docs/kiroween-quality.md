# SuperAgent quality verification

Use the standalone 2.0.1 archive with Node.js 24 or later. Follow the [Station install guide](workspace-install.md). The package includes the verification commands and their synthetic input. None of these samples requires a model connection.

## Continue work after the active Station stops

```text
superagent-platform-demo --automatic --out-dir ./notebook-evidence
superagent verify-record --file ./notebook-evidence/run-MISSION.json --trust ./notebook-evidence/trust-MISSION.json
```

Substitute the printed mission ID for `MISSION`. The sample opens a notebook and a backup library on separate Stations. The Editor saves a draft and delegates a backup check. The sample terminates the Editor at the committed turn-2 checkpoint. Compare the saved draft receipt with the first receipt on the Standby. The final project has one ready note and exactly two native receipts. The returning Editor is fenced. The run record verifies against the listed Station and Lighthouse fingerprints after the listeners have closed. The sample records the requested signal, observed exit, receipt identities and signed record checksum.

## Check Airport admission

From the installed `node_modules/superagent-station` directory, choose a new output file.

```text
node scripts/verify-kiroween-admission.mjs --out ./admission.json
node scripts/verify-kiroween-admission.mjs --refusal ./admission.json --pin ARCHIVE_PIN --transfer TRANSFER_DIGEST
```

The first visit uses the Archive's temporary Visa to search the approved folder. The second uses a valid pre-existing grant, and the Archive owner revokes pairing before delivery. The Airport signs the refusal and binds it to that transfer digest. The sender remains suspended until verified closure. For the second command, use the expected destination fingerprint and transfer digest recorded during the first exercise.

## Restore a usable backup

```text
superagent-demo --mode builder --automatic --out-dir ./restore-evidence
```

The sample checks a corrupt newest copy and restores the older SQLite replica. Inspect the signed catalog, chooser, narrowed archive Visa, SQLite integrity checks, and lookup of instructions for the restored backup. The backup contents stay at the archive. [Operator restore walkthrough](judge-quickstart.md)

## Create and run a signed agent

Open **Creator** from the Station console. Describe a task to get a build brief. Load the typed example, review the proposed profile and independent cases, build and approve the exact package. In **Agents**, choose the installed package and launch it with another in-scope input. Open **Activity** to inspect the Passport and download the run record. [Creator guide](creator.md) · [SDK guide](platform-sdk.md)

The Chromium acceptance runner checks the clean Station, keyboard navigation, the active Editor checkpoint, Visa inspection, standby recovery and download. It requires an existing local Playwright module and browser.

```text
node scripts/verify-kiroween-console.mjs --playwright PATH_TO_PLAYWRIGHT --channel chrome --out-dir ./console-evidence
```

Run the full installed suite with `node --test --test-concurrency=1` from the package directory.
