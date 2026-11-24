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
