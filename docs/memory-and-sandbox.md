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

The rest of what a run can and cannot reach on a developer machine is in "What a run can read on a
development machine" in [packages/plugins/claude/README.md](../packages/plugins/claude/README.md). The
memory functions are in [packages/workspaces/README.md](../packages/workspaces/README.md).
