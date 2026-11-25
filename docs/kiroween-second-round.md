# SuperAgent 2.0.2 verification

Install the release archive with Node.js 24 or later. Use a new install prefix. To upgrade, stop the services on 2.0.1, make a protected copy of the Station state, and start the 2.0.2 launchers with the same state directories and Bridge endpoints. Keep any original signed records with their independent trust files.

```text
npm install --offline --ignore-scripts --no-audit --no-fund --package-lock=false --prefix ./superagent-release ./superagent-station-2.0.2.tgz
superagent-demo --mode builder --automatic --out-dir ./restore-evidence
superagent verify-record --file ./restore-evidence/run-MISSION.json --trust ./restore-evidence/trust-MISSION.json
```

Use the launchers in `superagent-release/node_modules/.bin` and substitute the printed mission ID for `MISSION`. The protected mission receives the signed catalog, finds the checksum mismatch on the newest copy, and is interrupted at a committed checkpoint in the Archive. Standby acquires up-to-date authority from Lighthouse and restores the older SQLite replica. The Replica returns only checks and the approved library finding. The former Archive is fenced when it restarts.

## Guided Station workflow

Open **Stations** in each owner's private console. Download a Station identity and confirm its fingerprint separately from the file. Select the approved copy locations on the Catalog, the exact file mappings and staging folder on the Archives, and the permitted folder on the Library. Set up the standby owner approval on the Standby and the recovery policy on the origin.

From **Missions** add the restore step and bind the search query to `restore.backupId`. Set the search condition to `restore.older` equals True. Preview the signed capability offers, save the revision and launch with Lighthouse protection. Inspect the current holder, intended destination and Visa in **Activity**. The verification button checks the settled record against the Station's own paired fingerprints. The download can also be verified offline against an independently established trust file.

Use the installed package directory for the full suite and the two built-in acceptance runners.

```text
node --test --test-concurrency=1
node scripts/verify-kiroween-admission.mjs --out ./admission.json
node scripts/verify-round2-console.mjs --playwright PLAYWRIGHT_MODULE --channel chrome --stage verify --out-dir ./guided-evidence
```

The guided test uses a fresh browser profile and synthetic Stations. It verifies a keyboard-operated identity export and confirmed pairing, denied fingerprint and staging choices, restore and search configuration, process loss at the committed checkpoint, standby takeover, an opened SQLite database, fencing, and independent record verification. These are automated internal tests.

## Remote recovery rehearsal

Use only an authorized Ubuntu host. The GitHub blank Codespaces template supports the smallest Linux machine with two cores. Check the included usage and budget before creating it. Provider-authenticated SSH keeps the Stations on loopback. Stop the Codespace when finished and keep any required evidence outside it. Idle timeout, storage allowance and retention apply to a Codespace. [GitHub Codespaces billing](https://docs.github.com/en/billing/concepts/product-billing/github-codespaces) · [GitHub Codespaces lifecycle](https://docs.github.com/en/codespaces/getting-started/understanding-the-codespace-lifecycle)

```text
gh codespace create --repo github/codespaces-blank --branch main --machine basicLinux32gb --idle-timeout 30m --retention-period 24h --default-permissions
gh codespace ssh --codespace CODESPACE --config
```

Save the SSH configuration outside the project, verify the host key through the authorized SSH connection, and pin it in a dedicated known-hosts file. Use the config's `Host` alias with OpenSSH. On Ubuntu create a scratch base using `mktemp -d /tmp/superagent-round2.XXXXXXXX`. Copy the exact release archive over the authenticated SSH connection and install it in a new prefix below that base. Run the test from the matching Windows installation. Choose a new `cross-TRIAL` directory under the scratch base.

```text
node scripts/verify-round2-cross-host.mjs --ssh-config SSH_CONFIG --ssh-host HOST_ALIAS --ssh-known-hosts KNOWN_HOSTS --remote-node UBUNTU_NODE --remote-runtime UBUNTU_INSTALL/node_modules/superagent-station --remote-dir /tmp/superagent-round2.XXXXXXXX/cross-TRIAL --out-dir ./cross-host-evidence --label Codespaces
node src/operator-cli.js verify-record --file ./cross-host-evidence/record.json --trust ./cross-host-evidence/trust.json
gh codespace stop --codespace CODESPACE
```

The Windows Archive owns the starting copy. Ubuntu runs Home, Catalog, Standby, Replica and Lighthouse. The test stops the Archive process and closes the Bridge tunnel. The Ubuntu services continue with the original Passport and mission ID. The test reopens the Archive and verifies its signed retirement. The trial measures process and network interruption between separate hosts.

## Durable workflow comparison

Use the pinned LangGraph environment to run the same restore workload with a SQLite checkpointer and a fixed worker. See [method, dependencies and exact commands](../scripts/benchmarks/round2-conventional.md). The output includes every trial, recovery correctness and timings, repeated work, duplicate outputs and bytes at the defined boundaries.
