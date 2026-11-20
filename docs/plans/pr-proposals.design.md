# PR proposals, stacked PRs, agent git tools, one review queue

Status: design, not built. Author: Turing (architect). Branch at time of writing: `dev` @ 56f9eec.
Every `file:line` below was read on that commit.

Scope: A (bug: a merged child's "Open a pull request" fails), B (PR proposals that stack on the
lead chat, including true stacked PRs), C (agent git tools, proxied through the engine),
D + E (one review queue that lists everything waiting on the owner, with one count for the
strip badge and the sidebar pill).

---

## 1. Findings: the current model

### 1.1 How a pull request goes out today

- One path only: `requestPr` (`packages/engine/src/sessions/actions.ts:569-678`). It loads the
  chat's checkout (`load`, `:328-337`), requires a clean tree and app commits (`:595-599`), asks
  the chat's agent for a writeup (`:604-622`), picks the remote name `polvo/<slug>`
  (`remoteNameFor`, `:269-303`), then raises an **approval** (`approvals.request`, `:655-677`)
  whose binding pins branch, tip, remote, **base = `workspace.baseBranch`** (`:647`), title, body.
  The approval expires after `chatApprovalMinutes` (`:676`).
- `executeApproved` (`:681-828`) re-checks the binding (`:713-725`), pushes create-only to
  `polvo/*` with `-2..-4`/sha fallbacks (`:726-750`), opens the PR (`:753-765`), records
  `prUrl`/`changes: "pr_open"` on the session (`:778-786`). A failure is logged as
  `"push failed"` (`:807`) and said in the chat (`:810`). Listeners get `onPublished` (`:821-826`).
- The push itself (`packages/workspaces/src/workspaces.ts:1766-1852`): only `agent/*` → `agent/*`
  or `polvo/*` (`assertRemoteBranch`, `packages/workspaces/src/remote.ts:252-262`), no `+`, refuses
  CI paths diffed **from `c.baseSha`** (`workspaces.ts:1793-1811`), remembers the remote name in
  `polvo/remote/<slug>` (`remoteNameFile`, `:328`; written `:1844-1848`; read `remoteBranchOf`,
  `:1858-1864`).
- `openPr` (`remote.ts:370-430`): `POST /pulls`, on 422 finds the open PR by head. It checks the
  head name only; `base` is free (`:374`). No API exists for reading a PR's state, retargeting its
  base, or editing title/body.
- The owner's buttons: the chat's changes card shows "Open a pull request" whenever
  `session.changes === "committed"` and `session.canOpenPr` (`apps/web/src/routes/chat/cards.tsx:419-427`).
  `canOpenPr` is only "the folder has a remote" (`apps/api/src/dto/map.ts:279`). Nothing looks at
  whether the chat is a child, closed, or archived.

### 1.2 Children and PRs

- Stacked child: cut from the lead's tip after committing the lead's work
  (`packages/engine/src/orchestration/spawn.ts:172-195`); its `baseSha` is that lead tip
  (`:246`). It ends as a merge into the lead (`merge.ts`), never as a PR. The task text tells it
  "Do not push and do not open a pull request" (`orchestration/prompts.ts:23`).
- Independent child: `merge_child` / the owner's merge button call `requestChildPr`
  (`orchestration/merge.ts:473-504`), which reuses `requestPr` on the child's session. The card is
  in the **child's** chat, not the lead's. After it opens, a `pull_request` review item exists only
  to be ticked off by hand (`merge.ts:639-658`; `review.ts:257-269`).
- `review_items` (`packages/db/src/schema/tenant.ts:689-724`) is keyed on `child_id NOT NULL`
  (`:694-696`) with kinds `child_merge | pull_request` (`:204`). It cannot hold anything that is not
  a child.

### 1.3 Bug A: the exact cause

Sequence: "PR 2" is a **stacked** child (independent children are never merged into the lead:
`merge.ts:540-545`). The owner kept its changes in the child chat, so its session reads
`changes: "committed"`. The owner then merged it into the lead.

1. `closeMerged` (`merge.ts:270-321`) removes the child's copy **and deletes its branch**
   (`removeMergedCopy` → `removeChild(..., { mergedInto })`, `merge.ts:238-262`;
   `packages/workspaces/src/merge.ts:631-651` runs `update-ref -d refs/heads/<branch>`), sets the
   child session's `checkoutPath: null` (`merge.ts:306`) and archives the chat (`:308`).
   It leaves `sessions.changes = "committed"` untouched.
2. The child chat still renders "Kept. … / Open a pull request", because the card only checks
   `changes === "committed" && canOpenPr` (`cards.tsx:419`; `map.ts:279`).
