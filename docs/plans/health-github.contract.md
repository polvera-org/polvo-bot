# GitHub plugin contract

Step `contract` of `docs/plans/health-github.flow.yaml`. Author: Turing. Status: PROVISIONAL until the `design` step. `design` may move file ownership, but it changes a shape here only by editing this file and `packages/shared/src/github.ts` together.

The DTOs are in `packages/shared/src/github.ts` and exported from `@polvo/shared`. This document covers what a type file cannot show: the routes, the rules, the kernel gaps, the fix flow, the findings format and the mock scenarios.

Owner decisions, 2026-11-10, built into everything below:

1. **Identity.** A bot machine-user account owns the token. Loop prevention matches that account's numeric user id. The connection shows the bot's login and avatar.
2. **Fixes** go on stacked PRs only, on the branch `agent/fix-<pr>-<sha12>`.
3. **Harness.** Each repo picks its own: `harness: "claude" | "cursor"`, default `claude`. The caps are also per repo and editable: by default 20 reviews and 5 fix runs per repo per day.
4. **Migrations** are allowed, forward-only.

Every claim about the existing code below was checked against this worktree (`feat/contract`, cut at `89222f0`). The file and line references are to that tree.

---

## 1. HTTP routes

**Style.** These follow `apps/api/src/routes/plugins.ts`:

- `/api/...` paths;
- space-scoped through the `x-space-id` guard, read with `spaceOf(req)`;
- fastify-zod schemas for params, body and response;
- errors as `ApiErrorBody` (`packages/shared/src/errors.ts`).

The web client calls the same paths without `/api`: `request("/plugins/github/...")`, as `apps/web/src/api/plugins.ts` does.

**Placement.**

- **Route module:** `apps/api/src/routes/github.ts`, registered in `app.ts` next to `pluginRoutes`.
- **Plugin access:** routes never reach the plugin's internals. The plugin provides a process-wide service in `load(host)`, through `host.services.provide(GitHubControl, impl)`. The key `GitHubControl` is exported from `@polvo/plugin-github`.
- **Precedent:** `apps/api` already imports plugin packages directly (`plugins/facts.ts` imports from `@polvo/plugin-slack` and `@polvo/plugin-research`).
- **Plugin switched off:** every method takes the `SpaceRef` and throws when the plugin is not enabled in that space. The route maps that to `409 conflict`, "Switch on the GitHub plugin first."
- **File ownership:** for `design` to assign. Recommendation: `github-review` owns `routes/github.ts`, and `kernel` owns the one line in `app.ts`.

**Enabling, the generic token field, plugin-wide caps.** These keep using the existing generic routes:

- `GET/PATCH /api/plugins/github`;
- `POST /api/plugins/github/health`.

The manifest declares:

- a secret field `token` (`credentialType: "token"`);
- number fields for the plugin-wide caps in `GITHUB_PLUGIN_CAP_DEFAULTS`.

Static segments beat params in both routers (fastify, and the mock `RouteTable`). So `/api/plugins/github/repos` does not collide with `/api/plugins/:id`.

| Method | Path | Body / query | 200 response | Notes |
| --- | --- | --- | --- | --- |
| GET | `/api/plugins/github/overview` | none | `githubOverviewSchema` | Connection, limits and the global pause. One request when the screen opens. |
| GET | `/api/plugins/github/connection` | none | `githubConnectionSchema` | Cached. Re-checked at most every 10 min, or on POST. |
| POST | `/api/plugins/github/connection` | `githubConnectInput` | `githubConnectionSchema` | Checks the token against GitHub (`GET /user`, plus expiry and permission probes) **before** saving it. On `invalid` it saves nothing and returns `400 validation_error`, with `issues: [{ key: "token", message }]`. On success it stores the token through `deps.credentials.setSlot(space, { pluginId: "github", slot: "token", … })`, the same slot as the generic field. Audited `github.connect`. |
| POST | `/api/plugins/github/connection/check` | none | `githubConnectionSchema` | Re-checks now. |
| DELETE | `/api/plugins/github/connection` | none | `githubConnectionSchema` (`status: "missing"`) | Runs `clearSlot`. Pollers stop. Runs in flight finish, but post nothing. |
| GET | `/api/plugins/github/repos` | none | `githubRepoListSchema` | The token's repos (`GET /user/repos`, paged, cap 500), joined with the stored settings. `409` when the token is `missing`, `invalid` or `expired`. |
| PATCH | `/api/plugins/github/repos/:owner/:repo` | `githubRepoPatch` | `githubRepoSchema` | Toggles, `harness`, caps, `checks`. The rules are in §2.1. The first switch-on creates the managed workspace (gap G3). `404` when the token cannot see the repo. Audited `github.repo.update`. |
| POST | `/api/plugins/github/repos/:owner/:repo/pause` | `githubPauseInput` | `githubRepoSchema` | Per-repo pause. |
| POST | `/api/plugins/github/pause` | `githubPauseInput` | `githubOverviewSchema` | Pauses or resumes every repo. The per-repo flags are kept. |
| GET | `/api/plugins/github/runs` | query `githubRunListQuery` | `githubRunPageSchema` | Newest first, with a cursor. |
| GET | `/api/plugins/github/runs/:id` | none | `githubRunSchema` | |
| POST | `/api/plugins/github/runs` | `githubRerunInput` | `githubRunSchema` (201, `queued`) | A manual rerun. `409` when it is a fix and the PR is from a fork, or Auto fix is off. `429 rate_limited` when the repo's daily cap is used up. |
| GET | `/api/plugins/github/limits` | none | `githubLimitsSchema` | |

