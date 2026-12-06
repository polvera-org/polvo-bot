# Workspace composer — Architecture (backend contract)

- **Decision:** Keep the thread segment (`sessions` row) as the owner of a chat's workspace. Add
  an explicit, owner-picked **folder selection** to the segment (primary folder + extras, each
  with an optional target branch). The message send can carry a **workspace pick** that applies
  through the same engine paths `PATCH /api/threads/:id` already uses. No per-run workspace
  record, no new launch seam.

Status: built (S1 to S5), with the composer's UI: the line under the message box and its setup
panel (`apps/web/src/routes/chat/DESIGN.md`). The "As built" notes below record where the build
moved from this blueprint.

## 0. Current state (read before building)

Most of this feature already exists. It is set **per agent** or **per segment** today, not per
round.

| Concern | Where it lives today |
|---|---|
| Thread → segments; each segment is a `sessions` row with `workspace_id`, `harness`, `model`, `branch`, `base_sha`, `checkout_path` | `packages/db/migrations/sqlite/space/0000_baseline.sql` (`CREATE TABLE sessions`), `packages/db/src/repos/sessions.ts` |
| "Works in" (primary folder = cwd) | `PATCH /api/threads/:id` `workspaceId` → `engine.threads.changeWorkspace` (`packages/engine/src/threads/service.ts`). Untouched segment moves; used segment → `nextSegment(reason: "workspace_changed")` with `workAnswer` (`decision`, `commitMessage`, `packages/shared/src/threads.ts`) |
| "Thinks with" (harness + model) | same PATCH → `engine.threads.setModel`. Same harness: next run uses new model. Other harness: new segment with a hand-over note. Refused (`busy`) while a run is active |
| Model list per harness | `GET /api/harnesses` (`apps/api/src/modules/instance/instance.routes.ts`), `HarnessDto.models` |
| Extra folders (multi-folder) | **Agent-level** list `agent_workspaces` + `agents.default_workspace_id`. Materialized per segment as `session_workspaces` rows (own `agent/<slug>` branch, `base_sha`, `tip_sha`, `changes`, `pr_url`, `checkout_path`). Built by `createWorkdirs().ensure` → `ensureExtras` (`packages/engine/src/sessions/workdir.ts`), only when `harness.capabilities.extraDirs` (`packages/engine/src/runs/execute.ts`) |
| Extra folders into the harness | `RunRequest.extraDirs` (`packages/engine/src/runs/request.ts`); plugins map to `--add-dir` (`packages/plugins/claude/src/args.ts:extraDirsOf`, cursor, codex, antigravity `extraDirs: true`) |
| Sandbox mounts | `LaunchFolder` roles `workdir`/`extra`/`mirror` (`@polvo/kernel/harness`); Sandcrab caps at `MAX_EXTRA_FOLDERS = 4` (`packages/launcher-sandcrab/src/mounts.ts`) |
| Branches | local `agent/<slug>` (`packages/workspaces/src/checkouts.ts:createCheckout`, DB check `^agent/[a-z0-9-]+$`); on the remote `polvo/<slug>` (`packages/engine/src/publish.ts`, `sessions/actions/pull-requests.ts`) — this is the `polvo/ori-7a7a50` in the strip |
| Base / "target" branch | **one per folder**: `workspaces.base_branch`. Read in ~60 places in `packages/engine/src` (`sessions/workdir.ts`, `sessions/actions/{folders,checkout,pull-requests}.ts`, `sessions/writeup.ts`, `proposals/*`) |
| "N commits behind dev" + re-sync | `GET /api/sessions/:id/freshness` (one item per folder, `folderFreshnessSchema`), `POST /api/sessions/:id/sync {workspaceId?}` → `sessions/actions/folders.ts` → `workspaces.behind` / `syncToBase` (`packages/workspaces/src/mirrors.ts`, `sync.ts`) |
| Branch list source | mirror already holds every remote branch except `agent/*` (`updateBase` fetches `+refs/heads/*` `^refs/heads/agent/*`, `packages/workspaces/src/mirrors.ts`) |
| Per-folder commit / discard / PR | `folderField` on `commitInput`, `discardInput`, `folderQuery` (`packages/shared/src/sessions.ts`) |

