# Reproduce the portable application drill

Start the installed sample with `superagent-platform-demo --out-dir ./platform-evidence`. It creates temporary Home, Editor, Library, Standby, and Lighthouse processes with different identities. The application processes load the public SDK and both independently authored example packages from a new developer project directory.

1. Open the URL in the printed Home notebook link file. Send `Prepare the approved recovery checklist for Apollo` with protection enabled.
2. Open the Editor notebook. The agent creates a native draft. The independently authorized Library worker checks its actual local backup files and returns the older valid snapshot identifier and checklist under a signed order. Confirm the native draft and checkpoint message.
3. Press Enter to stop the active Editor. Lighthouse transfers the original Passport and mission ID to Standby. Open the Standby notebook. It reopens the same draft from the committed project checkpoint, reuses the worker finding, and saves the approved recovery note. The restarted Editor is fenced.
4. Press Enter after checking the result. Use the reported mission ID with `superagent verify-record --file PATH_TO_RUN --trust PATH_TO_TRUST`. The application and Station processes close while the signed result, trust file, package artifacts and topology report remain in the output directory.

Use `--automatic` for the same outage without manual input. Use `--benchmark --out-dir ./platform-benchmark` to compare successful warm and cold package routes. Each trial starts with a fresh equivalent project and uses zero model calls. The resulting JSON includes elapsed time, per-turn CPU time, actual serialized Bridge and Lighthouse bytes, and transferred package bytes.

Run `superagent-cache-benchmark --fixture --out-dir ./platform-benchmark` for the paired Anthropic protocol test. Omit `--fixture` when a credential is available and approved for the synthetic workload. For a real GGUF copy and verification comparison, use `superagent-model-cache-benchmark --file APPROVED_GGUF --digest APPROVED_SHA256 --out MODEL_EVIDENCE_JSON`. This measures disk transfer and reuse. Accelerator performance needs an inference run with verified GPU execution.
