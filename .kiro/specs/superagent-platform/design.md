# Platform interfaces

The platform uses a new checkpoint shape on the existing capability Passport, Visa, Bridge, and Lighthouse path. The Passport adds the exact package reference. A Station signs scoped grants and work orders, and every admitted visit is reconciled before the agent chooses another route. The legacy controller and Passport formats remain supported. Content-addressed packages are separately verified and cached. Code runs in a QuickJS WebAssembly runtime with no host imports. The Station evaluates the returned JSON action and mediates every effect.

## SDK assignment

Kiro owns `src/platform/schemas.js`, `src/platform/packages.js`, `src/platform/application-host.js`, and `test/platform-sdk.test.js`. Codex owns the public export entry, dependency setup, sandbox, Station integration, CLI and console, independent reference projects, and release verification. The SDK files use Node ESM, the existing `StationError` and signed-record helpers, and no new dependencies.

### Typed values

`schemas.js` exports `validateSchema(schema)` and `validateValue(schema,value,label='value')`. Both return the checked argument and throw `StationError('SCHEMA', ...)` on rejection. Version 1 accepts only these finite JSON shapes:

- `{type:'string',maxLength}` with 1 to 4096 characters maximum.
- `{type:'integer',min,max}` with safe integer limits.
- `{type:'boolean'}`.
- `{type:'array',items,maxItems}` with 1 to 64 items maximum.
- `{type:'object',properties,required}` with at most 32 named properties, an array of unique required names drawn from those properties, and rejection of undeclared fields. Nesting is bounded to six levels. Reject prototype-related names such as `__proto__`, `prototype`, and `constructor`.

### Signed package

`packages.js` exports `validatePackageManifest(manifest)`, `isPackageRef(value)`, `signAgentPackage({manifest,source,privateKey})`, and `verifyAgentPackage(record,expectedPublisherPin?)`. `verifyAgentPackage` returns `{manifest,source,ref,publisherPin}`. `ref` is exactly `{id,version,digest}` with digest equal to `recordDigest(record)`. The signed record payload is exactly `{type:'superagent-package',version:1,manifest,source,sourceDigest,publisher}`. `sourceDigest` is SHA-256 of UTF-8 source. `publisher` is the Ed25519 SPKI base64 wire key. Use the existing canonical signed-record conventions. `signAgentPackage` accepts a Node Ed25519 private KeyObject. Source is one plain JavaScript string up to 48 KiB, without NUL. The package validator treats code as data. Do not evaluate it. Manifest and serialized package size are bounded to 24 KiB and 96 KiB respectively.

Manifest fields are exactly `{id,version,title,role,runtime,checkpoint,operations,state,hosts,commands,delegates,limits}`. IDs use lowercase slug syntax `[a-z0-9][a-z0-9._-]{0,63}`. Versions are numeric `major.minor.patch`. `title` is 1 to 80 printable characters. `role` is `agent` or `worker`. `runtime` is `quickjs-v1`. `checkpoint` is `1`. `operations` is a mapping of one to eight names to `{input,output}` typed schemas. `state` is a typed schema. `hosts` is exactly `{app,data,cpu,memoryMiB,gpu,model}`. `app` is null or `{id,version}`. `data` is an array of up to eight unique slugs. `cpu` is an integer from 1 to 128. `memoryMiB` is an integer from 16 to 262144. `gpu` is boolean. `model` is null or an approved model ID slug. `commands` is a mapping of up to eight names to `{mode,input,output}`. `mode` is `read` or `write`. `delegates` maps up to eight aliases to `{ref,operation,input,output}`. `limits` is exactly `{turns,scriptMs}` with turns 1 to 24 and scriptMs 10 to 250. A worker package uses read commands only and has no delegates.

### Application host module

`application-host.js` exports `createApplicationHost({id,version,stateDir,dataSchema,projects,commands})`. `projects` maps safe project IDs to initial typed native project data. `commands` maps names to `{mode,input,output,apply}`. `apply({data,input,actor})` is a trusted synchronous application reducer returning `{data,output,event}`. `event` is a compact summary string. A read must leave data unchanged. Code outside the application reducer never writes native data directly.

Return a host with `id`, `version`, `describe()` returning `{id,version,projects,commands}` (project ID array and command schema map without reducers), `snapshot(project)`, `execute({project,command,key,input,actor})`, and `restore(project,snapshot)`. `actor` is `{agentId,missionId,packageDigest}`. `key` is the stable 64-character SHA-256 operation ID. `execute` returns `{cached,output,snapshot}`. Store the native data, command receipt and event together atomically under a cross-process lock. Reuse a receipt with the same key and exact actor, input, and command. Refuse a conflicting key. Expose events through snapshot. `restore` is async, applies only a descendant of the local snapshot, refuses a divergent revision, and is idempotent on the same snapshot. Do not process unknown project IDs or allow external filesystem paths in methods. `snapshot` is exactly `{type:'superagent-app-checkpoint',version:1,app:{id,version},project,revision,data,lineage,receipts,events}`. `lineage` is an array of prior snapshot digests in revision order. A receipt records `key`, `command`, `actor`, `inputDigest`, and `output`. An event is `{revision,key,summary}`. The initial revision is zero. Bound journal growth to 32 writes or commands total and the snapshot to 48 KiB. Validate signed callers' identities and lineage externally in the Station. Validate the structure, local compatibility and reducer scope inside the host.

## Running a controller

An entry point defines `function main(context)` and returns strict JSON using the protocol documented in the installed SDK guide. The context contains the operation, typed input, portable state, the last approved result, and the current host descriptor. Command epochs and operation IDs are derived from the saved mission turn. Before a native mutation the Station reserves the Lighthouse's effect ticket. It commits the resulting application snapshot and receipt with the next agent state. If the host loses power before that commit is reconciled, the Lighthouse blocks takeover. After a committed checkpoint the approved replica can restore a descendant on the same app and project, then continue.

The worker protocol binds its signed receipt to the exact signed request, active holder, requester and worker Passports, mission ID, capability version and digest, and typed input. Workers may read approved data or compute. Standby recovery preserves the signed work decisions and effects and uses the existing custody verification. Public run exports include scopes, hashes and approved outputs. Application snapshots and raw controller files stay in the protected Station state.
