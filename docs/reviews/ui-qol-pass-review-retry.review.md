# Review: lane 5, review loop retry and stale cards (#542)

Steps R-10 (review) and R-11 (docs). Commits `eab57100..HEAD`, minus the merge of the integration branch.

## Verdict

Pass with notes. Every box of the ticket is met; two are met only for the default automation (see
the notes). One defect found and fixed: two R-8 tests asked the standard rubric for findings
version 2, so the review ended `invalid_output` and the tests failed (fixed in
`test(github): the needs-a-person tests give the findings version ...`).

## Ticket checklist (11 boxes)

| # | Box | Met by |
| --- | --- | --- |
| 1 | Scope: a fix skipped for a busy branch runs once the window ends | busy.test.ts "an agent push inside the window: the first tick after it starts the fix ... the next starts nothing"; "a fix skipped while a run is active starts on the tick after the run ends" |
| 2 | Scope: a fix held by the daily cap runs after the reset | daily-cap.test.ts "a fix skipped by the daily cap starts on the first tick after the reset, once (#542)" |
| 3 | Scope: daily-cap.ts text tells the truth | `fef3649e`; daily-cap.test.ts assertions |
| 4 | Scope: tests cover both triggers | the four tests above, plus "a retry that finds the branch busy again is skipped again, and tried once more" |
| 5 | Original: a skipped fix runs on its own after the window, injected clock, no new head | busy.test.ts, first test above |
| 6 | Original: an answer posted after the window starts the fix | questions.test.ts (three guard tests: answer in Polvo hours later; answer on GitHub after a second head; fix of answers skipped as busy fires once after the window); queue.test.ts "#541 (not reproduced)" |
| 7 | Original: busy comment and card show no stale reason | busy.test.ts "the waiting comment is edited once to say the wait is over"; queue.test.ts "#541: answered questions on a branch free again ..." and "#542: a busy skip newer than the answer ... still show their reason" |
| 8 | Owner: merged or closed card leaves In progress | queue.test.ts "#545: a merged PR recorded as seen again ... closes again", "closed without merging ... closes too" |
| 9 | Owner: a card waiting on a commit that cannot come does not stay open | same rows close; letter-case test "#545: a PR recorded under another letter case ... the poll closes it" |
| 10 | Owner: a finding that needs a person is a decision | queue.test.ts "#542: a review that stopped on a finding for a person is its own entry", "... goes with a fix after it, and a dismiss ...", "a fix run after the stop takes the entry off"; engine test/queue/github.test.ts |
| 11 | Owner: old cards cleaned once | sweep.test.ts (old merged, old closed, other letter case closed; open untouched; ETag sent again on the second poll; error leaves the marker unset) |

Scope fence: no diff touches the cap values or `RECENT_PUSH_MS` (`busy.ts:13`, 10 minutes).
R-1's expected-fail marks: none left (`grep it.fails` is empty); all flipped tests pass.

## Probes

- **Spin.** `fixRetryDue` returns at most one retry per PR per tick, only when no run of the PR is
  queued or running, only for the newest fix or sync of the current head, and only after
  `busyReason()` read fresh (busy) or the next local midnight after the skip (cap). The key holds the skip row
  id (and the day for the cap), and `asked` stops a second firing in one process. A retry that is
  skipped again writes a new row, which waits for its own reason. The loop is bounded by real
  pushes and by midnight. The `catchUp` budget is shared with review retries.
- **`ci_resumed` gap.** The fix retry fires as `ci_resumed`; an automation that does not list the
  event never retries (`fireRetry` returns false, the key is still marked asked, so no GitHub read
  per tick). Auto review lists it (`bundle.ts:161`), so the ticket is met for the default. Not
  changed: adding an event to a trigger the owner configured is the owner's call. Documented in
  docs/github.md.
- **Sweep.** Runs once per repository (marker in `ctx.data`, hashed key), set after `recordGhPoll`,
  so a restart in between sweeps again; a 304 cannot happen (no ETag sent); an API error throws before
  the marker. Covered by tests.
- **Letter case.** `lower(full_name)` joins rows of one repository only; distinct repositories
  differ in more than case, and GitHub names are case-insensitive. An exact match is preferred
  when two rows exist.
- **Reopen.** The ETag is cleared only when the row was closed and is seen open again from a read
  of the pull itself; the next poll reads the list in full, so a truly reopened PR stays open and a
  merged one closes again.
- **`needs_person`.** In both `GITHUB_QUEUE_KINDS` copies, the engine `words()` switch, `retriable`
  (Try again), `waiting` (counts), the mock fixture and web test. No other switch on the kind.

## Not covered, left as is

- The sync half of the retry (`kind: "sync"` in `fixRetryDue`/`fireRetry`) has no test.
- `setGhPrRerun`, `markGhPrFixed` and other `gh_prs` updates still match `full_name` exactly; a
  caller using another letter case than the stored row misses it. Not a regression.
- Rows of a repository no automation polls are not swept (documented).
- Live cause of #545 and #541's 40 minutes is unknown (see the causes file).

## Check (`POLVO_TEST_DB=sqlite pnpm check:changed --base feat/ui-changes-and-owner-qol-pass`)

- build, typecheck: green. lint:root: green. lint: `@polvo/engine` has two errors
  (`runs/request.ts:401` catch-policy, `threads/compaction.ts:46` max-params). Both files are
  identical to the integration branch (they came from the compaction lane), not this lane.
- test: failures outside the baseline file were rerun alone with `--maxWorkers=3`: the six engine
  files and `web/test/plugins.test.tsx` pass; `api/test/pi-isolated-run.test.ts` still fails (pi
  isolation, outside this lane, Mac environment). `@polvo/plugin-github` was run on its own: all pass
  after the fix above.