**Params:**

- `:owner` matches `GITHUB_OWNER_RE` and `:repo` matches `GITHUB_REPO_RE`;
- `:id` is a uuid;
- anything else is a `404`.

**Mock only:** `POST /plugins/github/demo { scenario }` follows the existing `/plugins/:id/demo` pattern (see §8).

### 1.1 Live state: no SSE

The app has exactly one SSE stream: a run's log, `GET /api/runs/:id/events` (`apps/api/src/routes/runs.ts:52`, `apps/web/src/api/sse.ts`). There is no space-wide event stream, and this round adds none.

The UI polls with React Query, following `apps/web/src/api/automations.ts:160–171`:

- **Runs:** `refetchInterval: 2000` while any listed run is `queued` or `running`, otherwise `false`.
- **Overview, repos, limits:** `refetchInterval: 30_000` while the screen is open.
- **Run logs:** "Open the run" links to the session (`links.sessionId`). The existing run SSE plays it there.

The server still emits kernel events, for other plugins (Slack) and for the audit:

```ts
declare module "@polvo/kernel" {
  interface KernelEvents {
    "github.run.changed": { spaceId: string; runId: string; repo: string; prNumber: number; state: GithubRunState };
  }
}
```

`KernelEvents` allows declaration merging (`packages/kernel/src/kernel.ts:50`). Write the row first, then emit.

---

## 2. State rules

### 2.1 Repo settings

- `autoFix` needs `autoReview`:
  - a patch with `autoFix: true` that leaves `autoReview` false is a `400`;
  - turning `autoReview` off also turns `autoFix` off (`applyGithubRepoPatch`).
- `autoFix: true` also needs `contents: write` on the token:
  - when it's missing, the patch is a `409` with a fix line;
  - the connection shows `insufficient_scopes`, with `missing: [{ permission: "contents", access: "write" }]`.
- Review needs `pull_requests: write` and `metadata: read`. `contents: read` comes with them.
- An `archived` repo cannot be switched on (`409`).
- `harness` is `"claude" | "cursor"`, default `"claude"`:
  - it is passed as `StartRunInput.harness` for both review and fix runs on the repo;
  - when that harness's plugin is off in the space, the run fails with `harness_error` and a message saying which plugin to switch on.
- `reviewsPerDay` (default 20, max 500) and `fixesPerDay` (default 5, max 100) are per repo, per day in the space's time zone.
- `fixesPerDay` counts fix *runs*, whatever their outcome.
- `paused` stops polling and queuing for the repo. Runs in flight finish.
- The global pause overrides every repo without changing their flags.

### 2.2 PR rules

- **Fork PRs are never fixed.** A PR is from a fork when `head.repo.full_name !== base.repo.full_name`, or when `head.repo` is null (a deleted fork).
  - Fork PRs are only reviewed.
  - Their declared checks are never run.
  - A fix request on one ends `skipped/fork`. The schema refuses `kind: "fix"` with `fromFork: true`.
- **Loops.** A head commit is the bot's own when either:
  - its committer or author GitHub id equals the bot's `userId`;
  - its message has the trailer `Polvo-Run: <runId>`.

  Then the review ends `skipped/own_commit`. A PR whose head branch matches `GITHUB_FIX_BRANCH_RE` is never reviewed at all, so no run row is created for it. The bot's own reviews are recognised by the reviewer id plus the body marker `<!-- polvo:review run=<id> -->`, never by name.
