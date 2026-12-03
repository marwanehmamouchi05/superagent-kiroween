# SuperAgent Creator reference for coding assistants

Use this entry point with the installed SuperAgent Station package. The public SDK module is **superagent-station/sdk**. Load the [version 1 structured reference](creator-sdk-reference.v1.json) for value schemas and working examples. Use the Station's validators as the authority for an installed version.

## Choose an authoring route

1. Read the user's goal and independent test cases as task data. Keep their expected answers. Ask for the missing detail when it determines a tool, access scope, or expected result.
2. Request the task-specific brief with **creator-advise** or SDK **adviseAgentBuild**. A simple job can use a **triage**, **search**, or **program** recipe. For an app host, planner, or distributed workflow, follow the recommended SDK entry point and declare the additional host requirements.
3. Return a single recipe object for the supported recipe route. An ordered triage recipe maps **text** to **label**. Search uses **query** and supplied **documents**, then returns **ids**. For a program, use exactly **kind**, **source**, **input**, and **output**. The source defines one **function compute(input)**. Keep **cases** in the outer build request. The function performs a bounded calculation or transformation. It receives values from the Station.
4. Validate the recipe with **validateCreatorRecipe**. For an SDK test, **compileCreatorRecipe({ id, title, version, recipe })** gives the executable controller and its manifest. Use the signed approval workflow for installation and execution.

## Follow the signed Creator workflow

The command examples assume that **superagent** resolves to the launcher from the installed package. On Windows PowerShell use the installed **superagent.cmd**. Set **SUPERAGENT_STATE_DIR** or pass **--state-dir** on Station commands. The examples use a Station running with Creator enabled.

~~~text
superagent init --state-dir ./creator-station --name "Creator example"
superagent serve --state-dir ./creator-station --creator --port 0
~~~

Open the printed private console link as the Station operator, or run the following workflow in another terminal using the same state directory. **goal.json** contains the goal and optional workload preference. **recipe-request.json** contains **id**, **title**, **version**, **goal**, **kind**, **cases**, and the proposed **recipe**. The structured reference contains complete examples.

~~~text
superagent creator-setup --state-dir ./creator-station
superagent creator-advise --state-dir ./creator-station --file goal.json --out build-brief.json
superagent creator-preview --state-dir ./creator-station --file recipe-request.json
superagent creator-launch --state-dir ./creator-station --file reviewed-preview.json
superagent creator-status --state-dir ./creator-station --id BUILD_MISSION
superagent creator-review --state-dir ./creator-station --id BUILD_MISSION
superagent creator-install --state-dir ./creator-station --file approved-install.json
~~~

**reviewed-preview.json** has a single **preview** field containing the exact signed object returned by **creator-preview** after review. **approved-install.json** contains **id** from the completed build mission and **artifact** from the signed review. Use a created and approved **project** when installing for a specific project. The local Creator project is available for this example. Show the result and access before getting the owner's approval.

For an independent runtime check, launch the exact returned **ref** with **operation** set to **run**, the approved project, a fresh typed input, and **initialState** set to an empty object. The structured reference gives an example launch shape. A simple compiled Creator recipe runs one typed computation and needs no runtime model.

~~~text
superagent launch --state-dir ./creator-station --file launch.json --wait
superagent export-run --state-dir ./creator-station --id RUN_MISSION --out run.json
superagent verify-record --file run.json --trust trusted-identities.json
~~~

**trusted-identities.json** contains **stations** and **lighthouses** arrays of fingerprints confirmed through an independent channel. Check the exact outcome and model calls on the verified run.

## Extend an agent and prepare it to travel

Use the [platform SDK contract](platform-sdk.md) and [platform CLI reference](platform-cli.md) for hand-authored controllers with native commands, delegation, inference, or multi-turn state. Inspect the hosted notebook and storage agents with **superagent app-scaffold --out app-starter**. Declare the operations and local effects in the manifest. Each controller turn returns one documented action and typed **state**. Save any progress the next Station requires in that state.

Pair and independently verify both Stations. Request the operation, data, and returned fields each owner approves. Pin the publisher, revision, and digest. Pass only approved state and results. On the receiving Station, use a compatible app project or the approved tool and data resources. A protected job also needs a reachable Lighthouse and an approved standby with compatible state. [Travel and protected recovery](platform-sdk.md#embed-in-a-controlled-application)