Gaps the feature closes:
1. Extras come from the **agent**, not from the chat. No way to pick folders for one chat.
2. Target branch is **per repository**, not per chat folder.
3. Harness/model/folder are changed by a separate PATCH, not with the message.
4. No endpoint lists branches of a folder, or the selectable folders with their state.

## 1. Shapes considered

### Shape A (chosen): selection on the segment, pick rides on the message

- New per-segment **selection**: primary folder (existing `sessions.workspace_id`) + new
  `sessions.base_branch`; extras in a new `session_folders` table (intent), separate from
  `session_workspaces` (materialized checkout). `ensureExtras` reads the selection instead of
  `agent_workspaces` once the segment has one.
- `POST /api/threads/:id/messages` gains optional `workspace` (same fields as the PATCH). The
  route applies it through `changeWorkspace` / `setModel` / new `setFolders` **before** `send`,
  under the same rules, and returns the same `409` shapes when a decision is needed.
- Pros: reuses segment semantics, hand-over notes, `workAnswer`, freshness/sync/commit/PR per
  folder, the launch seam (no change for Sandcrab). Continuity: the agent keeps its
  `agent/<slug>` branch and harness resume across rounds. Migration is additive and nullable.
- Cons: "per round" is really "sticky from this round on" (the pick stays until changed). A
  branch change on a folder with kept work needs a decision, like a workspace change today.

### Shape B (rejected): immutable per-run workspace

- New `run_workspaces(run_id, workspace_id, base_branch, checkout_path, branch)`; every round
  gets fresh checkouts from the picked bases; runs are self-contained, sandbox fully ephemeral.
- Rejected: breaks the continuity every existing flow keys on (`session_workspaces` changes,
  freshness, sync, commit, PR, proposals, harness session resume tied to the cwd). Work from
  round N is invisible to round N+1 unless merged somewhere — a new merge problem. Duplicates
  `session_workspaces`. "Sandboxes are ephemeral" is true of the *process*, not of the
  checkout; checkouts live on the host and are mounted.

## 2. Frozen contracts

### 2.1 Data model (one migration per backend, per `packages/db/README.md`)

```sql
-- sessions: target branch of the primary folder. NULL = workspaces.base_branch.
ALTER TABLE sessions ADD COLUMN base_branch TEXT;
-- sessions: set when the owner picked the folder set for this segment.
-- NULL = legacy: extras = the agent's folders (today's behaviour, unchanged).
ALTER TABLE sessions ADD COLUMN folders_picked_at TEXT;

-- The picked extra folders of a segment (intent). Primary folder is NOT here.
CREATE TABLE session_folders (
  session_id   TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  base_branch  TEXT,              -- NULL = workspaces.base_branch
  position     INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (...),
  PRIMARY KEY (session_id, workspace_id)
) STRICT;

-- session_workspaces: the base this checkout was cut from (sync/behind/PR read it).
ALTER TABLE session_workspaces ADD COLUMN base_branch TEXT;  -- NULL = workspaces.base_branch
```

- `base_branch` values: never `agent/*`; must pass `assertBranchName`
  (`packages/workspaces/src`). Checked at the API edge and again in the engine.
- **Migration of existing runs: none.** Every new column is nullable; NULL means today's
  behaviour. Idempotent by construction. Agent-level `agent_workspaces` stays as the **default
  seed** for a new chat's selection (UI pre-fills from it).
- Repo functions (`packages/db/src/repos/sessions.ts`): `listSessionFolders(space, sessionId)`,
  `replaceSessionFolders(space, sessionId, rows[])` (one transaction: delete + insert + set
  `folders_picked_at`). Both backends, same signatures.

### 2.2 Resolved view (engine, one helper, kills scattered `workspace.baseBranch` reads)

```ts
// packages/engine/src/sessions/folders-of.ts (new)
export interface SessionFolder {
  workspace: Workspace;
  primary: boolean;
  /** Effective target: override ?? workspace.baseBranch. Null only when the repo has none. */
  baseBranch: string | null;
  /** Materialized checkout, if any (session row for primary, session_workspaces for extras). */
  checkout: { branch: string; baseSha: string; checkoutPath: string | null; changes: string } | null;
}
export function selectedFolders(space: SpaceRef, session: Session, agent: Agent): Promise<SessionFolder[]>;
export function effectiveBase(workspace: Workspace, override: string | null): string | null;
```

