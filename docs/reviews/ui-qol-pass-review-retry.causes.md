# #542: causes of the two symptoms (step R-1)

Flow: `docs/plans/ui-qol-pass-review-retry.flow.yaml`. Tests: `packages/plugins/github/test/queue.test.ts`,
section "#542: the two symptoms". Paths below are under `packages/plugins/github/` unless they
start with another package. Line numbers are as of commit `93b8cc28`.

## (a) #545: a merged pull request's card stays "In progress"

**Where the card comes from.** The text "Polvo is still working on this pull request. Nothing to do
yet." is the `loop` kind (`packages/engine/src/queue/github.ts:259`), and only `githubQueue`
(`src/queue.ts:254-267`) gives it. `githubQueue` reads `gh_prs` rows with `closed_at IS NULL`
(`listOpenGhPrsAll`, `packages/db/src/repos/github.ts:112-113`). So the card stays exactly as long
as the pull request's `gh_prs` row stays open. Approvals and work items do not give this card, and
`fixPrOpen` (`src/queue.ts:145-150`) only decides `fix` and `fix_failed` items of a pull request
that is open already, never the pull request's own card.

**What closes a row.** Only the poll: `refresh` (`src/trigger.ts:112-134`) reads the open list and
`recordGhPoll` closes every stored open row missing from it (`closeGhPrsExcept`,
`packages/db/src/repos/github.ts:174-189`). A `304 Not Modified` (`src/api.ts:395`) skips that
diff. Nothing else ever sets `closed_at`, and nothing re-checks a row against GitHub.

Two code paths leave a row open for good. Both are reproduced as `it.fails` tests:

1. **Reopened after the poll closed it, then 304 forever.** `seeGhPr` sets `closedAt: null` on every
   write (`packages/db/src/repos/github.ts:153`). `startReview` calls it right after reading the
   pull as open (`src/review.ts:305-311`), and so does "Try again" (`prepareRerun`,
   `src/control.ts:305-310`). If the poll closes the row between that read and that write, the row
   is open again. The poll that closed it stored the list's ETag (`src/trigger.ts:133`), the list
   does not change any more, every later poll gets 304, and `recordGhPoll` never runs for it again.
   The `deferred` guard (#192) does not cover this: it only covers a row seen *before* the closing
   list was read. Test: "a merged PR recorded as seen again after the poll closed it stays In
   progress".
2. **Stored under another letter case of the repository.** `gh_prs` is keyed by `full_name`
   exactly. A review records the pull request under `req.repo` as it was asked for
   (`src/review.ts:311`, `seenOf(req.repo, pull)`), for example `ACME/app` from a tool or a person,
   while the poll closes only rows of its own `config.repo` (`closeGhPrsExcept` matches
   `full_name = ${fullName}`). `listGhRuns` matches either case (`lower(full_name)`,
   `packages/db/src/repos/github.ts:371`), so the stray row shows the pull request's runs as a
   second card, which never closes. Test: "a PR recorded under another letter case of its repo is
   never closed by the poll".

**Not a code bug, but the same effect:** while a repository is not polled successfully (paused,
`blocked` at `src/trigger.ts:194-200`; a list read that keeps failing, `src/trigger.ts:255-262`; no
automation polls that repository any more), none of its rows close. That is by design (no GitHub
read), and not covered by a test.

**Which path hit #545 live is not known.** The install's database was not read. To tell, look at
the `gh_prs` rows for `polvera-org/polvo-bot` #545 (every letter case): `closed_at`, `full_name`,
`updated_at`, and the repo's `gh_repos.etag`, `last_poll_outcome`, `last_poll_at`.

## (b) #541: an answer confirmed after the push window does not start a fix

**Not reproduced.** Through `pollOnce` with the injected clock: an agent pushes at T, the review asks
a question, the findings fix is skipped as busy (`stale_head`, `src/fix.ts:261-262`), the owner
answers in Polvo at T + 3 h, the next tick after the debounce fires `answered`, and the fix of the
answers runs and is delivered. `dueAnswers` (`src/questions.ts:274-296`) reads only the question
rows, never a stored busy reason, and the fix of the answers asks `busyReason()` afresh. Test:
"#541 (not reproduced): an answer given in Polvo hours after the push window fires on the next
tick and starts the fix" (passes). A variant with a second agent head and the answer given by
resolving the thread on GitHub also fired and fixed (tried while writing the test, not kept).

**What does reproduce: the card repeats a stale reason.** `prItems` (`src/queue.ts:212-216`)
anchors "Answered, not started" on the pull request's newest fix of any scope. In #541 that is the
review's findings fix, skipped as busy hours before the answer. So the moment an answer is
recorded, the card says the answers' fix was refused, with that row's stored "an agent pushed to
this branch in the last 10 minutes", although the answers have not been refused at all. Test:
"answered questions on a branch free again for hours do not show the busy reason stored at the
skip" (`it.fails`).

**The other half of the ticket is real and is R-2's gap:** a findings fix skipped as `stale_head`
(busy) or `daily_cap` has no retry. `retryDue` (`src/trigger.ts:228-236`) reads reviews only, and
`deferAnswers` (`src/questions.ts:382-388`) only moves answers.

**Unverified live causes for "no fix for 40 minutes"** after the answer in #541, which the plugin
tests cannot see: a tick that throws in `refresh` (`src/trigger.ts:261-262`) returns before
`answers()` (`src/trigger.ts:303`), and the kernel backs off up to 30 minutes
(`POLL_BACKOFF`); the fired run may have waited in the kernel behind other runs; a poll interval
plus the debounce may simply not have passed yet when the owner looked six minutes later. To
tell, look at the question's `gh_questions.fired_answer_at` and for an automation run keyed
`polvera-org/polvo-bot#541@answers:…`.

## What this changes in the flow

- R-4: the answer path works, so R-4 becomes guard tests for it (no source change expected).
- R-6: also removes the `it.fails` mark from the card test above.
- R-7: the fix is where rows close (reopen and letter case), not in `githubQueue`.
- R-9: the sweep is one full list read per repository, closing every stored open row not in it,
  whatever its letter case.
