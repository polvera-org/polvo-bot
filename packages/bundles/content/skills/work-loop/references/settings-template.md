# The work loop's settings: a template

The owner keeps the loop's settings in the shared memory folder as `work-loop.md`, and lists it in the shared `INDEX.md`. The lead reads it every round. The rounds and the brief never change the goals in it; the lead writes new goals only at the end of a re-planning agreed with the owner (`references/replan.md`). To start, copy the block below into that file and fill in each `<...>`.

Easier: ask the lead to set your first goals. It proposes them from your board and writes this note for you (`references/replan.md`, First goals).

```markdown
---
title: Work loop settings
---
# Work loop
- Board: <owner>/<project number>   (Status: Backlog, Ready, In progress, In review, Done; fields Priority, Area)
- Folders in scope: <workspace names>
- Short-term goals (most important first):
  1. <goal>. Done when: <what GitHub shows, e.g. milestone v0.3.0 has no open issues>
  2. <goal>. Done when: <e.g. #152 closed>
- Builds per round: 4
- Specs per day: 3
- Preferences: prefer finishing epics over starting new ones.
```

- **Board**: the board's owner (an organization or a user) and its number, from its URL. Leave the line out and the lead looks for the board linked to the repository.
- **Folders in scope**: the workspace folders the loop may start children in. An issue whose repository has no folder here is skipped.
- **Short-term goals**: the sprint, what the owner wants moved first. The lead ranks issues against them, and builds what fits no goal after all that does.
  Each goal ends in "Done when:" and one fact anyone can read off GitHub: `milestone v0.3.0 has no open issues`, `#152 closed`, `every issue labelled <label> closed`. The morning brief checks it and says when a goal looks done. "Feels faster" is not a done-when: GitHub cannot answer it.
  When every goal looks done, the brief asks to re-plan, and the loop builds by Priority alone until you do. Re-planning is a chat with the lead: new goals, then the board re-ranked, then the note written.
- **Builds per round**: how many builds a round may start, 3 to 5 (default 4), never more than the routine's prompt allows.
- **Specs per day**: how many Backlog issues the loop may send to a spec child each day, 0 to 6 (default 3; 0 readies none). Leave the line out and it is 3. A number above 6 counts as 6; any other value that is not a whole number from 0 to 6 counts as 3. A `specs per day N` inside an older Preferences line counts the same as this line. Specs count toward the routine's daily child limit.
- **Preferences**: anything else about pace.

Beside it, `standing-orders.md` holds the rules every agent follows on the board. When it is missing, the lead sends `references/standing-orders.md` with each task; the owner may copy that file into the shared memory folder and change it there.
