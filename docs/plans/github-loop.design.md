# Close the review → fix → green loop: design

Steps s0-cost, s1-ci, s2-base, s3-answers, s4-status of `github-loop.flow.yaml`. Builds on
`github-autofix.design.md` (§2.1–2.7) and `ci-speed.design.md` (§5.1). Security invariants hold:
untrusted output reaches a model only as marked, redacted, capped data; the Fixer has no shell;
forks are review-only; nothing is force-pushed; Polvo never merges.

## 0. What the baseline soak showed (PR #32, VPS ledger, read-only)

`gh_runs` for #32: review `posted` "4 things to fix" in 42 s; fix `running`, `attempts=4`,
"Try 4 of 4: `pnpm check:changed` failed with the last try", still running after 45 min. The
`checks` column of that row:

| step | verdict | baseline | fix try |
| --- | --- | --- | --- |
| install | fine | 30 s | 14 s |
| `pnpm check:changed` | already_failing | 589 s | 515 s |

Root causes, each mapped to a step:

1. **One try costs about 9 min of checks** plus the agent's run; baseline + 4 tries ≈ 50 min.
   The install is not the cost (14–30 s); the full test/lint/typecheck pass is, because the slot is
   wiped per batch, so turbo's cache never helps (ci-speed §5.1). → s0 (per-PR sandbox cache).
2. **The stuck-check rule (e33b01f) never fired.** The stored tail is coloured vitest output:
   `431\x1b[2mms` puts an ANSI code between the number and the unit, so `failureSignature`'s
   duration regex misses and every try "fails differently". The tail is also the *end* of the
   output (passing test lines), not the failure. → s0 (strip ANSI, `NO_COLOR`, failure excerpt).
3. **The head was already red** in the sandbox and on GitHub CI (`static`, `test (api)`); the loop
   never read GitHub CI and kept asking the Fixer to fix a red baseline it could not see the cause
   of. → s1 (CI as input), s2 wiring (CI-green + sandbox-red = sandbox environment, not a gate).
4. Had a try gone green-but-incomplete, `same_repo` would have opened a draft side PR. → s0.

## 1. Approach

```
trigger tick (trigger.ts)
  ├─ new head ──────────────► review ─► fix(all) ─► land ─► new head …       (exists)
  ├─ answered (GitHub or app) ─────────► fix(answered) ─► land …              (exists; s3 adds app path)
  ├─ CI watch (s1): head CI done ─ green ─► sayReady (if last review clean)
  │                               └ red ──► rerun failed jobs once ─► still red ─► event ci_failed ─► fix(ci) (s2 wires)
  └─ base watch (s2): dirty/behind ─► event base_sync ─► github.sync node
                                         ├ behind, no conflict: PUT update-branch (GitHub merges)
                                         └ conflict: edit run on head with base merged in, agent resolves,
                                           checks, land merge commit under land rules, else needs_human
status (s4): per open PR, derived from gh_prs + gh_runs + gh_questions → GET /loops → Review page
```

Sandbox checks stay the **pre-push gate** (nothing lands red). GitHub CI on the head is the
**source of truth for "ready"** and an **input** to the Fixer. Everything is polling; no webhooks.

## 2. s0-cost: cheaper, faster tries

### 2.1 Per-PR sandbox cache (engine)

- `packages/kernel/src/services.ts` `SandboxService.exec` query gains
  `cache?: { key: string }` (opaque; plugin passes `github:<fullName>#<prNumber>`).
- `packages/engine/src/sandbox/slot.ts` / `index.ts`: cache folder
  `<dataDir>/untrusted-cache/<sha256(space.id + pluginId + key)>/` (root-owned 0700 parent).
  At `prepareSlot`, if present, `rename` it into `<slot>/home/.cache/polvo` (same filesystem, O(1)),
  `chown -R` to the leased uid; after the batch, before `cleanSlot`, rename it back (root-owned),
  unless its size is over **2 GiB** (then drop it). A slot that is quarantined loses its cache.
- `sandboxEnv` adds `TURBO_CACHE_DIR=$HOME/.cache/polvo/turbo`,
  `npm_config_store_dir=$HOME/.cache/polvo/pnpm-store`, `NO_COLOR=1`, `FORCE_COLOR=0`.
