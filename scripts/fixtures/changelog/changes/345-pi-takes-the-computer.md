---
section: Agents
issues: [345]
---
**pi takes the agent's computer.** The same agent now runs on pi too, instead of being refused:
pi starts with the computer's HOME and environment unchanged, is checked as an ACP computer run
is (the pinned entry from the harness root, `node` outside the run's folders), and the folder pi
puts first on its commands' PATH is polvo's, empty and read-only to the run, so no program can be
planted in front of the agent's `git` and `gh`. pi takes a computer run only through polvo's
model proxy: with the proxy off, the run is refused, so the provider key never reaches its
commands.
