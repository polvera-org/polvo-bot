---
section: Agents
issues: [394]
---
**Agents use their granted OpenRouter and OpenAI keys without ever holding them.** An agent's
runs (standard and computer, network on or off) now get `OPENROUTER_BASE_URL`,
`OPENROUTER_API_BASE` and `OPENROUTER_API_KEY`, or the `OPENAI_` three, for a key ticked for it:
a base URL on polvo's loopback proxy and a token for that run only. The proxy adds the real key
for the key's domains, and the agent's prompt gets one line per key. What a run spends through
OpenRouter counts toward its budget, each request shows in the run's network details, and the
first use of a key per run is in the audit log. An answer whose cost could not be read is said so
in the chat and, when the run or the key has a spend cap, stops that key for the rest of the run;
a key's spend cap is soft. Codex runs get no `OPENAI_` variables, and pi runs and crabagent runs
on their own sandbox none, as they keep those for themselves. Untrusted runs and short asks get
none.