- Plugin side (`checks.ts` `runBatch`): pass `cache: { key }`. `COPY_KIND` bumps to
  `"git-history-2"` (cache key change; old baselines were coloured).
- Lifetime: dropped when the PR closes (`closeGhPrsExcept` caller in `trigger.ts` refresh calls a
  new `Sandbox.dropCache(space, pluginId, key)`; s0 adds the service method, **s1 adds the call**
  because s1 owns `trigger.ts`) and by a 7-day mtime sweep in the engine.

**Why per PR, not per repo:** the cache is written by untrusted code. Scoped to one PR, a poisoned
turbo entry can only fake a green on that same PR's checks, and s1 makes GitHub CI the gate for
"ready". A shared pnpm store across PRs would let one PR's code tamper with packages another PR
installs (pnpm re-verifies against an index that is in the same writable store). Rejected:
repo-wide shared cache; read-only pre-fetched store (needs a pnpm spike, gain is ~15 s).

### 2.2 Failure text that compares and teaches (`checks.ts`)

- `stripAnsi(text)` before redaction/tail; `failureSignature` strips ANSI first too.
- `failureExcerpt(output)`: lines matching failure patterns (`FAIL `, `×`, `✗`, `error TS\d+`,
  ESLint `error` rows, `AssertionError`, `Error:`, turbo `Failed:`/`ERROR`), each with 3 lines of
  context, deduped, up to 6 KiB, then the last 2 KiB of the output; total ≤ `CHECK_OUTPUT_BYTES`.
  `resultOf` stores this as `tail` (field name unchanged, no migration). The sandbox keeps 64 KiB,
  enough to search.
- `failureSignature` prefers, in order: turbo `Failed:` tasks; the sorted set of failing test ids /
  `file(line,col): error TSxxxx` / `file:line rule` lines; else the normalized excerpt.

### 2.3 Stop on repeat (`fix.ts` `finish`)

- Before `nextAttempt`: read the previous try's `checks` from `row.checks` (already saved there by
  `nextAttempt`'s `save({...o.ledger})`). A `toFix` row whose `fix` exit and `failureSignature`
  equal the previous try's is **repeated**. If every `toFix` row is repeated → no further try.
  This is "2 identical failures" (try k and k-1). The existing `stuckChecks` (baseline vs try 1)
  stays and now works (2.2).
- End state: reuse reasons (no DB check change): `attempts_used` when a check the fix broke stays
  broken, `checks_baseline_red` when the head was already red. Message names the command and says
  "failed the same way twice; stopped after try k of n".

### 2.4 Retry only what failed (`fix-checks.ts` `runChecks`)

- Try 1: full batch (as today). Try ≥ 2: batch = install + only the commands in `toFix` (keep
  declared order). If any fails → compare/stop as above. If all pass → a **confirm batch** of the
  remaining commands; the verdict table merges both. Landing still requires every command green on
  the final commit (`isGreen` unchanged). Flaky re-run (`flakyRerunLength`) unchanged.
- `runChecks(f, sessionId, fixSha, only?: number[])`; `fix.ts` passes indices of `toFix` on tries
  ≥ 2 (index into `ctx.config.checks`).

### 2.5 Cheaper model for mechanical retries

Harness facts: `Runs.start` takes `model`; `github.fix` config has `model?`; the Fixer agent
(`bundle.ts` `fixer`) carries the default; `packages/plugins/claude/src/models.ts` lists
`claude-haiku-5-5` (fast), `claude-sonnet-5-5`, `claude-opus-5-5`.

- `packages/shared/src/github.ts` `githubFixNodeConfig`: add
  `retryModel: z.string().min(1).optional()` (advanced, widget `model`).
- `fix.ts` `startAttempt`: `modelForTry(cfg, attempt, failures)`:
  attempt 1 → `cfg.model` (agent default); attempt ≥ 2 and **every** failure excerpt line is
  mechanical (TS compiler or ESLint/format lines only, no test failure markers) → `cfg.retryModel`
  when set; else `cfg.model`. Pure fn, exported, unit-tested.
- The preset sets `retryModel` in `bundle.ts` — **done in s2** (s2 owns `bundle.ts`). Default
  value: `claude-sonnet-5-5` (see Open questions).

### 2.6 No side PR under `same_repo` (`fix.ts` + `deliver.ts`)

