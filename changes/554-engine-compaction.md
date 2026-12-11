---
section: Agents
issues: [554]
---
**`/compact` now compacts in place on agents that can, and Polvo's own summary is better.**
Claude, Codex, pi and Antigravity compact their own chat when you type `/compact`: the chat stays
in its segment and its conversation, and the next run loads the agent's memory again. Antigravity's
automatic compactions are noticed too. When an agent cannot compact (Cursor), fails, or is asked
inside a scratch folder, Polvo writes the summary: sized to the conversation, with the checkout's
state after it, the last turns kept word for word, and a notice in the chat that says why. The
dividers' numbers and the notice arrive with the last build of #498.
