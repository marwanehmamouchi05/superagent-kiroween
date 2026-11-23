# Share a SuperAgent or app privately

A signed bundle carries one standalone SuperAgent or an app entry operation and its approved package dependencies. The bundle identifies its publisher, author, license, exact version, package signatures, and entry operation. Inspect package permissions and host requirements before installation. The recipient maps the entry operation to its own project and approves the package for that project. A launched agent receives a new Passport on the recipient Station.

Use **SuperAgents** to inspect installed packages and inspect or install a signed bundle. Obtain the publisher fingerprint independently. For a bundle with multiple package dependencies or a large controller use the CLI. A direct bundle transfer carries the selected package records, without traveling Station state or project data. If you intend to move an existing live agent, use its normal Passport and Visa workflow.

## Build and inspect

The build file has `definition` and `packages`. Set `definition` to `id`, `version`, `title`, `author`, `license`, `kind`, and `entry`. Kind is `agent` or `app`. Entry has the exact package `ref` and `operation`. List the installed package references in `packages`. Each reference has `id`, `version` and `digest`. `signSharedBundle` and `verifySharedBundle` expose the same format through `superagent-station/sdk`.

~~~text
superagent share-build --file definition.json --out my-bundle.json --state-dir PUBLISHER_STATE
superagent share-inspect --file my-bundle.json --pin PUBLISHER_FINGERPRINT
superagent share-install --file my-bundle.json --pin PUBLISHER_FINGERPRINT --state-dir RECIPIENT_STATE
superagent package-approve --file recipient-policy.json --state-dir RECIPIENT_STATE
superagent share-launch --file local-entry.json --state-dir RECIPIENT_STATE
~~~

The launch file names `publisherPin`, `id`, `version`, and the recipient `project`. Supply the typed `input` and `initialState` required by the entry package. The normal Station scheduler routes and verifies that new mission. Use the exact older bundle version to roll back a launch after restoring any required local approval.

## Operate the private catalog

Publish through the local CLI and inspect the registered releases in the console or CLI. `share-trust` accepts an independently verified external publisher fingerprint. Publishing the same signed bytes is repeatable. Publishing different bytes under the same publisher, ID, and version is rejected. The catalog uses `protocol` value `1`. Its signed index identifies immutable bundle records by digest. Retrieval checks the bundle and exact catalog digest again.

~~~text
superagent share-trust --pin PUBLISHER_FINGERPRINT --state-dir STATION_STATE
superagent share-publish --file my-bundle.json --pin PUBLISHER_FINGERPRINT --state-dir STATION_STATE
superagent share-list --state-dir STATION_STATE
superagent share-read --file release-key.json --out verified-copy.json --state-dir STATION_STATE
superagent share-revoke --pin PUBLISHER_FINGERPRINT --state-dir STATION_STATE
~~~

A release key contains `publisherPin`, `id`, and `version`. To rotate a publisher key, revoke the old fingerprint and trust the independently verified replacement. Revocation blocks further catalog retrieval, installation and launch of bundles from that key. Use the Station's package policy to manage separately approved direct execution. Publication and revocation history retain the original fingerprints and immutable releases.
