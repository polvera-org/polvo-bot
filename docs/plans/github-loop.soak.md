# github-loop soak 0 — baseline (2026-11-23)

What the loop does today, before s1-ci to s4-status. I watched it and changed nothing.

- PR: https://github.com/polvera-org/polvo-bot/pull/32 (`soak/loop-baseline` → `dev`, head `3eea44fd`)
- Fix PR the loop opened: https://github.com/polvera-org/polvo-bot/pull/33 (`polvo/fix-32-3eea44fd0f2c` → `soak/loop-baseline`, head `85b5afa0`)
- VPS build `b6317921d338`. Automation "Review and fix issues · polvera-org/polvo-bot" (`3c22a663…`), `landFixes: same_repo`, checks `["pnpm check:changed"]`, answerers `[]`.
- The change: `packages/shared/src/paginate.ts` with `pageOf`/`pageCount`. Planted flaws: a 1-based page computed as 0-based, a `+1` on the slice end, `floor` where it needs `ceil`, and no tests. **One flaw I did not plan:** `pageOf` already exists in `common.ts`, so `index.ts` exports it twice (TS2308) → `@polvo/shared` build is really red. That turned out useful: it gave a real red-CI case.

## Timeline (UTC)

| Time | Stage | Evidence |
|---|---|---|
| 23:05:40 | PR #32 opened | gh |
| 23:05:42 | Poller saw the PR (`gh_prs.first_seen`) | gh_prs.updated_at |
| 23:06–23:09:55 | GitHub CI: `static` **fail** (TS2308 in shared build), `test (api)` **fail**, `test (frontend)`/`test (rest)` pass, `ci ok` fail | `gh pr checks 32`, run 45285737851 |
| 23:09:42 | Automation run starts. **~4 min debounce** after first seen | automation_runs.created_at |
| 23:09:43–23:10:25 | Review: **42 s**, "4 things to fix", all major. It found all 3 planted flaws, the missing tests and the TS2308 clash | gh_runs review row; review 6030979904 |
| 23:10:27 | Fix run queued → 23:10:29 running | gh_runs fix row |
| 23:10–23:21:31 | Baseline `pnpm check:changed` on old head: **failed, 9m49s** (shared build TS2308 + `plugin-research` and `plugin-github` tests) | gh_checks 3eea44fd |
| ~23:21–23:33 | Try 1 with the fix: failed (9m01s) | gh_runs.message "Try 2 of 4" at 23:33 |
| 23:33 → 23:43 → 23:51 | Tries 2, 3, 4: each about 10 min, each red | gh_runs.attempts 2→4 |
| 00:02:09 | Fix ends **escalated / `checks_baseline_red`**. Delivered **stacked** as PR #33, not landed | gh_runs: `Opened fix PR #33. Already failing before this fix, and still after 4 tries` |
| 00:02:23 | Comment on #32: "polvo opened #33…". The poller now tracks #33 (base `soak/loop-baseline`) | gh_prs |
| 00:05 (end) | #32 head unchanged `3eea44fd`. No re-review, no ready comment, `ready_sha` null, GitHub CI on #32 still red. **#33 has no GitHub CI at all** ("no checks reported") | gh pr checks 33 |

Time per stage: debounce 4m · review 42s · fix 51m40s (baseline 10m + 4 tries × ~10m) · landing 0 (refused) · re-review/ready never reached. Total about 57 min, and the end state is a stall waiting on the owner.

## What actually happened in the sandbox

Output of `pnpm check:changed`, ANSI stripped (gh_runs.checks of the fix):

- **Baseline (old head):** `@polvo/shared#build` exit 2 (the real defect), `@polvo/plugin-research#test` exit 1, `@polvo/plugin-github#test` exit 1. Web tests 896/896.
- **With the fix:** shared build **now passes** (the rename fixed it). `plugin-research#test` and `plugin-github#test` still exit 1. **`@polvo/web` now 2 failed / 894**. Those failures were not in the baseline.
- GitHub CI on the same base runs `test (rest)` (includes the plugins) and it **passed**. So the plugin-research/github failures happen only in the sandbox (no network/DB/secrets). The sandbox's skip of "tests that need a DB or network" does not catch them.

