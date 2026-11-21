# Review: github-autofix (S8, Nebula)

Branch `feat/github-autofix` @ 02b4ddc (dev merged at b2975bb). Scope: `git diff dev...HEAD`
(104 files) against `docs/plans/github-autofix.design.md` (its "0015" is now `0016`: doc drift only).

## Verdict: FAIL (changes required)

Three Major findings, each local and small. The sandbox, push guard, answerer rule, loop caps and
migration are sound. Re-review only needs the diffs for M1 to M3 plus their tests.

## Findings

### Major

**M1. One malformed finding still fails the whole review (the live symptom). v2 makes it more likely.**
`packages/plugins/github/src/findings.ts:27-33`, `packages/shared/src/github.ts:812` and `:817-846`,
`packages/plugins/github/src/review.ts:509-510`.
`fix` is `z.string().max(1000).nullable()`: the key is required. The schema is strict and parsed
all at once, so if any finding fails, the review ends as `failed/invalid_output` and nothing is
posted. I reproduced the deployed message on this branch, for both v1 and v2:
`findings.1.fix: Invalid input: expected string, received undefined` (key missing), and
`... received object`. Version 2 adds more ways to fail the whole review. A `major` with no
`decision` fails it. So does a `recommended` that is not exactly one of the `options` (a trailing
space is enough), an over-length string, or a v1 block under the autonomous rubric.
So this branch does not prevent the failure and does not tolerate it. It makes it more likely for
"Review and fix issues".
Fix: keep the hard failures only for the envelope (no block, two blocks, bad JSON, wrong
`version`/`summary`). Parse findings one at a time. Repair what is safe:
- a missing `fix`, `decision` or `question` becomes null;
- over-length strings are trimmed;
- a `recommended` that matches an option after trimming or case-folding takes that option.

Drop a finding that still fails, and say so. Put "N findings were dropped as malformed" in the
posted summary and the ledger message, and log the path and issue of each. A `needs_human` finding
with no usable question or options is dropped rather than demoted, because it is not a fix the bot
may make on its own. Fail the review only when every finding was dropped and the block had any.
Tests: one bad finding among good ones posts the good ones and names the drop; the exact live
input (`fix` missing) passes.

**M2. A baseline whose install failed (or was cut short) is cached, and blame stays wrong for that head.**
`packages/plugins/github/src/checks.ts:82-93`, `:137-138` and `:158-161`;
`packages/plugins/github/src/fix.ts:684-691`.
When the install fails (a registry blip or proxy hiccup), the sandbox stops the batch, so every
check is `not_run`. `ran.aborted` is false, so `saveBaseline` stores the row, and `cachedBaseline`
accepts it because the length matches. After that, `verdictOf` reads `not_run` as red. A check the
fix breaks then becomes `already_failing`, not `broken`. The small preset opens a ready PR that says
"already failing before this fix". The aggressive preset spends attempts on "pre-existing"
failures. This holds for every later fix and round on that head. The case the feature exists to
catch (green to red caused by the fix) is defeated. A baseline batch cut by the 30-minute bound is
not cached, but it is still used for the comparison in the same run, with the same misattribution.
Fix: never cache a baseline that has any `not_run` step, or whose install did not pass. Treat a
`not_run` baseline row as unknown, not red: run the baseline once more, and if it is still unknown,
end as `checks_failed` and push nothing. Ignore `fix.aborted` the same way (do not compare an
aborted fix batch). Tests: a failed baseline install, then a fix that fails a check, gives `broken`
and nothing pushed; `gh_checks` has no row.

**M3. Security: landing moves untrusted Fixer output past the last human gate, and the guard does not cover agent config or dependencies.**
`packages/engine/src/publish.ts:20-28` (`REFUSED_PATHS`), `:171-180`, `:205-214`;
`packages/workspaces/src/workspaces.ts` (`syncToRemote`).
The Fixer is an untrusted run. Its inputs include PR text, check output, and, with an empty
answerers list, any commenter's text in the thread. `fixRefusal` blocks CI, hooks, `.npmrc`,
`.yarnrc*`, `package.json` scripts and sensitive paths. It does not block these:
- files that did not exist at the tip and that a harness loads as its own instructions or
  configuration (`CLAUDE.md`, `AGENTS.md`, `.mcp.json`, `.cursorrules` at any depth): the pin's
  `restoreToTip` only puts back files that were stripped;