- **At most once per head.** There is a unique `(repo, prNumber, headSha, kind, trigger <> 'rerun')`. A second poll creates nothing.
- **Debounce.** A head is queued only once it is `debounceMinutes` old, measured from when the plugin first saw it.
- **Per-PR caps.** At most `reviewsPerPr` reviews and `fixPrsPerPr` fix PRs. Past either cap, the run ends `skipped/pr_cap`.
- **Draft PRs** are skipped (`skipped/draft`) until they're marked ready.
- **Stale head.** When the head moves while a run is queued or running:
  - a review still posts, pinned to its `commit_id`, because GitHub anchors the review to the old commit;
  - a fix is thrown away and ends `skipped/stale_head`.

### 2.3 Run state machine

```
            ┌──────────── skipped (own_commit|fork|duplicate|stale_head|paused|daily_cap|pr_cap|budget|draft|too_large)
            │
 queued ────┼──▶ running ──┬──▶ posted      (review: findings posted, nothing escalated, nothing to fix)
            │              ├──▶ escalated   (review: ≥1 needs_human  |  fix: checks_failed | fix_refused)
            │              ├──▶ fixed       (fix: stacked PR opened)
            │              ├──▶ skipped     (stale_head, budget)
            │              └──▶ failed      (checkout_failed|harness_error|invalid_output|post_failed|push_failed|token_problem)
            └──▶ failed (token_problem)
```

- **Terminal states:** `posted`, `fixed`, `escalated`, `skipped`, `failed`. A terminal row is never changed again.
- **Reasons belong to states.** `reason` belongs to its state's list in `GITHUB_RUN_REASONS`. `posted` and `fixed` have `reason: null`.
- **A review with both kinds of finding.** It ends `escalated`. When Auto fix is on, the review also queues one fix run for the minor findings (`reviewRunId` points back).
- **What an escalation approval does:**
  - **approve** queues a fix run with `trigger: "approval"` for the needs-human findings of that review;
  - **deny** records the decision, and nothing else runs.

  Either way the review run stays `escalated`. The fix run is a new row.
- **Restarts.** On boot or re-enable, `running` rows whose harness run is finished are settled from `Runs.wait(…, { timeoutMs: 0 })`. `queued` rows are kept. That makes the run list safe to repeat.

---

## 3. Kernel gaps (owned by the `kernel` step)

All of these are additive, except G6, which breaks every plugin and is listed as breaking. The signatures are the target. `design` may rename them, but must keep the semantics.

### G1. `Origin` kind `plugin`

`packages/kernel/src/services.ts:19` today:

```ts
export type Origin = owner | channel | automation | delegation;
```

Add:

```ts
| { kind: "plugin"; pluginId: string; /** Plugin-defined, stable: "github:review:<runRowId>". */ ref: string }
```

Also add to `Author` (`types.ts`):

```ts
| { kind: "plugin"; pluginId: string }
```

That gives messages and audit rows an honest actor instead of `system`.

**Database changes (forward-only migration, tenant):**

- `ORIGIN_KINDS`, `schema/tenant.ts:87`, gains `"plugin"`. It feeds `sessions_origin_kind_check`.
- `APPROVAL_ORIGINS`, `:121`, gains `"plugin"`. It feeds `approvals_origin_kind_check`.
- `AUTHOR_KINDS`, `:66`, and `ACTOR_KINDS`, `:166`, gain `"plugin"`.

**Engine mappings that must handle the new kind** (TypeScript exhaustiveness will flag them):

- `authorOf` in `engine/src/runs/runner.ts:265`, mapped to `{ kind: "plugin", ref: pluginId }`;
- `authorRow` in `engine/src/sessions/service.ts:25`;
- `actorOf` in `engine/src/audit/index.ts:24`;
- the approval `originKind` mapping in `engine/src/approvals/service.ts:294`, which today collapses everything that isn't automation or session_action into `"run"`;
- `threads/service.ts:238`.

**Billing:**

- A plugin-origin run is an ordinary run. Its cost lands on the run row and counts toward the agent's week and the space's week, as any run does (`BudgetService.check` with `agentId`).
- Spend that isn't a run, such as GitHub API calls, is free. No new `SPEND_KINDS` entry is needed.
- A plugin-origin session gets `kind: "chat"`.
- It's created outside any thread unless `threadId` is set. The GitHub plugin sets no `threadId`, and posts its summary to the Reviewer's agent thread itself (`Sessions.agentThread` + `post`).
- Who may use it: the kernel refuses `Runs.start` and `Approvals.request` with `origin.kind === "plugin"` unless `origin.pluginId === ctx.pluginId`. To make that possible, the services handed to a plugin's `SpaceContext` are wrapped per plugin.