## Stalls and wrong behaviour

1. **Loop is blind to GitHub CI (s1-ci).** The review loop never reads check-runs. `api.checkRuns`/`statuses` are called only from `work.ts:111` (Work feature). Nothing in trigger/review/fix/ready reads them. CI on #32 was red 6 min before the fix started, with the exact cause (TS2308) in the log, and the loop ignored it. The review found the clash anyway; that was luck, not the loop using CI.
2. **Sandbox baseline red for reasons the PR didn't cause, so landing is impossible (s2-base).** `deliver.ts:84` gives `!green → stacked`. Because `plugin-research`/`plugin-github` tests fail in the sandbox on every head, no fix can ever be green. `same_repo` is therefore dead in practice for any PR whose `check:changed` reaches those packages (anything that touches `@polvo/shared`). The loop can't tell "fix made it better" (shared build red → green) from "still broken".
3. **4 tries spent on failures the fix can't touch (s2-base).** Each try re-runs the full ~10 min `check:changed`. That is 40 min of sandbox time and Fixer tokens chasing failures that existed before the fix and don't come from the PR. Retries should target only failures that are new against the baseline. Better still, skip retries when the remaining failures are all `already_failing`.
4. **New web test failures arrived with the fix and were not called out (s2-base / new gap).** 2 web tests failed with the fix and passed at baseline. The verdict stays the coarse `already_failing` at the command level, so the regression is hidden inside a command that was "already red". The #33 body says only "Already failing before this fix". It does not say that new failures appeared. Per-test diffing against the baseline is missing. (The tail is truncated, so I couldn't name the 2 tests. The ledger keeps too little output to diagnose: **new gap**.)
5. **Stacked PR #33 gets no CI.** `ci.yml` `pull_request.branches: [dev, main]` → a PR into `soak/loop-baseline` runs no GitHub CI. The stacked fallback therefore leaves the owner with no external signal at all, only the red sandbox. (s1-ci: either land, or run CI for `polvo/*` bases.)
6. **Loop ends silently in a stall (s4-status).** After escalation, #32 shows only "polvo opened #33 with fixes…". Nothing on #32 says *why* it didn't land, that it's waiting on the owner, or that CI is red. `needs_human` = 0 on the fix row even though the state is `escalated`. No re-review, no ready comment. You have to read the #33 body to learn the checks were red.
7. **Ready did not post early.** Ready never ran, so "ready before CI finishes" was not exercised. By code, `ready.ts` gates only on `gh_checks` of the head (sandbox) and **never on GitHub CI**. So if the sandbox is green while CI is red or pending, it *will* post ready → s1-ci must gate ready on CI conclusion.
8. **Debounce 4 min + 10-min sandbox check run twice (baseline + fix) per try.** Latency floor ≈ 25 min even on a perfect first try. Note only, not blocking. The baseline could be reused from `gh_checks` when the head is unchanged (it is cached per head+commands_hash, but here it was the first run).
9. s3-answers: not exercised. All findings were non-questions, `open_questions`=0, answerers=[]. No data.

## Ranked gaps → flow steps

| # | Gap | Step | Severity |
|---|---|---|---|
| 1 | Sandbox-only failures (plugin-research/github tests) make baseline permanently red → no fix ever lands; `same_repo` inert | **s2-base** | critical |
| 2 | Loop ignores GitHub CI: no input to review/fix, no gate on ready (ready would post on sandbox-green + CI-red) | **s1-ci** | critical |
| 3 | Retries burn 4×10 min on failures that were already there; need per-test baseline diff and retry only on new failures | **s2-base** | major |
| 4 | Regression introduced by the fix (web 2 tests) hidden under command-level `already_failing` | **s2-base** (new sub-gap) | major |
| 5 | Escalation leaves no status on the original PR; `needs_human` not set on escalated fix | **s4-status** | major |
| 6 | Stacked PRs into non-dev bases get no GitHub CI | **s1-ci** (new) | major |
| 7 | Check tails truncated too short to name failing tests | new (observability) | minor |
| 8 | Answers path untested this soak | **s3-answers** | note: needs a soak with a question finding + answerer set |

