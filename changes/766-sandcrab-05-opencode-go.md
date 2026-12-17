---
section: Agents
issues: [766]
---
**crabagent runs Sandcrab 0.5.1 and can use OpenCode Go.** The plugin page installs `crab` 0.5.1,
Sandcrab's renamed agent; the plugin and its settings keep the name crabagent. OpenCode Go, the
OpenCode subscription, is a new model provider with its own key and kimi-k3.1-pro as its default
model. The old OpenCode option is now "OpenCode Console". Add model now suggests the chosen
provider's own models, with their prices where the provider gives them: OpenRouter, OpenCode Go,
OpenCode Console, SubQ, and OpenAI once its key is saved. After the update, install crabagent
again from its plugin page; a custom binary path must point at `crab` 0.5.1.
