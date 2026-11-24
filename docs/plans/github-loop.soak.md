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