- New `deliver.ts` `sidePrAllowed(cfg) = cfg.landFixes !== "same_repo"`.
- In `finish`, when landing does not happen and `!sidePrAllowed`: do not `publishFix`; `discard()`;
  post **one** PR comment (`buildFixPr` body without `landed`, plus "Stopped: <reason>. Nothing was
  pushed. Re-run from Polvo or push a fix."), keyed by a marker so a node retry does not repeat it;
  settle `escalated` with the existing reason (`attempts_used` / `checks_baseline_red` /
  `fix_refused` for `dependencies`). The queue already shows `fix_failed` (`queue.ts`); s3 adds the
  "Try again" button on it.
- A `dependencies` refusal under `same_repo` also ends this way (no stacked fallback).

### 2.7 s0 tests

`packages/plugins/github/test/checks.test.ts`: ANSI tail from the soak (fixture with
`431\x1b[2mms`) → equal signatures across two runs; `failureExcerpt` keeps a `FAIL` block that
the last 8 KiB would cut. `fix.test.ts`: repeat stop after try 2; retry batch runs only failing
indices then the confirm batch; `modelForTry`; `same_repo` exhausted → no `publishFix`, one comment.
Engine: `packages/engine/test/sandbox*.test.ts` cache rename in/out, size cap drop, quarantine drop,
env vars present.

## 3. s1-ci: GitHub CI as input and gate

### 3.1 Reading CI (`packages/plugins/github/src/ci.ts`, new; `api.ts`)

`api.ts` additions (s1 owns **all** new API methods of this plan, including those s2/s3 call, so
no later step touches `api.ts`):

| method | endpoint | for |
| --- | --- | --- |
| `actionsRuns(fullName, headSha)` | `GET /actions/runs?head_sha=&per_page=100` | s1 |
| `runJobs(fullName, runId)` | `GET /actions/runs/{id}/jobs?filter=latest` | s1 |
| `jobLog(fullName, jobId, maxBytes)` | `GET /actions/jobs/{id}/logs` with `redirect: "manual"`; follow `Location` **without Authorization** only if host matches `*.actions.githubusercontent.com` or `*.blob.core.windows.net`; stream, keep last `maxBytes` (1 MiB) | s1 |
| `rerunFailedJobs(fullName, runId)` | `POST /actions/runs/{id}/rerun-failed-jobs` | s1 |
| `pull` schema | add `mergeable: boolean \| null`, `mergeable_state: string` | s2 |
| `updateBranch(fullName, n, expectedHeadSha)` | `PUT /pulls/{n}/update-branch` | s2 |
| `replyToThread(threadId, body)` | GraphQL `addPullRequestReviewThreadReply` | s3 |
| `resolveThread(threadId)` | GraphQL `resolveReviewThread` | s3 |

The redirect host must also be allowed by the plugin's egress (`connection.ts` hosts /
`GitHubControl.hosts()`); add the two log hosts as **no-credential** hosts.

`ci.ts`:
```ts
type CiJob = { name: string; runId: number; jobId: number | null; conclusion: string | null; url: string; attempt: number };
type CiState = { state: "pending" | "green" | "red" | "none" | "unknown"; failed: CiJob[]; reran: boolean };
ciOf(s, fullName, sha): Promise<CiState>          // Actions runs + check runs (orNull) + statuses, reuse work.ts checksStateOf rules
ciFailures(s, fullName, sha, o): Promise<CiFailure[]>   // ≤3 failed jobs, log → stripAnsi → redact → failureExcerpt → ≤8 KiB each, ≤16 KiB total
ciFailuresPrompt(failures, nonce?): string        // <<<CI-OUTPUT nonce>>> framing, same wording rules as checkFailuresPrompt
```
Actions read is already in the token request (`connection.ts` link `actions=read`); check runs may
403 on a fine-grained token, so Actions runs are primary and check runs/statuses a supplement
(`unknown` only when every source is unreadable). `skipped`/`neutral`/`success` count green.

### 3.2 Watching CI (`trigger.ts`, DB)

Migration `packages/db/drizzle/tenant/0022_github_ci.sql` (+ schema `ghPrs`, repos):
`gh_prs.ci_sha text, ci_state text, ci_checked_at timestamptz, ci_next_at timestamptz,
ci_reran_sha text, ci_fired_sha text`. Repos: `setGhPrCi(db, fullName, n, patch)`,
`listGhPrsCiDue(db, repo, now)`.

