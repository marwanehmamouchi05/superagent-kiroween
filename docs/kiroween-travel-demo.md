# Kiroween demo path

SuperAgent is a runtime for agents that travel to approved machines and applications. The Station console shows the same operations a developer can call from their own interface. In the live sample, the package comes from the project notebook example and the receiving Station owns the app and its permission policy.

## Live sequence

1. **Introduce the idea.** Show the original Telescript idea of a program moving to a place where it can act. Use a short transition to a SuperAgent carrying its identity, package and saved progress. The live console takes over here.
2. **Screen A.** Select the installed Project notebook agent. Show the package version, the Suitcase entries for native notebook commands and delegated backup lookup, and the project's goal. Choose Editor as the destination. Review the live offer and the requested rights under the owner’s policy.
3. **Screen B.** Send the agent. Keep its Passport and mission visible while the Station records the Bridge transfer and arrival. Show the narrower signed Visa and the native draft at Editor. This is the main demonstration of local execution at a destination.
4. **Interrupt the run.** Stop the Editor process after its native draft and worker finding have been saved. Show Lighthouse grant authority to Standby. Open the completed note there and verify that the old Editor loses permission to continue under its stale authority.
5. **Verify the result.** Open the run details, download the signed record, and verify it with the separately exported trusted identities. Use the saved physical-shutdown record as a labeled second piece of evidence.

### Start the live sample

From an installed package on Windows, call its launcher.

```powershell
& .\superagent-judge\node_modules\.bin\superagent-platform-demo.cmd --station-console --out-dir .\travel-evidence
```

Open the address from the **Home Station private link file** printed by the launcher. In **Send a SuperAgent**, select **Project notebook agent**, **prepare-recovery**, approved project **apollo**, and destination **Editor**. In the operation inputs, enter the printed goal and project **apollo**. In the starting state, enter **0** for phase. Enable **Protect with Lighthouse standby**, choose **Review Visa request**, and then choose **Send agent**.

Stations opens on the new journey. The launcher stops at the saved checkpoint so the judge can press Enter to interrupt Editor. It prints the matching offline verification command when the sample completes. The native Editor and Standby notebook URLs are available in the separately printed private link files. The sample uses local processes and no model calls.

## Where the other use cases fit

| Use case | What it shows | Evidence |
| --- | --- | --- |
| Native notebook and approved library | An agent executes inside an app on another Station and works with a separate specialist under narrower access. | Live sample and signed record. |
| Local log monitoring | Work can continue at the destination during a network cut, with the report delivered when the link returns. This also motivates the underwater Station example. | Controlled Windows-to-Ubuntu guest lab using synthetic logs. Four expected local alerts during the cut. |
| SQLite restore across a full laptop shutdown | Saved work survives the original hardware while an independently powered standby restores an eligible copy. | Recorded Windows shutdown and Ubuntu Codespace recovery on 2.0.2. |
| Render recovery | A compatible worker can reuse completed frames where a saved output manifest and the frames are both accessible. | Candidate integration. Requires a renderer adapter and comparison with an existing retry-capable render queue. |
| Broadcast continuity and video diagnosis | Local feed or encoder probes can tell the agent which output is genuinely usable. | Candidate integrations. Requires media adapters and verified switching or stage-by-stage evidence. |
| Printer repair, photo calibration and label tracing | Work moves between the app, the station with the printer, and approved maintenance data. | Candidate integrations. Repair and calibration need a physical outcome check. Label tracing needs workflow records. |
| Runner footage, museum audio and subtitles | An agent can use the Station that holds the media or the approved local model. | Candidate integrations. Requires tools and the owner’s export permissions. |
| Regional checkout, vendor lab, fabrication and game replay | Stations provide regional access, equipment or a particular software and hardware combination. | Candidate integrations. Requires approved adapters and representative test environments. |
| Baggage, inventory and meter records | The agent compares findings kept under separate owners and returns a scoped explanation. | Candidate integrations. Requires authorized access and reliable matching IDs. |

A normal agent is a useful baseline when its tools and data are reachable from one runner. The demo shows the value of separate owner approvals, destination-local execution, continued work after interruption, and a receipt verifiable outside the running systems. The workbench and Station journey are shared across the examples.

[Telescript paper](https://www.w3.org/OOP/9606_Workshop/submissions/36-w3c-paper.htm) · [Station SDK](platform-sdk.md)
