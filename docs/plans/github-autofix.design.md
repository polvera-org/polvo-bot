# GitHub autofix: checks before the PR, "Review and fix issues", answers on the PR

Status: design, not built. Author: Turing (architect). Branch at time of writing: `dev` @ 5c9655d.
Every file named below was read on that commit. GitHub facts were read with `gh` (read only) on
`polvera-org/polvo-bot` on 2026-11-20.

Scope: (1) why the autofix pull request merged into `polvo/chat-tabs` ended red, and checks that
run before a fix goes out; (2) a second, more aggressive install option, "Review and fix issues";
(3) a narrow `needs-human`; (4) the owner answers on the pull request, resolves the thread, and
the work continues; (5) what the owner sees in the Review page so that only the final merge is
left.

---

## 1. Findings

### 1.1 Root cause of the failed checks

The fix pull request is #4, `agent/fix-3-27bb040eb7b2` into `polvo/chat-tabs` (the branch of #3),
merged 2026-11-20 16:17 UTC. Three facts, each with its evidence:

1. **The fix did not break the checks. #3 was already red before the fix existed.**
   CI run 44758505891 is on `27bb040` (the head the fix was made on, 14:57 UTC, before the fix
   commit `f10a519` at 15:04). CI run 44771862243 is on `06ea2df` (the merge of #4). Both fail the
   same job, `check (affected)`, with the same two failures and the same 286 `##[error]` lines:
   - **Test:** `apps/web/test/orchestration.test.tsx:29`, "has no folded list; the agent's row
     shows the count of its other open chats": expected `6 chats`, received `5 chats`.
     `Tests 1 failed | 784 passed`. This is a real failure of #3's own change (or of its merge
     with `dev`); the fix touched only `apps/web/src/routes/chat/ChatTabs.tsx` (+7 −2: a
     `tabIndex` and a `role="presentation"`), which is not on that test's path.
   - **Lint:** `✖ 32561 problems (284 errors, 32277 warnings)` across 25 packages, mostly
     `'X' is an 'error' type that acts as 'any'` (`no-redundant-type-constituents`) and
     `no-unnecessary-type-assertion`. In the same job the build step ran `--affected` and built
     3 tasks, then `pnpm lint` ran over the whole repository (`.github/workflows/ci.yml:183` and
     `:193`). Pushes to `dev` build everything and are green (runs 44714085355, 44709092626).
     **Inferred, not proven:** typed lint of packages whose dependencies were not built resolves
     their types to `error`. I could not run it here (no builds on this machine). It is a CI
     defect of affected-only PRs, not of the fix. It needs its own small fix (lint with
     `--affected`, or build what lint needs).
2. **No check ran on the fix before it opened.** The body of #4 says: "**Checks** No checks were
   declared for this repo." `runChecks` (`packages/plugins/github/src/fix.ts:472-512`) runs
   `config.checks`; the repository's automation has none, and the GitHub screen has no field for
   them (`docs/github.md`, "Checks"). With none declared the pull request opens ready, not draft.
3. **GitHub ran nothing on the fix pull request either.** `gh pr checks 4`: "no checks reported".
   `ci.yml:17-18` runs only for pull requests into `dev` or `main`; a stacked fix targets the
   pull request's own branch. So the first CI signal on a fix is after the owner merges it.

So: the red run the owner saw after merging #4 is #3's own red, unchanged. What is wrong with the
product is that nothing said so. The fix was made on a red head, opened without checks, and read
as "ready". Had checks been declared, today's code would have refused to open the pull request at
all ("checks failed"), blaming the fix for failures it did not cause. Both are wrong. Section 2.1
fixes that with a baseline.

Not determined: whether `6 chats` vs `5 chats` comes from #3's change or from merging `dev` into
it (`27bb040` is that merge); and the lint cause above.

### 1.2 What exists today