- dependency changes (`package.json` dependencies plus a hand-written `pnpm-lock.yaml` entry):
  the sandbox install uses `--ignore-scripts`, so the checks stay green.

With a stacked PR, the owner's merge was the gate. With `land`, that commit is on the `polvo/*`
branch with no human step. "Sync with GitHub" then brings it into a trusted chat checkout, where
agents with a shell read `CLAUDE.md`/`AGENTS.md` and run `pnpm install` with scripts. For other
repos, PR CI also runs it automatically; this repo's CI has no secrets, which limits it here.
Concrete chain, in order:
1. A stranger comments in a question thread on a public repo with an empty answerers list.
2. The owner resolves the thread.
3. The Fixer adds a dependency with a postinstall script, or adds an `AGENTS.md`.
4. The checks pass and the fix lands.
5. The owner clicks Sync.
6. The trusted agent runs the code or follows the planted instructions.

Fix: in `publishFix` (both modes, and at least in `land`), refuse `isStrippedConfigPath` paths. In
`land` mode, also refuse changes to dependency manifests or lockfiles (`dependencies`,
`devDependencies`, `optionalDependencies`, `peerDependencies`, `overrides`, `pnpm.*`, and every
lockfile). Such a fix falls back to a stacked PR, as the design's "Guarded" category intends. Add
land tests for each.

### minor

- **m1. Restart can fire an answered question twice.** `packages/plugins/github/src/trigger.ts:181`:
  the answered-but-in-flight set lives only in memory. A question stays `answered` while its fix
  runs, which can be 4 attempts and tens of minutes. A restart during that time, followed by a new
  answer on the same PR, gives a new key over {old, new}. The old question is then fixed again by a
  second, concurrent round that costs a round. Fix: persist the taking (state `fixing`, or the fix
  row id on `gh_questions`) when the fix node claims the questions.
- **m2. "Ready to merge" can show checks that are stale or absent.** `packages/plugins/github/src/ready.ts:77-78`:
  `lastChecks` takes the newest fix's checks from any head. When no fix ran, a clean first review is
  "ready" with no checks, which is the #3 scenario (a red PR called ready). Fix: require checks on
  `readySha` itself (the `gh_checks` baseline for that head, run when checks are declared), else
  say "checks not run on this head".
- **m3. GitHub Enterprise: wrong GraphQL path.** `packages/plugins/github/src/api.ts:417`:
  `POST <apiBase>/graphql`. On GHES `apiBase` is `/api/v3`, and GraphQL is at `/api/graphql`.
  Derive the GraphQL URL separately, or document that it works on github.com only. Also:
  `truncated` (more than 250 threads) is ignored, so a question on a very busy PR is never found.
- **m4. In "anyone" mode, comments posted after the thread was resolved still count.** `questions.ts:95-100`:
  anything posted after the resolve and before the next poll (up to 60 s) is part of the answer.
  This is within the owner's decision but widens it. Consider asking GraphQL for `createdAt` and
  dropping comments newer than the poll that first saw the thread resolved.
- **m5. "Bot-opened" means "token owner".** `deliver.ts:67-68`: with a personal token, the owner's
  own `polvo/*`/`agent/*` PRs qualify for landing. Say this on the GitHub screen, or require the
  connection to be a dedicated bot account for `landFixes`.
- **m6. Resource bounds.** `slot.ts:42-48`: `--data` 8 GiB is per process, with up to 1024
  processes and no cgroup. A check can exhaust host memory. This is accepted in the spike, but
  `docs/security.md` should state the new numbers when Rosetta runs.

### note