Rule: session-scoped code (`workdir.ts`, `sessions/actions/folders.ts`, `checkout.ts`,
`pull-requests.ts`, `writeup.ts`) reads the base through `effectiveBase` with the checkout's
recorded `base_branch`, never `workspace.baseBranch` directly. As built: `proposals/*`
(`propose.ts`, `tools.ts`) follows the chat's target too, so a proposal opens into the branch the
chat picked (Q4 answered).

### 2.3 Wire shapes (`packages/shared/src/sessions.ts` and `threads.ts`)

```ts
export const branchName = z.string().min(1).max(200)
  .refine((b) => !b.startsWith("agent/"), "Pick a branch of the repository");

export const workspaceFolderPick = z.object({
  workspaceId: z.uuid(),
  /** Null/absent = the folder's default base. Git folders only. */
  baseBranch: branchName.nullable().optional(),
});

/** What the composer sends. Every field optional: absent = unchanged. */
export const workspacePick = z.object({
  harness: z.string().min(1).max(64),
  model: z.string().min(1).max(200),
  /** Ordered; [0] is the cwd. [] = just chat, no folder. Max 1 + MAX_EXTRA_FOLDERS (5). */
  folders: z.array(workspaceFolderPick).max(5)
    .refine(uniqueIds, "A folder appears twice"),
}).partial().extend(workAnswer);   // decision + commitMessage, as threadSettingsInput

// messageCreateInput gains:   workspace: workspacePick.optional()
// threadSettingsInput gains:  folders  (same array); `workspaceId` stays, = folders:[{workspaceId}] shorthand

/** GET /api/threads/:id/workspace — what the strip shows. */
export const threadWorkspaceSchema = z.object({
  harness: z.string().nullable(),
  model: z.string().nullable(),
  folders: z.array(z.object({
    workspaceId: z.uuid(),
    name: z.string(),
    kind: z.enum(["git", "plain"]),        // plain = no base branch
    primary: z.boolean(),
    baseBranch: z.string().nullable(),     // effective
    defaultBaseBranch: z.string().nullable(),
    branch: z.string().nullable(),         // local agent/<slug>, null before first run
    remoteBranch: z.string().nullable(),   // polvo/<slug> once pushed
    behind: z.number().int().nonnegative().nullable(),
    ahead: z.number().int().nonnegative().nullable(),
    changes: sessionChanges,                // existing enum, sessions.ts
    status: z.enum(["ready", "cloning", "failed", "archived"]),
  })),
  /** Agent-level default folder set, for pre-filling a fresh chat. */
  agentDefaults: z.array(z.uuid()),
  maxFolders: z.number().int(),            // 1 + MAX_EXTRA_FOLDERS, or 1 when harness lacks extraDirs
});

/** GET /api/workspaces/:id/branches?q=&limit= */
export const workspaceBranchesSchema = z.object({
  defaultBranch: z.string().nullable(),
  items: z.array(z.object({ name: z.string(), sha: z.string(), committedAt: z.string().nullable() })),
  fetchedAt: z.string().nullable(),       // last updateBase; client may ask ?refresh=true
});
```

### 2.4 Endpoints

| Endpoint | Status | Notes |
|---|---|---|
| `GET /api/harnesses` | exists | models per harness. Add `extraDirs: boolean` to `HarnessDto` so the UI can cap folders |
| `GET /api/workspaces` | exists | selectable folders (web `useWorkspaces`). Reuse; no new list |
| `GET /api/workspaces/:id/branches` | **new** | `for-each-ref refs/heads` on the mirror, excluding `agent/*`, sorted by committer date, `q` prefix filter, default limit 50. `refresh=true` runs `updateBase` first (60 s TTL like `FETCH_TTL_MS`). 409 `not_git` for a plain folder, 409 `not_ready` while cloning |
| `GET /api/threads/:id/workspace` | **new** | `threadWorkspaceSchema`. Folds freshness in, so the strip makes one call (freshness endpoint stays for old clients) |
| `PATCH /api/threads/:id` | extend | accepts `folders` |
| `POST /api/threads/:id/messages` | extend | accepts `workspace`. Applied first; if it returns a non-ok outcome the message is **not** sent and the route answers the same `409` the PATCH would (`unsaved_work` with `options`, `busy`) |