`pollOnce` → new `watchCi(s, tctx, open, now)` after `answers`, only when `config.events` has
`ci_failed` (new event in `GITHUB_PR_EVENTS`; payload unchanged in shape). Per open non-fork PR,
at most `catchUp` per tick, where `ci_sha != headSha` or `ci_state = pending` and `ci_next_at <= now`:

- `ciOf` → store. Backoff while pending: 30 s, 60 s, 2 min, then 5 min cap (from `ci_checked_at`).
- **green** → `sayReady(s, latestCleanReview)` if the latest review of this head is clean
  (`posted`, 0 fixable, autonomous rubric); else nothing.
- **red, all runs completed**: if `ci_reran_sha != head` and the token may write Actions
  (`storedScopes` says `actions: write`) → `rerunFailedJobs` for each failed run, set
  `ci_reran_sha`, back to pending. Otherwise, if no review/fix/sync row of this PR is
  `queued|running` and `ci_fired_sha != head` → `tctx.fire({ key: "<repo>#<n>@<sha>:ci", event: "ci_failed" })`,
  set `ci_fired_sha`. A busy PR is retried next tick (the running fix already gets CI data, 4.1).
- `connection.ts` `WANTED`: add `{ permission: "actions", access: "write" }` (optional; screen
  says "lets Polvo re-run a failed CI job once"). Without it: no re-run, red is real at once.
- Also in `refresh`: call `Sandbox.dropCache` for PRs that closed (from s0).

### 3.3 Ready needs CI green (`ready.ts`)

`sayReady`: after the sandbox checks rule, `const ci = await ciOf(...)`; store it; ready only when
`green` or `none` (repo has no CI). `pending`/`unknown`/`red` → false (log reason); the CI watch
calls `sayReady` again on green. `ready.ts` appends `ciReadyLine(ci)` (in `ci.ts`) to the `buildReady` body: "CI: green (N jobs)".

### 3.4 s1 tests

`ci.test.ts`: state folding (runs/check runs/statuses, unknown), log redirect never forwards the
token and refuses other hosts, excerpt cap 8 KiB/job 16 KiB total, prompt framing with nonce.
`trigger.test.ts`: backoff schedule; rerun once per head; fire once per head; no fire while a fix
runs. `ready.test.ts`: pending/red/unknown hold back; green says ready. `store.test.ts` columns.

## 4. s2-base: base sync, plus CI wiring into the Fixer

s2 runs after s0 **and** s1 (flow edit, §8) because it also wires s1's CI data into `fix.ts`,
which s0 owns first.

### 4.1 CI wiring (`fix.ts`, `prompt.ts`, `deliver.ts`, `bundle.ts`, shared)

- `GITHUB_FIX_SCOPES` gains `"ci"`: findings = []; gate passes when `ciFailures` of the head is
  non-empty; `resolves()` includes `"ci"` (lands like `all`).
- Every `resolves` fix, at `launch`, reads `ciFailures(head)` (only when CI is completed red) and
  appends `ciFailuresPrompt` to `fixPrompt` (new `ci` field in `prompt.ts`), on every try.
- **Sandbox-environment rule:** a check already failing in the sandbox baseline while GitHub CI on
  the head is **green** is marked `env` (not handed to the Fixer, not a landing blocker; message
  says "fails only in Polvo's sandbox"). Landing then requires sandbox `isGreen` over the other
  rows **and** no row the fix broke.
- `bundle.ts` `reviewResolvePrsGraph`: trigger events add `ci_failed`, `base_sync`; branch
  `is_ci` → node `fix_ci` (`resolveFix({ findings: "ci", reviewId: latest review })`, `headSha`
  from trigger); branch `is_base` → node `sync`. `resolveFix` sets `retryModel`. Bump the bundled
  automation's `version`.
- CI fixes consume a fix round (`fixPrsPerPr`, default 3, owner-approved).

### 4.2 Base watch (`trigger.ts`)

For a candidate PR (new head) under a config whose events include `base_sync`, read the pull
(`api.pull`, now with `mergeable_state`): `null` mergeable → skip this tick (GitHub computing; after
2 ticks, proceed with review). `dirty` (conflict) or `behind` (protection requires up to date) →
fire `base_sync` (key `<repo>#<n>@<head>:base:<baseSha>`) **instead of** the review; the merged
head gets the review. Otherwise as today.

