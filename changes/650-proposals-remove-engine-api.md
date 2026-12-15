---
section: Agents
issues: [650]
---
**An agent's pull request reaches GitHub one way: the agent opens it itself.** The pull request
proposal area is removed from the engine and the API: no proposal service, stack or watcher, no
proposal routes or tools, and the proposal entries of the review queue and the status line's
counter are gone with it. An agent pushes its branch and runs `gh pr create` on its computer, and
the owner reviews and merges on GitHub. A lead still merges stacked children into its own branch,
and an independent child is refused when a lead tries to merge it: it sends its own work out. A
chat without a computer can no longer push: its work stays on its branch, and it says in its
report that it is ready for a pull request. What a run is told about branches, pushing and pull
requests now follows what it has, a git checkout and a computer: a lead in a scratch folder hears
nothing of a branch, and a lead without a computer is never told to push. The proposal tables drop
in a later upgrade.
