---
section: Fixes
issues: [506]
---

A crabagent run in polvo's isolation now keeps the keys of other providers granted to it (OpenAI, OpenRouter). crabagent used to scrub every provider key variable from the agent's commands, so a granted key reached none of them. Polvo now tells crabagent which key variables hold its proxy tokens (`SANDCRAB_HOST_PROXY_KEY_VARS`), taken only from the grants the run was given. The active model provider's variable and any variable that does not hold a proxy token stay scrubbed.