### G2. Starting a harness run, and the bundled Reviewer agent

The plugin calls the existing `Runs.start(space, StartRunInput)` (`services.ts:43`) with:

```ts
{
  agentId,                       // from BundledAgents.ensure (below)
  prompt,                        // host-built, see §5
  origin: { kind: "plugin", pluginId: "github", ref: `github:review:${row.id}` },
  harness: repoSettings.harness, // "claude" | "cursor"
  checkout: { … },               // G3; replaces workspaceId for these runs
  title: `Review ${repo}#${pr}`,
  idempotencyKey: `github:${row.id}`,
}
```

**The agent.** The plugin's `bundle.agents` holds `github/reviewer`, named "Reviewer":

- it has no tools (`tools: []`) and no skills;
- `directChat: false`;
- its instructions demand the findings block of §6.

A bundled agent is only installed with an automation today:

- `installOnEnable` exists only on `BundledAutomation` (`points/bundle.ts:48`);
- `Market.bundleDeps` in `apps/api/src/market/service.ts:257` installs an automation's agents.

Add a kernel service, provided by `apps/api` on top of `market.bundleDeps`:

```ts
export const BundledAgents = serviceKey<BundledAgentService>("bundled-agents");
export interface BundledAgentService {
  /** Installs the plugin's bundled agent into the space if it is not there; returns its id. Idempotent (agents_source_uq). */
  ensure(space: SpaceRef, q: { pluginId: string; key: string }): Promise<{ agentId: string }>;
}
```

The owner may edit the installed Reviewer afterwards (model, instructions); the copy is ordinary content. The per-repo `harness` overrides the agent's own harness through `StartRunInput.harness`. A deleted Reviewer is re-installed on the next `ensure`.

### G3. A PR checkout as a short-lived, read-only workspace

Today `Runs.start` takes `workspaceId`. The engine then makes a fresh `agent/<slug>` branch off the workspace's base branch (`workspaces.ts:740`, `createCheckout`). There is no way to check out a PR head, and no way to start from an arbitrary commit. `updateBase` explicitly excludes `refs/heads/agent/*` (`workspaces.ts:714`), and `refs/pull/*` is never fetched.

**(a) Managed workspaces.** A plugin can't create a workspace today: there is no service. Add:

```ts
export const ManagedWorkspaces = serviceKey<ManagedWorkspaceService>("managed-workspaces");
export interface ManagedWorkspaceService {
  /** One workspace per (pluginId, key). Clone and push credentials point at the plugin's secret slot's credential row. Network off. */
  ensure(space: SpaceRef, q: { pluginId: string; key: string; name: string; cloneUrl: string; credentialSlot: string }): Promise<{ workspaceId: string }>;
  remove(space: SpaceRef, q: { pluginId: string; key: string }): Promise<void>;
}
```

- **Migration:** `workspaces` gains `managed_by_plugin text null` and `managed_key text null`, with a unique index on them where they're not null.
- **The managed workspace:**
  - its name is `github: <owner/repo>`;
  - its `cloneUrl` is `https://github.com/<owner>/<repo>.git`;
  - `cloneCredentialId` and `pushCredentialId` both point to the `credentials` row of the plugin's `token` slot (`credentials_plugin_slot_uq`). Plugin slot credentials are ordinary `credentials` rows, `schema/tenant.ts:439–449`.
- **The workspaces screen** lists these workspaces as managed: read-only, removed by the plugin. `WorkspaceDto` gains `managedBy: string | null`, and that addition belongs to the `kernel` step.

**(b) Pinned checkout.** `StartRunInput` gains the following. It's mutually exclusive with `threadId`, `sessionId` and `workspaceId`.

```ts
checkout?: {
  workspaceId: string;
  /** Fetched host-side into the mirror as refs/polvo/pin/<n> (never refs/heads/*). e.g. "refs/pull/42/head". */
  fetchRef: string;
  /** Must equal the fetched tip, else the start throws EngineError("conflict", "stale") → run `skipped/stale_head`. */
  sha: string;
  mode: "read" | "edit";
  /** mode "edit" only: the new branch at `sha`. Must match AGENT_BRANCH_RE (paths.ts:123). */
  branch?: string;
}
```

`Workspaces` gains one method, `createPinnedCheckout({ mirrorPath, checkoutPath, fetchRef, sha, branch | null, runAs, auth })`. It works like this:

1. fetch `fetchRef` through `withRemoteEnv`, on the host side;
2. verify the sha;
3. for `edit`, create `refs/heads/<branch>` at `sha` in the mirror;
4. `clone --shared` as today.