- The answerer rule matches the owner's decision exactly. With a list, only a listed id's resolve
  fires, and only listed ids' comments are read. With an empty list, anyone's resolve fires and
  every non-bot comment after the question is read, capped at 4000 characters, as nonce-marked JSON.
  The thread is the bot's only by numeric id plus marker, and only when that comment opened the
  thread. An answer can steer a fix but cannot change the push guard. Nothing in code holds an
  answer to the question's options; that rests on the prompt (`prompt.ts:165`), as designed.
- The land path holds: own scope (`all`/`answered`) with `landFixes: own_prs`, every check green,
  `pull.user.id` equal to the bot, not a fork, an `agent/*`/`polvo/*` name, not default or
  protected (checked at the gate and again before pushing). The engine then checks
  `assertRemoteBranch` against the default, exactly one commit whose only parent is `onto`, a
  no-`+` refspec, and `--force-with-lease=<base>:<onto>`. It is never forced.
- Caps: `fix_prs` and `reviews` live in `gh_prs` and are never reset by a new head, a reopen or a
  restart. The quota is taken in one transaction. Attempts are stored on the row, at most 6.
- Check output is bounded: the sandbox keeps 64 KiB, it is redacted twice, the tail is 8 KiB, and it
  never appears in PR markdown. It reaches the Fixer only as nonce-marked data.
- `/api/review`: `githubSource` swallows a load that refuses or throws. The count rule is the same
  in engine and shared.
- Migration 0016 adds only, plus re-created CHECKs whose value sets are supersets of the old ones,
  and constant-default columns. It is safe on a live 0015. The journal is ordered after dev's 0015.
  The merge left `slot.ts` without conflict: only the limits and env lines differ from dev.

## Acceptance criteria (design §5, S2-S7)

| Criterion | Status | Evidence |
| --- | --- | --- |
| Baseline vs fix table, both presets | met, except M2 | `checks.test.ts`, `fix.test.ts`. A failed baseline install breaks it |
| Baseline once per head (`gh_checks`) | met | `cachedBaseline` keyed on (repo, head, hash of install and commands) |
| Flaky: one fresh re-run | met | `flakyRerunLength`, `compareChecks` |
| Small: nothing pushed after last fail; no checks → draft | met | `fix.ts:528`, `:551` |
| Findings v2 rules; `needs_human` without question is invalid | met; behaviour is wrong (M1) | probe below |
| One thread per question; answerer list and empty list | met | `questions.test.ts`, `questions-units.test.ts` |
| Dropped on resolve with no comment; debounce batches | met | the same tests |
| Land guards, never forced, one verifying review, rounds stop | met; guard gap M3 | `land.test.ts` (12 cases) |
| Review page entries close from the poll; count | met | `engine/test/queue/github.test.ts`, web tests |
| Remote moved → "Sync with GitHub", next update not refused | met | `watch.test.ts` "a commit landed…", `sync-remote.test.ts` |
| S8 live run on the homelab with this repo's commands | **not verified** | out of scope for this review |

## Test gaps

- No fix-flow test for a failed baseline install or a baseline cut short (M2).
- No test of a parse with one bad finding among good ones (M1).
- No land test for agent-config or dependency or lockfile paths (M3).
- No restart-and-refire test for answers (m1).
- No "ready" test for a head with no checks, or checks from an older head (m2).

## What I ran (homelab, `gaf-s2` scratch copy)

- `@polvo/plugin-github` test: 16 files, 255 passed.
- `@polvo/shared` test: 46 passed.
- `POLVO_REQUIRE_TEST_DB=1`, db `github-autofix.test.ts` and `migrate.test.ts`: 11 passed.
- engine `queue/github`, `runs/publish-fix`, `sandbox/sandbox`, `proposals/watch`: 34 passed.
- workspaces `push-onto` and `sync-remote`: 9 passed.
- A probe of `githubFindingsSchema` (built shared dist) reproduced the deployed error exactly.

## Not verified

- A real sandbox run with prlimit 8 GiB / 1024 under `users` isolation, and whether this repo's
  four commands fit. That is S8's live run.
- GraphQL `reviewThreads` against github.com with a fine-grained token.
- The full UI in light and dark (S6 screens).
- M3's chain end to end. It is inferred from the code: `restoreToTip` restores only stripped
  files, and `REFUSED_PATHS` lacks agent config and dependency manifests. I did not run it.

