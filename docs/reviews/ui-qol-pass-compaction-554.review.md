---
title: ui-qol-pass compaction, #554 review (C-P19)
created: 2026-12-13
updated: 2026-12-13
tags: [review, compaction, engine]
---

# #554 review, and lane 3's second check (C-P19, Vero)

Scope: `feat/qol-compaction`, commits e8a3dd8b 52d6282c (db), 98120b9c (api), 01bc2506 4fbef86f
9ab65db1 ab376773 f9191f23 (engine), against #554, #498 §C, the plan's decisions 6-11 and the signed
sheet. The web commit 24444770 (C-P22) was only checked for the amend accident.

## Verdict: PASS WITH FIXES

Fixes in this step: 81f1ba1e 05398e4d 4e41587e 17a73939 ea863d1e c1cc03a1 0fc8e96b fddd80cc 32a254e6
2092fd27 ea1f0566. No migration was added (`git diff --stat` of the lane on
`packages/db/migrations*` is empty). A thread compacted before this change still loads: a segment with
no card gets a divider with no numbers (`apps/api/test/contract/chat.test.ts`, C-P21), and
`lastRunCompacted` still reads the run event first.

## The amend accident (f9191f23)

Reflog: the engine commit ad7d37c5 and the web commit bb158520 were followed by an amend that put an
engine edit (`request.ts`: the tail's window read from the model list, not `a.contextLimit`, which is
still null when the request is built) into the web commit (4b71d507). Rebuilt as f9191f23 + 24444770.
`git diff ad7d37c5 f9191f23` is exactly that `request.ts` edit; `git diff bb158520 24444770` is the same
edit and nothing else, so the web tree is whole and no web file is in the engine commit. Sane.

## Findings

### Fixed

**F1. A run that waited on a native `/compact` resumed the old conversation id (major, probe 3).**
`execute.ts` read the session before the folder lock; `compactNative` stores a new `conversationId`
under that lock, and the waiting run then resumed the old id and stored it back. Reproduced with a
test (fake harness emits a new `conversation` during `/compact`, a message arrives meanwhile: it
resumed `fake-conv-1`). Fix 81f1ba1e: the session's `conversationId` is read again under the lock.
Through `/compact` itself a message is queued, not started, so this hit direct `compactNative` callers
and any run that starts without the thread's `compacting` gate.