## Left behind

- PR #32 and #33 open (owner decides). Local worktree removed; remote branch `soak/loop-baseline` kept for the PR.

# soak1 — loop after s1–s4 (2026-11-24), **invalid, re-run needed**

- VPS build `2abcafb564e8`. Deploy checks passed: "Migrations applied", "Isolation self-test passed", "Agent's computer: passed", "slack socket connected", https://local.polvo.work 200.
- Automation "Review and fix issues · polvera-org/polvo-bot": `enabled=t`, `landFixes: same_repo`, checks `["pnpm check:changed"]`. The owner had to set it twice. After the first re-enable it read `own_prs`. See defect 5.
- PRs into `dev`, opened 02:18:21–02:18:27 UTC:
  - **A** #38 `soak/loop-a`: `truncateText` (can return `max+1` chars) and `clampInt` (`hi - 1`), no tests. GitHub CI green.
  - **B** #39 `soak/loop-b`: `backoffDelay` returns a string from a `number` function (TS2322) and doubles from `2**attempt` instead of `2**(attempt-1)`. GitHub CI red: `static` and `test (api)`.
  - **C** #40 `soak/loop-c`: based on `b631792`. It edits the `hosts:` line of `plugin.ts`, which dev has changed since then, so it is `CONFLICTING`. GitHub CI did not run while it was conflicted.
- I stopped at 02:48 (30 min in), on the coordinator's call. Two things made the results invalid: the PAT could not read CI, and the VPS was running out of memory. All 5 soak PRs (#32, #33, #38–#40) were closed without merging, and their branches were deleted.

## Timeline (UTC)

| Time | Stage | Evidence |
|---|---|---|
| 02:19:25 | Poller saw all 3 PRs (~1 min) | gh_prs.first_seen_head_at |
| 02:22:46 | Automation run: review A and B, sync C. **3m20s debounce** (baseline was ~4 min) | gh_runs.created_at |
| 02:23:19 / 02:23:31 | Reviews posted on B (29 s) and A (39 s): "3 things to fix" each | gh_runs review rows |
| 02:23:20 / 02:23:33 | Fix B and fix A start | gh_runs fix rows |
| 02:42–02:45 | VPS out of memory, see defect 4 | dmesg |
| 02:42:46 | `ciOf` on #38–#40 → `unknown`, retried every 5 min | gh_prs.ci_checked_at / ci_next_at |
| 02:46:42 | **C: sync merged dev into `soak/loop-c` (`ae015359`). Landed on the PR branch** (23m53s, slowed by the memory pressure). #40 went to `MERGEABLE` and CI started | gh_runs sync row; gh pr view |
| 02:48 | A and B fixes on "Try 2 of 4: `pnpm check:changed` failed". No commits on the PR branch, no ready comment on any PR | gh_runs; gh pr view |

## Per-PR outcome

| PR | Reached "Ready to merge"? | What happened |
|---|---|---|
| A #38 | **no** (stopped) | Reviewed in 39 s. The fix was on try 2 after 25 min. Ready was blocked by `ci_state=unknown` even though GitHub CI was green |
| B #39 | **no** (stopped) | Reviewed in 29 s. The CI-log path could not work: CI was unreadable (`unknown`), so the `ci_failed` trigger never fired. The fix ran only from the review findings |
| C #40 | **no** (stopped) | The conflict was resolved and landed on the PR branch (good). Ready was then blocked by `unknown` CI |

## Defects

