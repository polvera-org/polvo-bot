---
section: Fixes
issues: [506]
---

crabagent scrubs every provider key variable from the agent's commands, so a granted key of another provider (OpenAI, OpenRouter) never reached them. Polvo now tells crabagent which key variables hold the run's proxy tokens (`SANDCRAB_HOST_PROXY_KEY_VARS`), taken only from the grants the run was given. A crabagent build that reads the variable then passes those keys to its commands; the pinned 0.3.0 has not been checked. The active model provider's variable and any variable that does not hold a proxy token stay scrubbed.
