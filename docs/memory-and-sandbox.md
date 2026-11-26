# Agent memory and the sandbox

## Where memory lives

Each agent has a memory folder that persists across conversations. It lives outside any checkout,
under the data folder:

```
$POLVO_DATA_DIR/memory/<space id, 32 hex>/            a git repository per space (its .git is host-only)
$POLVO_DATA_DIR/memory/<space id, 32 hex>/<agent>/    one agent's folder
```

In development `POLVO_DATA_DIR` is `~/.polvo-dev`. Every folder an agent works in (a session
checkout, or the scratch folder of a chat with no workspace) links that folder in at
`.polvo/memory/<agent-slug>/`. The run's instructions name the folder's full path and tell the agent
to read it when a task may depend on earlier work and to write down what will matter later. After
each run, polvo commits what changed, so the git history is a record of the agent's memory.

A delegated helper gets its own memory, not its caller's. Claude Code's own auto-memory is switched
off for every run, so nothing is written to `~/.claude/projects` notes behind polvo's back.

## How the sandbox lets it in

The link's target sits outside the checkout, and both macOS's sandbox (Seatbelt) and Claude Code's
permission rules check the target, not the link. So the Claude Code harness gives the agent's own
memory folder the same rules as its checkout:

- Read and Edit are allowed in the checkout and in the agent's memory folder.
- Shell commands may read and write the checkout, the memory folder and the space's package caches.
- Writes to the memory folder's `.git` and `.claude` are refused: the agent writes notes, never the
  history.
- Only the agent's own folder is opened, never the memory root, so one agent cannot write another's
  memory.

The Cursor harness keeps the memory folder's root out of its deny rules for the same reason.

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

The rest of what a run can and cannot reach on a developer machine is in "What a run can read on a
development machine" in [packages/plugins/claude/README.md](../packages/plugins/claude/README.md). The
memory functions are in [packages/workspaces/README.md](../packages/workspaces/README.md).
