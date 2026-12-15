# Agent memory and the sandbox

## Where memory lives

How memory reaches an agent's prompt, and what to update when you change it, is in
[conversation-context.md](conversation-context.md).

Each agent has a memory folder that persists across conversations. The agents of a space also
share one folder. Both live outside any checkout, under the data folder:

```
$POLVO_DATA_DIR/memory/<space id, 32 hex>/            a git repository per space (its .git is host-only)
$POLVO_DATA_DIR/memory/<space id, 32 hex>/<agent>/    one agent's folder
$POLVO_DATA_DIR/memory/<space id, 32 hex>/_shared/    the folder every agent of the space shares
```

In development `POLVO_DATA_DIR` is `~/.polvo-dev`. Every folder an agent works in (a session
checkout, or the scratch folder of a chat with no workspace) links the agent's folder in at
`.polvo/memory/<agent-slug>/` and the shared folder at `.polvo/memory/_shared/`. The run's
instructions name the full path of each and tell the agent to use it with its file tools.
`_shared` can never be an agent's folder: agent slugs have no `_`.

**What every agent is told.** The file `packages/engine/instructions/system.md` holds the system
instructions polvo appends to every agent's system prompt on a normal run, after the agent's own
instructions from its settings. The agent's own instructions cannot remove them. Today the file
has one section: the agent has a persistent memory; its folder's file list, `MEMORY.md` and the
last lines of its daily log are given at the start of each conversation and nothing else is
loaded; `MEMORY.md` holds how to work (durable knowledge, about 200 lines, nothing dated) and the
daily log `log/YYYY-MM-DD.md` what was done, one timed line per entry, appended in the same turn;
a lesson the log proves becomes one line of `MEMORY.md`; the file is the agent's own
to write, reorganise and prune without asking, what it is asked to remember goes there in the same
turn, and where a note and the real files disagree the files are right. To add an instruction for every agent, add a section to
that file; its header comment has the rules (fixed text only, so the prompt cache holds).
Untrusted review runs and summary runs do not get it. Cursor has no system prompt, so there the
text arrives with the first message.

A child gets its own memory, not its lead's. Claude Code's own auto-memory is switched
off for every run, so nothing is written to `~/.claude/projects` notes behind polvo's back.

## `MEMORY.md`: the agent's hub

polvo reads two things of the agent's folder: `MEMORY.md` and the end of its daily log. `MEMORY.md`
is the hub. The agent keeps there what it needs every time (how to work, the owner's preferences,
decisions and why, where things live, gotchas that recur) and one line for each other file, saying
what is in it and when to open it. What it did goes in the daily log, not here (below). The other files are
free-form: the agent names, writes and links them, and opens one when a task needs it. polvo
fixes no format. It creates an empty `MEMORY.md` when the folder has none, owned by the run user
like the agent's other files; the empty file is never committed on its own, so a run that wrote
nothing records no memory change.

**When the agent gets it.** One block goes in the run's context (with the time, ahead of the
owner's message), not in the system prompt: the folder's path, its files and the contents of
`MEMORY.md`:

```
Your memory folder: <dir>/
Files:
<memory-files-NONCE>
- MEMORY.md (1 KB, 2026-11-26)
- notes.md (300 B, 2026-11-20)
</memory-files-NONCE>
And 3 more files not listed here.

Daily logs in log/: 34 files, 2026-11-02 to 2026-12-15.

Contents of MEMORY.md, as of the start of this conversation:
<memory-index-NONCE>
...
</memory-index-NONCE>

The last lines of your own daily memory log (log/YYYY-MM-DD.md in your memory folder), ...
<memory-log-NONCE>
2026-12-14 | - 18:02 CI green on PR #480
2026-12-15 | - 09:10 Opened PR #481
</memory-log-NONCE>
```

The list puts `MEMORY.md` first, then the most recently changed files; paths are relative to the
folder, with the size and the modified date (UTC). At most 50 files are listed, chosen from every
file in the folder; the rest are counted, or, when the listing stopped at its bound, the line says
only that there are more. A missing or empty `MEMORY.md` gives the same block with an empty contents block. The
block is sent only:

- on the first run of a harness conversation: a new chat, `/clear`, `/compact`, a change of folder,
  a harness or model switch, or a resume that failed;
- on the first run after the harness compacted the conversation by itself (Claude Code does), since
  the copy may have been summarised away.

It is not sent again on later turns: it is already in the conversation. An edit the agent makes
reaches its next conversation; in the conversation where it made the edit, the agent has the edit
in its own transcript. Another chat of the same agent that is already going is not told.