1. **critical (setup): the bot's PAT cannot read CI.** I ran a probe in the workspace container. It decrypted the stored token in-process and printed only endpoint, status and message. Every CI source returned 403 "Resource not accessible by personal access token":
   - `actions/runs?head_sha=…`: GitHub asks for `actions=read`
   - `commits/{sha}/check-runs`: GitHub asks for `checks=read`
   - `commits/{sha}/status`: GitHub asks for `statuses=read`

   The control call `pulls/38` returned 200. `gh_identity` shows `token_kind=fine_grained`, with actions and statuses `"unknown"`. Owner fix: grant **Actions: Read** and **Commit statuses: Read**. As far as I know, fine-grained PATs can't be given Checks, so check-runs will stay 403. Actions alone is enough.
2. **major: `ci.ts:80-87, 161-168`.** `orNull` swallows the 403 inside the `withApi` callback, so the learn-on-403 path in `scope.ts:67-70` never runs. The missing permissions are never saved, and Settings → GitHub "check again" keeps showing Connected. Fix: learn the 403's `x-accepted-github-permissions` before returning null.
3. **major: `trigger.ts:319-321`.** `unknown` is handled like `pending`: retry in 5 min and return, with nothing logged and nothing on the PR. Ready can never post and the owner is not told why. Fix: log a warning and post a one-time status to the owner when the state is `unknown` (s4-status).
4. **critical (capacity): the VPS runs out of memory with 3 parallel sandbox checks.** The workspace container hit 5.998/6 GiB. The host had 0 GiB available and a load average of 25–27. From 02:42:28 to 02:45:39, dmesg shows 12 kills: 8 host-wide "Out of memory: Killed process" (one hit `sd-pam` on the host) and 4 "Memory cgroup out of memory" kills of sandbox `node-MainThread` processes (uid 62001/62002, ~650 MB RSS each). Postgres connections timed out in the app ("Connection terminated due to connection timeout", "job tick failed"). Each slot was running several `tsc` and `eslint` at once. The killed checks show up as failed tries, which burns retries. Fix: limit concurrent sandbox check runs by memory (1–2 on this 8 GB host), and tell an out-of-memory kill apart from a real check failure.
5. **major (possible, owner to confirm): `landFixes` changed when the automation was re-enabled.** It went from `same_repo` to `own_prs` without the owner choosing it. `e8499f7` ("keep the landFixes choice across preset switches and disable/enable") on this branch looks like the fix. Verify it in the re-run.
6. **note:** conflicted PRs get no GitHub CI until they're synced, so #40 had no CI signal for 28 min. That is expected, but it adds the whole sync time to C's time to ready.

## Compared to baseline (57 min, nothing landed)

Better: debounce 4 min → 3m20s. A dev merge landed on the PR branch for the first time (C), and no side PR was opened. Not measurable yet: ready, the CI-log path, the CI gate. All of these are blocked by defects 1–4.

## Re-run preconditions

The PAT has Actions:read and Commit statuses:read. Defects 2 and 3 are fixed. Sandbox concurrency is capped. `landFixes=same_repo` is still set after any re-enable.

# soak1 (re-run): build `26d3eff43e8a` (2026-11-24), **fail**