## Re-check (fixes since 0c38efb, HEAD 0acbef2)

**Verdict: PASS WITH FIXES.** All findings closed; two new minors, neither blocking.

| Finding | Commit | Status | Evidence |
| --- | --- | --- | --- |
| M1 | 339f84d | closed | Per-finding parse; a dropped finding is named in the posted summary, the ledger message and a warn log. Every kept finding counts as minor, major or needs_human, so `sayReady` (`review.ts`, `minor + major === 0 && !escalated`) fires only when nothing was kept. Nothing kept from a non-empty block is `invalid_output`. So a dropped `major` (no `decision`) cannot produce "Looks good" or "Ready to merge". |
| M2 | 2cc1f21 | closed | `knownBaseline` requires install `passed` and no `not_run`. An unknown baseline is never cached, is not trusted from the cache (older rows filtered too), runs once more, then the fix fails `checks_failed` with nothing pushed. Aborted fix and re-run batches return `stopped`. No path turns unknown into "already failing" or green. |
| M3 | b1d0d20 | closed | `agent_config` refused in every mode. `dependencies` refused in land mode (deps fields of any `package.json`, lockfiles and manifests at any depth). `--no-renames` lists both sides of a rename. Deletions are refused too. `.npmrc`, `.yarnrc*`, `.husky/` and `.github/` are refused in every mode, and so are scripts-only edits (`package_scripts`). The plugin falls back to a stacked PR, which leaves the owner's merge. |
| m1 | 28e4cf1 | closed | Column added inside 0016, which is not on `main`. Snapshot is updated, journal unchanged. Any DB that already applied the old 0016 (dev or scratch) lacks the column and must be recreated. |
| m2 | 82bf482 | closed, see N2 | Ready reads only the head's own `gh_checks`. Landing needs `isGreen`, so a fix whose checks did not run never lands. |
| m4 | 369cdda | closed, residual documented | A late comment can still count as the answer when the resolver wrote none; kept by the owner's "anyone may answer" and listed in `docs/security.md` known limits. See the note below. |
| m5 | 1047987 | closed | Matched on GitHub's `html_url` against `pr_proposals.pr_url` or `gh_runs.fix_pr_url`. A branch name cannot spoof it. A re-open or retarget keeps the URL, and the bot-id, own-branch and default/protected checks still apply. |
| 0acbef2 | - | pure move | Only the exports and the `Fix` to `FixScope` parameter type change. |

Revert-in-place on the homelab copy: each fix's new tests fail without it (9 plugin, 2 engine), then pass again once restored.

### New findings

- **N1 (minor).** `packages/workspaces/src/pinned.ts:26-31`: `isStrippedConfigPath` is case-sensitive. `claude.md`, `.Claude/settings.json` and `Agents.md` pass the M3 gate, and Claude Code on the owner's macOS (case-insensitive) checkout loads them. `GEMINI.md`, `.windsurfrules`, `.clinerules` and `.vscode/` (tasks with `runOn: folderOpen`) are not listed at all. **Fix:** in `fixRefusal`, compare case-folded, and extend the list.
- **N2 (minor).** `packages/plugins/github/src/ready.ts:88-89`: with `config.checks` declared and no `gh_checks` row for the head, ready still posts. Scenario: the owner merges a draft fix PR whose checks stayed broken, and the next clean review says "Ready to merge, checks: not run on this head". Before this fix, the red fix checks blocked ready. **Fix:** when checks are declared and none ran on the head, run a baseline on the head first, or hold ready back.
- **m4 residual (note).** In anyone mode, when the resolver wrote nothing, a stranger's comment posted between the resolve and the poll is read as the answer and steers the fix. That fix can land on Polvo's own PR. **Fix:** in anyone mode, read only comments whose `authorAssociation` is OWNER, MEMBER or COLLABORATOR.

### Verified (homelab gaf-s2)

`@polvo/plugin-github`: 273 passed. Engine `publish-fix`: 8 passed. DB `proposals` (`POLVO_REQUIRE_TEST_DB=1`): 8 passed.