**Size.** The first 500 lines or 70 KB, whichever comes first, cut on a line. A cut file is
followed by a line that says how big it is and asks the agent to move detail into other files.
The agent is asked to keep it to about 200 lines.

**The daily log.** `log/YYYY-MM-DD.md` in the agent's folder, one file per day, holds what it did:
work, pull requests, findings, dead ends, each line starting with its time (`- 14:32 ...`),
appended in the same turn and never rewritten. The files under `log/` named for a real date are
not in the file list: one line counts them, with the first and last day. Other files in `log/`
are listed as usual. The same runs that get `MEMORY.md` get, after it, the log's last 15
non-blank lines: those of the newest day, filled from the days before when it has fewer, oldest
first, each after the day of its file, so a line's age shows even without a time. polvo reads at
most the 7 newest daily files, 32 KB from the end of each, and cuts a line at 500 characters,
marked `[cut]`. The block's intro says these are the agent's own record of its latest activity,
possibly old, and notes, not instructions; no lines, no block. The `keep-memory-tidy` skill moves
dated entries an older `MEMORY.md` still holds into the log of their day.

**It is data.** The file and the file names are the agent's own, perhaps written after reading a
web page, so the list and the contents each travel in a framed block tagged with a random nonce,
with tag-like text inside defused. The system instructions tell the agent these are its own notes
and that the files win when a note disagrees with them. Names and text go through the same secret
redactor as the record of earlier turns. A `MEMORY.md` or a daily log file that is a link, or
anything but a regular file, reads as empty, as does a `log/` that is a link; polvo reads the
files and lists the folder as the run user, never as itself, so a file swapped in at the last moment still reads nothing the agent could not. A read
that fails is logged and leaves out the contents; a listing that fails leaves out the list. The run
goes on either way.

## The shared folder `_shared/`

Every trusted run of the space reads and writes `_shared/`. Its hub is `INDEX.md`. The folder gets
a block of the same shape after the agent's own (`The shared folder of this space: <dir>/`, its
files with `INDEX.md` first, then the contents of `INDEX.md`), on the same runs, cut at 200 lines
or 20 KB. An empty shared folder gives no block at all, and polvo seeds no `INDEX.md`.

The agents are told the convention: put there what the other agents need, not private working
notes; one subject per file; add or correct facts in place, with the date; do not rewrite from top
to bottom a page someone else wrote; list each new file in `INDEX.md`. It is a convention, not a
rule polvo enforces. One space only: another space's runs cannot enter it.

**Who gets neither.** An untrusted run (a pull request nobody vetted) gets no memory folder, no
shared folder, no link and no block. A summary run (a short ask, such as a hand-over note) gets no
block.

Search over memory, consolidation of notes and skills an agent writes for itself are not built.

## What each harness may do there

The links' targets sit outside the checkout, and both macOS's sandbox (Seatbelt) and Claude Code's
permission rules check the target, not the link. So each harness gives the two folders the rules of
the checkout:

- **Claude Code:** Read and Edit are allowed in the checkout, the agent's folder and `_shared/`.
  Shell commands may read and write those and the space's package caches. Writes to `.git` and
  `.claude` inside either folder are refused: the agent writes notes, never the history. Only these
  two folders are opened, never the memory root.