- **Trigger:** `github.pull_request` polls open pull requests every 60 s with ETags, fires once per
  head (`packages/plugins/github/src/trigger.ts`). Events: `opened`, `new_commit`,
  `ready_for_review` (`packages/shared/src/github.ts:215`). No webhooks, no comment or thread
  events. The client is REST only (`src/api.ts`); a thread's resolved state exists only in
  GraphQL.
- **Review:** an untrusted, read-only run; findings are `minor` or `needs_human`
  (`src/prompt.ts`, `src/bundle.ts`). The rubric sends design, security, behaviour changes, missing
  tests and "anything you are not sure about" to the owner.
- **Fix:** an untrusted edit run (Read, Edit, Write, no shell). The host commits, runs
  `config.checks` in `Sandbox.exec` (slot uid, no secrets, network off, 10 min per step), re-pins,
  and `publishFix` pushes `agent/fix-<pr>-<sha12>` and opens a stacked pull request
  (`src/fix.ts`, `packages/engine/src/publish.ts`). One attempt. Red checks: nothing is pushed.
- **Consent:** the repository switch is the consent for a fix pull request. Fix pull requests do
  not go through PR proposals; they never did.
- **Escalation:** one comment, the `needs-human` label, and an approval ("fix it" / "leave it") in
  the queue (`src/escalate.ts`). A reply on GitHub is ignored.
- **Loop guard and caps:** own heads are skipped (bot id and HMAC mark, or `agent/fix-*`); 10
  reviews and 3 fix runs per pull request, 20 and 5 a day per repository.
- **Invariant (R-09, `docs/security.md`):** an untrusted run never gets a tool that starts a
  process. This design keeps it: the agent never runs checks, the host does.

---

## 2. Decisions

### 2.1 Checks before a fix goes out

**Where the commands come from: the owner declares them per repository, in the app.** The
existing `checks` parameter (at most 5 commands, `githubCheckCommand`) gets a field on the GitHub
screen. Rejected:

- *A file in the repository.* The pull request under review can change it, so the change being
  checked would choose its own checks. `.polvo/` is also stripped from pinned checkouts.