Route homes: `GET /api/workspaces` lives in `apps/api/src/modules/settings/settings.routes.ts`;
branches go beside it as `apps/api/src/modules/settings/workspace-branches.routes.ts`. Thread workspace → `apps/api/src/modules/threads/workspace.routes.ts`.
DTO mapper in `apps/api/src/dto/`.

### 2.5 Engine API (`packages/engine/src/threads/types.ts`)

```ts
setFolders(space, threadId,
  folders: { workspaceId: string; baseBranch: string | null }[],
  o: { by; decision?; commitMessage? }): Promise<CommandOutcome>;
applyPick(space, threadId, pick: WorkspacePick, o): Promise<CommandOutcome>; // order: folders, then model
```

`applyPick` is what both the PATCH and the message route call. One code path.

## 3. Behaviour and failure modes

### 3.1 Folder set changes (per segment, under the thread lock, refused `busy` while a run is active)

| Change | Untouched segment (no runs, no checkout) | Used segment |
|---|---|---|
| Primary folder differs | move (existing `changeWorkspace`) | `nextSegment(workspace_changed)`, existing `workAnswer` flow |
| Primary base branch differs | update `sessions.base_branch` | primary `changes = none`: drop checkout, recut on next run from new base, **same segment**. Kept/unsaved changes: `409 unsaved_work`; `decision` as today, then recut. Never rebase silently |
| Extra added | insert `session_folders` | same: insert; `ensureExtras` cuts it on next run |
| Extra removed | delete row | delete selection row only. The `session_workspaces` checkout and its branch **stay** (kept work, PR still listed, discard still works). It is just not mounted |
| Extra base branch differs | update row | as primary-base rule, applied to that folder's `session_workspaces` row |
| `folders: []` | primary = null (scratch) | `nextSegment` as today's "just chat" |

Why removing does not delete: deletion is the owner's explicit `discard`; a pick must never lose
work (invariant I2).

As built (S4 review): a message's pick is applied first and stays applied even when the send
itself is then refused (busy chat, closed chat): the next message goes out with it. A target must
be one of the folder's own branches by exact name (`branch_not_found`, fetched once first), and
`commit` over an extra folder's unsaved work under a new target is refused (`extra_unsaved_work`)
rather than re-asked with only `discard`, which would drop the start folder's work too.

### 3.2 Model / harness changes mid-thread

Unchanged semantics of `setModel`: same harness → next run uses the model, same segment and
harness session. Other harness → new segment with a hand-over note. **The new segment inherits the
folder selection** (copy `session_folders` + `base_branch`; checkouts carried as
`nextSegment` already carries the primary checkout). Picking both a new harness and new folders in
one message makes **one** new segment, not two (`applyPick` folds them).

A harness without `extraDirs`: extras stay selected but are not mounted; the run notice says so
(existing `skipped` sentence path, one sentence per folder). API reports `maxFolders: 1`. As
built: the line under the message box counts only the folders the chat's program is given, and
the panel keeps only the start folder when the owner picks a program that takes one.

### 3.3 In the sandbox

No launch-seam change. `Workdir.extras` already becomes `RunRequest.extraDirs` and `LaunchFolder`
`extra` + `mirror` mounts; each folder has its own checkout and own `agent/<slug>` branch,
cut from **its** effective base. Sandcrab's cap of 4 extras is the product cap (`maxFolders` = 5).
A pick over the cap is refused at the API (`400`), not truncated.

### 3.4 At run end

Unchanged per folder: `session_workspaces.tip_sha`/`changes` per extra, `sessions` for primary;
commit, discard, PR, sync all take `workspaceId` already. PR base = the folder's **effective**
base (recorded `base_branch` on the checkout), so a chat picking `release/1.2` opens its PR into
`release/1.2`. Freshness "N behind X" names the effective base.

### 3.5 Invariants (Vero checks these)