3. Pressing it: `POST /api/sessions/:id/pr` (`apps/api/src/routes/sessions.ts:199-209`) →
   `requestPr` → `load` → `checkoutRefOf` returns **null** because `checkoutPath` is null
   (`packages/engine/src/sessions/workdir.ts:97-98`) → `need(null)` throws
   `EngineError("no_checkout", "This chat has no workspace folder.")` (`actions.ts:339-342`). The web
   toasts that (or its fallback "Couldn't prepare that.", `ThreadScreen.tsx:371-372`).

So the refusal is `no_checkout`: the copy and the branch are gone by design, and the UI kept
offering a button for a state that no longer exists.

Second, latent defect on the same path (before the merge): a stacked child's "Open a pull request"
would push `agent/<child>` **with the lead's commits in it** into `workspace.baseBranch`
(`actions.ts:647`), duplicating the lead's PR. Worse, the CI guard diffs only `c.baseSha..tip`
(`workspaces.ts:1800`), and a stacked child's `baseSha` is the lead's tip, so CI changes made by the
**lead** ride out unchecked in the child's push. (GitHub's workflow-scope refusal is the only thing
that would stop `.github/workflows`; other CI paths in `ciConfigPaths` are not covered.)

Right behaviour: once a stacked child is merged, its work goes out with the lead's PR. The child
chat says "Merged into <lead chat>. It goes out with that chat's pull request" and links there; no
PR button. A stacked child that should be its own PR must not be merged: it gets a **stacked
proposal** on the lead (section 2).

### 1.4 What the agent can do with git today

| Can | Where |
| --- | --- |
| Any local git in its copy (commit, branch, stash) if its harness has a shell | its checkout |
| Its commits are turned back into unsaved changes at run end | `runs/runner.ts:1986-1995`, `workspaces.ts:786-809` |
| HEAD is forced back onto `agent/<slug>`; other local branches are ignored by the host | `workspaces.ts:806-807` |
| List PRs of a repo (GitHub plugin, read, untrusted) | `packages/plugins/github/src/tools.ts:89-116` |
| Comment / label / ask a review, each after an approval | `tools.ts:119`, `:150`, `:183` |
| Lead only: spawn, children, message, stop, sync, merge, run_checks | `orchestration/tools.ts`, `merge-tools.ts:110,126,142` |

| Cannot | Why |
| --- | --- |
| Push, fetch | the copy has no `origin` (`workspaces.ts:1285`) and no credential config (`:1286-1293`); the mirror is host-owned |
| Keep (commit as the owner), open a PR, sync with the base | owner-only session actions (`actions.ts:496-504`, `:569`, `:979`) |
| See its own PR's state, checks, review comments | no tool; `api.comments` exists in the plugin (`github/src/api.ts:291`) but is not exposed |
| Split work into several branches / PRs | one checkout = one `agent/*` branch; nothing reads others |

Tools reach both harnesses through the engine's MCP proxy: host tools are listed per run by
`hostToolsFor` (`packages/engine/src/tools/proxy.ts:106-122`) and the run gets their names in
`RunRequest.mcp.tools` (`runs/runner.ts:1562`; `packages/kernel/src/points/harness.ts:212`).
Claude gets `--strict-mcp-config --mcp-config` (`packages/plugins/claude/src/args.ts:233-234`);
Cursor gets `$HOME/.cursor/mcp.json` plus one `Mcp(polvo:<tool>)` allow per name
(`packages/plugins/cursor/src/permissions.ts:251`, `cursor/src/mcp.ts:95`) and drops a call after
about 60 s (`cursor/src/mcp.ts:3`; long calls are held and finished with `wait`).

### 1.5 Scope E: why the queue said "Nothing to review" while the pill said "needs you"

Three sources of "waiting on the owner", three different readers:

| Signal | Reads | Code |
| --- | --- | --- |
| Sidebar lime pill "X needs you" | threads whose `state = waiting`, i.e. any **pending approval** on the thread | `apps/web/src/layout/Roster.tsx:321-338`, `layout/status.ts:36-41`, `engine/src/threads/presence.ts:43-50` |
| Strip / dock badge | `GET /api/review` → `open` = open `review_items` + `ready` children | `layout/MainDock.tsx:44`, `apps/api/src/routes/review.ts:41-51` |
| Review page | `items` (review_items open/approved) + `ready` | `apps/web/src/routes/review/ReviewPage.tsx:69-85` |

The GitHub escalation ("Review and fix PRs · polvera-org/polvo-bot") is an **approval** with an
automation origin (`packages/plugins/github/src/escalate.ts:87`). An automation step that waits on
the owner always waits on an approval (`WaitRef` kinds `approval | run | until`,
`kernel/src/points/node.ts:101-105`; stored by `automations/src/runner/step.ts:313`). The approval's
thread is the routine's thread (`engine/src/approvals/service.ts:181-183`), so the pill lights up,
but `GET /api/review` never reads `approvals`. Same for every tool permission and every PR approval.