### 4.3 `github.sync` node (`packages/plugins/github/src/sync.ts`, new)

Config (shared): `{ repo, prNumber, headSha, agentId, harness, checks, landFixes, syncsPerPr (default 3), attempts }`.
Gate as fix (pause, fork, head pinned, budget, branch not default/protected, `landFixes !== "never"`;
otherwise escalate "behind/conflicted: update it on GitHub"). Quota: `gh_prs.syncs < syncsPerPr`
and conflict runs count toward `fixesPerDay`.

- **behind, no conflict** → `api.updateBranch(expected_head_sha)`; ledger row `kind: "sync"`,
  `delivered: "landed"`. No sandbox, no agent. GitHub authors the merge; the trigger reviews it.
- **dirty** → if a conflicted path is a lockfile/manifest or guarded (`.github/**`, hooks, agent
  config — the `publish.ts` lists) → `escalated needs_human` with the paths, no run. Else an
  untrusted edit run (same `Runs.start` shape as `startAttempt`) with
  `checkout.merge = { sha: baseSha, ref: baseRef }`: the engine pins the head, fetches the base,
  runs `git merge --no-ff --no-commit <baseSha>`, leaves conflict markers. Prompt (`prompt.ts`
  `syncPrompt`): conflicted files, both sides' intent, "resolve markers, keep both changes' intent,
  no other edits". `commitFix` with `MERGE_HEAD` → refuses if any conflict marker remains, makes a
  two-parent merge commit with the `Polvo-Run:` trailer. Then `runChecks` (s0 rules, baseline =
  head), tries ≤ `attempts`, then `publishFix({ mode: "land", merge: { baseSha } })`.
- Unresolvable (markers left, checks broken after tries, engine refusal) → `escalated
  needs_human` + one PR comment + queue kind `conflict` (`queue.ts` `GITHUB_QUEUE_KINDS`).

### 4.4 Engine / kernel

- `services.ts`: `Runs.start` checkout `merge?: { sha; ref }`; `publishFix` `merge?: { baseSha }`.
- `packages/workspaces/src` + `packages/engine/src/workspaces-service.ts`: pin + merge-no-commit;
  `commitFix` merge commit; marker check.
- `packages/engine/src/publish.ts` land rule for a merge: commit's parents are exactly
  `[expectHeadSha, baseSha]` and `baseSha` is an ancestor of the remote base branch; for each path
  differing from parent 1 that is guarded or dependency-related, its blob must equal parent 2's
  (came from base untouched), else refuse `merge_touches_guarded`. Push is a fast-forward of
  `expectHeadSha`; never forced. `anyBranch`/default-branch rules unchanged.
- `review.ts` `landedFix`/`landedHead`: a landed `sync` row counts like a landed fix (its head
  fires once for its verifying review).

### 4.5 DB (migration `0023_github_sync.sql`)

`GITHUB_RUN_KINDS` + `"sync"`; `gh_prs.syncs integer not null default 0`; reasons: escalated
`base_conflict`, skipped `sync_cap`; regenerate the `gh_runs` reason/kind checks (db mirrors
shared; `store.test.ts` checks agreement).

### 4.6 s2 tests

`sync.test.ts` (fake managed workspaces): behind → update-branch with expected sha; dirty with
lockfile → needs_human, no run; resolved → merge land; markers left → refuse; cap. Engine:
merge land accepts base-side `.github` change, refuses a resolution that edits `.github`; refuses
wrong parents; never force. `fix.test.ts`: `ci` scope gate, CI block in prompt, env rule.

## 5. s3-answers: answer in the Review page

- Shared (`packages/shared/src/review.ts` only): `QUEUE_ACTIONS` + `"answer"`, `"retry"`;
  `githubAnswerInput = { choice?: string (one of the question's options), note?: string ≤ 2000 }`,
  at least one.
- Engine `packages/engine/src/queue/github.ts`: `question` entries get `actions: ["answer"]` and
  `sourceId` = question id; `fix_failed`/`rounds` get `["retry"]` (calls the existing
  `POST /api/plugins/github/repos/:owner/:repo/pulls/:number/run`).