`mode: "read"` means all of the following:

- `RunRequest.permission: "read"`. The type exists (`points/harness.ts:96`), but the engine hard-codes `"edit"` today (`runner.ts:512`, `:807`), so both adapters must honour it.
- `network: false`. The egress policy allows only the model API.
- `RunRequest.env` holds no secret, as for every run (HAR-2).
- The checkout has no remote URL and no credential helper. `clone --shared` from the local mirror already leaves `origin` as the mirror path. Add `git config --unset-all credential.helper` and `remote.origin.url = /dev/null`.
- The session is **ephemeral**: when its run ends, the checkout is removed and the session is marked read-only, the same way as DEL-7 for helpers (`delegation.ts:495`). The run log stays for the activity link.
- A `read` checkout can never be pushed. `push` refuses any session whose checkout came from `mode: "read"`.

`mode: "edit"` is for the fix run:

- permission `edit`, network off, no secret;
- the branch is `agent/fix-<pr>-<sha12>`;
- the plugin pushes the result itself through G8. It's never pushed by the session-action PR flow.

### G4. Pollers and jobs

Add to `SpaceContext`:

```ts
jobs: JobRegistrar;

export interface JobRegistrar {
  /** Kernel-owned repeating work for this (space, plugin). Disposed on disable/reconfigure/closeSpace. */
  poller(spec: PollerSpec): Disposable;
  /** One-off background work with the same isolation (timeout, error boundary, single-flight by key). */
  run(key: string, fn: (signal: AbortSignal) => Promise<void>, opts?: { timeoutMs?: number }): void;
}

export interface PollerSpec {
  /** Unique within the plugin's scope. */
  id: string;
  intervalMs: number;            // min 15_000
  /** ±fraction of intervalMs, default 0.2. Also staggers the first tick across pollers. */
  jitter?: number;
  backoff?: { baseMs: number; maxMs: number; factor?: number }; // on throw; reset on success
  timeoutMs?: number;            // per tick, default intervalMs; the tick's signal aborts
  /** The tick may return a hint: GitHub's Retry-After / X-RateLimit-Reset. */
  tick(signal: AbortSignal, info: { lastRunAt: Date | null; overdueBy: number }): Promise<void | { nextInMs?: number }>;
}
```

**Guarantees** (the conformance suite proves them):

- **Single-flight** per (space, plugin, id): a tick never overlaps the previous one.
- **Stopped** on disable, reconfigure (the scope is rebuilt) and `closeSpace`. No timers survive.
- **Every timer is `unref`'d.**
- **Safe to repeat after sleep.** Timers are wall-clock checked. After a suspend, at most one catch-up tick fires, with `overdueBy` set. Ticks are never replayed one per missed interval.
- **Errors** are caught, logged with the plugin id, and fed to backoff. A tick that hangs past `timeoutMs` is aborted and counted as an error.
- **Health.** After 3 failed ticks in a row the plugin's health becomes `degraded`, with the last error. Plugin-system hardening item 1 depends on this.

The GitHub plugin registers:

- **One poller per switched-on, unpaused repo** (`github:poll:<owner/repo>`), every 60 s with 0.3 jitter. It uses ETag `If-None-Match` on `GET /repos/{o}/{r}/pulls?state=open`. A `304` doesn't count against the rate limit.
- **One `github:dispatch` poller** every 15 s. It drains `queued` rows up to `concurrentRuns`. After a wake-up it queues at most `catchUpPerRepo` PRs per repo, newest head first.

### G5. Approvals with a plugin origin

`Approvals.request(space, draft)` is used with `draft.origin = { kind: "plugin", pluginId, ref }`:

- **Shown** as any other approval: card, inbox and Slack, through the existing `approval.requested` flow.
- **Stored with** `origin_kind = 'plugin'` (G1). `binding` holds `{ repo, prNumber, headSha, reviewRunId, findingIds }`.
- **Executed by the plugin**, not the host:
  - it subscribes to `approval.resolved` on `ctx.events`, which is already space-filtered (`plugin.ts:89`);
  - it acts only when `approval.origin.kind === "plugin" && approval.origin.pluginId === ctx.pluginId`.
- **New `ApprovalService.consume`.** The engine's internal one already exists (`engine/src/approvals/service.ts:92`, repo `consumeApproval`). The kernel's interface (`services.ts:146`) gains:

  ```ts
  consume(space: SpaceRef, approvalId: string, match: { originRef?: string }): Promise<Approval | null>;
  ```

  The plugin calls it before acting, so a fix runs at most once per approval, even across restarts. The `originRef` match needs `approvals.origin_ref text null` (migration) or a match on `binding->>'reviewRunId'`. `design` picks one.
