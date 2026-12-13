---
section: Agents
---
**crabagent and the Sandcrab server move to Sandcrab 0.4.1.** The one-click crabagent install now
takes crabagent 0.4.1 (it was 0.3.0), and a sandboxed server install, on its next upgrade, takes
the Sandcrab 0.4.1 server and `crabd` (it was 0.1.0); both are checked against SHA-256 values
pinned in this release. crabagent 0.4 also reads skills from its session folders by itself, so
polvo now tells it that polvo provides them: each of the agent's skills is listed once, as before.
