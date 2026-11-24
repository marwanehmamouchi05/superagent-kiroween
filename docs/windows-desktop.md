# SuperAgent on Windows

Open **SuperAgent Environment** from the Start menu after setup. The desktop app opens the local Station workspace inside a Windows window. It reuses a running Station or starts the installed Station using the selected state folder. Closing the window leaves the Station serving its existing work. The window uses the installed Microsoft Edge WebView2 Runtime. [WebView2 Runtime distribution](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)

## Install

Extract the Windows x64 desktop zip and open PowerShell in the extracted folder. Use Node.js 24 or later with npm, .NET Framework 4.6.2 or later, and the WebView2 Runtime. The zip contains the matching Station archive and the desktop executable.

~~~powershell
& .\Install-SuperAgentDesktop.ps1
~~~

To open an existing Station, pass its absolute state directory with `-StateDirectory`. To expose an approved source checkout to the chat, pass its existing profile file with `-WorkspaceCodeProfile`. Close an outdated Station before switching to a new installed release. Keep a separate copy of its state before upgrading.

## Work from the window

Collapse the sidebar from the desk bar to make more room for the conversation. Open **Actions** in the right inspector to see the current conversation's proposals and their status. **Review in chat** focuses the exact approval card. **View mission** opens the Passport, route, and signed records for a launched action. The **Desktop app** project on the development Station records the SuperAgents that implemented the window and theme.

In **Ask**, the model menu groups **ChatGPT**, **Kiro**, and **Local**. The Kiro group uses models discovered from the verified native connection. Sending a Kiro message reserves the amount displayed beside the picker. Update the verified account total from **Connections → Record current Kiro usage** when the reading expires. Local models use their configured Station runtime.

## Build a private package

Run the following from the release worktree. The builder verifies the pinned WebView2 SDK, compiles the Windows executable, and bundles the exact Station archive. Supply an already downloaded pinned SDK with `-WebViewSdk` for an offline build.

~~~powershell
npm ci --offline --ignore-scripts
npm run package -- dist/private-release/desktop
& .\desktop\windows\Build-Desktop.ps1 -RuntimeArchive .\dist\private-release\desktop\superagent-station-1.4.0-preview.15.tgz -OutputDirectory .\dist\private-release\desktop
~~~

The regular Station archive and command-line entry points also serve the browser workspace. The native package targets Windows x64.