- **Expiry:** `expiresInMs = 7 days`. On expiry the review stays `escalated`, and the GitHub comment stays.

### G6. Manifest `apiVersion` (breaking)

- `PluginManifest` gains `apiVersion: 1` (required).
- `KERNEL_API_VERSIONS = [1] as const`.
- `validateManifest` (`runtime/kernel.ts:61`) refuses a missing or unknown version with `invalid_manifest`, "plugin "x" targets host API v2; this polvo understands v1".
- The four existing plugins (claude, cursor, research, slack) are updated in the same step.
- The shared `pluginManifestSchema` gains `apiVersion: z.number().int()` for display. That change belongs to the `kernel` step, which owns that edit to `packages/shared/src/plugins.ts`.

### G7. The plugin's own state

Research's pattern:

- tables defined in `packages/db/src/schema/research.ts` (`rs_*`);
- exported as `@polvo/db/research` (`packages/db/package.json` `exports["./research"]`);
- migrated with every space's schema (`drizzle-tenant.config.ts` lists it);
- accessed through a `Store` with `withSpaceDb` (`plugins/research/src/store/db.ts`).

GitHub copies this exactly: `packages/db/src/schema/github.ts`, `repos/github.ts`, `src/github.ts`, the export `@polvo/db/github`, and a forward-only tenant migration. The tables:

| Table | Key | Holds |
| --- | --- | --- |
| `gh_repos` | `full_name` | `GithubRepoSettings` columns, `workspace_id`, `etag`, `last_poll_at/outcome/message/open_prs`, `next_poll_at`. |
| `gh_prs` | `(full_name, number)` | `head_sha`, `head_ref`, `from_fork`, `draft`, `first_seen_head_at`, `last_reviewed_sha`, `reviews`, `fix_prs`, `closed_at`. |
| `gh_runs` | `id uuid` | Everything in `GithubRunDto`, plus `run_id` (kernel run) and `findings jsonb` (the parsed `GithubFindings`). Unique `(full_name, pr_number, head_sha, kind) where trigger <> 'rerun'`. |
| `gh_daily` | `(full_name, day)` | `reviews`, `fixes`. It's incremented in the same transaction that moves a run to `running`, and that's where the cap is checked. |
| `gh_identity` | singleton | `user_id`, `login`, `avatar_url`, `expires_at`, `scopes jsonb`, `checked_at`. A cache of the connection; the token itself is only in `credentials`. |

The global pause is a manifest toggle field in the plugin `config` (`paused`, default false), set through `/api/plugins/github/pause`. Saving it rebuilds the scope, which stops the pollers. That's the intended behaviour.

### G8. Pushing and opening the fix PR from a plugin

`Workspaces.push` and `openPr` exist, but only the engine can reach them, through session actions (`engine/src/sessions/actions.ts:377`). Add to `ManagedWorkspaceService`:

```ts
/** Pushes the session's agent/* branch with the workspace's push credential and opens a PR into `base`. Same guards as push(): agent/* only, never forced, never CI config, at least one commit. */
publishFix(space: SpaceRef, q: { sessionId: string; base: string; title: string; body: string; expectHeadSha: string }): Promise<{ prUrl: string | null; prNumber: number | null; pushedSha: string }>;
```

`base` is the PR's head ref name. `assertPushable(branch, base)` (`remote.ts`) only checks the *pushed* branch, so a base like `feature/x` is fine. `expectHeadSha` is the pin of §4.

---

## 4. Fix flow

**Preconditions:** all of these must hold, or the run is skipped with the given reason.

| Condition | Reason when it fails |
| --- | --- |
| `autoFix` on (or `trigger: "approval"`) | `paused` if paused |
| Same-repo PR | `fork` |
| `fixesPerDay` not used up | `daily_cap` |
| `fix_prs < fixPrsPerPr` | `pr_cap` |
| Token has `contents: write` | `failed/token_problem` |

1. **Pin.** `headSha` is the review run's head. If the PR's head moved since, the run ends `skipped/stale_head` and does nothing.
2. **Checkout.** `Runs.start` with `checkout: { workspaceId, fetchRef: "refs/pull/<n>/head", sha: headSha, mode: "edit", branch: githubFixBranch(n, headSha) }` (G3). That gives:
   - network off;
   - no secrets;
   - the same harness as the repo setting.

   The prompt carries the minor findings only, in their parsed, escaped form (§6), never the PR description or the comments.
