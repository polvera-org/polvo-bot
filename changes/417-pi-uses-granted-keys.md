---
section: Agents
issues: [417]
---
**pi runs use the agent's granted OpenRouter and OpenAI keys too.** Like other harnesses, a pi
run now gets the proxy's base URL and its own per-run token for each key ticked for the agent,
and its prompt names the key. pi's gate still removes every provider key from the environment of
pi's commands, and lets a key variable through only when it holds such a proxy token, so pi's own
model credential still never reaches them.
