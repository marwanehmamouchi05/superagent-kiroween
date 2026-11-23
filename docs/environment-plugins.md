# Run approved source-analysis plugins

SuperAgent can use a reviewed local binary as a Station capability. The available adapters check Python with Ruff and search JavaScript, TypeScript or TSX with ast-grep. The plugin receives only the file selected by its approved alias. The SuperAgent receives diagnostic identifiers, positions, a count, and the SHA-256 of the analyzed source. The source stays with the Station's native tool during these workflows.

Download or choose the approved tool release under the Station owner's control. The fixture checks use Ruff `0.12.0` and ast-grep `0.51.2`. The Station checks the installed executable's hash and version and records the upstream release and license. [Ruff release and license](https://github.com/astral-sh/ruff/blob/0.12.0/LICENSE) · [ast-grep release and license](https://github.com/ast-grep/ast-grep/blob/0.51.2/LICENSE)

## Configure a specialist

A plugin profile names `id`, `version`, `provider`, `source`, `license`, `executable`, `sha256`, `project`, `directory`, and `files`. Use the exact upstream GitHub release URL as `source`. `directory` is an approved absolute project directory. `files` maps short lowercase aliases to relative paths. For ast-grep supply the approved `language` (`js`, `ts` or `tsx`) and `pattern`. The adapter pins the pattern in the application's identity. Ruff uses the repository-independent check. Both tools run locally without invoking the source under analysis.

~~~text
superagent plugin-install --file plugin-profile.json --state-dir STATION_STATE
superagent plugin-enable --file exact-version.json --state-dir STATION_STATE
superagent plugin-specialist --file exact-version.json --state-dir STATION_STATE
superagent package-approve --file specialist-policy.json --state-dir STATION_STATE
superagent serve --state-dir STATION_STATE
superagent launch --file lint-or-search-mission.json --wait --state-dir STATION_STATE
~~~

The version file contains the profile `id` and `version`. `plugin-specialist` installs a signed package and returns its exact reference, project, operation and initial state. Approve the `lint` or `search` command and only the fields the operator wants returned. The mission input names one approved `file` alias. Approve the ordinary Station and Visa routing when the specialist should travel.

The Connections screen lists the registered releases and their approval status. Enabling a plugin makes its native host available on the next Station start. Disabling it withdraws the capability from new offers immediately. Keep an older approved version installed and enable it to roll back. The same release ID and version refer to immutable approval settings.

## Verify a packaged installation

From the installed package directory, run `node scripts/verify-environment-plugin.mjs --provider PROVIDER --executable NATIVE_BINARY --sha256 BINARY_SHA256 --version VERSION --out NEW_EVIDENCE.json`. Use `ruff` or `ast-grep` for the provider. The checks exercise a finding, a clean source, rejected filesystem scope, rejected binary digest, and a disabled plugin. The TSX clean source contains text resembling the target call to distinguish structural matching from a string search. Each completed run produces an independently verified record.

## Use reviewed repository guidance

In Connections, open **Import repository guidance** and select a profile JSON file. Include `id`, `repository`, `commit`, `file`, `sha256` and `license`. Review the exact text and select **Approve guidance**. From the CLI, use `guide-preview --file repository-guide.json --out preview.json` and provide its result as `preview` to `guide-approve --file approved-guide.json`. `guide-list` shows registered guidance. A Kiro review can opt in with `guidance` set to the exact `id` and `sha256`. The signed work record retains that source and digest. Disable registered guidance with `guide-disable` or from Connections.

Ponytail's Kiro steering file is a compatible source for the guidance adapter. The Station uses its reviewed text for an explicit review. The upstream implementation also offers client-specific commands and hooks. [Ponytail integration and license](https://github.com/DietrichGebert/ponytail/tree/ebd8654c2c627f721eb8f9c0d1bd4090a29f9e10)