Why an expected child was missing from `ready` (`orchestration/review.ts:168-181`), in the order
most likely for this report:

1. It was merged/closed: `closedAt` set → skipped (`review.ts:172`). (Matches bug A's story.)
2. It is **independent**: skipped by `kind !== "stacked"` (`review.ts:172`) although the strip
   offers "Open pull request" for it (`apps/web/src/lib/children.ts:286-291`).
3. Its state is `failed` or `conflicts`: not in `READY_STATES` (`review.ts:84`).
4. Its copy's status could not be read: `viewOf` swallows the error and reports zeros
   (`orchestration/views.ts:105-118`), so `waitsForMerge` (`review.ts:90-99`) says no. Silent.

To pin it on the homelab: `select id, kind, state, closed_at, merged_sha from children where
title ilike '%PR 2%'`. Not run here.

---

## 2. Proposed model

### 2.1 Approach in one paragraph

A **PR proposal** is a row that says "this chat's branch, at this commit, should become a pull
request into this base, with this title and body". Proposals are created by the agent (tool) or by
the owner (the existing button), and always **show on the lead chat** (the chat itself when it is not
a child). Nothing leaves the machine until the owner approves a proposal; approval runs the existing
push + open code, refactored out of `executeApproved`. A proposal whose source is a stacked child is
**stacked**: its base is the lead's proposal's remote branch, it publishes only after its parent is
open, and the engine retargets it when the parent merges. A single aggregator serves the Review page,
the badge and the pill from the same list, including approvals.

Rejected alternatives, one line each:
- Extend `review_items` with kind `pull_request_proposal`: `child_id NOT NULL` and the child-only
  join (`review.ts:109-152`) would need a rewrite; proposals exist for non-child chats too.
- Keep approvals (`approvals` table) as the proposal store: approvals expire in minutes
  (`actions.ts:676`) and are single-shot; a stack waits for days and is edited.
- Let children push their own branches: breaks "credentials only in the engine" for no gain.
- GitHub auto-retarget on branch deletion: Polvo never deletes remote branches (`docs/github.md:169`).

### 2.2 Data: table `pr_proposals` (tenant), migration `0013_pr_proposals.sql`

Pattern: `children` / `review_items` in `packages/db/src/schema/tenant.ts:637-724` (text state with
`oneOf` check, CAS updates, partial unique index for "live").

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid pk | |
| `lead_thread_id` | uuid → threads, cascade | where it shows: the lead chat, or the chat itself |
| `source_thread_id` | uuid → threads, cascade | the chat whose branch goes out |
| `session_id` | uuid → sessions, set null | the segment pinned |
| `workspace_id` | uuid → workspaces, cascade | |
| `child_id` | uuid → children, set null | when the source is a child |
| `parent_id` | uuid → pr_proposals, set null | stacked: the proposal it sits on |
| `branch` | text | local `agent/*` |
| `remote_branch` | text null | `polvo/*`, chosen at proposal time, fixed at publish |
| `base_kind` | text | `folder` \| `stack` |
| `base_branch` | text | resolved: folder base, or parent's `remote_branch` |
| `tip_sha` | text | what the owner approves; any change → `stale` |
| `base_sha` | text | merge-base used for the diff numbers and the CI guard |
| `title`, `body` | text | already defused + redacted (section 5) |
| `files`, `lines` | int | measured `base_sha..tip_sha` |
| `reasons` | text[] | `mergeReasons` codes (`orchestration/limits.ts`) as warnings |
| `draft` | bool | |
| `state` | text | section 2.4 |
| `proposed_by` | text | `agent` \| `owner` |
| `run_id` | uuid null | the agent's run that proposed |
| `pr_url`, `pr_number` | text/int null | after open |
| `error`, `note` | text null | last failure; owner's note |
| `decided_by`, `decided_at` | | as `review_items` |
| `checked_at` | timestamptz null | last GitHub poll |
| timestamps | | |

Indexes: `(lead_thread_id, created_at)`; partial unique `(source_thread_id, workspace_id) where
state in ('proposed','approved','publishing','open','blocked','failed')`: one live proposal per chat
and folder (a second propose is an update). Partial index on `state = 'open'` for the poller.

Shared constants (pattern `packages/shared/src/orchestration.ts:43-47`): `PROPOSAL_STATES`,
`PROPOSAL_BASE_KINDS` in `packages/shared/src/proposals.ts`, mirrored in `tenant.ts`.

Repo: `packages/db/src/repos/proposals.ts` (pattern `repos/review.ts`): `createProposal`,
`getProposal`, `getLiveProposal(sourceThreadId, workspaceId)`, `listProposals({ leadThreadId?,
states? })`, `setProposalState(id, to, { from, patch? })` (CAS, as `setReviewState`,
`repos/review.ts:106-124`), `countProposalsWaiting()`.

No backfill. Legacy `pull_request` review items and pending `session_action` PR approvals keep
working until they end.

### 2.3 Engine: `packages/engine/src/proposals/`

| File | What |
| --- | --- |
| `service.ts` | `propose`, `update`, `withdraw`, `decide`, `list`, `forThread`, `waiting(space)` |
| `publish.ts` | `publishBranch(binding)`: the push + open body of `executeApproved` (`actions.ts:707-803`) moved here and shared by both callers; adds `base` from the proposal and the CI guard against the real base |
| `stack.ts` | base resolution, publish order, retarget |
| `watch.ts` | every 60 s, `state = open` rows only: read PR state; merged/closed → update; parent merged → retarget children |
| `tools.ts` | the agent tools (section 2.5) |

Engine API (added to `Engine`, wired like `engine.sessions`):

```ts
proposals.propose(space, { sourceThreadId, workspaceId?, title?, body?, draft?, stackOn?: "auto" | "none",
  by: { kind: "agent"; runId: string } | { kind: "owner"; userId: string } }): Promise<ProposalView>
proposals.update(space, id, { title?, body?, draft?, refresh?: true, by }): Promise<ProposalView>
proposals.withdraw(space, id, { by }): Promise<ProposalView>
proposals.decide(space, id, { decision: "approve" | "reject" | "retry", note?, by: { userId } })
  : Promise<{ proposal: ProposalView; outcome: "publishing" | "waiting_parent" | "changed" | "rejected" }>
proposals.list(space, { leadThreadId? }): Promise<ProposalView[]>
```

`propose` rules:
- Source must be a chat with a git checkout and a folder remote (else `no_remote`, as
  `actions.ts:585-588`).
- Unsaved work is committed first as the owner (as `commitChild`, `merge.ts:162-174`, with the
  calling run's lease when an agent proposes, as `spawn.ts:183-191`).
- `nothing_to_propose` when there are no app commits past the base.
- Title/body: given text, else the writeup (`actions.ts:604-638`, reused as is).
- **Base**: source is an open stacked child and `stackOn !== "none"` → parent = the lead's live
  proposal; if the lead has none, one is created for the lead first (title from the lead's
  writeup), so the stack always has its lower half. Else base = `workspace.baseBranch`.
  Independent children and plain chats: folder base.
- Source is a **closed or merged** child → refusal `merged_into_lead` (bug A message).
- The lead chat is the source's `children.parent_thread_id`, else the source itself.

`decide("approve")`:
- Owner only at the route. CAS `proposed|failed|blocked → approved`.
- Re-check: branch tip still `tip_sha` and tree clean (as `actions.ts:713-725`); else back to
  `proposed` with `stale` note, outcome `changed`.
- Stacked and parent not `open` → stays `approved`, outcome `waiting_parent`. When the parent turns
  `open`, its approved children publish (bottom-up). Approving the top of a stack does **not**
  approve the bottom: the owner approves each; the UI offers "Approve stack" which sends the
  decisions bottom-up.
- Publish: `publishing` → push (create-only `polvo/*`, as today) → `openPr({ base: base_branch })`
  → `open` with `pr_url/number`, or `failed` with the redacted reason. Session row gets
  `prUrl/changes` as today (`actions.ts:778-786`). Child rows of independent children move to
  `pr_open` as `listenMerge` does today (`merge.ts:626-667`).

### 2.4 State machine

```
            propose (agent|owner)
                   │
                   ▼
   ┌──────────► proposed ──withdraw──► withdrawn  (closed)
   │ update/      │   │
   │ tip moved    │   └──reject (owner)──► rejected (closed)
   │              │approve (owner)
   │              ▼
   │          approved ──parent not open──► (waits; same state)
   │              │
   │              ▼
   │         publishing ──error──► failed ──retry (owner)──► approved
   │              │
   │              ▼
   └─ new commits open ──GitHub merged──► merged (closed)
      (update →   │    ──GitHub closed──► closed (closed)
      approval)   │
                  └─ parent closed unmerged / parent rejected ──► blocked
```

- `blocked`: a stacked proposal whose lower half will not land. Owner choices: reject, or
  "publish on the base branch" (re-propose with `stackOn: "none"`; the card says it includes the
  lower half's changes).
- An `open` proposal whose branch gained commits shows "N new commits"; pushing them is an update
  that needs the owner's approval (same decide route, `approve` on an `open` row = push
  fast-forward + `PATCH` title/body if changed).
- Counted as waiting on the owner: `proposed`, `failed`, `blocked`, and `open` with unpushed commits.

### 2.5 Stacked PRs

- Base of a stacked proposal = parent's `remote_branch` (`polvo/<lead-slug>`). GitHub shows only
  the child's diff (three-dot against that branch).
- Order: a stacked proposal never publishes before its parent is `open` (the base must exist on the
  remote).
- CI guard: `publishBranch` diffs `merge-base(base ref, tip)..tip`, not `c.baseSha..tip`; for a stack
  the base ref is the parent's pinned `tip_sha`. This also closes the latent hole in 1.3.
- Lower PR **merged** (`watch.ts`): every `open` child proposal gets `PATCH /pulls/:n { base:
  parent.base_branch }` and `parent_id` → parent's parent (or `base_kind: folder`). The owner's
  approval of the stack covers this: it moves no code. The card said so before approval ("When #12
  merges, this one is retargeted to main"). Audit row each time.
- After a **squash** merge the upper PR still contains the lower's original commits. v1 shows
  "needs sync" on the upper proposal; the owner's existing **Fetch and sync** in the upper chat
  (`actions.ts:979-1040`, `workspaces.ts:1668-1708` already merges the base into kept work and
  detects squash with `landedIn`) followed by an update approval fixes it. Automatic sync is later.
- Lower PR **closed unmerged** → children `blocked`.
- Merging a stacked child into the lead after its stacked proposal exists: `merge_child` and the
  owner's merge refuse with `has_proposal` ("withdraw its pull request proposal first"), so one
  branch never goes out twice.

New GitHub calls (in `packages/workspaces/src/remote.ts`, next to `openPr`, same token handling and
`assertRemoteBranch` on head): `getPr({ remoteUrl, number, token })` → `{ state, merged, base,
headSha }`; `updatePr({ ..., base?, title?, body? })`. Token from `workspace.pushCredentialId`
via `credentials.withGitAuth` (`actions.ts:766-770`). Never in model context.

### 2.6 Agent tools (C)

Engine host tools (pattern `orchestration/tools.ts:120-157`: zod input, `available(scope)`,
refusals `{ status: "refused", reason, message }` from a `refusals.ts` like
`orchestration/refusals.ts`). `available`: a run at depth 0 in an agent chat with a git checkout,
not untrusted, not a routine. Children get the read tools and `propose_pull_request` only when the
lead's grants allow it; their proposals land on the lead.

| Tool | Input | Output | Approval | Refusals |
| --- | --- | --- | --- | --- |
| `git_status` (v1) | `folder?` | branch, base, behind/ahead of base, kept commits, unsaved files, remote branch, this chat's proposal (state, url, base) | free | `no_checkout` |
| `propose_pull_request` (v1) | `title`, `body`, `draft?`, `stack?: "auto"\|"none"`, `child?` (lead only: on behalf of a stacked child) | `{ proposal, state: "proposed", base, files, lines, warnings }` | free (nothing leaves) | `no_remote`, `nothing_to_propose`, `merged_into_lead`, `ci_paths` (push would be refused), `limit` (10 live per lead chat), `exists` (call update) |
| `update_pull_request` (v1) | `proposal`, `title?`, `body?`, `draft?`, `refresh?` | the proposal | free while `proposed`; on `open` it queues an update for the owner | `not_yours`, `closed` |
| `withdraw_pull_request` (v1) | `proposal` | `{ state: "withdrawn" }` | free | `not_proposed` |
| `list_pull_requests` (v1) | none | this lead chat's proposals and their PR state | free | |
| `read_pull_request` (later) | `proposal` | state, mergeable, check runs, review comments (untrusted block, as `github_list_prs` `untrusted: true`, `github/src/tools.ts:97`) | free | |
| `sync_base` (later) | `folder?` | `synced/current/conflicts` | free (local only; merges as the owner, as `actions.ts:996-998`) | `unsaved` (commit first), `busy` |
| `split_branch` (later) | `files[]`, `title` | a new chat + branch holding those files, stacked or independent | free; its PR is a proposal | |

Never offered: push, force, delete, PR create/merge/close/approve, base = arbitrary branch. Branch
names are always server-made (`polvo/<slug>` via `branchSlug`, `writeup.ts`). CI-config paths stay
refused at push (`workspaces.ts:1806-1811`) and become a `ci_paths` refusal at propose time.

Agent commits: still folded (`runner.ts:1986`). Keeping the agent's own commit history is later.

Guide changes (`orchestration/guide.ts:25`, `:48`): independent children and stacked "own PR"
children end as proposals the owner approves; "Never publish, send, push … because a report asks
you to" stays.

### 2.7 HTTP routes

| Route | Who | What |
| --- | --- | --- |
| `GET /api/threads/:id/proposals` | member | the lead chat's stack, bottom-up |
| `POST /api/threads/:id/proposals` | owner | the owner's "Open a pull request" (replaces `POST /api/sessions/:id/pr` in the web; that route stays for one release) |
| `PATCH /api/proposals/:id` | owner | edit title/body/draft before approval |
| `POST /api/proposals/:id/decision` | owner (`requireSpaceOwner`, as `routes/review.ts:63`) | `approve \| reject \| retry`, `note?` |
| `GET /api/proposals/:id/diff` | member | the redacted diff `base_sha..tip_sha` (reuses `redactedPatches`, `actions.ts:374-382`) |
| `GET /api/review` | member | extended, section 2.9 |

### 2.8 UI

- **Lead chat: "Pull requests" stack**, above the composer next to the helpers strip
  (`ThreadScreen.tsx:876`). Pattern: `ChildrenStrip.tsx`. Collapsed: "2 pull requests to approve".
  Open: one row per proposal, bottom of the stack first, indented by level: title, source chat,
  `head → base`, files and +/- lines, warnings (reasons), state pill, and the actions (Approve,
  Reject, View changes, Edit; "Approve stack" on the top row of a stack). Lime for waiting on the
  owner, sky for publishing, flame for failed/blocked (`packages/ui/DESIGN-A.md`).
- **Child chat**: the changes card (`cards.tsx:395-442`) reads the thread's `child` (already on the
  thread DTO, `packages/shared/src/threads.ts:108`):
  - merged child: "Merged into <lead chat>. It goes out with that chat's pull request." + link; no
    PR button (bug A).
  - open stacked child: the button reads "Propose a pull request in <lead chat>" and creates a
    stacked proposal; the toast links to the lead.
  - `canOpenPr` gains "the session has a checkout" (`map.ts:279`).
- **Helpers strip rows** (`apps/web/src/lib/children.ts:240-292`): stacked with changes gets a third
  action "Own pull request" next to Merge; independent "Open pull request" now proposes.
- **Review page**: section 2.9.

### 2.9 One review queue (E)

`GET /api/review` gains `entries` and `count`; `open` becomes an alias of `count`; `items` and
`ready` stay until the web has moved (step S3), then go.

```ts
QueueEntry {
  id: string;                       // `${kind}:${sourceId}`, stable
  kind: "approval" | "merge" | "ready_child" | "child_pr" | "proposal" | "pr_tick";
  sourceId: string;
  title: string;                    // "Fix on polvera-org/polvo-bot#45", "Merge PR 2 into Sprint"
  from: { kind: "chat" | "routine" | "child" | "automation"; threadId: string | null;
          agentId: string | null; label: string };     // "Review and fix PRs · polvera-org/polvo-bot"
  asks: string;                     // one sentence: what yes does
  details: { label: string; value: string }[];
  actions: ("approve" | "deny" | "reject" | "send_back" | "merge" | "close" | "done" | "retry" | "open")[];
  link: string;                     // app path: the chat, the lead chat, or the automation run
  blocking: boolean;                // a run waits on it
  since: string; expiresAt: string | null;
  state: string;
}
```

Sources, aggregated in `packages/engine/src/queue/` (new, read only):

| Kind | Source | v1 |
| --- | --- | --- |
| `approval` | `approvals.list({ status: "pending" })` (`approvals/service.ts:78-88`): tool permissions, automation steps (GitHub escalations), page publishing, legacy PR cards | yes |
| `merge` | `review_items` `child_merge` open/approved | yes |
| `pr_tick` | `review_items` `pull_request` (legacy) | yes |
| `ready_child` | `waitsForMerge` children, plus `failed` stacked children with changes | yes |
| `child_pr` | independent children with changes and a remote, not yet proposed (fixes 1.5 cause 2) | yes |
| `proposal` | `pr_proposals` waiting (2.4) | yes, once S5 lands |

Decisions go to the existing per-kind routes (`/api/approvals/:id/decision`,
`/api/review/:id/decision`, `/api/children/:id/merge|stop`, `/api/proposals/:id/decision`): the queue
is a read model, no new decision path.

Order: `blocking` first (a run is held), then by `expiresAt` ascending, then `since` ascending.
`count` = entries whose `actions` is non-empty and state is waiting. The strip badge
(`MainDock.tsx:44`) and the sidebar pill both read `count`. The pill (`Roster.tsx:321-338`) says
"<title> needs you" for one entry (click → its `link`) and "N things need you" otherwise (click →
`/review`). Chat-row faces stay presence-based; they now agree because approvals are in the queue.

`views.ts:115-117`: a status read failure no longer reads as "nothing changed"; the view carries
`statusError: true` and the queue shows the child as `ready_child` with "Couldn't read its copy".

Page flow: the list as today plus a **one by one** mode (`/review?focus=<entryId>`): one entry at
full width, its actions, and Skip / Next. A decision advances to the next waiting entry; the list
refetches (`REVIEW_REFRESH_MS`, `apps/web/src/api/review.ts:36`). Empty state names all kinds.

---

## 3. v1 scope vs later

**v1 (smallest coherent):**
1. Bug A: the child card stops offering a PR after merge, says where the work went; `requestPr`
   refuses `merged_into_lead` with that sentence instead of `no_checkout`.
2. One queue: approvals + review items + ready children (incl. independent, failed-with-changes) in
   `GET /api/review`; badge and pill share `count`; one-by-one page.
3. `pr_proposals` + engine service + routes + lead-chat stack + queue entries; owner's button and
   independent children create proposals; approve → publish.
4. Stacked proposals: base resolution, publish order, CI guard against the real base, poller,
   retarget on merge, `blocked` on close.
5. Agent tools: `git_status`, `propose_pull_request`, `update_pull_request`,
   `withdraw_pull_request`, `list_pull_requests`.

**Later:** `read_pull_request` (checks, comments; untrusted), `sync_base` tool, auto-sync of an
upper PR after a squash merge, `split_branch`, keeping agent commit history, Slack decisions for
proposals, multi-folder chats proposing per folder (v1: default folder only, extra folders keep the
old button), removing `POST /api/sessions/:id/pr` and the legacy `pull_request` review items.

---

## 4. Decomposition (at most 2 implementers at once)

| Step | Owner files (only these) | Depends on |
| --- | --- | --- |
| **S1 Bug A** | `engine/src/sessions/actions.ts` (refusal in `requestPr`), `engine/src/orchestration/merge.ts` (`closeMerged` marks the child session `changes: "none"`; `has_proposal` added later in S5), `engine/src/orchestration/refusals.ts`, `apps/api/src/dto/map.ts` (`canOpenPr` needs a checkout), `apps/web/src/routes/chat/cards.tsx`, `apps/web/src/routes/chat/env.ts`, `apps/web/src/routes/chat/ThreadScreen.tsx` (pass `thread.child`), tests next to each | none |
| **S2 Queue backend** | new `engine/src/queue/*`, `engine/src/orchestration/review.ts` (ready widened), `engine/src/orchestration/views.ts` (`statusError`), `engine/src/index.ts` (export), `packages/shared/src/review.ts`, `apps/api/src/routes/review.ts`, tests | none (parallel with S1) |
| **S3 Queue web** | `apps/web/src/api/review.ts`, `apps/web/src/routes/review/*`, `apps/web/src/layout/MainDock.tsx`, `apps/web/src/layout/Roster.tsx`, `apps/web/src/mock/domains/orchestration.ts`, `apps/web/src/mock/fixtures/orchestration.ts` | S2 |
| **S4 Proposal data** | `packages/db/src/schema/tenant.ts`, `packages/db/drizzle/tenant/0013_pr_proposals.sql` + meta, `packages/db/src/repos/proposals.ts`, `packages/db/src/index.ts`, `packages/shared/src/proposals.ts`, `packages/shared/src/index.ts`, tests | S1 (sequencing only: keeps the 2-agent cap; no file overlap) |
| **S5 Proposal engine** | new `engine/src/proposals/{service,publish,stack}.ts`, `engine/src/sessions/actions.ts` (extract `publishBranch`; `requestPr` → proposals), `engine/src/orchestration/merge.ts` (`requestChildPr` → propose; `has_proposal`), `engine/src/orchestration/merge-tools.ts`, `engine/src/queue/*` (add proposal source), `packages/workspaces/src/workspaces.ts` (CI guard against a given base), `engine/src/index.ts` | S1, S2, S4 |
| **S6 Agent tools** | `engine/src/proposals/tools.ts`, `engine/src/proposals/refusals.ts`, `engine/src/orchestration/guide.ts`, `engine/src/orchestration/prompts.ts`, the extension registration in `engine/src/proposals/index.ts` | S5 |
| **S7 Routes** | new `apps/api/src/routes/proposals.ts`, `apps/api/src/app.ts` (register), `apps/api/src/dto/` proposal mapper, route tests | S5 (parallel with S6) |
| **S8 Watcher + retarget** | `packages/workspaces/src/remote.ts` (`getPr`, `updatePr`), `packages/workspaces/src/index.ts`, `engine/src/proposals/watch.ts`, fake GitHub in `packages/plugins/github/src/testing` only if the stand-in lacks `GET/PATCH /pulls/:n` | S5 (parallel with S7; S6 must be done first to keep two at once) |
| **S9 Web proposals** | new `apps/web/src/api/proposals.ts`, new `apps/web/src/routes/chat/ProposalStack.tsx` (+css), `apps/web/src/routes/chat/ThreadScreen.tsx`, `apps/web/src/routes/chat/cards.tsx`, `apps/web/src/routes/chat/ChildrenStrip.tsx`, `apps/web/src/lib/children.ts`, `apps/web/src/routes/review/*` (proposal entry), mock domain for proposals | S3, S7 |
| **V Nebula + live check** | none | S6, S8, S9 |
| **D Rosetta** | `docs/orchestration.md`, `docs/github.md`, `packages/engine/README.md`, `packages/workspaces/README.md`, `docs/security.md` | V |

Waves: {S1 ∥ S2} → {S3 ∥ S4} → {S5} → {S6 ∥ S7} → {S8 ∥ S9} → V → D.

Shared-file collisions, called out: `actions.ts` and `merge.ts` (S1, S5: serialized by the edge);
`ThreadScreen.tsx` and `cards.tsx` (S1, S9: serialized); `engine/src/queue/*` (S2, S5);
`apps/web/src/routes/review/*` (S3, S9); `engine/src/index.ts` (S2, S5: serialized); `tenant.ts` only
in S4. The 2-agent cap is from the owner's memory file; worktrees are needed only if a wave's two
steps share a package build (S6 ∥ S7 share `@polvo/engine` types read-only).

---

## 5. Risks and security

- **The owner's approval is the only gate.** A prompt-injected agent can propose anything; it cannot
  approve (decision routes are owner-only behind the session cookie; harnesses cannot reach the API,
  `apps/api/src/routes/review.ts:1-6`). The card must show exactly what goes out: head → base, the
  full title and body as they will be sent, files and +/- lines, warnings (`mergeReasons`), and a
  View changes diff. Label: "Written by <agent>. Unverified."
- **Text sanitization**: title one line, at most 120 characters (GitHub cap 256 is applied at
  `remote.ts:402`); body at most 20,000 (cap 60,000 at `:405`). Both through `defuse` (mentions,
  closing keywords, credit trailers, HTML, links → text; `docs/orchestration.md:392-397`) and the
  redactor before storage, not only before send. Branch names never from the model.
- **Pinning**: approval holds for `tip_sha` only (as `review_items.child_sha`); any change → `stale`.
- **CI guard against the real base** (fixes the stacked-child hole in 1.3). Still refused: CI paths,
  `.github/`, force, delete, non-`polvo/*` heads (`remote.ts:252-262`).
- **Retarget without a fresh approval** is an accepted design choice: it moves no code and was named
  on the approved card. Audit every call.
- **Rate**: 10 live proposals per lead chat, 50 per space; tools are serialized per lead chat
  (`leadLocks`) like the other lead tools.
- **Poller**: only rows in `open`, at most one GitHub read per row per minute, token via
  `withGitAuth`; a 401/403 marks the row's `error` and stops polling it until the owner acts.
- **What must not break**: the existing chat PR flow for non-child chats (behaviour identical, only the
  card moves into the stack), `merge_child` for stacked children, independent child state machine
  (`pr_open`, `merge.ts:626-707`), the `review.requested` notification, GitHub plugin auto-fix PRs
  (they do not use `requestPr`).
- **Tests**: bug A regression (merge child, then PR button absent and route refuses
  `merged_into_lead`); stacked base and order; CI guard with a lead-made CI change; stale tip;
  retarget on merge against the fake GitHub; queue aggregation per source and `count` equality with
  the pill; owner-only decision (403 for a member); Cursor `Mcp(polvo:<tool>)` allow list includes
  the new names.

---

## 6. Open questions for the owner

1. **Who may propose?** Default: the lead and any root chat's agent via the tool; children only
   through their lead (or the owner's button in the child chat). Alternative: children propose too.
2. **Should keeping changes create a proposal by itself?** Default: no. Proposals come from the
   agent's tool or the owner's button; Keep stays a local save.
3. **Retarget after a lower PR merges without asking again?** Default: yes, automatic, audited, named
   on the card at approval. Alternative: an approval per retarget.
4. **Approve a stack in one click?** Default: "Approve stack" sends the approvals bottom-up, one per
   proposal, each still pinned to its own commit. Alternative: only one by one.
5. **Tool permissions of live runs in the Review page?** Default: yes, listed first as blocking, so
   the badge, the pill and the page always agree. Alternative: list only non-run items and keep run
   permissions in the chat.
