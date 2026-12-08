---
section: Agents
---
**crabagent takes the agent's computer.** On a server with `POLVO_COMPUTER=on`, an agent set to
Work without asking now runs on crabagent's default backend (polvo's isolation) instead of being
refused before it starts. Its commands get the computer's HOME, PATH with the agent's shims
first, git and the broker's variables, as on Claude Code, and its requests are allowed and noted
without a card. crabagent's own sandbox (`libkrun`, `docker`) still refuses a computer run.