- *Parsing CI workflows.* They need services (this repository's CI starts Postgres), actions,
  secrets and a network. The sandbox has none of them. A partial translation would be wrong
  quietly.

The screen may *suggest* commands (the `build`, `lint`, `typecheck`, `test` scripts of the default
branch's root `package.json`); the owner confirms them. Nothing read from a repository is run
without that.

**Where they run:** `Sandbox.exec`, unchanged: a copy of the committed tree, slot uid, no secrets,
registry-only network for the install, none for the checks.

**Baseline.** The checks run twice: on the reviewed head, then on the fix. The baseline result is
cached per (repository, head, commands) in `gh_checks`, so later rounds on the same head do not
pay again. Per command:

| Baseline | Fix | Meaning | Small fix | Review and fix issues |
| --- | --- | --- | --- | --- |
| green | green | fine | opens ready | lands (2.2) |
| red | green | the fix repaired it | opens ready, says so | lands, says so |
| red | red | was already failing | opens ready, body says "already failing before this fix: `<command>`" | the failure becomes a finding and the fixer gets it (below) |
| green | red | **the fix broke it** | retry, then nothing is pushed | iterate, then draft |

**On red caused by the fix.** The host starts a new edit run on the same checkout (untrusted runs
cannot resume) with the failing command and the last 8 KiB of its redacted output, as marked data.
Attempts per fix: 2 for the small fix, 4 for "Review and fix issues" (`attempts`, ceiling 6).
After the last attempt:

- Small fix: nothing is pushed; a Review entry says which command failed (today's behaviour,
  minus the `needs-human` label).
- Review and fix issues: a **draft** stacked pull request opens, titled as a fix, whose body names
  the failing command. It never lands on the branch directly. It is in the Review page as "Fix did
  not pass its checks".

**No checks declared.** Small fix: the pull request opens as a **draft** that says no checks ran
(today it opens ready). "Review and fix issues" cannot be switched on without at least one check
on an install with a sandbox. Development mode keeps today's rule: no checks, draft.

**Flaky checks.** A command that is green on the baseline and red on the fix is run once more in
a fresh batch before it counts. Green the second time: it passes and the pull request says
"passed on a second run". No per-test quarantine in v1.

**Bounds.** 10 min per command (existing), 30 min per batch (new, enforced by the node through
the abort signal), at most 5 commands. A fix of 4 attempts costs at most 5 batches. The budget
estimate is raised per attempt (`FIX_ESTIMATE_MICROUSD` × attempts) and checked before each one.

**How it shows.** Pull request body: one line per command with baseline and fix result and the
duration. No output is pasted on GitHub. The app's activity row and the Review entry carry the
last lines of the failing output, already redacted by the sandbox, as plain text.

**Not the same as CI.** The sandbox has no database and no network, so suites that need Postgres
are skipped there. Green in the sandbox is "not broken as far as these commands can tell". For
this repository the commands would be `pnpm turbo run build`, `pnpm lint`, `pnpm typecheck`,
`pnpm test`. Untested: whether they fit the slot's limits (`SLOT_LIMITS`: 4 GiB data, 512
processes) and the 10 minutes. That is the first thing to try on the homelab.

### 2.2 How a fix is delivered, and what the switch pre-authorises

Fix pull requests keep bypassing PR proposals: the install option is the standing consent, as it
is today. Putting each fix through the Review page as a proposal would put the owner back in the
loop for every round, which is the opposite of the request. What the option authorises is bound
in code, not in the prompt:

- one repository (the automation's `repo` parameter);
- head `agent/fix-<pr>-<sha12>` only, never forced, never deleted;
- target: the reviewed pull request's own head branch, never the default branch, never a
  protected branch, never a fork;
- `fixRefusal` unchanged: no `.github/`, CI files, hooks, `.npmrc`, `.yarnrc*`, `package.json`
  scripts, sensitive paths; the token still has no Workflows permission;
- never merge, approve, close or request changes.

**New, for "Review and fix issues" only: landing on Polvo's own pull requests.** A stacked fix
needs a merge per round, which the owner did by hand for #4. When all of these hold, the fix
commit is pushed straight onto the pull request's branch instead:

- the pull request was opened by the bot account (`pull.user.id` is the bot's id);
- its head branch matches `polvo/*` or `agent/*` (a branch Polvo's server named);
- the checks are declared and green (table above);
- the push is a fast-forward of exactly one commit on top of the reviewed head. A moved head
  refuses it (`expectHeadSha`, as today).

Everywhere else (a person's pull request, a red or missing check) the fix stays a stacked pull
request. `landFixes: "own_prs" | "same_repo" | "never"` is a parameter; "never" gives stacked pull requests
always. This changes one sentence in `docs/github.md`: Polvo never pushes to *your* branch; it may
add a checked fix commit to a branch it made itself.

Later addition: `landFixes: "same_repo"` ("yolo mode", the owner's choice on the GitHub screen
under "Review and fix issues"). It drops the bot-account, branch-name and `openedByPolvo` rules:
a green fix lands on any same-repository pull request. Still required: green checks, not a fork,
not the default or a protected branch, `expectHeadSha`, one commit, no dependency or lockfile
change (stacked instead). The engine takes `anyBranch: true` on `publishFix` (land mode only) to
push to a branch outside `agent/*`/`polvo/*`. Risk: Polvo pushes onto people's branches; they must
pull before pushing again.

Risk to settle in the build (not verified here): a proposal's chat keeps the local branch as the
source of truth. After a commit lands on the remote branch (by this, or by merging a stacked fix
as with #4), the chat's next update is not a fast-forward. Step S7 covers it.

### 2.3 The second install option

Three presets, one per repository: `review`, `review_fix` (today's, shown as "Fix small things"),
and new `review_resolve`, **"Review and fix issues"**. The GitHub screen replaces the Auto fix
switch with a `@polvo/ui` select: Off, Small things, Everything it can.

"Review and fix issues" differs from the small fix in five ways: the rubric (2.5), the scope of a
fix (all findings that are not questions, over several files, with tests), attempts (4), landing
(2.2), and the answer loop (2.4). It uses a new bundled agent, **Fixer** (`github/fixer`), so the
owner can give fixes a stronger model than reviews. The run profile is the same untrusted edit
profile. Caps for this preset: 3 fix rounds per pull request (`fixPrsPerPr`, ceiling 10), 10
fix runs a day, 10 reviews per pull request.

### 2.4 Answers on the pull request

**The question is a thread.** GitHub can only resolve review threads, so each `needs_human`
finding is posted as its own review comment by the bot: on its line when the line is in the diff,
else on its file, else on the first changed file with "About this pull request as a whole". The
comment holds the question, the options and the one the agent would pick. The `needs-human` label
is added while any question is open and removed when none is.

**The trigger.** A new event, `answered`, on the existing `github.pull_request` trigger. On each
poll, only for pull requests with open questions in `gh_questions`, the plugin reads
`reviewThreads` (GraphQL: `isResolved`, `resolvedBy`, comments with author ids). It still polls;
no webhook, no public address. A question is answered when:

- its thread is resolved, **and**
- `resolvedBy` is in the repository's **answerers**, or the answerers list is empty (anyone).

**Who may answer.** A new parameter, `answerers`: GitHub logins the owner types on the GitHub
screen, resolved to numeric user ids when saved and matched by id (a login can be renamed or
re-registered). **Empty list means anyone (owner's decision, 2026-11-20):** whoever resolves the
thread answers it, and every comment written in the thread after the bot's question is given to
the fixer. GitHub itself lets only the pull request's author and people with write or triage
access resolve a thread, so that is the gate in this mode. The GitHub screen says so in plain
words next to the empty field ("Anyone who can resolve a thread can answer; anyone's comment in
it is read"), and names the stricter option. With a list, only listed people count. Rejected:
`author_association` (OWNER or MEMBER covers a whole organization).

**What the agent is given.** Only comments in that thread written by an answerer (with an empty
list: by anyone) after the bot's question, at most 4000 characters, as JSON between nonce markers, introduced as "the owner's
decision on this finding". Every other comment, the pull request's description included, is left
out of the fix prompt as today. A thread resolved by an answerer with no comment means "drop it":
the question closes and nothing is fixed. A comment without resolving does nothing; the thread's
footer says so. The run stays untrusted: no shell, no network, the same push guard. An answer can
steer the fix; it cannot widen what a fix may touch.

**Dedupe and batching.** The trigger key is `<repo>#<n>@answers:<hash of answered question ids>`.
Answers settle for the trigger's debounce (3 minutes) so several threads resolved in a row make
one run. The fix runs on the pull request's **current** head, not the reviewed one; if the
question's file changed since, the fixer is told the answer may be stale and may leave it.

**Loop limits.** One fix round per batch of answers, counted against `fixPrsPerPr`. A landed fix
commit gets exactly one verifying review (it is the bot's own commit, so today it would be
skipped; the review gate lets it through when the preset is `review_resolve`, counted against
`reviewsPerPr`). A review may not raise again a finding the ledger holds as fixed, decided or
answered for that pull request, unless it names the regression; the ledger's lines go into the
review prompt as data. Hard stop: `fixPrsPerPr` rounds, `reviewsPerPr` reviews, the daily caps,
the space budget, pause. At a stop with findings left, one comment says what is left and the
Review page shows "Fix rounds used".

### 2.5 The `needs-human` rubric

Findings format version 2 (`polvo-findings`), severities `minor | major | needs_human`. For
"Review and fix issues" the review prompt carries this, word for word, and the tests assert it:

A finding is `needs_human` only if **both** hold:

1. It is one of:
   - **Architecture:** it changes or needs a choice about a boundary between packages or
     services, a public API or stored data shape other code depends on, a new dependency or
     piece of infrastructure, or a pattern the rest of the repository would have to follow.
   - **Product:** what a user can see or do, who is allowed to do it, wording of a promise to the
     user, or a user story the description leaves open in a way that changes what gets built.
   - **Guarded:** the right fix needs a file a fix may not touch (CI, hooks, package scripts,
     dependencies, secrets).
2. Nothing in the repository settles it: no existing pattern, document, test or earlier decision
   on this pull request points one way.

Then it must carry `question` (one sentence ending in a question mark), `options` (2 to 4) and
`recommended` (one of them). A `needs_human` without them is invalid output.

Never `needs_human`: a bug, a security bug with a known fix, a missing or wrong test, a failing
check, performance, naming, error handling, a refactor, duplicated code, or "not sure". For
uncertainty the instruction is: read more code, pick the option the repository's own patterns
support, label it `major`, and put the choice and the reason in `decision`.

**What the agent does instead.** Every `major` finding has a `decision` line. The fix pull request
(or the landed commit's comment) has a **Decisions** section: one line per decision, "Chose X over
Y because Z". They are also stored in `gh_runs.findings`, so the next review reads them and the
Review page lists them. The owner disagrees by commenting on that line and resolving: a thread
opened by an answerer on a fix's line is treated as a question already answered.

The small preset keeps version 1's rubric and the approval card.

### 2.6 The review loop, and what the owner sees

```
PR head ──▶ review ──▶ questions? ──▶ threads + label ──▶ (owner answers, resolves) ─┐
              │                                                                      │
              └─▶ fixable findings or red baseline ──▶ fix ◀────────────────────────┘
                                                        │  edit run ▶ commit ▶ checks ▶ (retry ≤ attempts)
                                    green ──▶ land on own PR, or stacked PR
                                    red   ──▶ draft stacked PR
                                                        │
                                              new head ──▶ one verifying review ──▶ …
```

Stop conditions: a review with no findings and no open question (**ready**); caps; budget; pause;
the pull request closed or merged; a fix that changes nothing.

On **ready**, the bot posts one comment ("Reviewed and fixed. N findings fixed, M decisions, checks:
…") and the queue gets an entry. Review page, new entries (kind `github`), all read-only links
out, since Polvo never merges:

| Entry | When | Action |
| --- | --- | --- |
| Ready to merge | review clean, no open question, last checks green | Open on GitHub |
| Question for you | a `needs_human` thread is open | Open the thread |
| Fix to merge | a stacked fix pull request is open (a person's PR) | Open on GitHub |
| Fix did not pass its checks | draft fix after the last attempt | Open, or the run |
| Fix rounds used | a cap stopped the loop with findings left | Open |

Entries close themselves from the poll (merged, closed, resolved, new head).

### 2.7 Security

- **Forks:** unchanged. Review only, never fixed, checks never run, no answer loop.
- **Untrusted run invariant:** unchanged. The fixer has no shell; the host runs checks. Check
  output re-enters a prompt only as marked data, redacted, capped at 8 KiB per command.
- **Checks run the pull request's code.** That is already true today. The sandbox is the
  control: slot uid, no secrets, env built from nothing, network off. The known limit stands (no
  cgroup per check).
- **Secrets in output:** the sandbox has none to leak; its output is redacted anyway and never
  posted to GitHub.
- **Prompt injection through comments:** with a list, only an answerer's comments in the bot's
  own thread reach the fixer, matched by numeric id. With an empty list (anyone), a stranger's
  comment in that thread reaches the fixer once someone with access resolves it; on a public
  repository this is a real steering path, bounded by the untrusted run (no shell, no network),
  the push guard, the checks and the round caps. The screen states it. The thread is found by the bot's id plus the question's
  marker (as R-10). An answerer whose account is taken over can steer a fix inside the push guard;
  that is accepted, the same account can already merge.
- **Token:** still no Workflows permission, so a fix that needs `.github/` becomes a `Guarded`
  question. No new REST permission; GraphQL thread reads use Pull requests: read, and resolving is
  not done by the bot. Unverified against github.com with a fine-grained token; the fake GitHub
  gains a GraphQL endpoint and the first real run must confirm it.
- **No force-push, no delete:** unchanged. Landing is a create-or-fast-forward push with the
  expected old head.
- **A fix can still weaken a check** (edit a test until it passes). The fixer prompt forbids
  deleting or skipping tests to get green; the verifying review is told to flag removed or
  loosened assertions as `major`. It lowers the odds; the owner's final look is the control.

### 2.8 Migration

- Existing installs keep their automation and its key (`github/review-prs`,
  `github/review-fix-prs`). Nothing is switched to the new preset by itself.
- `github/review-fix-prs` goes to bundle version 2 (baseline, one retry, draft when no checks).
  The node code changes behaviour for every instance at deploy; the graph change reaches an
  instance through the existing "update available" path (`packages/automations/src/bundles.ts`).
  Edited ("custom") automations keep their graph and get the node behaviour.
- `findings` version 1 rows stay readable; the parser accepts 1 and 2.
- `githubRepoSettings.autoFix` stays in the DTO for one release, derived from the new `fixMode`.
- One visible change for current users: with no checks declared, a small fix opens as a draft.
  The changelog says so and the GitHub screen prompts for checks.

---

## 3. Changes, by file

**Shared** (`packages/shared/src/github.ts`)
- `GITHUB_PR_EVENTS` + `answered`; payload + `questionIds` (optional).
- `GITHUB_PRESETS` + `review_resolve`; `GITHUB_BUNDLE_KEYS` + `fixer`, `reviewResolvePrs`.
- `githubFindingsSchema` version 2: `major`, `question`, `options`, `recommended`, `decision`.
- `githubReviewNodeConfig` + `rubric: "standard" | "autonomous"`.
- `githubFixNodeConfig`: `findings` + `all`, `answered`; + `attempts`, `landFixes`,
  `noChecks: "draft" | "refuse"`; optional `headSha`, `questionIds`.
- `githubAutomationParams` + `answerers` (ids and logins), `landFixes`.
- `githubRepoSettingsSchema` + `fixMode: "off" | "small" | "all"`, `answerers`.
- Run reasons + `checks_baseline_red`, `attempts_used`, `rounds_used`; states unchanged.

**DB** (`packages/db/src/schema/github.ts`, `packages/db/drizzle/tenant/0016_github_autofix.sql`)
- `gh_questions`: id, full_name, pr_number, review_run_id, finding_index, thread_id, comment_id,
  state (`asked | answered | dropped | fixed | stale`), answer, answered_by, asked_at, answered_at.
- `gh_checks`: full_name, head_sha, commands_hash, results (json: command, exit, timed out,
  duration, tail), ran_at. Primary key on the first three.
- `gh_runs` + `attempts`, `checks` (json), `delivered` (`stacked | landed | draft`).
- `gh_prs` + `open_questions`, `ready_sha`.

**Plugin** (`packages/plugins/github/src/`)
- `checks.ts` (new): baseline, compare, flaky retry, batch bound; moved out of `fix.ts`.
- `fix.ts`: attempts loop (new run per attempt, `idempotencyKey` suffixed by attempt), scopes
  `all` and `answered`, delivery choice, Decisions.
- `questions.ts` (new): post threads, label on and off, read threads, match answerers.
- `api.ts`: `reviewComment` (line and file level), `reviewThreads` (GraphQL), `user(login)`.
- `trigger.ts`: `answered` event, polled only when `open_questions > 0`.
- `review.ts`: rubric switch, ledger lines in the prompt, the one verifying review of a landed fix.
- `prompt.ts`: rubric text of 2.5, check output block, answer block, "do not weaken tests".
- `markdown.ts`: checks table, Decisions, question comment, ready comment.
- `bundle.ts`: Fixer agent, `github/review-resolve-prs` graph, version 2 of the small one.
- `control.ts`: `questions(space)`, `ready(space)` for the queue.
- `testing/fake-github.ts`: review threads, resolve, GraphQL endpoint.

**Engine** (`packages/engine/src/publish.ts`, `packages/kernel/src/services.ts`)
- `publishFix` + `mode: "stacked" | "land"`; `land` pushes the fix commit to `base` as a
  fast-forward with the expected head, behind the same `fixRefusal`, and only to `polvo/*` or
  `agent/*` (`packages/workspaces/src/remote.ts`, `assertRemoteBranch`).
- `packages/engine/src/queue/github.ts` (new): the entries of 2.6, read from `GitHubControl`.

**API and web**
- `apps/api/src/routes/github.ts`: `fixMode`, `checks`, `answerers` in `PATCH repos/:owner/:repo`;
  logins resolved to ids there; `applySwitches` knows the third key.
- `apps/web/src/routes/settings/GithubRepos.tsx`: fix mode select, Checks field (lines, with
  suggestions), Answerers field; the reasons a mode is greyed out.
- `apps/web/src/routes/review/`: the `github` entry kind. `apps/web/src/mock/` fixtures to match.

**Docs** (after verify): `docs/github.md`, `docs/security.md`, the plugin README, `CHANGELOG.md`.

---

## 4. v1 scope vs later

v1: everything above.

Later: answering a question inside the app (the owner is authenticated there, which is stronger
than a GitHub id; the bot would post the answer and resolve the thread); reading GitHub's own
check runs on the pull request's head and feeding red CI to the fixer (needs Checks: read on the
token); a database in the sandbox; per-test flake quarantine; webhooks.

---

## 5. Decomposition (at most 2 implementers at once)

| Step | What | Depends on | Acceptance |
| --- | --- | --- | --- |
| **S1** | Shared schemas and DB migration 0016 (section 3, Shared and DB) | none | Schemas parse old and new shapes; version 1 findings still parse; migration applies to a tenant with rows; `pnpm --filter @polvo/shared test`, `--filter @polvo/db test` green |
| **S2** | Checks: `checks.ts`, baseline cache, comparison table, flaky retry, attempts loop in `fix.ts`, draft when none declared | S1 | With the fake sandbox: each row of the 2.1 table gives the stated outcome for both presets; red-by-fix retries exactly `attempts` times then stops; baseline is run once per head; the PR body lists each command with both results; no output text reaches a GitHub call |
| **S3** | Rubric and findings v2: `prompt.ts`, `findings.ts`, `review.ts` rubric switch, ledger lines in the prompt, Fixer agent | S1 | The autonomous prompt contains the 2.5 text; a `needs_human` without `question`, `options`, `recommended` is `invalid_output`; `major` findings require `decision`; standard rubric output is unchanged byte for byte |
| **S4** | Questions and answers: `api.ts` additions, fake GitHub threads and GraphQL, `questions.ts`, `answered` event in `trigger.ts`, fix scope `answered` | S2, S3 | One thread per question, found again by bot id and marker; with a list: resolved by an answerer fires once, resolved by anyone else never fires, a non-answerer's comment never appears in a prompt; with an empty list: any resolver fires once and every comment after the question is given, inside the same markers and length cap; resolved with no comment drops the question and runs nothing; two threads resolved inside the debounce make one run; label added and removed |
| **S5** | Landing: `publishFix` `land` mode, guards, the one verifying review, round caps | S2 | Lands only when bot-opened, `polvo/*` or `agent/*`, checks green; a moved head, a person's PR, a fork, a protected or default branch, a CI path each fall back or refuse as stated; never a forced push (asserted on the fake's received refs); the landed head gets exactly one review; the loop stops at `fixPrsPerPr` |
| **S6** | Preset, API, GitHub screen: bundle graph `github/review-resolve-prs`, `applySwitches`, repo DTO, select, Checks and Answerers fields | S3 (bundle), S4 and S5 for the full graph | Switching modes installs and enables the right automation and disables the other; "Everything it can" is refused without a check; an empty Answerers field is allowed and shows the "anyone" notice; an existing `review_fix` install is untouched after deploy; screen checked in light and dark with `agent-browser` |
| **S7** | Review page entries and the ready comment; proposal chats whose remote branch moved | S4, S5 | Each row of the 2.6 table appears and closes from the poll; the queue count includes them; a proposal chat whose remote branch gained a commit says so and offers the sync, and its next update is not a refused push |
| **S8** | Nebula: QA and security review against sections 2.2, 2.4, 2.7; live run on the homelab with the real commands of this repository | S6, S7 | Findings fixed or accepted in writing; the four commands run inside the slot limits or the limits are changed and recorded; one real pull request goes review, fix, land, ready |
| **S9** | Rosetta: docs | S8 | Every command, path and setting in the docs exists in the code |

Edges and parallelism:

- S1 first, alone.
- **S2 ‖ S3.** S2 owns `fix.ts`, `checks.ts`, `markdown.ts` (checks table). S3 owns `prompt.ts`,
  `findings.ts`, `review.ts`, `bundle.ts` (agents). Collision: `prompt.ts` (S2 adds the check
  output block to the fix prompt). Rule: S3 owns the file; S2 adds its block in a separate
  exported function in `checks.ts` and S3 calls it.
- **S4 ‖ S5** after S2 and S3. Both touch `fix.ts` (S4: scope `answered`; S5: delivery). Use
  worktrees and merge S5 first; if in doubt, serialize S5 then S4. `review.ts` is S5's
  (verifying review); `trigger.ts`, `api.ts`, `questions.ts`, the fake are S4's.
- **S6 ‖ S7** after S4 and S5. S6: `bundle.ts`, `apps/api/src/routes/github.ts`, settings screens.
  S7: `packages/engine/src/queue/`, `control.ts`, `apps/web/src/routes/review/`, proposals. No
  shared file except `apps/web/src/mock/fixtures/github.ts`: S6 owns it, S7 adds a new fixture
  file.
- S8 then S9, serial.

Separate, small, outside this flow: the CI lint scope of 1.1 and the failing chat-count test on #3.

---

## 6. Risks and test surface

- **Retries start over (found in S2).** The design said a retry is a new edit run on the same
  checkout. The engine does not allow it: an untrusted session takes no second run, and a run
  pins only a sha it can fetch. So each retry starts from the reviewed head with the failing
  output in the prompt, and the fixer redoes its edits. Accepted for v1; it costs more per retry.

- **Sandbox fit.** The monorepo's build, lint and tests may not fit 4 GiB and 10 minutes, and
  turbo may want a network. If they do not fit, the feature is switched on with checks that
  cannot pass. Try it first (S8 can be pulled forward as a spike beside S1).
- **Cost.** Four attempts, each a full run plus two check batches, on up to 3 rounds per pull
  request. The caps bound it; the defaults should be watched on the first week's ledger.
- **Review and fix ping-pong.** Bounded by rounds and by the "do not raise again" rule, which
  rests on a prompt. The caps are the real stop.
- **Landing changes a promise** ("never pushes to your branch"). Guarded by bot-opened plus
  server-named branch. Test the negative cases hardest.
- **GraphQL with a fine-grained token** is not tried against github.com.
- **Proposal chats and a moved remote branch** (2.2): not verified; S7.
- **Must not break:** fork refusal (twice), `fixRefusal`, the loop guard's mark check, the
  standard rubric and its approval card, daily and per-PR caps taken in one transaction, pause.

---

## 7. Open questions for the owner

1. **Land fixes directly on pull requests Polvo opened itself** (2.2)? Recommended: yes, for
   "Review and fix issues" only, with green checks. Otherwise every round needs a merge by hand.
2. **Who may answer?** Decided: a list you type on the GitHub screen; an empty list means anyone.
3. **Small fix with no checks declared opens as a draft** from now on? Recommended: yes.
4. **After the last failed attempt, open a draft fix** (aggressive preset) or open nothing?
   Recommended: draft, so the work is not lost and the failure is stated.
5. **Answer inside the app as well** as on GitHub? Recommended: later; v1 links from the Review
   page to the thread.
