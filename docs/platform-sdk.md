# Build and host a SuperAgent

The public Node.js 24 entry point is `superagent-station/sdk`. Install the release archive in the application project's npm prefix. An application starts the Station with its trusted host adapters and can submit the same operations as the CLI and console.

## Author a package

The signed version 1 JSON package contains an Ed25519 publisher key, a manifest, the controller source, and its SHA-256. The installed reference has `id`, numeric `version`, and a digest of the entire signed artifact. Share the publisher fingerprint and reference through a trusted channel. A different version or signature has a different digest and needs a separate owner approval.

Exported SDK functions `signAgentPackage`, `verifyAgentPackage`, `validatePackageManifest`, `validateSchema`, and `validateValue` support authoring and inspection. The CLI provides the same workflow.

```text
superagent package-key --out publisher.pem
superagent package-build --file manifest.json --source controller.js --key publisher.pem --out agent.json
superagent package-inspect --file agent.json --pin PUBLISHER_FINGERPRINT
superagent package-install --file agent.json --pin PUBLISHER_FINGERPRINT --state-dir STATION_STATE
```

Each manifest defines the role, typed input and output for each operation, the checkpoint state schema, host requirements, and allowed application commands, delegations, model, turns and time. Object schemas declare a finite `properties` map and `required` array and reject extra fields. The other types are bounded `string`, bounded `array`, safe `integer`, and `boolean`. The complete format is in the Kiro platform design. The two installed example directories contain independently authored controller source and package builders.

The controller supplies a JavaScript function named `main`. Each turn receives an operation name, validated `input`, saved `state`, `last` approved response, zero-based `turn`, and the current app and project description. It returns one JSON action with the next `state`.

```js
function main({ input, state, last }) {
  if (!state.saved) {
    return { type: 'command', name: 'add-note', input: { title: input.title }, state: { saved: true } };
  }
  return { type: 'finish', output: { noteId: last.output.id }, state };
}
```

Available actions are `command` and `delegate` with `name` and `input`, `infer` with `prompt`, and `finish` with `output`. The Station validates every action against the signed package and the current owner scope. The QuickJS WebAssembly sandbox has no host functions, filesystem, process or network APIs. Each turn has a `scriptMs` CPU budget, a one-second elapsed-time limit, heap and stack limits, and a finite JSON result. The runtime discards the language context after the turn. Persist the fields needed for the next turn in `state`.

## Embed in a controlled application

Generate the reviewable starter in a new directory with `superagent app-scaffold --out APP_STARTER`. It includes a working project editor and an independently hosted storage-index worker. Install the runtime in the starter's parent npm project so both can import the public SDK. Copy the approach into the application you maintain, or register the adapter in its supported extension entry point.

1. Call `createApplicationHost` with the exact app ID and version, approved project IDs and initial data, a private app state directory, a data schema, and typed command reducers. `describe` exposes the running interface and available project IDs. `snapshot(project)` exposes saved native objects, revisions, command receipts and events to trusted application code.
2. Implement each `apply({data,input,actor})` as a synchronous reducer. Return `{data,output,event}`. Keep unrelated effects outside the reducer. The host commits the native objects, receipt, and event in one operation. `execute` reuses a matching operation key after a retry and rejects conflicting reuse.
3. Start the Bridge and console with `startStation(stateDir,{applications:[host]})`. Use `stationAction` to launch a goal through your application. Its `launch` input is the same JSON shape accepted by the CLI. Use the saved mission ID with `stationHistory` to reopen it and display its Passport and approved results. Keep your app's own authorization and UI session controls active.
4. Pair Stations and explicitly approve the package, operation, project and permitted owner pins. Include the current holder pin when it may act for the original owner. Approve each command, delegation alias, optional model ID, and returned fields. Set `snapshots` only for projects approved for encrypted checkpoint portability. Matching application versions must also provide matching command schemas.
5. For protection, configure Lighthouse and an authorized standby. Preinstall the pinned package on standby. The standby needs a compatible native app and a project replica with the same checkpoint ancestry. A divergent project is refused. Restarting the app with the same state directory reopens the saved native data and actor receipts.

The approved application checkpoint travels inside the encrypted mission checkpoint and Lighthouse backup. An unresolved native write reserves an effect ticket, which keeps another holder from starting work until the operation is reconciled. A prepared worker order is retrieved by its stable signed identity. A recovered holder can retrieve an existing finding under current authority. It waits if the original worker has an uncertain result. Record exports contain hashes, scoped Visas, worker findings, and the approved final result.

## Configure a model and prompt caching

An optional model adapter registers an ID, configuration or weights digest, size in bytes, availability probe, token counter, and invocation function. A local model probe reports which exact weights are loaded. GPU eligibility requires a verified accelerator signal from the trusted adapter. An external provider is reported as remote. A package declares the model ID and the owner grants its use. The mission sets separate model-call, input-token and output-token limits.

For Anthropic, use SDK `createAnthropicProvider` or pass `--anthropic PROVIDER_JSON` to `superagent serve`. The JSON contains `id`, `model`, `system`, `tools` and `history`. Supply the approved credential through `ANTHROPIC_API_KEY`. Keep mutable observations in individual `infer` requests. Cache control defaults to a five-minute explicit breakpoint at the end of the eligible stable prefix. Set `cache` to `false` in the provider configuration for comparison. Short prefixes and misses continue normally. The signed turn records cache reads, writes, uncached input, output and time to first text token. [Anthropic prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) · [Anthropic streaming](https://platform.claude.com/docs/en/build-with-claude/streaming)

Create the same two-call mission with and without caching using `superagent-cache-benchmark --out-dir EVIDENCE_DIR`. That command makes a small set of live calls when an authorized credential is available. Run it with `--fixture` for the deterministic transport test. The comparison includes cache-write cost, checks equal successful outputs, and labels simulated and live results.
