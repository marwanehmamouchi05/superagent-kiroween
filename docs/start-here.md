# Start with SuperAgent

Give SuperAgent a job, choose the computers it can use, and approve what it can do on each one. It saves progress as it works. A protected job can continue on an approved standby if the current computer goes down. The completed job can return a signed receipt that you can check on another computer.

## What this unlocks

| I need to… | What SuperAgent can do |
| --- | --- |
| Verify a backup on another computer | Run a restore check where the backup is stored. Return the allowed checks while leaving the backup with its owner. |
| Find a file without sharing a private folder | Search the specific folder the owner approved. Return the matches the owner permits. |
| Recover a job after a power loss | Resume the same mission from its saved progress on an approved standby. The returning worker loses permission to continue that run. |
| Work inside an app | Use the commands a compatible app exposes and approves. A compatible standby can reopen an approved project checkpoint. |
| Give several computers different jobs | Send approved tasks to machines with the right data, tools, or compute. Collect signed findings for the main mission. |

For a quick introduction, install the Station and open its private console. Choose **Learn**. You can try the supplied backup drill on sample data. It restores a real sample database, pauses at saved progress, and shows a standby continuing the same mission. [Install the Station](workspace-install.md) · [Try the backup drill](judge-quickstart.md)

## Set up your first mission

1. Open **Stations → Station setup** on the computers you want to use. Exchange their identity files and confirm the fingerprints with their owners separately.
2. Ask the receiving owner to approve the exact folder, tool, and results the job needs. For a protected mission, also set up a standby and a **Lighthouse**, the service that keeps saved progress and tracks which machine can act.
3. Open **Missions**, choose a saved job or build one, and preview its steps and permissions. Start it once the plan looks right.
4. Open the finished mission, review the result, and download the signed receipt. To verify it offline, use the receipt together with the identities you confirmed separately. [Pairing, standby setup, and verification](operator-guide.md)

## Create an agent with your usual AI

Start the Station with Creator enabled and choose **Set up Creator** once in the console. [Start Creator](creator.md#install-and-start)

**If you already use ChatGPT, Claude, or another chat assistant**, open **Creator** and describe the job. For a simple recipe, fill in **Build an agent package** with a goal, package ID, and two examples with expected outputs. **Load an example** gives you a starting point. Open **Profile and permissions → Use ChatGPT, Claude, or another chat assistant**, prepare the request, and copy it to your chat. Use sample data you can share. Paste the draft into **Recipe JSON**, then preview and test it against your own cases before approving installation. Preparing the request runs entirely on the Station. You choose the chat that receives it.

**If you want SuperAgent to ask a model directly**, use **Connect a model** inside Creator. Choose the OpenAI API, Anthropic API, or a local model. Select it under **Draft model** and choose **Draft recipe**. A cloud API uses the credentials and billing for that API. ChatGPT sign-in through Codex is available for the separate engineering review workflow. API billing and ChatGPT subscription billing are managed separately. [Model connections and Codex review](environment-connections.md) · [OpenAI billing](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform)

Creator directly builds recipes for classification, document search, and typed calculations. For app integrations, more complex workflows, or multi-machine scheduling, choose **Recommend a profile** and **Download build brief**. A developer or coding assistant can implement the brief using the SDK. An installed recipe can run independently of the AI that wrote it. A local coding assistant can also use a scoped profile to preview and start specific procedures you already approved. [Creator guide](creator.md) · [SDK](platform-sdk.md) · [Scoped assistant access](platform-1.0.md)

## Move the agent, its work, and its tools

- **Package** is the agent's code and its instructions for what it needs. In **Agents → Portable agents**, install the signed package and check the publisher. Approve the exact version and operations on each machine where it may work.
- **Suitcase** is a set of approved tool and policy files that travels inside an encrypted capsule for a supported job. For example, the file-finder suitcase carries the search tool for approved folders. Choose a built-in suitcase for that job and have the destination approve its version in the Visa.
- **Passport** identifies the agent. **Visa** is permission for a particular visit. **Bridge** is the connection that sends the job, and the **Airport** is the receiving service that checks it. A saved checkpoint lets a compatible machine resume the work.

For an app-specific tool, use the SDK to declare the operations and let the destination run them through an approved adapter. The agent's package and the app's local tool each have their own approval. [Package installation and approval](platform-cli.md) · [Built-in suitcases and travel](../README.md#carry-a-suitcase)

## What the Bridge checks

The receiver checks that the sender and agent have trusted identities, that the Visa is valid, and that the arriving code and files match versions it approved. For built-in suitcases, unexpected files, oversized files, and changed bytes are rejected. For published agent packages, the Station verifies the publisher and the exact package. It runs the agent in a restricted runtime and lets it request only the operations and returned fields that policy allows.

These are identity, integrity, and permission checks. General malware detection is outside the shipped Bridge checks. A signature confirms who published an exact package. Review its source and permissions and test it with sample data before approving it. Recovery needs a saved checkpoint, an authorized standby, a reachable Lighthouse, and the resources required to finish. [Package and runtime security](platform-sdk.md) · [Site recovery setup](operator-guide.md#authorize-a-standby)

## When to use SuperAgent

Use SuperAgent where a job has to keep going across machines, respect each owner's rules, or leave a result someone can verify. In a full shutdown test with version 2.0.2, a separate Ubuntu host finished the original job while the Windows computer was off and the returning worker was denied continued execution.

For known, predictable steps, a saved procedure can run without paying for a new model call each time. An approved local model avoids provider inference charges and uses your own compute. In our six-case Windows sales comparison, SuperAgent and a conventional agent using the same rules and local Qwen model both got 5 out of 6 right and used 197 tokens each. The conventional agent was faster. A script or conventional agent is a good fit for routine work on one machine. The cross-machine benefits depend on the job and the cost of setting up equivalent safeguards. [Restore comparison and test method](../scripts/benchmarks/round2-conventional.md)
