# Goal-oriented planning requirements

1. Developers can compile a versioned action model into a signed agent package through the SDK and CLI. Operators install it, approve it and run it through the existing Station and saved procedure workflows.
2. The agent chooses a feasible route using typed conditions and declared costs. It plans using expected effects and uses only the actual typed, signed results to establish facts or bind later inputs. An unverified fact is unknown.
3. Search obeys the current Visa or local approval, remaining turns, a declared cost limit and a bounded search limit. The agent reserves a turn for returning the approved result. A dead end gives the operator a reason and a next action.
4. The same Passport and mission resume from the last verified checkpoint. Completed work stays committed. Host observations expire on a different Station or grant. Uncertain effects and prepared work orders follow existing reconciliation.
5. Exact saved goals can be selected offline. Optional interpretation may propose an approved saved goal for confirmation within explicit limits. Selection cannot change a signed plan or authorize an action.
6. Existing signed packages, workflows, saved procedures and offline verification continue working.

## Acceptance checks

- Search prefers a feasible lower-cost path, preserves shallower alternatives under turn limits, gives repeatable tie results and stops at its resource bounds.
- An observed mismatch leads to a different approved path. A later action receives the actual typed result. A repeated failed write requires a separate approved action model or a new run.
- If discovery finds no eligible worker, the planner records it and searches the remaining approved actions before sending a work order.
- Under takeover with narrower permissions the agent reuses mission facts, drops host facts and picks a permitted path. The original Station loses authority and the signed result verifies offline.
- The same mission completes with zero model calls. Proposing a saved goal returns the pinned revision and requires a separate launch. Unknown and invalid model choices are handled without launching.
- Regression tests pass and the SDK and CLI exercise planner packaging and launch through existing permissions.
