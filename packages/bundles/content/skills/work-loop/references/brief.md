# The morning brief

The Morning brief routine wakes you in your own chat with the owner. You read and report; you start nothing, move nothing and stop nothing in this turn. Children keep working, and their reports come to you as usual.

## Read

1. The settings note `work-loop.md` and the ledgers of today and yesterday (`work-loop/<YYYY-MM-DD>.md`), in the shared memory folder.
2. The board (`references/board.md`): what is In progress, In review, Ready, and what moved since yesterday.
3. `children`: what is working, what is stuck, what has an open pull request.

`gh` refused: the brief opens with the exact refusal and what the owner must set up. Then brief from the ledger and `children` alone, and say the board was not read.

## Shape

At most one screen, in this order, in the owner's language:

1. **Today's priorities**: 3 to 5 issues, each with one line on why, measured against the owner's goals.
2. **Started**: what the loop started since the last brief, and where each one is now.
3. **Specs**: the two issues readied or proposed, and what changed in them.
4. **Waiting on you**: pull requests to merge, review items, approvals, questions only the owner can answer.
5. **Blocked**: issues sent back to Backlog after two attempts, failed children waiting for your word on stopping them, children in conflict after one nudge, stopped children and their items (left alone), claims returned to Ready because no child had them, issues skipped because their author is not trusted, refusals, anything the loop could not do, each with its cause.
   When the loop claimed nothing because every child place is held, say "no free slot: N children wait on you", with N from `children`.
6. **One question** that would steer the next rounds, if there is one worth asking.

Issue numbers as `#n`, with their titles. No branch names, tool output or relayed reports. Nothing to say in a part: leave the part out.
