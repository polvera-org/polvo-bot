---
section: Agents
issues: [660]
---
**crabagent's per-turn model-request limit is a setting, and it starts at 1000 instead of the agent's 100.** The crabagent plugin page has "Most model requests per turn" under Advanced, passed to the agent as `SANDCRAB_AGENT_MAX_TURNS`: a long task is no longer cut short with "say continue" and a new run. Polvo's own run limits still apply on top (320 turns, 2 hours, the budget), so a very high value cannot make a run endless, only expensive within it.