- Route `apps/api/src/routes/github.ts`: `POST /api/plugins/github/questions/:id/answer`. Auth:
  the app session and origin guard every mutating route already has (`createGuard`); audit
  `github.question.answer`, actor `owner`. Only the space's owner may call it: any other member
  gets `403` with "Only the space's owner can answer a question." and nothing is recorded. The
  same holds for `POST /api/plugins/github/questions/:id/answer/post` (posting an answer on GitHub
  again), whose `403` says "Only the space's owner can post an answer again."
- `GitHubControl.answerQuestion(space, id, input, userId)` → `questions.ts` `answerInApp`:
  1. load the question; must be `asked`, PR open, not fork; `choice` must be in its options.
  2. `updateGhQuestion(... { state: "answered", answer: JSON [{ author: "owner (in Polvo)",
     body }], answeredBy: null, answeredAt: now }, ["asked"])` — the guard makes a double submit or
     a race with a GitHub resolve a no-op (409 "already answered").
  3. best effort on GitHub (logged, never undoes 2): find thread (`threadId` or `reviewThreads` +
     `findThread`), `replyToThread` with "Answered in Polvo: **<choice>**" + escaped note + marker
     `polvo:answer:<id>`, `resolveThread`, `syncGhPrOpenQuestions`, remove label at 0.
  The trigger's `dueAnswers` fires it (unchanged), so the answered fix runs as today.
  `answerOf` already ignores the bot's own reply. The note reaches the Fixer as untrusted data
  (existing `answers` block).
- Web `apps/web/src/routes/review/actions.tsx`: `case "github"` → `GithubAnswer` for
  `answer`: option buttons (`@polvo/ui` `SegmentedControl`, recommended preselected), `Textarea`
  note, `Button` submit, `useToast`; `retry` → `Button`. Hook in `apps/web/src/api`.
- Tests: route (auth, wrong option 400, double 409), `questions.test.ts` (guard, GitHub failure
  keeps the answer), web component test; light + dark screenshots.

## 6. s4-status: loop state per PR

- Derived, no new state except `gh_runs.attempts_max smallint` (migration `0024`, written at fix
  `launch` from `cfg.attempts`; one line in `fix.ts`).
- `packages/plugins/github/src/loop.ts` (new): `loopOf(pr, runs, questions)` pure →
  ```ts
  { repo, prNumber, prTitle, prUrl, headSha,
    round: { used: pr.fixPrs, of: fixPrsPerPr },
    waitingOn: "review" | "fix" | "ci" | "answer" | "base" | "owner" | "ready" | "idle",
    tries: { k, of } | null,          // running fix/sync
    ci: ci_state | null,
    lastStop: { reason, message, at } | null }   // latest terminal non-success run
  ```
  Precedence: running sync → base; running review → review; running fix → fix; open questions →
  answer; `ci_state pending` → ci; `readySha == head` → ready; last run escalated/rounds → owner.
- `GitHubControl.loops(space)`; `GET /api/plugins/github/loops`; web: `ReviewPage.tsx` section
  "In progress" listing open loop PRs (`Badge` for waitingOn, text "Round 2 of 3", "Try 1 of 4",
  last stop words), inside `ScrollArea`/`custom-scrollbar`; poll with the queue's refetch.
  Kit components only; check light + dark and `:hover` vs active contrast.
- Tests: `loop.test.ts` precedence table; route; web render.

## 7. Patterns to follow (law)

- Ledger rows + `emitRun` + `audit` for every outcome: `fix.ts` `Fix.end`/`settle`.
- Untrusted text into prompts: `checks.ts` `checkFailuresPrompt` (nonce markers, "untrusted data"
  sentence, caps). CI and conflict blocks copy it.
- Exactly-once firing: trigger keys + `gh_prs` marks (`markGhQuestionsFired` pattern).
- GitHub reads via `withApi`; 403/404 → `unknown`, not red (`work.ts` `orNull`).
- Repo settings ↔ params: `paramsOf` in shared; bundled graph `P(...)` params.
- Web: `@polvo/ui` only; queue buttons go through `actions.tsx` by entry kind.

## 8. Decomposition and scope fences

**Flow edits needed:** `s2-base.depends_on: [s0-cost, s1-ci]`; `s4-status.depends_on: [s2-base, s3-answers]`.
Frontier: {s0 ‖ s1} → {s2 ‖ s3} → {s4}. Max 2 implementers holds.

