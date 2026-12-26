# InkRouter bridge

Runs Codex, Hermes, OpenClaw and other agents on InkRouter.

InkRouter only accepts encrypted requests, and agents send plain OpenAI-style ones. The bridge runs on your computer between the two. It checks the enclave, encrypts each request, and checks the enclave's signature after each answer. It does not store your key or log your prompts.

## Start it

You need Node 24.22.1 or newer, USDC in your InkRouter balance, and an API key from [inkrouter.app/account](https://inkrouter.app/account).

```sh
git clone https://github.com/inkrouters/bridge
cd bridge
npm install
npm start
```

Leave it running. Set `PORT` to use a port other than 8787.

## Codex

In `~/.codex/config.toml`:

```toml
model = "Qwen/Qwen3.8-27B-abliterated"
model_provider = "inkrouter"

[model_providers.inkrouter]
name = "InkRouter"
base_url = "http://127.0.0.1:8787/v1"
env_key = "INKROUTER_API_KEY"
wire_api = "responses"
```

Set `INKROUTER_API_KEY` to your key before you start Codex. Reading files and running commands work. Codex's web search, sub-agents and other grouped tools do not, and neither does compacting a long session.

## Hermes

In `~/.hermes/config.yaml`:

```yaml
model:
  provider: custom
  base_url: http://127.0.0.1:8787/v1
  default: Qwen/Qwen3.8-27B-abliterated
  api_key: ink_your_key
```

## OpenClaw

In `~/.openclaw/openclaw.json`:

```json
{
  "agents": { "defaults": { "model": { "primary": "inkrouter/Qwen/Qwen3.8-27B-abliterated" } } },
  "models": {
    "mode": "merge",
    "providers": {
      "inkrouter": {
        "baseUrl": "http://127.0.0.1:8787/v1",
        "apiKey": "ink_your_key",
        "api": "openai-completions",
        "models": [{ "id": "Qwen/Qwen3.8-27B-abliterated", "name": "Qwen 3.8 27B", "contextWindow": 262144, "maxTokens": 8192 }]
      }
    }
  }
}
```

Other agents can work too if they accept a custom OpenAI-compatible URL. Codex 0.180.0, Hermes 0.19.0 and OpenClaw 2026.12.21 were tested.

## Good to know

- An agent makes several requests per task, and each one is charged.
- The signature is checked after the answer has reached the agent. If the check fails, the bridge prints an error.
- These models do not refuse. Be careful with the tools you give an agent.
- Early beta. The contract has not been audited, so deposit only what you plan to spend.