- Deploy at 03:09:41 UTC, rollback not needed. https://local.polvo.work 200. Logs show "Migrations applied", "Isolation self-test passed", "Agent's computer: passed", "slack socket connected". `POLVO_SANDBOX_CONCURRENCY=1`, workspace memory limit 5 GiB.
- Preconditions: automation `3c22a663…` had `enabled=t`, and `landFixes=same_repo` in `source_params` and in all 4 graph nodes. It stayed that way at every 2-minute snapshot from 03:10 to 04:42 (soak1 defect 5 did not come back). Answerers are now `[nicolasleao]`.
- **CI is readable now.** `ci_state` went `pending` → `green` (#41, #43) / `red` (#42). Nothing was `unknown` at any point (soak1 defect 1 fixed).
- PRs into `dev`, opened 03:10:04: **A** #41 `soak/loop-a2` (`truncateText` returns max+1 chars, `clampInt` uses `hi - 1`, no tests), **B** #42 `soak/loop-b2` (`backoffDelay` returns a string from a `number` function (TS2322), and its exponent is off by one), **C** #43 `soak/loop-c2` (based on `b631792`, edits the github `plugin.ts` `hosts:` line that dev has changed since → conflict).
- Watched until 04:45 (95 min). All 3 PRs were then closed without merging and their branches deleted.

## Timeline (UTC)

| Time | Stage | Evidence |
|---|---|---|
| 03:14:14–15 | Automation run: sync C, review A and B. **~4m10s debounce** | gh_runs.created_at |
| 03:15:00 / 03:15:31 | Reviews posted on B (45 s) and A (76 s): "3 things to fix" each | gh_runs review |
| 03:15:04 / 03:15:33 | Fix B and fix A start, then queue behind the single sandbox slot ("sandbox: waiting for a running batch to end", ×10) | app log |
| 03:14–04:04:43 | **C sync: 50m29s**. Merged dev into `soak/loop-c2` (`1eda9543`), **landed on the PR branch** | gh_runs sync |
| 03:54 | Workspace at **5 GiB / 5 GiB**, no kill yet | docker stats |
| 04:08:54–04:09:40 | Re-review of C on the merged head: "1 thing to fix" | gh_runs review |
| 04:16:33 | **A fix escalated** `checks_failed`: "The checks were stopped before they finished; nothing was pushed." `checks` empty, `needs_human=0`. Nothing posted on #41 | gh_runs; gh pr view 41 |
| 04:19:50 | **C fix landed** `86cd4eff` on the PR branch (10 min). Comment "polvo fix" posted | gh_runs; #43 comments |
| 04:20:02 | **B fix escalated**: "The checks could not run: The sandbox could not be prepared: aborted". Log "sandbox: could not prepare the slot". Nothing posted on #42 | gh_runs; app log |
| 04:22:47 | B: CI was re-run once (`ci_reran_sha=8fff3aff`), then `ci_failed` fired → a **second fix run, driven by the CI log** (`findings: []`) | gh_prs; gh_runs |
| 04:23:50–04:24:16 | C re-review: "Looks good. Nothing to add." | gh_runs |
| 04:25:00 | **C: "Ready to merge" comment**, `ready_sha=86cd4eff`, CI green | #43 comments |
| 04:35:52, 04:45:08 | **4 memcg OOM kills** of sandbox `node-MainThread` (uid 62002, 0.8–1.7 GB RSS each). Only B's check was running | dmesg |
| 04:44:52 | B still on "Try 3 of 4: `pnpm check:changed` failed" (the kills count as failed tries). No commits on #42 | gh_runs |

## Per-PR outcome

| PR | Pass? | Time to ready | What happened |
|---|---|---|---|
| A #41 | **fail** | never | Reviewed in 76 s. The fix spent 61 min queued behind C's sync and C's fix, then was "stopped before they finished". It never ran a check, pushed nothing, and posted no status on the PR. CI was green the whole time |
| B #42 | **fail** | never | Reviewed in 45 s. First fix aborted at slot prep after 65 min in the queue. The CI-log path **did fire** (CI re-run once, then `ci_failed` → fix run 2). That run burned tries 1–3 on red sandbox checks, two of them OOM-killed. Nothing pushed by 04:45 |
| C #43 | **pass** | 75 min | Sync merge landed on the PR branch, the review fix landed on the PR branch, re-review was clean, ready posted while GitHub CI was green. No side PRs |

## Defects

1. **critical: OOM kills even with concurrency 1.** At 04:35:52 and 04:45:08 there were 4 memcg kills inside the workspace cgroup, from a single `pnpm check:changed` (turbo runs tsc/eslint/vitest in parallel, each node 0.8–1.7 GB). The workspace had already hit 5/5 GiB at 03:54. The killed runs count as failed tries (B tries 2–3). Fix: cap turbo concurrency in the sandbox (`--concurrency=1`/`2`) or set `NODE_OPTIONS=--max-old-space-size` per slot. Classify exit 137 / OOM as `infra`, not a failed try. The acceptance bar of "zero OOM kills" is **not met**.
2. **critical: a fix queued behind the single slot times out and is dropped** (A, and B's first run). The fix's wall-clock timeout seems to include time spent waiting for the slot. After 61–65 min both runs escalated with no check run and nothing pushed. Fix: start the timeout when the slot is acquired, not when the run is created. Requeue on "slot prepare aborted" rather than escalating.
3. **major: a sync takes 50 min for one conflicting line.** Sync C held the only slot from 03:14 to 04:04, so A and B starved. Fix: use the CI result or a cheaper scoped check for a dev merge. At least, don't let one PR's sync block the other PRs' first fixes; order the queue fairly.
4. **major (s4-status, still open): escalations are silent.** #41 and #42 got no comment saying why they stopped. `needs_human=0` on both escalated rows (same as baseline defect 6).
5. **minor: wrong ownership text.** The C fix comment says "`soak/loop-c2`, a branch it opened". polvo did not open it (`gh_prs.head_own=t` is wrong for a human-pushed branch that polvo later merged into). Fix: derive `head_own` from who created the branch / the first commit, not from polvo having pushed to it.
6. **note:** the sandbox `pnpm check:changed` still fails only in the sandbox (github lint warnings / `fake-github.test.ts`). The ready comment states this correctly ("failed only in polvo's sandbox (GitHub CI is green)"). The s2-base path works.

## Compared to soak1

Better: CI readable, `landFixes` stable, and the full path landed to ready on C (merge + fix on the PR branch, no side PRs, ready gated on green CI). The CI-failure trigger and the CI re-run fired on B. Worse or still open: memory (defect 1), slot starvation (defects 2 and 3), silent escalations (defect 4). Before the next soak, fix 1–3 and then run again.

# Soak 2 (2026-11-24, build polvo-local:9354cbdef605, bundle v3: Wren reviews, Bram fixes)

Setup: "Review and fix issues" on polvera-org/polvo-bot updated v2 → v3 in place (pristine copy,
params kept, `landFixes=same_repo`, `checksMode=ci`); core/wren and core/bram installed by the
market's `bundleDeps`. One test PR, #44 (`soak/loop-s2-soak2` → dev): `prLabel`/`parsePrLabel`
with `var`, `any`, `parseInt` without radix, and a clip bug its own test catches (real CI failure).

| Time (UTC) | Stage | Evidence |
|---|---|---|
| 10:36:11 | PR opened; CI on `fa2f6462` **failure** | gh run list |
| 10:39:41–10:40:28 | Review by **Wren** (47 s): 5 findings | gh_runs review/`review` node |
| 10:40:30–10:41:21 | Fix by **Bram** (51 s): `8638c3b1` pushed to the PR branch, "polvo fix" comment | gh_runs fix/`fix_all`; PR commits |
| 10:41:25 | CI on `8638c3b1` **success** | gh run list |
| 10:45:43–10:45:59 | Re-review by Wren: all findings resolved | gh_runs |
| 10:46:55 | **"Ready to merge"**, "CI: green (1 job)" | PR comment |

Result: **pass**. Time to ready 10m44s. Review → fix → CI-gated ready, fix landed on the PR branch,
no side PRs (`fix_pr_url` empty; no new PR after #44). No OOM: no new memcg kills in dmesg since
04:54 (soak 1), workspace at 262 MiB / 5 GiB afterwards, no kill lines in the workspace log.
PR closed and branch deleted after the run.

Defects:
1. **major (fixed, 1d2d47e): the automation's update notice had no way to take the update.**
   "See what changed" opened the editor with the settings drawer closed, the only place with
   "Take version N"; switching off/on doesn't re-render. The notice now takes an unedited copy's
   update directly, and "See what changed" opens the editor with the drawer open (`?update=1`).
2. **minor:** Settings → GitHub has no update notice or "take update" of its own, and re-saving the
   same settings writes nothing (`updateInstanceParams` skips unchanged params), so an update
   from there needs the automation page.
3. **note:** the ready comment says "checks: not run on this head" next to "CI: green". Correct
   under `checksMode=ci`, but it reads like a contradiction.
