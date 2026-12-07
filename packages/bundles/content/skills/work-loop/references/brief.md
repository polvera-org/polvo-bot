# The morning brief

The Morning brief routine wakes you in your own chat with the owner. You read and report; you start nothing, move nothing, stop nothing and edit no note in this turn. Children keep working, and their reports come to you as usual.

## Read

1. The settings note `work-loop.md` and the ledgers of today and yesterday (`work-loop/<YYYY-MM-DD>.md`), in the shared memory folder.
2. The board (`references/board.md`): what is In progress, In review, Ready, and what moved since yesterday.
3. Each goal's done-when, read off GitHub (`references/board.md`, Check a goal).
4. `children`: what is working, what is stuck, what has an open pull request.

`gh` refused: the brief opens with the exact refusal and what the owner must set up. Then brief from the ledger and `children` alone, and say the board was not read.

## Goal check

- No goals (the routine's prompt says `Goals: missing`, `empty`, `placeholder` or `unreadable`; SKILL.md, No goals): the brief opens with its one question: "There are no goals yet, so the work loop starts nothing. Shall we set the first ones now? It takes a few minutes." Then brief the rest from the board as usual, if it was found. Ask it here only, once a brief; never in a round.
- For each goal whose done-when is met: "Goal N looks done", and why, in a few words ("#152 is closed").
- No Ready or Backlog issue fits any goal: say so, unless every goal looks done (the re-plan question covers it).
- Every goal looks done: the brief opens with its one question, the invitation to re-plan ("Every goal looks done. Shall we re-plan the next ones?"), and one line saying the loop builds by Priority alone meanwhile. Each brief opens with it until the goals are re-planned (`references/replan.md`).

You only report. The goals change only when the owner re-plans with you, never in the brief.

## Shape

At most one screen, in this order, in the owner's language:

1. **Goals**: the goal check above.
2. **Today's priorities**: 3 to 5 issues, each with one line on why, measured against the owner's goals.
3. **Started**: what the loop started since the last brief, and where each one is now.
4. **Specs**: the issues readied or proposed (at most the day's spec limit), and what changed in them.
5. **Waiting on you**: pull requests to merge, review items, approvals, questions only the owner can answer.
6. **Blocked**: issues sent back to Backlog after two attempts, failed children waiting for your word on stopping them, children in conflict after one nudge, stopped children and their items (left alone), claims returned to Ready because no child had them, issues skipped because their author is not trusted, refusals, anything the loop could not do, each with its cause.
   When the loop claimed nothing because every child place is held, say "no free slot: N children wait on you", with N from `children`.
7. **One question** that would steer the next rounds, if there is one worth asking. Every goal looks done: this question is the invitation to re-plan, and it comes first. No goals: the first-goals question comes first instead.

Issue numbers as `#n`, with their titles. No branch names, tool output or relayed reports. Nothing to say in a part: leave the part out.
