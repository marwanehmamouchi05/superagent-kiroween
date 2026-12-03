# Make and run your first SuperAgent

This guide starts with a Station you control and an agent that calculates total shift hours. You can finish the example with the Station and ordinary form fields.

## Open Creator

Install the release archive with Node.js 24 or later. Start your Station and open the private console link printed by the launcher. Choose **Creator**. [Install and open a Station](operator-guide.md#install-and-open-a-station)

You can start from a template for a familiar job. If you have a different goal, choose **Describe an agent**. Creator can suggest a way to solve it and give a developer or coding assistant a build brief.

## Try Shift Hours

1. Choose **Start from a template**, then **Shift Hours**. Follow the on-screen setup action if this Station needs to prepare Creator.
2. Supply two examples with answers you know. Five days at seven hours should give 35 hours. Zero days at six hours should give zero.
3. Test the draft. Compare **Expected** with **Actual**. If they differ, check what you entered and test again.
4. Review what the agent can access. This agent reads the values you enter and returns total hours. It runs on your Station with zero model calls. Use **Advanced details** to inspect the exact package and source.
5. Approve the signed package and install it. Under **Try your agent**, enter six days at seven hours per day. The result should be **42 hours**. Use the signed result controls to check or save the receipt.

## Describe a job and use your own assistant

Give Creator the goal and independent examples before asking for a draft. For a supported recipe you can ask an approved connected model or copy a request to the assistant you already use. Review what you share and return the draft to Creator. Test the answer against the examples you supplied.

The model can help design the agent. The review explains whether the installed agent needs a model to run. A typed calculation like Shift Hours runs locally on its own. For a job that needs a native app, advanced planning, or different permissions, download the recommended build brief and use the SDK guide with your developer. [Creator guide](creator.md) · [Reference for coding assistants](creator-sdk-for-assistants.md)

## Bring your own agent

Developers install the package and import the public SDK as **superagent-station/sdk**. A portable package has a controller, a typed contract for its input and output, a way to save unfinished work, and its requirements for a host. The owner approves the exact package and what it may access.

Try the shipped notebook example to see what this adds. Its editor agent and storage agent use the public SDK. You can stop the Editor after a checkpoint and see an approved Standby finish the same notebook under the original Passport. [Author and host a package](platform-sdk.md) · [Notebook recovery walkthrough](platform-demo.md)

For a real trip, pair the two Stations and check their identities. Approve the same package and the precise operation, project, and returned fields on the receiving Station. The host needs compatible application commands or approved tools. To recover while a Station is offline, set up an authorized standby, the required project state or replica, and Lighthouse. [Pair and approve Stations](operator-guide.md#pair-and-approve-capabilities) · [Set up a standby](operator-guide.md#authorize-a-standby)