| step | owns (only it edits) | must not touch |
| --- | --- | --- |
| s0-cost | `fix.ts`, `fix-checks.ts`, `checks.ts`, `deliver.ts`, `markdown.ts` (comment body), `packages/engine/src/sandbox/*`, kernel `SandboxService` in `services.ts`, shared `githubFixNodeConfig` hunk (`retryModel`) | `api.ts`, `trigger.ts`, `ready.ts`, `bundle.ts`, db |
| s1-ci | `ci.ts` (new), `api.ts`, `connection.ts`, `trigger.ts`, `ready.ts`, shared `GITHUB_PR_EVENTS`/payload/permission hunks, `schema/github.ts` + `repos/github.ts` + migration 0022 | `fix.ts`, `fix-checks.ts`, `checks.ts` (import only), `markdown.ts`, `bundle.ts`, engine |
| s2-base | `sync.ts` (new), `fix.ts`, `prompt.ts`, `deliver.ts`, `bundle.ts`, `queue.ts`, `review.ts` (`landedFix`), `trigger.ts` (base watch), shared fix scopes/run kinds/reasons/sync config, db 0023, kernel `Runs`/`ManagedWorkspaceService`, `packages/workspaces`, engine `publish.ts`/`workspaces-service.ts` | `apps/*`, `questions.ts`, `control.ts`, `shared/review.ts` |
| s3-answers | `questions.ts` (`answerInApp`), `control.ts`, `apps/api/src/routes/github.ts`, `packages/engine/src/queue/github.ts`, `shared/src/review.ts`, `apps/web/src/routes/review/*`, `apps/web/src/api*` | `api.ts` (use s1's methods), `fix.ts`, `trigger.ts`, `queue.ts`, db, shared `github.ts` |
| s4-status | `loop.ts` (new), `control.ts`, routes, `ReviewPage.tsx`, `review.css`, db 0024, one line in `fix.ts` | — (runs alone) |

Shared-file notes: `packages/shared/src/github.ts` is touched by s0 (lines ~418–475) and s1 (~81–90,
~265–330) in parallel — disjoint hunks; use worktrees, merge s0 first. `markdown.ts`: s0 edits the
fix PR/stop comment; s1 keeps its "CI" ready line in `ci.ts` (`ciReadyLine`) and has `ready.ts`
append it, so s1 does not edit `markdown.ts`. Migrations are numbered by step order (0022 s1, 0023
s2, 0024 s4); s3 has none.

## 9. Risks and test surface

- **Land rules.** Merge-commit landing is a new path through `publishFix`; refusal list and
  parent check are the security review's focus (Nebula). Never force; `expectHeadSha` everywhere.
- **CI log injection.** Logs are attacker-controlled (PR code prints them). Only via
  `ciFailuresPrompt`, redacted, capped; never posted to GitHub; token never sent to log hosts.
- **Cache poisoning.** Per-PR scope; GitHub CI gates ready. Documented in `docs/github.md` (s-docs).
- **Answer auth.** App session + origin guard; option validated server-side; GitHub write is
  best-effort and cannot undo the DB answer.
- **Rate limits.** CI watch adds ~2 calls/PR/tick while pending; bounded by `catchUp` and backoff;
  `rate_limited` path in `pollOnce` unchanged.
- **Flaky CI.** One `rerun-failed-jobs` per head, only with Actions write.
- Must not break: forks review-only; `own_prs` behaviour; stacked PRs for `review_fix`; ready
  never twice per head; questions exactly-once.
- soak1 proves: clean PR, red-CI PR, conflicted PR each reach "Ready to merge" unattended.

## 10. Open questions (defaults chosen; owner may override)

1. **Token Actions: write** for the one CI re-run. Default: ask for it as optional; without it,
   red is real on first sight. It also lets the token cancel/re-run any workflow.
2. **Retry model.** Default `claude-sonnet-5-5` for lint/type-only retries (Haiku is 20× cheaper
   but weaker on type errors). Try 1 uses the Fixer agent's model; set Opus there for a strong
   first fix.
3. **Sandbox-red + CI-green = environment** (4.1): default on — the sandbox check stops blocking
   that head. Off means the soak's stall can recur when the sandbox cannot run a test.
