# @polvo/plugin-github

PR reviews and small fixes by a bot account. The plugin provides the building blocks; the
per-repo switches on `/settings/github` install them as automations (contract:
`docs/plans/health-github.contract.md`).

Docs: the owner's guide is [docs/github.md](../../../docs/github.md); the plugin is the worked
example in [docs/writing-a-plugin.md](../../../docs/writing-a-plugin.md); the threat model and
limits are in [docs/security.md](../../../docs/security.md).

Not this plugin: the pull requests agents open from chats (proposals). The engine pushes and opens
them with the folder's push credential (`packages/engine/src/proposals/`). Whether they wait for
the owner's approval is the folder's **Open pull requests without asking** switch, on Settings ›
Folders, not a setting here
([docs/orchestration.md](../../../docs/orchestration.md#pull-request-proposals)).

- **Connection:** the bot account's token in the plugin's `token` secret slot, checked against
  GitHub before it is saved (`GitHubControl.checkCandidate`).
- **CI** (`src/ci.ts`): GitHub CI on a head from three sources: Actions workflow runs (the token's
  Actions: Read), check runs, and commit statuses (Commit statuses: Read). A fine-grained token
  has no Checks permission, so on a private repository the check runs are refused (403); a classic
  token needs the `repo` scope for them. A source that cannot be read is left out
  (`CiState.unread`), kept on the PR with the state (`gh_prs.ci_unread`), and named in the ready
  comment (`ciReadyLine`) and on the Review page's ready entry. That holds for check runs and
  statuses only: workflow runs that cannot be read (403, 401 or 404) make the head `unknown`
  whatever the other two say (`foldCi`). An `unknown` head is never called ready, gets no
  `ci_failed` and no re-run, and is read again every 15 minutes (`CI_UNREADABLE_RETRY_MS` in
  `src/loop.ts`). Its words are in `src/loop.ts`: `CI_UNREADABLE`, which names Actions: Read,
  only when the 403's `x-accepted-github-permissions` named Actions (`needs: "actions"` on the
  unread entry, `runsNeedActions`), else `CI_UNREAD`. On the Review page its loop entry waits on
  the owner (`packages/engine/src/queue/github.ts`). A refusal is logged at `warn` once a day per repository and source
  (`REFUSAL_LOG_MS` in `src/reads.ts`), at `debug` in between.
- **Fixes wait for CI** (`src/ci-pause.ts`): where GitHub CI checks what lands (`ciGated` in
  `src/deliver.ts`), a fix or base sync of a head that is `not_run` or `unknown` is skipped with
  the reason `ci_not_run` before anything is spent (`ciPaused`; the row's message says which of
  the two), with one PR comment per head (`sayCiPaused`). The CI watch starts it again once CI on
  the head ran and could be read (`ci_resumed`). A CI read that throws does not hold a fix.
- **Token permissions** (`src/connection.ts`): `LOOP_NEEDS` (Actions read) is what the review loop
  needs; its known lack is the connection DTO's `loopMissing`, shown on `/settings/github` and in
  the plugin health detail `review loop`, and does not change the connection's `status`. `WANTED`
  (Commit statuses read) and `WANTED_WRITE` (Actions write, for the one re-run) are optional.
- **Trigger** `github.pull_request`: polls a repo's open PRs on the kernel poller with ETags, waits
  for pushes to settle, fires once per head commit (`<repo>#<n>@<sha>`, `overlap: "allow"`), at
  most `catchUp` PRs per tick. A head whose review was skipped for a reason that passes by itself
  (`REVIEW_RETRIES` in `src/trigger.ts`: `daily_cap` and `budget` after the next local midnight,
  `paused` at once) fires again under `<repo>#<n>@<sha>:again:<skip row id>:<day>`: once per skip
  and day, and only while that skip is the head's newest review. Pull requests from forks fire
  only where the trigger's `forks` is `review`; the default, `skip`, also holds for a trigger saved
  before the setting existed (the config is parsed with its defaults when it is armed). `onlyLabel`
  (default `""`, every PR; the managed automations pass the repo setting of that name, #235)
  limits the trigger to PRs carrying that label, compared without regard to case: the others fire
  nothing (head events, retries, `base_sync`, `ci_failed`, `ci_resumed`, answers) and their CI and
  threads are not read. Labels come with the open list (`gh_prs.labels`), whose ETag changes with
  them, so labelling a PR later fires its current head on the next poll. A review asked for by
  hand (`POST …/pulls/:number/run`, the `github_review_pr` tool) is not filtered. It skips polvo's own heads: `polvo/fix-*` branches (and the older
  `agent/fix-*`), or a commit
  written by the bot's account **and** carrying this install's HMAC mark in its `Auto-Run:`
  trailer (`src/mark.ts`; the key is `POLVO_GITHUB_MARK_KEY`, which the host derives from
  `CREDENTIALS_MASTER_KEY`). A trailer alone, or the bot's id alone, never skips. Fix commits
  made before the trailer was renamed carry `Polvo-Run:`, which is still read; the mark does not
  cover the trailer's name, so they still count.
- **Actions:** `github.review` (one COMMENT review from an untrusted, read-only run on the pinned
  head; Claude only; `maxDiffLines` is optional and absent means no size limit, while a head over
  a set limit is skipped as `too_large` with one PR comment per head and the loop waits on the
  owner, `src/size.ts`, `src/loop.ts`; the Review page's "Try again" on that entry, as on any
  stopped loop, failed fix, used rounds or conflict, is `POST
  /api/plugins/github/repos/:owner/:repo/pulls/:number/run`; any waiting entry but a question can
  also be dismissed, `POST /api/plugins/github/runs/:id/dismiss`, until a new run on the PR), `github.escalate` (needs-human comment, label and an approval; approve
  means "fix it"), `github.fix` (an untrusted edit run on `agent/fix-<pr>-<sha12>`, committed by
  the host, checked in `Sandbox.exec`, published as a stacked PR from `polvo/fix-<pr>-<sha12>`
  into the PR's own branch; a draft
  without checks in development mode; never for forks), `github.sync` (updates a branch that is
  behind its base, or resolves merge conflicts in a checked merge commit; ports `synced`,
  `not_synced`), `github.comment`, `github.label`, `github.list_prs`.
- **The fix guard** (#256): right after `commitFix`, `guardFix` (`src/fix-patch.ts`) reads the
  fix commit's own patch through `ManagedWorkspaces.fixPatch` (`git diff -U0 -M` against the
  pinned head, capped) and `fixGuard` (`src/fix-guard.ts`, pure, line-based) lists a deleted test
  file (or one renamed out of the test paths), a removed test declaration, a new skip (a changed
  `skipIf`/`runIf` condition included), fewer assertions, or a removed permission identifier
  (`PERMISSION_PATTERNS`; a move within the patch passes). Added lines count as code only: what
  is commented out is removed. Before the checks: another try with `guardPrompt`'s marked block
  and the failing checks the refused try was given, or on the last try (or a cut patch) `escalated` /
  `fix_refused`, nothing delivered in any mode, and one `sayStopped` comment with paths and
  counts only.
- **Permission findings** (#258): category `permissions` (`GITHUB_FINDING_CATEGORIES`), and
  `PERMISSIONS_RULE` (`src/prompt.ts`) in both rubrics (under the autonomous one, condition 2 of
  `NEEDS_HUMAN_RUBRIC` does not apply to it). The host holds it: `holdPermissions`
  (`src/findings.ts`, pure, called by `parseFindings` after a finding parses) turns a `permissions`
  finding labelled `minor` (version 1) or `minor`/`major` (version 2) into `needs_human`, in
  version 2 with `PERMISSIONS_QUESTION` (or `PERMISSIONS_QUESTION_NO_FIX` when `fix` is null, so
  no option offers a fix that does not exist), `decision` null and `fix` kept; `parseFindings` returns
  them as `held`, each is logged (`warn`) and the ledger message ends in `heldPermissionsText`.
  `blocksMerge` counts the category, so a re-review posts a new one. `findingsInScope` is
  unchanged: `minor` and `all` never take one, `answered` and `approved` do.
- **Input from outside the repository** (#116): the review prompt carries only comments by the
  pull request's author, the token's own account, the review step's `answerers` (the trigger's
  "Who may answer", by id), and accounts whose `author_association` is `OWNER`, `MEMBER` or
  `COLLABORATOR` (`discussionOf` in `src/context.ts`, `isInsider` in `src/common.ts`); branch names
  are inside its data block. With "Who may answer" empty, an answer in a question thread reads
  only the resolver's, the pull request author's (both by id; the author comes in the threads'
  GraphQL query) and such comments (`answerOf` in `src/questions.ts`). The association is as the
  token sees it: a member whose organisation membership is private reads as `CONTRIBUTOR`. A fork's review counts against `forkReviewsPerDay` (default 3,
  `gh_daily.fork_reviews`), never `reviewsPerDay`. A review's read checkout holds no symbolic
  link (`core.symlinks=false`, `packages/workspaces/src/pinned-checkouts.ts`).
- **Rules and linked issues** (#259, `src/context.ts`): `contextOf` reads the base branch's root
  `AGENTS.md` (`fileText` at `pull.base.ref`, never the head; cut at `RULES_MAX_CHARS` 16,000
  with `cut: true`) and the issues the PR body links (`linkedIssues`: `close[sd]`, `fix(e[sd])`,
  `resolve[sd]`, `part of` before `#n` or `<this repo>#n`, at most 2, in order; GitHub's
  `closingIssuesReferences` is empty for a non-default base). An issue's title (300) and body
  (8,000) are read only when its author `isInsider` or is the bot; else its number goes to
  `hiddenIssues` and nothing more is read. Its comments (`latestComments`: the newest 300, read
  from the `rel="last"` page back) follow `discussionOf` with no author, last 5, 2,000 each. A
  fix's later try reads the rules at the stored `gh_prs.base_ref`, the base its checkout fetches. A linked PR (`pull_request` set) is skipped. Every read goes through
  `unreadableAs` (`agent rules`, `issues`, `comments`, `pull request`). `reviewPrompt` and
  `fixPrompt` render it as one `<<<CONTEXT nonce>>>` block of `inertJson`, plus one host line per
  hidden issue; an empty context leaves both prompts as they were. `review.ts` `run` passes the
  review's `answerers`; `fix-try.ts` `startAttempt` uses the gate's `pull` on the first try and
  reads the PR again on later ones. The fake serves `GET /issues/:n` (`FakeRepo.issues`, a PR as
  an issue) and, with a bare repository, `GET /contents/:path?ref=` from git at that ref.
- **What it writes on GitHub** (`src/markdown.ts`, plus `ci-pause.ts`, `sync.ts`, `questions.ts`)
  never names the product (#234): reviewing says `[auto-review]`, fixing, base syncs and CI waits
  say `[auto-fix]`. Headings `### [auto-review]`, `### [auto-fix]`, `### [auto-fix] stopped`,
  `### [auto-fix] waiting for CI`; the fix PR's title and commit subject
  `[auto-fix] findings in #<pr>`; the trailer `Auto-Run: <ledger id> <mark>` on fix and base-merge
  commits; an in-app answer's reply `Answer from the owner: …`. Only the hidden markers
  (`<!-- polvo:… -->`, matched by `POLVO_MARKER_RE` and the other `*_MARKER_RE`) and branch names
  keep it, so comments posted under the old headings are still found. Every test world in
  `test/support.ts` checks this when it closes (`productNamed`).
- **Tools:** `github_list_prs`, `github_comment`, `github_label`, `github_review_pr`.
- **Bundle:** three automations ("Review new PRs", "Review and fix PRs" and "Review and fix
  issues"), with `{ "$param": … }` slots filled from `githubAutomationParams`. They run Vero
  (`core/wren`) and Ayan (`core/bram`) from the core catalog (`@polvo/bundles`), installed when
  missing.
- **Tables:** `gh_*` in each space (`@polvo/db/github`, tenant migration 0005).

**Invariant (review R-09):** GitHub runs use `profile: "untrusted"`, which starts no process.
An untrusted run still runs as the space's pool user, so it must never get a tool that starts a
process (Bash, Task, an MCP tool). Relaxing that needs slot users for harness runs first.

**What has been run:** the test suite and the round's live check use the fake GitHub below. The
real GitHub is exercised by the owner's acceptance on their own repository; until that is
recorded here, treat behaviour against github.com as unverified.

## Pointing it at a fake GitHub (development only)

The plugin reads two host environment variables at load. They are never plugin settings, so a
settings edit cannot send the token elsewhere:

| Variable | Default | Used for |
| --- | --- | --- |
| `POLVO_GITHUB_API_BASE` | `https://api.github.com` | The REST API. |
| `POLVO_GITHUB_GIT_BASE` | `https://github.com` | Clone URLs, `<base>/<owner>/<repo>.git`. |

The token is only ever sent to the hosts of these two URLs and GitHub's own.

The package ships the fake the tests use (`@polvo/plugin-github/testing`, `startFakeGithub`). To
run it by hand:

```sh
pnpm --filter @polvo/plugin-github build
FAKE_GITHUB_PORT=5480 pnpm --filter @polvo/plugin-github fake-github
# then start the API with
POLVO_GITHUB_API_BASE=http://127.0.0.1:5480 POLVO_GITHUB_GIT_BASE=http://127.0.0.1:5480/git
```

It knows two tokens, `github_pat_fake_valid_token_0001` (every permission) and
`github_pat_fake_read_only_token_01` (contents read only), and a repo `acme/app` with one open PR.
With `FAKE_GITHUB_GIT_ROOT` set to a folder of bare repos (`<root>/acme/app.git`) it also serves
them over smart HTTP through `git http-backend`, so a managed workspace can clone.

Plain `http://` remotes are refused everywhere except here: when `POLVO_GITHUB_GIT_BASE` is an
`http://` URL to a loopback literal (`127.0.0.1`, `[::1]` or `localhost`) and `NODE_ENV` is not
`production`, the API lets workspaces clone, fetch and push, with a token credential, under that
base only. No other http remote is ever allowed.

## Tests

```sh
pnpm --filter @polvo/plugin-github test
```

The trigger, review, escalate, control and in-kernel tests need a database: SQLite with
`POLVO_TEST_DB=sqlite` (no server), or Postgres with
`TEST_DATABASE_URL=postgres://polvo:polvo@127.0.0.1:5440/polvo_api`. With neither they are skipped.