- I1. A segment with `folders_picked_at IS NULL` behaves byte-for-byte as today (extras = agent's).
- I2. No pick deletes a checkout, a branch, or kept changes without a `decision`.
- I3. `base_branch` is never `agent/*` and always passes `assertBranchName`; checked at API and engine.
- I4. A message whose pick fails is not stored and starts no run (no half-applied round).
- I5. A pick applied while a run is active is refused `409 busy`; nothing changes.
- I6. Same pick twice = no-op (idempotent; message idempotency key covers the send).
- I7. A recut uses the effective base; freshness, sync and PR use the base the checkout was cut from.
- I8. Branch listing never exposes `agent/*` or `refs/polvo/*`, and never returns credentials/URLs.

Failure modes: folder still cloning → refused at pick (`not_ready`), or skipped with notice if
it regresses before the run; base branch deleted upstream → recut fails `workspace_unavailable`
naming the branch, existing checkout untouched; fetch failure on `refresh` → list from mirror with
stale `fetchedAt`; archived workspace in a selection → dropped from the view, run notice.

Security (proportionate): branch names are owner input into git argv → `assertBranchName` +
`--` separators, already the pattern. No new trust edge; no credentials move.

## 4. Implementation DAG (backend only)

```
S1 shared+db ──┬── S2 engine selection/workdir ──┬── S4 applyPick + routes (threads)
               │                                  │
               ├── S3 branches (workspaces+route) ┘
               └── S5 effective-base refactor (sessions/actions)  ── joins before S4 merge
```

| Slice | Files (owned) | Depends | Done when |
|---|---|---|---|
| **S1 contracts** | `packages/shared/src/sessions.ts`, `threads.ts`; `packages/db` migrations (both backends), `repos/sessions.ts` repo fns + tests | — | schemas exported; migration applies on SQLite + PG; repo tests for replace/list |
| **S2 selection** | new `packages/engine/src/sessions/folders-of.ts`; `sessions/workdir.ts` (`ensureExtras` reads selection when picked; `createCheckout` gets effective base; recut path) | S1 | I1, I7 unit tests; legacy segment test unchanged |
| **S3 branches** | `packages/workspaces/src/mirrors.ts` (`listBranches`), new `apps/api/src/modules/settings/workspace-branches.routes.ts`, `app.ts` registration | S1 | lists non-agent heads, prefix filter, `not_git`/`not_ready`; I8 test |
| **S5 effective base** | `packages/engine/src/sessions/actions/{folders,checkout,pull-requests}.ts`, `sessions/writeup.ts` | S1 (+ `folders-of.ts` signature from S1's frozen §2.2; stub ok) | freshness/sync/PR use recorded base; I7 |
| **S4 pick** | `packages/engine/src/threads/service.ts`+`types.ts` (`setFolders`, `applyPick`, segment inheritance), `apps/api/src/modules/threads/threads.routes.ts` (PATCH + messages), new `threads/workspace.routes.ts`, `apps/api/src/dto/` mapper, `HarnessDto.extraDirs` in instance route | S2, S5 | I2, I4, I5, I6 tests; route-table test updated |

Shared-file warnings: `apps/api/src/app.ts` touched by S3 and S4 (one line each, merge-safe);
`threads.routes.ts` S4 only; `workdir.ts` S2 only; S5 must not touch `workdir.ts`. S2 ∥ S3 ∥ S5
in separate worktrees after S1.

Verification surface for Vero: invariants I1–I8 as named tests; one live check on a dev
instance — pick two git folders with different bases, send a message, confirm two `--add-dir`
checkouts on their own `agent/` branches, commit in one, open PR, confirm PR base; then change one
folder's base with kept changes and confirm `409 unsaved_work`.

## 5. Open questions for the owner

- **Q1. "Branch" meaning.** Recommended: the **target** branch (the `agent/<slug>` branch is cut
  from it, syncs from it, PRs into it). Alternative: work **directly on** an existing branch
  (e.g. continue a PR's branch) — needs the pinned `edit` checkout path and has push-safety
  implications; propose as a follow-up.
- **Q2. Sticky vs one-shot.** Recommended: a pick sticks for the chat until changed (the strip
  shows the current state). One-shot per round means recut/remount every round and loses continuity.
- **Q3. Agent-level folders.** Keep `agent_workspaces` as the default for new chats (recommended),
  or retire the 3-dot "Works in" + agent folders once the composer lands?
- **Q4. Proposals.** Agent proposals (`packages/engine/src/proposals/*`) targeted the repo default
  base. Should they follow the chat's picked base too? Answered: yes. A proposal follows the
  chat's target, as its pull request does (§2.2).
- **Q5. Cap.** 1 primary + 4 extras (Sandcrab's mount budget). OK as the product limit?
- **Q6. Plain (non-git) folders** in the multi-select: allowed with no branch control (recommended)?