**F2. A message sent during `/compact` never started (major, #554 §3 "drains").** `compactNow`
cleared `compacting` without `startNext`; the message waited until something else drained the chat.
Pre-existing for the engine path, required by #554 for both. Fix 05398e4d, tests for the native path
(the message runs below the card) and the engine path (it runs in the new segment).

**F3. Automatic engine compaction was silent unless its summary fell back (#498 §C, probe 6).**
#498: a notice "whenever engine compaction ran instead of native". `compact()` passed no reason, so a
Cursor-like harness whose own conversation wrote the note got `fallbackNotice: null`. Also the card's
`trigger` was inferred from "has a fallback", which would have marked an auto compaction manual. Fix
ea863d1e: the auto path names the harness ("… does not support native compaction"), the trigger is
passed; `threads.test.ts` asserts the auto card.

**F4. Drop detection then the harness's own `compacted`: two dividers (probe 2).** `sawCompacted`
stopped a drop after a `compacted`, not a `compacted` after a drop. ACP reports a completed compaction
at turn end when no `usage_update` follows (14ec0d41), so an Antigravity run could show both. Fix
0fc8e96b (`dropReported`), test in `drop-detect.test.ts`. Own-compaction-as-second-drop is already
guarded: the run after a native `/compact` gets `priorContextTokens = null` (`lastRunCompacted` sees
the card), and `compactNative` does not run through `stream.ts`.

**F5. The tail ignored the previous segment's reported window (probe 5).** #554: model window, else
the previous segment's `contextLimitTokens`, else 128k. Only the model list was read. Fix c1cc03a1:
`lastContextLimitTokens` (db, both dialects, tested) as the second source; engine test with a model
list without windows and a 32k reported window keeps five turns, not six.

**F6. Lint red on the lane (check).** `request.ts` swallowed the model-list error (catch-policy) and
`compactSegment` had 6 parameters (max-params). Fixed in c1cc03a1 and ea863d1e.

**F7. Duplicated folder check (probe 4).** `checkFolder` existed twice (compact.ts, summaries.ts),
differing only in log text. 17a73939: one `checkGuardedFolder`, each caller passes its three static
warnings (the ask's texts unchanged; `writeup.test.ts` asserts them).

**F8. No test per native failure kind (probe 1).** 4e41587e: each of the 7 kinds falls back to the
engine and the card's notice names the reason.

**F9. No `session.changed` after a native `/compact` (#554 §3).** The card was written but the chat
was not told. Fixed in `compactNow` (only when a card was written, not on a no-op), asserted in
`compact-command.test.ts`.

### Decided, no change

- **Probe 1: all 7 failure kinds fall back.** #554 §3: "On `{ ok: false, reason }`: falls back", and
  lists budget and refusal among the failures. Per kind: `unsupported`, `harness_error`,
  `not_observed` are what fallback is for. `session_gone` only races the lock (compactNow checked the
  session); a moved chat makes `compactSegment` return busy after the summary. `folder`: the guard put
  the files back (or kept its copy and warned); the engine's ask then runs behind its own guard, and a
  left folder skips rung 2. `budget`/`refused`: the summary's runs are refused too (`askSession` and
  `auxiliarySummary` check `planRun` and `built.refused`), so the ladder lands on the clipped
  transcript, which costs nothing; the owner's `/compact` still frees the context and the card says
  why. Refusing instead would leave a full context the next turn cannot use either.
- **Probe 4: the run loop** (watchdog, consume, `raceTimeout`, estimator, `budget.record`, run-folder
  cleanup) is still written three times: `askSession`, `auxiliarySummary`, `compactNative`. Each
  differs in what it reads from the stream and how it ends; merging them is a refactor with its own
  risk, not a review fix. Drift risk noted below.
- **Probe 7: the silent card message.** `appendMessage({ silent: true })` leaves preview, last message
  and unread alone (db test). `recordItems` skips a `system` message without a run and with empty text,
  so the card never reaches a record, tail, summary input or the harness prompt; it is `sent`, never
  `queued`, so `startNext` never runs it; voice `callContextOf` skips blank text; `loadSessionDetail`
  drops `compaction` cards (C-P21). There is no message text search in the API.
- **Probe 8: budget.** `compactNative`, `auxiliarySummary` and `askSession` each check `planRun` first
  and record an `assist` cost (`compact:`, `summary:` refs) unless the harness is a subscription;
  `threads.test.ts` asserts the summary's cost is on the space's books. None runs a meter against
  `capMicrousd` while it runs: a summary or compaction is bounded by its timeout, as the ask was
  before.

## #554 acceptance boxes → tests

1. **db:** `packages/db/test/compaction-records.test.ts`: `firstContextTokens`,
   `firstContextTokensAfter`, `lastRunCompacted` with a card (between runs only), silent append,
   `SegmentStart.compactionCard` above the moved queue, `recordNativeCompaction` above the queue.
   SQLite run here; Postgres only in CI.
2. **engine native:** `test/runs/compact-native.test.ts` (same session and conversation id, one silent
   card with both counts, no run row or unread, lock held, new conversation id resumed),
   `test/runs/memory-index.test.ts` "comes again with the run after a native /compact" (MEMORY.md
   reload; INDEX.md shares the same gate), `test/threads/compact-command.test.ts` (queued message
   drained, fallback with notice per failure kind). Timeout: covered as `harness_error` with its
   reason; the watchdog firing itself is not driven by a test.
3. **drop detection:** `test/runs/drop-detect.test.ts` (510k→37k across runs, 150k→25k inside one,
   small falls, fresh-chat retry, new segment, drop + `compacted` once); no-op on "Nothing to compact
   yet." in both native suites. **Not covered:** `compactNative`'s own `FolderGuard` restore on an
   unasked edit (the guard is covered for the summary ask in `summary-ladder.test.ts`), and its
   `budget`/`refused` exits at the `compactNative` level (covered as fallbacks only).
4. **engine fallback:** `test/runs/summary-ladder.test.ts` (budget at 20k/80k/136k/300k, rungs 1-3,
   Tier 2 for a non-resumable harness and an Antigravity scratch folder, guarded ask),
   `test/runs/compaction-tail.test.ts` (tail bounds, whole turns, 12k on the newest two, card notice,
   window from the last segment), `threads.test.ts` (auto card notice). **Not covered:** the workspace
   state's `hidden: true` exclusion by a test (code reads `f.hidden` and counts them).
5. **check:** below.

## Check

`POLVO_TEST_DB=sqlite pnpm check:changed --base feat/ui-changes-and-owner-qol-pass`, started on
71090183 (fixes of this step landed while it ran; its test stage saw a mixed tree):

- **build, lint, lint:root:** red, `@polvo/engine#lint` 2 errors (F6: `request.ts` catch-policy,
  `compactSegment` max-params). Everything else 0 errors. Fixed; re-run of
  `turbo run build lint typecheck` for engine, db, api on the head: 33/33 tasks successful.
- **typecheck:** 49/49 successful.
- **test:** failed files, all in baseline-fails.txt (Mac env) except: engine `compact-command`,
  `drop-detect`, `compaction-tail` (this step's new tests caught mid-edit: pass on the head),
  `threads.test.ts` "engine compacts a full context" (a lane regression in the test helper, which
  listed the C-P18 card as an empty message: fixed 2092fd27), `delegation.test.ts` and api
  `children.test.ts` (timeouts under load: pass alone), `harness-install/npm.test.ts` (`/var` vs
  `/private/var`, the macOS tmpdir symlink, as the baseline's other path failures), api
  `pi-isolated-run.test.ts` ("could not start pi: ENOENT": the isolated pi binary is not installed on
  this Mac; not verified at the base), web `plugins.test.tsx` (web, mid-edit by another worker, not
  judged). Rerun of the touched and failing engine files on the head: all pass but npm.test.

## Residual risks

- Run loop written three times (probe 4): a fix to one (cancel, cost, cleanup) must be copied.
- Small-window models: tail floor 8k tokens + note up to 32k chars (about 8k tokens) is about half of a
  32k window; the next segment can reach `compactAt` soon. The bounds are #554's; not changed.
- Compact and summary runs are not metered against the cap while they run (timeout-bounded).
