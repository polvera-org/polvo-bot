# The work loop's settings: a template

The owner keeps the loop's settings in the shared memory folder as `work-loop.md`, and lists it in the shared `INDEX.md`. The lead reads it every round and never changes the goals in it. To start, copy the block below into that file and fill in each `<...>`.

```markdown
---
title: Work loop settings
---
# Work loop
- Board: <owner>/<project number>   (Status: Backlog, Ready, In progress, In review, Done; fields Priority, Area)
- Folders in scope: <workspace names>
- Short-term goals (owner-edited, most important first):
  1. <goal>
- Preferences: builds per round ≤ 4; specs per day 2; prefer finishing epics over starting new ones.
```

- **Board**: the board's owner (an organization or a user) and its number, from its URL. Leave the line out and the lead looks for the board linked to the repository.
- **Folders in scope**: the workspace folders the loop may start children in. An issue whose repository has no folder here is skipped.
- **Short-term goals**: what the owner wants moved first. The lead ranks issues against them.
- **Preferences**: how many builds a round may start (3 to 5), how many specs a day, and anything else about pace.

Beside it, `standing-orders.md` holds the rules every agent follows on the board. When it is missing, the lead sends `references/standing-orders.md` with each task; the owner may copy that file into the shared memory folder and change it there.
