# Make the Station interface your own

Choose **Customize** in the console header. Describe the workspace you need. You can ask for particular sections, a different layout and look, names for the important pages, and quick links to the tools you use. For a connected model select it and choose **Draft a design**. For an assistant you use elsewhere choose **Copy request for your assistant**. Paste the returned design under **Paste or edit a design**, then choose **Preview design**.

Check the proposed workspace before applying it. Its sections can show real mission status, installed agent counts, Station counts or shortcuts. The saved layout survives a Station restart. Use **Undo last change** or **Restore standard overview** to go back. Export the design if you want to share or maintain it with an assistant.

## How the layout works

The open version 1 format describes the Station overview and navigation. Each section chooses a number of columns, plain text and an approved view or live widget. Every existing Station page stays available from the console. An active layout rearranges and labels the views it chooses to prioritize. It inherits Station approvals for commands and work.

Use the SDK functions **validateWorkspaceLayout**, **WORKSPACE_VIEWS**, and **stationAction** to compose or adopt a layout from an application you control.

~~~js
const current = await stationAction(stationDir, 'layout-read');
const { layout } = await stationAction(stationDir, 'layout-preview', { layout: myDesign });
// Show the preview to the operator before this apply call.
const saved = await stationAction(stationDir, 'layout-apply', { layout, revision: current.revision });
~~~

**layout-undo** uses the current **revision** to restore the previous saved design. **layout-apply** accepts a null layout to restore the default. A stale revision asks the operator to load the most recent workspace before applying changes. The draft request can be prepared through **layout-draft-request** with **request** set to the user's description. It returns the full format, an example and the available view IDs for your assistant.

## Build a separate interface on SuperAgent

Use **superagent app-scaffold --out app-starter** to inspect a working integration outside the Station console. It gives your developer or coding assistant the scaffolding for native app commands, signed packages and Station operations. Render your own screens with your app's framework and connect them through **superagent-station/sdk**. Use **stationAction**, **stationHistory** and **exportRun** for the same mission operations and approved results, and retain the application's own session controls. [Platform SDK](platform-sdk.md) · [SDK reference for assistants](creator-sdk-for-assistants.md)