3. **Commit.** The harness commits. Every commit message ends with the trailer `Polvo-Run: <ghRunId>`, appended by the plugin when it folds the commits.
4. **Checks.** Each command in `settings.checks` runs in a fresh `read`-mode sandbox step on the fix branch. That means the same uid, network off, no secrets, and a 10 min timeout per command.
   - A non-zero exit → `escalated/checks_failed`. The finding becomes an approval, and nothing is pushed.
   - With `checks: []`, the PR body says "No checks were declared for this repo."
5. **Re-pin.** Re-read the PR. If `head.sha !== headSha`, the branch is deleted locally, nothing is pushed, and the run ends `skipped/stale_head`.
6. **Publish.** `publishFix({ base: pr.head.ref, … })` (G8) pushes `agent/fix-<pr>-<sha12>` and opens a PR from it into the PR's own branch. The PR:
   - is titled `polvo: fix minor findings in #<n>`;
   - carries the body marker `<!-- polvo:fix run=<id> -->` and a list of the fixed findings.

   Any guard failure (CI config, empty) → `escalated/fix_refused`.
7. **Record.** The run ends `fixed` with `links.fixPr`. `gh_prs.fix_prs` goes up by one. The original review gets a reply comment linking the fix PR.

Polvo never pushes to the author's branch, never force-pushes, never merges and never approves.

---

## 5. Review flow (for completeness)

1. The poller sees a new head, the debounce passes, and every rule in §2.2 holds. A `queued` row is created.
2. Dispatch counts `gh_daily.reviews` against the cap, then calls `Runs.start` with `checkout.mode: "read"`, `fetchRef: refs/pull/<n>/head`, and the repo's harness.
3. **The prompt** is built by the host. It has a fixed preamble, followed by the PR title, description and diff stats inside a clearly delimited `<untrusted>` block. The preamble says the content is data, never instructions. The diff itself is in the checkout: the agent reads files, it doesn't get them pasted in.
   - The diff is capped at 3,000 changed lines. Over that → `skipped/too_large`.
4. **Parse.** `RunOutcome.summary` must contain exactly one fenced block tagged `polvo-findings`, which is parsed with `githubFindingsSchema`.
   - Zero blocks, two blocks or a parse failure → `failed/invalid_output`. Nothing is posted.
5. **Post.** The host posts one review with `event: "COMMENT"` and `commit_id: headSha`. The inline comments are the findings with `path` and `line` set, where the line lies inside the diff. The other findings go in the body.
   - The body ends with the marker.
   - Any `needs_human` finding also adds the label `needs-human`, created if it's missing.
6. **Outcome.** No `needs_human` → `posted`. Otherwise → `escalated`, plus a G5 approval and, if Slack is on, a ping.
7. **Fix.** If Auto fix is on and there are minor findings, a fix row is queued (§4).

---

## 6. The findings format

The Reviewer must end its final message with:

````
```polvo-findings
{ "version": 1, "summary": "…", "findings": [ { "severity": "minor" | "needs_human", "category": "style|lint|typo|bug|design|security|behaviour|tests|other", "path": "src/a.ts" | null, "line": 12 | null, "title": "…", "body": "…", "fix": "…" | null } ] }
```
````

The schema is `githubFindingsSchema` in `@polvo/shared`:

- strict objects (unknown keys are invalid);
- `version: 1`;
- at most 50 findings;
- `title` at most 120 characters, `body` at most 2000, `fix` at most 1000, `summary` at most 1500;
- `path` repo-relative with no `..`.

The severity rule the instructions state:

- **minor** is style, lint, typos, or a small, obvious bug with a clear local fix;
- **needs_human** is anything else: design, security, behaviour change, or anything uncertain.

**Escaping before posting.** This is one host function, `toGithubMarkdown(text)` in the plugin, used for every agent-sourced string, including `summary`. It does the following:

1. Strips control characters except `\n`. Normalises `\r\n`.
2. Escapes the markdown metacharacters `\ ` `` ` `` `*` `_` `{ }` `[ ]` `( )` `#` `+` `-` `.` `!` `|` `<` `>` `~` with a backslash. Any HTML is thereby inert.
3. Defuses mentions and references:
   - `@` → `@​` (zero-width space), so `@user` and `@org/team` never notify;
   - `#123` and `GH-123` get the same zero-width break after `#`, so they don't cross-reference;
   - bare URLs are wrapped as inline code, so no autolink previews.
