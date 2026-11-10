# @polvo/plugin-claude

The Claude Code harness: `claude -p --output-format stream-json` behind harness contract v2 (`@polvo/kernel`). Imports `@polvo/kernel` and node builtins only.

```ts
import { claudePlugin } from "@polvo/plugin-claude";
await kernel.load([claudePlugin, ...]);
```

Checked against `claude` 2.1.322 on macOS on 2026-11-10, with 15 short real prompts. Recorded output is in `test/fixtures/` (scrubbed: paths, user name, credential expiry); every parser test runs on it.

## What the host passes

`HostContext.env` (the composition root fills it):

| Variable | Use |
| --- | --- |
| `POLVO_ISOLATION=none` | Development: runs sign in with the current user's own Claude Code login |
| `HOME`, `USER` | That user. Read only with `POLVO_ISOLATION=none` |
| `PATH` | Where a bare binary name is looked up. Never given to runs |
| `POLVO_CLAUDE_BIN` | Default binary, overridden by the `binaryPath` setting |

Settings: `binaryPath`, `token` (secret: a `claude setup-token` token, or an `sk-ant-api…` key), `extraAllowedTools` (comma separated rules such as `Bash(make:*)`), `permissionTool` (toggle). Action `testPrompt` sends one prompt to Haiku with no tools and no saved session.

## Sign-in

Chosen per run, in order:

1. `req.env` already has `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`: used as is.
2. The `token` secret: added as `CLAUDE_CODE_OAUTH_TOKEN` (or `ANTHROPIC_API_KEY` for an API key). HOME stays the space's harness HOME.
3. `POLVO_ISOLATION=none`: `HOME`, `USER` and `LOGNAME` of the developer replace the child's. Nothing else of the host env is added. Verified: without `USER`, or with another HOME, the macOS keychain login is not found.
4. Otherwise nothing, and the CLI reports "not logged in" as a failed result.

In development the conversation store is therefore the developer's own `~/.claude/projects`.

## Command line

```
claude -p --output-format stream-json --verbose --include-partial-messages
  (--session-id <uuid> | --resume <id>)
  --setting-sources "" --strict-mcp-config [--mcp-config <runDir>/claude-mcp.json]
  --permission-mode (acceptEdits | dontAsk)
  (--permission-prompts none | --permission-prompts host --permission-prompt-tool mcp__polvo__permission)
  --tools <built-ins> --allowedTools <rules> --disallowedTools <rules>
  --max-turns <n> [--max-budget-usd <usd>] [--model <id>]
  [--append-system-prompt-file <runDir>/claude-instructions.md] [--plugin-dir <runDir>/claude-plugin]
```

Prompt and attachment paths go on stdin. Env adds `MCP_TOOL_TIMEOUT=660000`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, `DISABLE_AUTOUPDATER=1` (`req.env` wins over these).

- `edit`: `acceptEdits`, tools `Read Write Edit Glob Grep Bash` (+ `Skill` with skills, + `WebFetch WebSearch` with network). Allowed without asking: those tools, `Bash(npm|npx|pnpm|node|polvo-site:*)`, `Bash(git status|diff|log:*)`, every granted `mcp__polvo__*`, the `extraAllowedTools` setting. Denied: git commit/push/reset and friends, curl, wget, secret files, `.claude/` writes, reads outside the roots holding the workdir, everything in `runDir`.
- `read` and the summary run: `dontAsk`, tools `Read Glob Grep`, nothing else. A summary run gets no MCP config and no skills.
- Anything that would prompt is refused (`--permission-prompts none`), unless the `permissionTool` setting is on and the run has the proxy: then the CLI asks `mcp__polvo__permission`.

## Permission prompt tool

Verified on 2.1.322 (`--permission-prompt-tool` is hidden from `--help` but works). The CLI calls the MCP tool `permission` with `{ tool_name, input, tool_use_id }` and reads the first text block of the result as JSON: `{ "behavior": "allow", "updatedInput": {...} }` or `{ "behavior": "deny", "message": "..." }`. A denied call reaches the model as a failed tool result with the message, and is listed in the result's `permission_denials`. It is asked only for calls `acceptEdits` and the allow list do not already permit: in that mode the CLI itself allows read-only commands (`ls`, `cat`, `uname`, `whoami`) and file commands in the workdir (`echo > f`, `rm f`). The tool also appears in the model's tool list.

## Stream to events

| CLI | Event |
| --- | --- |
| `--session-id` / `--resume` value | `conversation`, before the first byte |
| `stream_event` `text_delta` | `text`, `delta: true`, `messageId` = `<api message id>:<block index>` |
| `assistant` text block | `text`, `delta: false` (closes it) |
| first `assistant` of a message id | `turn`, and `context` = input + cache read + cache creation + output tokens of that call |
| `assistant` `tool_use` / `user` `tool_result` | `tool` start / end; `origin: app` for `mcp__polvo__*`; `ok = !is_error` |
| `system` `compact_boundary` | `compacted` (`trigger`, `preTokens`), then `context` with `post_tokens` |
| `system` `status` `compact_result: failed` | non-fatal `error` |
| `result` | `usage` (total for this process), `cost` (exact, this process), `result` |

Cost: `total_cost_usd` is cumulative for the conversation across `--resume` (verified). The run's cost is the sum of `model_usage_since_last_result[*].costUSD`, which counts this process only, including a compaction's own call; without it, total minus `priorCostMicrousd`. Context limit: the model table, then `modelUsage[*].contextWindow` from the result. Messages of a subagent (`parent_tool_use_id` set) and the user-text the CLI replays (skill bodies, compaction summaries) are ignored. Tool calls left open by a crash end with `ok: false`.

## Skills

Written as a plugin in `runDir/claude-plugin` (`.claude-plugin/plugin.json` named `polvo`, `skills/<slug>/SKILL.md` plus files). The model sees them as `polvo:<slug>` and loads them with the `Skill` tool. The sentinel test passed with `--setting-sources ""`: the model called `Skill` and answered with the word only the skill held. The fallback in architecture table 4.1 is not needed. The CLI's bundled skills stay listed too; the user's own `~/.claude/skills` do not.

## Compaction

`compaction: "self"`. Manual `/compact` on a resumed session emits `status: compacting`, `status: null` with `compact_result: success`, `compact_boundary` with `trigger: manual`, `pre_tokens`, `post_tokens`, then a result with `num_turns: 0`. Automatic compaction (forced with `--autocompact 100000` on a 300k-token conversation) ran before the next request and reported `compact_result: failed`, `compact_error: too_few_groups`, because that conversation had one turn; a successful automatic compaction was not observed. It is mapped from the same `compact_boundary` with `trigger: auto`.
