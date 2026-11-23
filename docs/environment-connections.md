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

The live Windows Codex probe verified ChatGPT account mode and discovered ten models without starting a turn. Kiro reviews use the separately signed-in Kiro CLI and account budget. [Kiro connections and review commands](environment-kiro.md)
