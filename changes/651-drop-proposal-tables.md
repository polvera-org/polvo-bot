---
section: Agents
issues: [651]
---
**Pulling a branch request out of the old proposal flow is gone for good: the proposal tables are
dropped on upgrade.** The engine and API stopped reading them in the previous version, and this
upgrade drops `pr_proposals` from every space, with its rows, indexes and constraints. A proposal
still waiting for your decision when the upgrade runs is dropped with it: its branch is still in
the chat's folder, so nothing is lost from your work. A pull request a proposal already opened on
GitHub stays open, and is yours to review and merge there.