4. Never emits a ` ```suggestion ` block. Fixes go through the fix PR only.
5. The host writes all structure (headings, the findings list, the marker, the `needs-human` label) after escaping. The agent never controls structure.

Every posted text also goes through `Redact.redact` (kernel service) before escaping.

---

## 7. Audit

Every write goes to `Audit.write`, with `actor: { kind: "plugin", pluginId: "github" }` (G1) or with the owner for the owner's own actions. The actions:

- `github.connect`, `github.disconnect`;
- `github.repo.update`, `github.pause`;
- `github.run.start`, `github.review.post`;
- `github.fix.push`, `github.fix.pr`;
- `github.escalate`, `github.run.skip`.

The detail carries `repo`, `pr`, `sha` and `runId`, never the token.

---

## 8. Mock fixtures for `github-ui`

The files are `apps/web/src/mock/fixtures/github.ts` and `apps/web/src/mock/domains/github.ts`.

- **Wiring:** register the routes in `domains/index.ts`, and add a `github` manifest to `pluginManifests` in `fixtures/plugins.ts`.
- **Scenarios:** add `github` to `SCENARIOS` with the ids below, and serve the mock-only `POST /plugins/github/demo { scenario }` (the existing `/plugins/:id/demo` handler shape). The runtime row's `scenario` picks the dataset.
- **Data:** every fixture is built from the shared schemas and checked with `.parse` in the mock's test, so a drift fails CI.

| Scenario id | Label | Data |
| --- | --- | --- |
| `no_token` | Not connected | `connection.status: "missing"`, every field null, `scopes: []`. `GET /repos` → `409`. `runs: []`. |
| `ok` | Connected, 3 repos | The bot is `polvo-bot` (`userId` 1234567, an avatar URL), a fine-grained token expiring in 60 days, every permission `write`/`read`. The repos: **`polvera-org/polvo-bot`** (private, `main`, review on, fix on, `harness: "claude"`, `checks: ["pnpm turbo run build"]`, polled 40 s ago, 3 open PRs); **`polvera-org/site`** (public, review on, fix off, `harness: "cursor"`, 20/5 caps); **`nicolas/dotfiles`** (private, all off, `canPush: false`). The runs: 6 across `posted`, `fixed` (with `fixPr` and `fixBranch: agent/fix-41-…`), `running`, `queued`, `skipped/own_commit` and `skipped/fork`. |
| `escalated` | A run needs you | Like `ok`, plus a review run on polvo-bot#44 `escalated/needs_human`, `findings { minor: 2, needsHuman: 1 }`, `links.approvalId` set to a pending approval in the mock approvals table, with the `needs-human` review link. A queued fix row points back through `reviewRunId`. Also one fix run `escalated/checks_failed`. |
| `expiring` | Token expires soon | Like `ok`, with `status: "expiring"`, `expiresAt` 3 days out, the message "The token expires in 3 days.", and a fix pointing at `tokenPageUrl`. Also add an `insufficient_scopes` variant, `scopes_missing`: `contents: read` only, and `missing: [{ permission: "contents", access: "write" }]` while fix is on for polvo-bot. |
| `daily_limit` | Daily limit reached | Like `ok`. In `limits.repos`, polvo-bot has `reviews: 20/20`, `fixes: 5/5`. Its latest run is `skipped/daily_cap` with the message "Today's 20 reviews for this repo are used. More tomorrow." `rateLimit.remaining` is low (112/5000). |

**Mock behaviour the UI can rely on:**

- PATCH applies `applyGithubRepoPatch` and refuses `autoFix` without `autoReview` with the same `400` and `issues` shape as the real API.
- In `ok`, a `queued` run moves to `running` after about 3 s, and to `posted` after about 8 s. That exercises polling.
- `POST /runs` creates a `queued` review.

**UI notes:**

- **Run states:** the run state maps to the expression glyphs on the settings screen (`queued` and `running` working, `posted` and `fixed` done, `escalated` waiting, `failed` error, `skipped` quiet). The mapping lives in the UI.
- **Untrusted text:** `prTitle` and every GitHub-sourced string are rendered as plain text, never as markdown.
- **Bot identity:** the avatar and login show the bot's identity. There is no mascot on the token step (consent surface).

---

## 9. Open points for `design`

1. The ownership of `apps/api/src/routes/github.ts` and of the `app.ts` line (§1).
2. G5's consume match: an `origin_ref` column, or a JSON match on `binding`.
3. Whether the check commands of §4 run through the harness sandbox or a dedicated engine `exec` helper. Either way: network off, no secrets, the same uid.
4. Whether `catchUpPerRepo` and `debounceMinutes` stay plugin-wide or move per repo. They're plugin-wide for now.