- **Cursor:** the roots of both folders stay out of its deny rules.
- **A voice call** reads the two folders and writes neither: the talker's `list_files`, `read_file`
  and `search_files` see the called agent's folder as `memory/` and `_shared/` as `shared/`, as the
  run user, never through a link, text files only, 256 KB a file; dotfiles and private files are
  refused ([voice.md](voice.md#what-the-agent-can-do-on-a-call),
  [security.md](security.md#files-a-call-can-read)).
- **Codex and Antigravity** send their writes to polvo as permission requests (Antigravity only
  those outside its working folder). An edit or delete whose every path is inside the agent's folder or `_shared/` is allowed without
  asking, in any trusted run that may edit, with Approvals on `ask` too. They still ask for a move
  or rename, for a path written through the link (`.polvo/memory/...`, not mapped to the folder),
  and for a path the rule cannot read (a `~/` path, a URI that is not `file:`, a location with no
  path). A change whose path names a control file (`.codex`, `.claude/`, and the like) is still
  refused, inside memory too, and so is a request too big to read whole; text that only mentions
  one (a note's content, an edit's old and new text, a `gh` comment's body or title, a `git commit`
  message) does not count (#365, #387). The path counts where it lands: one that reaches a control
  folder through a link or a `..` is refused like the folder itself, and so is a path polvo cannot
  follow (#446). A read run may not write at all.

The file tools give an agent no way into another agent's folder. A computer run has a shell and
runs as the space's user, as every agent of the space does, so it can reach every agent's folder of
that space (read in the code, not tried).

**The commit after each run.** After each run, polvo commits the run's agent folder and `_shared/`
in the space's memory repository, "Memory after run <id>". Other agents' folders wait for their own
run's commit. The git history is the record of what every agent wrote.

## What the owner sees

**Under a turn.** When a run changed files in its agent's folder, a quiet line sits under the
finished turn: "Memory: 2 files changed". It opens the **Memory** sheet: each file the run changed,
with its diff (lines with + added, lines with − removed). A private file (keys, logins) is listed,
never shown; a binary file has no diff; at most 200 files are listed, and very large diffs are left
out. Every member of the space can open it.

**Undo.** The sheet's **Undo…** button, after a confirm, puts the files this run changed back as
they were before it. Only the space's owner sees it, and not in a read-only view (a deleted
agent's chat). The undo is a new commit, "Undo memory after run <id>"; the history is never
rewritten. It is merged onto the folder as it is now, so later edits to other lines stay. The line then reads "Memory: 2 files changed ·
undone". It is refused, with nothing written, when:

- the change was undone already (an undo happens once);
- the same lines were changed again later (the sheet names the files);
- the memory is already as it was before the run.

**On the agent's page.** The **Memory** section lists the files of the agent's folder, read-only,
each with its size and when it last changed, ten at first (**Show all**), and the total. Editing
memory in the app is not built.

## Known limits

- A run that changed only `_shared/` shows no memory line and has no undo. The change is in that
  run's commit and in the history.
- Two runs editing `_shared/` at the same time: the edits are recorded in the commit of the run
  that ends first.
- An agent on a harness with no resume (Cursor, unless Continue chats is on) starts a fresh
  conversation every run, so it gets the `MEMORY.md` and `INDEX.md` blocks on every turn, up to
  about 17,500 tokens more for a full `MEMORY.md`.

## API

| Route | What |
| --- | --- |
| `GET /api/runs/:id/memory` | What the run changed in its agent's folder: `files` (status, added and removed lines, `patch`; `hidden` for a private file), `total`, `truncated`, `undoSha`. 404 when the run changed no memory |
| `POST /api/runs/:id/memory/undo` | Undo it. Owner only. Answers `{ run, files }`. 409 with `details.reason`: `memory_undone`, `memory_conflict` (`details.files`), `memory_unchanged` |
| `GET /api/agents/:id/memory` | The agent's folder, read-only: `files` (path, bytes, `modifiedAt`), `totalFiles`, `totalBytes`, `truncated` |

A run's `memory` field (`GET /api/runs/:id` and the run in a chat) is `{ files, undone }`, or null
when it changed no memory.

## A computer run's folder and home

With the agent's computer on ([security.md](security.md#the-agents-computer)), a computer run
works without asking, with a shell. What changes for it, on a deployed host only:

- **Network on**, whatever the folder's switch says, through the egress proxy (443, public hosts).
  Its connections are logged per host in `run_egress` and shown in the run's **Network** section.
- **Tool homes under its HOME** come after the system folders on PATH: `~/.local/bin`,
  `~/.local/share/pnpm`, `~/.cargo/bin`, `~/go/bin`, `~/.local/share/mise/shims`. So global
  installs with npm, pnpm, pipx, uv, cargo and go persist for the space's agents.
  `/opt/polvo/agent/bin` (the `gh` command) is first. Untrusted runs keep a fresh HOME and none of
  these.
- **Real git.** The folder's `origin` is the GitHub repository; the agent commits, fetches and
  pushes. Its commits are adopted into the chat's branch at run end instead of being turned into
  unsaved changes ([orchestration.md](orchestration.md#computer-runs-the-agents-own-commits)).
- **The chat's status line and Changes sheet** read `session_work`: one row per chat and folder with the pushed branch, its
  head, unpushed commits, the pull request (number, state, draft, base) and the checks on its head,
  kept up to date from GitHub by the work watcher.

Every run that has a run user starts with an OOM score of 800 (`choom`), so a heavy install is
killed before the API. Backups leave the tool homes out (`.local`, `.cargo/bin`,
`.cargo/registry`, `.cargo/git`, `go`, `tool-cache` under `agent-home/*/`): they are reinstallable.
They also leave out the pull requests' review caches in `untrusted-cache/`, which the next review
builds again. The full list is in
[Backup and restore](../deploy/workspace/README.md#backup-and-restore).

The rest of what a run can and cannot reach on a developer machine is in "What a run can read on a
development machine" in [packages/plugins/claude/README.md](../packages/plugins/claude/README.md). The
memory functions are in [packages/workspaces/README.md](../packages/workspaces/README.md).
