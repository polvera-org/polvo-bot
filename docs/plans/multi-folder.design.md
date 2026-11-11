# Multi-folder agents: design

Owner request (2026-11-11): an agent may use several folders. One is the default and is the
run's current directory; the agent reads the conversation to pick the folder it is about, and
asks when unclear. "Folder" is the word in the app; the code keeps "workspace".

## Data model

Tenant migration `0006_agent_folders`, additive only. No existing row changes.

- `agents.default_workspace_id` stays as it is and stays the default (the cwd). Every existing
  agent keeps its one folder as its default, with no extras: nothing to move.
- `agent_workspaces (agent_id, workspace_id, position)`: the agent's **extra** folders, in order.
  PK `(agent_id, workspace_id)`, both foreign keys `on delete cascade`. The default is never in
  this table (the API removes it when writing).
- `session_workspaces (session_id, workspace_id, slug, branch, base_sha, tip_sha, checkout_path,
  changes, pr_url)`: one row per extra checkout a session made. Same meaning and checks as the
  matching `sessions` columns, which keep describing the default folder. PK
  `(session_id, workspace_id)`; `session_id` cascades, `workspace_id` cascades too (an archived
  workspace keeps its row; a deleted one has no mirror left to act on).

Why not one join table with `is_default`: `default_workspace_id` is read in ~20 places (router,
delegation, threads, DTOs, market). Keeping it as the default and adding extras beside it keeps
every one of them correct unchanged, and the migration moves no data.

API (`AgentDto`, create and patch): `workspaceIds: uuid[]` is every folder the agent may use,
default first. Rules on write:

- `workspaceIds` given, `defaultWorkspaceId` null or absent: the first one is the default.
- `defaultWorkspaceId` given and not in `workspaceIds`: it is added in front.
- Only `defaultWorkspaceId` given (an old client): it replaces the default, the extras stay (minus
  the new default). The old default is dropped, not kept as an extra: an old one-folder screen
  never widens access by switching folders.
- Only `defaultWorkspaceId: null`: no folder at all. Extras only ever exist beside a default.
- `workspaceIds: []` with a null default: no folder (scratch), as before.

## One checkout per folder

`workdirs.ensure` prepares the default exactly as today (`checkouts/<hex>/<sessionId>`), then one
checkout per extra folder **of the session's agent** at `checkouts/<hex>/<sessionId>--<workspaceId>`:
a sibling under the space's own checkouts root, made by the same `createCheckout` from the same
per-space mirror, with the same `runAs`/`gid`, branch `agent/<slug>` (the session's slug), and the
agent's memory link. Nothing outside the space's checkouts root can ever become a folder: the
path is built by the engine from ids, and `createCheckout` already refuses anything outside the
data directory.

- Made on the first run that needs it, and recorded in `session_workspaces`.
- An extra that is not usable (archived, still cloning, failed, no base branch, checkout failed)
  is skipped with a notice in the run; the run goes on in the others. A broken default still
  fails the run, as today.
- The harness is given the extras the agent has **now** and the session has a checkout for. A
  folder removed from the agent is no longer given to the harness; its checkout stays, so its work
  can still be committed or discarded.
- Helper sessions (delegated work, `parentSessionId` set) and untrusted runs get no extras: a
  helper works in its caller's folder (and session actions refuse on helpers anyway), an
  untrusted run is one pinned checkout by design (§6.1).
- A new segment (`/new`, `/clear`, compaction, a default-folder change) moves the extras' rows
  to the new segment: their work is never lost to a segment change. The commit/discard question
  on a segment change is about the default folder only, as today.

During a run every extra checkout is leased like the default (`acquireRun`), so commit and discard
on it refuse while the agent works. `.env` values in the extras are added to the redactor. When a
run ends, the agent's own commits in each extra are folded back like the default, and each row's
`changes`/`tip_sha` is updated.

## Giving the harness access

Kernel: `RunRequest.extraDirs?: string[]` (absolute, real paths the adapter must allow like the
workdir) and `HarnessCapabilities.extraDirs?: boolean` (absent = false). The engine fills
`extraDirs` only for a harness that says `true`.

- **Claude Code** (`extraDirs: true`): one `--add-dir <path>` per folder, plus the same
  `Read(/<path>/**)`/`Edit(/<path>/**)` allow rules as the workdir, kept out of `outsideDenies`,
  and added to the development sandbox's `allowRead`/`allowWrite` (with `.claude` in each denied
  for writing). Untrusted runs never get any.
- **Cursor**: `cursor-agent` 2025.09.12 (the one installed and tested against) has no
  `--add-dir` or equivalent (`cursor-agent --help`). Making the cwd a parent of all folders is not
  safe: Cursor merges `.cursor/*.json` and `.claude/settings*.json` from the cwd and its parents
  (S-02), and the checkouts root would expose every other session's checkout. So Cursor stays at
  the default folder only. Its capability is absent, the engine gives it no extras and lists none
  in its instructions, and the editor says so. No change to the Cursor plugin.

Isolation is unchanged: same harness user and group, same egress grant, same model proxy (S-01),
same secret leak guard. Extras are checkouts of the space's own workspaces only.

## How the agent knows

When a run has extras, the host lines say:

> Folders you can use: "api" (/…/checkouts/…/<session>, the default and your current directory),
> "web" (/…/checkouts/…/<session>--<id>). Each is a checkout on branch agent/<slug>. Work in the
> folder the conversation is about; ask the owner if it is unclear.

Memory and skills are unaffected.

## Session actions per folder

`status`, `diff`, `diffFile`, `commit`, `discard`, `requestPr` take an optional `workspaceId`.
Absent or equal to the session's default: the default folder, exactly as today. Otherwise the
extra checkout of that workspace in this session (`no_checkout` when there is none). Commit and
discard update that folder's row; a push/PR approval binds to that folder's workspace, branch,
commit and remote, and the PR link lands on that row. Helper sessions still refuse.

HTTP: `GET /api/sessions/:id/diff?workspaceId=…`, and `workspaceId` in the commit, discard and PR
bodies. `SessionDto.folders` lists the extra folders with branch, changes and PR link;
`ThreadSegment.extraFolders` lists the folders the next run gets besides the default.

## Web

- Agent editor, "Where it works": the folders as checkboxes (the kit's `Checkbox`), one marked
  "Default" and the others with "Make default". Help line: the default is where each chat starts;
  the agent picks among the rest from the conversation. Cursor note when Cursor is picked.
- Chat header: "in api" becomes "in api +2 folders", with the names in the tooltip.
- The chat's /diff, /commit, /discard and /pr stay on the default folder in this change; extras
  are reachable through the API. Per-folder actions in the chat are a follow-up.
