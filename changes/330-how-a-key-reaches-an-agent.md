---
section: Fixes
issues: [330]
---
**Keys & logins says how a key reaches an agent.** A key ticked for an agent is used for it by
polvo's own tools (plugin tools, web search, web questions, calls) from its next message; its
runs never get the key as a variable, under any name. The key screen, its "Who may use it" sheet
and the agent editor now say so, and no longer promise that an agent can "sign in" with a key for
another website, which no tool uses yet. [docs/security.md](docs/security.md#keys-granted-to-an-agent)
has the rule, and a test pins it.
