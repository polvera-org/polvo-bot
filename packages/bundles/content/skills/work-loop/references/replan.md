# Re-planning the goals

The goals in `work-loop.md` are the owner's sprint. Re-planning is the only way you change them. It runs in chat with the owner, never in a routine's round or in the brief.

## When

- The owner asks to re-plan, or asks you to change the goals, even in passing ("drop goal 2", "add the export work").
- The brief has said every goal looks done, and the owner says yes to re-planning.

Until then the rounds keep the goals as they are. With every goal done, they build by Priority alone, and each brief opens with the re-plan question.

## Steps

In this order. Skip none, even for one goal changed in passing.

1. **Propose.** Read the board (`references/board.md`) and the open milestones (Check a goal there). Propose the next goals, most important first, each with one line on why and a done-when GitHub can answer, in the settings' format (`references/settings-template.md`). Draw them from what is on the board and in the milestones, not from nothing.
2. **Agree.** The owner changes, drops or adds goals. The list is agreed when they say so.
3. **Re-rank the board.** Propose the Priority changes and which Backlog issues should become Ready, so the board serves the agreed goals. A Backlog issue becomes Ready only when it passes the readiness check (SKILL.md, section 4); one that does not is left for a spec child (SKILL.md, section 5). Issues whose author is not trusted stay where they are, Priority included. Apply only what the owner agrees to, and only after they agree. They may agree to no change.
4. **Write.** Only now replace the goals in `work-loop.md` with the agreed list, done-whens included, and leave the rest of the note as it is. Write a line in today's ledger: re-planned, with the new goals.

## Never

- Never write the goals before step 3 is settled.
- Never change a Priority or a Status in a re-plan before the owner agrees.
- The skill's Never list holds here too: no closing an issue, no deleting a board item.

## First goals

There are no goals yet (SKILL.md, No goals), and the owner asked to set them or said yes to the brief's offer. The loop builds and specs nothing until you agree on them. The steps above hold, with these changes:

1. **Find the board.** `references/board.md`, Find the board. `gh` refused, or no board found: say what the owner must set up, and stop here.
2. **Propose.** Read the board and the open milestones. Propose one to three goals, most important first, each with a done-when GitHub can answer. Propose the folders in scope: the workspace folders whose repositories have issues on the board. Say the defaults for the rest: Builds per round 4, Specs per day 3, finish epics before starting new ones.
3. **Agree.** The owner changes, drops or adds. Agreed when they say so.
4. **Re-rank the board.** As in step 3 above. Often nothing needs to change: say so and go on.
5. **Write.** Write the whole note from `references/settings-template.md` with nothing in `<...>` left: the Board line, the folders, the agreed goals with their done-whens, the Builds per round and Specs per day lines, and the Preferences line. List it in the shared `INDEX.md`. Write a line in today's ledger: first goals set. Tell the owner the next round starts within the hour, inside the loop's hours.

One question at a time. The owner may stop at any step; nothing is written until step 5.
