# Connect a model or coding environment

Open **Connections** to inspect saved models and the most recent coding environment checks. Local inference profiles use an approved llama-server at a numeric loopback address with its configured model digest. The OpenAI and Anthropic API profiles send the approved model input to their respective provider endpoints. API usage belongs to the credential's account.

Choose **Add model**. Supply the exact model and an ID used by agent packages. For a persistent cloud profile, supply the Station credential variable or use the provider's default variable. The profile stores the reference and approved model settings. An API key provided for one console session is discarded when the service stops. The connection check queries the model endpoint without running a generation. Disconnecting a saved model removes its activation from the Station. An agent that requires that model waits for its approved profile.

The same settings are available to the CLI. An existing service loads CLI changes on restart. Console changes apply immediately.

~~~text
superagent model-save --file model-profile.json --state-dir STATION_STATE
superagent model-connections --state-dir STATION_STATE
superagent model-test --file model-test.json --state-dir STATION_STATE
superagent model-disconnect --file model-disconnect.json --state-dir STATION_STATE
~~~

A model test file names `id`. A disconnect file names `id` and the displayed `digest`. For a local profile include `provider` set to `llama`, `endpoint`, `weights` with the approved SHA-256 hash, and the `model` name. For saved cloud profiles use `provider` set to `openai` or `anthropic`, plus the optional `keyEnvironment` reference. Custom references use the `SUPERAGENT_MODEL_` prefix.

For Codex, supply the absolute native executable path as `executable` in the probe file. The command reads the installed App Server's account mode and model list, then stores signed connection metadata. The stored record excludes the email, tokens, and personal account fields. [Codex App Server](https://developers.openai.com/codex/app-server)

~~~text
superagent codex-probe --file codex-profile.json --state-dir STATION_STATE
superagent kiro-probe --file kiro-profile.json --state-dir STATION_STATE
~~~

With an active ChatGPT sign-in, the verified native Codex CLI can review text supplied by the operator. If the probe shows an `instructionsDigest`, inspect the native `AGENTS.md` and `AGENTS.override.md` files and include the exact digest in your probe file to approve those instructions for reviews. A changed executable or instruction file requires another probe. Open **Review text with Codex** in Connections, pick a discovered model, and submit the exact text you want reviewed. The CLI accepts the same request with `id`, `model`, and `brief`.

~~~text
superagent codex-review --file approved-codex-review.json --state-dir STATION_STATE
superagent codex-review-status --id WORK_ID --state-dir STATION_STATE
~~~

The native ephemeral review uses the connected ChatGPT account. The returned Station-signed record includes the model, execution identity, final text and reported input, cached input and output tokens. A duplicate work ID and brief returns the saved record. Check the original work ID when a review is interrupted. [Codex CLI developer commands](https://developers.openai.com/codex/cli/reference)

After verifying Codex, open **Workspace** and choose **Ask** with a Codex model. A fresh workspace selects the account's default. Each reply uses the message and up to three recent turns from the same conversation. Turn on **Project context** to include excerpts from the selected project. The Station saves the conversation locally and sends the selected text to the signed-in ChatGPT account. Choose **Plan** to prepare a local mission.

Ask Codex what this Station can do. Then ask it to create a text classifier or document search agent with test examples, run an approved Dot, or launch an installed agent in the current project. Review the card and approve the operation. The chat shows the mission and Passport, and **View mission** opens the Station route and signed evidence. Once Creator verifies a package, review and install it into the current project. You can ask to save a specific operation and input as a Dot.

Say **connect Kiro** to verify the approved native CLI through its existing Google sign-in and refresh the model list. This uses the Station's saved Kiro probe profile. Open **Connections** to approve a Kiro work order.

For code edits, prepare a local JSON file with `title`, an absolute checkout `directory`, and `files` listing the approved relative source paths. Use an isolated checkout. Start the Station with `serve --creator --workspace-code-profile APPROVED_CHECKOUT.json`. In **Ask**, choose **Attach code file**, select one file, and describe the change. That file is sent to Codex for this message. Review the exact replacement and choose **Apply with SuperAgent**. The signed editor applies the approved change against the reviewed digest, verifies the resulting file, and reports its mission. Small UTF-8 files are supported, with a syntax check for JavaScript.

Kiro reviews use the separately signed-in Kiro CLI and account budget. [Kiro connections and review commands](environment-kiro.md)
