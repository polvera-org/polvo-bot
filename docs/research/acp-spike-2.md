# Spike 2: one ACP harness plugin for Claude, Antigravity and Codex

Run on 25 November 2026. A time-boxed research spike that follows
[acp-spike.md](acp-spike.md). Throwaway code, no product change. The question: can one ACP
harness plugin, with one small profile per agent, carry Claude (through `claude-agent-acp`),
the Antigravity CLI (`agy acp`, native) and Codex (through `codex-acp`)? This spike closes the
gaps that spike 1 listed under "Not verified", and adds Antigravity.

Marks: **[ran]** observed in this spike; **[read]** read in shipped code, binary strings, docs or
changelogs, not executed.

## Environment

- An arm64 Mac, Node 22.19. The client is a raw JSON-RPC client written for this spike (no SDK
  wrapper, so every message is visible). Every message was logged, with token-shaped strings
  and the spike's own bearer tokens redacted. A grep of all 1,869 logged messages found no
  token. The client declared `fs` and `terminal` as false, so every agent used its own tools.
- `@agentclientprotocol/claude-agent-acp` **0.112.0**. It bundles `@anthropic-ai/claude-agent-sdk`
  0.3.331 and Claude CLI 2.1.331. The local CLI is 2.1.332.
- `@agentclientprotocol/codex-acp` **2.12.0**. It bundles `@openai/codex` 0.171.0 and its own
  ACP SDK 2.9.1.
- Antigravity CLI `agy`. It was 1.5.16 at the start and **updated itself to 1.5.17 during the
  spike**; the ACP server reports 1.5.17.
- `@agentclientprotocol/sdk` 2.12.0 and `@modelcontextprotocol/server` 2.4.0 were used only to
  serve a tool over MCP-over-ACP.
- All npm installs used `--ignore-scripts` at exact versions.
- All agent work ran in one throwaway git repo per agent. Each repo held `notes.txt`; later
  tests added `secret.txt`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` and planted config files.
- Logins: the existing local ones. No API key was set. Codex's login file was checked for
  existence only.
- Models, the cheapest each agent offers:
  - Claude: `haiku` (Haiku 5.5).
  - Codex: `gpt-5.6-luna` with `reasoning_effort: low`.
  - agy: `gemini-3.8-flash` with `thought_level: low`.
- No run skipped permissions. Every permission answer came from the client, one request at a
  time.

## Verdict

**Yes for the run loop, with three agent profiles. But two agents need host-side defences that
ACP cannot give, and one of them is a blocker until it is fixed or worked around.**

- One client handled all three agents with the same message kinds:
  - `session/new`, `load` and `resume`; `set_mode` and `set_config_option`.
  - `session/prompt` and `session/cancel`; `session/request_permission`.
  - stdio and HTTP-with-bearer MCP.
- The differences fit in a profile table (below). Pick permission options by `kind`, never by
  id.
- **Claude: no blocker.**
  - `CLAUDE_CODE_EXECUTABLE` plus `mcpServersDelivery: "initialize"` keeps MCP headers off argv.
  - `set_mode default` reliably makes it ask.
  - Re-sending the model after a load fixes the lost model.
  - `ANTHROPIC_BASE_URL` reaches the CLI.
  - MCP-over-ACP works, and each tool call names the session and the tool call.
  - The host must pass hardening options on every session; their launch defaults are unsafe
    (see Security).
- **Codex: blocker on cancel.**
  - `session/cancel` returns `cancelled` in 8 ms, but the shell command keeps running and
    finishes its side effect [ran, twice]. polvo's process-group kill would have to run on every
    cancel, not only as a backstop.
  - A project `.codex/config.toml` in the working directory is loaded, and it can start an
    arbitrary command (an MCP server) at `session/new` without asking. The repo was not listed as
    trusted [ran]. A Codex profile needs a working directory the agent cannot have written, or an
    isolated config home.
- **Antigravity: blocker on configuration.**
  - The run loop works: ask-mode permissions, cancel, resume, stdio and HTTP MCP, models, persona.
  - But it reads `.agents/mcp_config.json` from the repo and starts that command during the first
    turn without asking [ran].
  - No working channel was found to set deny rules or isolate settings:
    - `agy acp` has no `--settings` flag.
    - A `settings.json` under `--app-data-dir` was ignored.
    - A different `HOME` loses the login.
  - It updates itself in the background, so a pinned version does not stay pinned without
    `AGY_CLI_DISABLE_AUTO_UPDATE=true` [read].
  - It has no MCP-over-ACP.
  - It sends no tool output in ACP updates.

## What was measured

### Antigravity CLI (`agy acp`)

**Initialize and login [ran].**
- Protocol 1, `agentInfo` "Antigravity ACP Server" 1.5.17.
- Capabilities: `loadSession`; image and embedded-context prompts; session `resume`, `close`,
  `load`, `list` and `additionalDirectories`; `auth.logout`.
  - Every capability is also sent in snake_case (`load_session`, `session_capabilities`).
  - No `mcpCapabilities` at all, so in theory only stdio MCP.
  - Persona support appears only as `_meta.antigravity.systemPrompt.append`.
- `authMethods`: `oauth-personal`, `oauth-business`, `gemini-api-key`, `agent-platform`.
- The existing Google login worked with no `authenticate` call. `session/new._meta.antigravity.tier`
  names the plan.
- With another `HOME`, `session/new` failed with JSON-RPC `-32000 "Authentication required"`.
  That is the auth probe.

**A turn that reads, edits, calls MCP and is denied a shell command [ran].**
- New sessions start in mode `default`. The tool calls went as follows:
  - The read did not ask.
  - The edit asked, `kind: edit`, `rawInput {Path, Target, Replacement}`.
  - Each MCP tool asked, `kind: other`.
  - `touch denied.txt` asked, `kind: execute`, `rawInput.CommandLine`.
- Options are only `allow` (`allow_once`) and `deny` (`reject_once`). There is no "always" option.
- The edit landed with a `diff` in the tool update.
- After the denial, the tool ended `failed` with `rawOutput` "permission check failed for
  unsandboxed …: user denied permission". **The turn then ended at once with `end_turn` and no
  agent text at all.** `denied.txt` did not exist.
- Update kinds seen:
  - `tool_call` and `tool_call_update`, with extra non-standard `name` and `args` fields.
  - `usage_update`: `used` and `size` (1,048,576); no cost.
  - `config_option_update`, `available_commands_update`, `session_info_update`.
  - `agent_message_chunk` in other turns.
- Not seen: `agent_thought_chunk` (at thought level low) and `plan`. The plan arrives as
  `update_steps` tool calls (`kind: other`) instead.
- MCP and read results carry no `rawOutput` or `content`, so the host never sees tool output.
- `PromptResponse.usage` has input, output, cached-read and thought tokens.
- The agent's own JSON-RPC requests use string ids (`"4"`).

**MCP [ran].**
- A stdio server and a loopback HTTP server with `Authorization: Bearer` both worked, without
  `--process-per-session`, even though HTTP is not advertised.
- Over HTTP, agy sent `server/discover`, then `initialize`. It also probed
  `/.well-known/oauth-protected-resource` without the header.
- No token appeared on any process's argv.
- Tools are named `mcp_<server>_<tool>`, titled `Run mcp_<server>_<tool>`, `kind: other`, with
  no `_meta` marker.
- **MCP-over-ACP (`type: "acp"`) is not supported.** The server was silently dropped. The agent
  then ran `agy mcp list`, read files in the parent directory (outside the cwd, which asked with
  `kind: read`), found the answer in the spike's source, and reported it as if the tool had
  answered.

**Cancel [ran].** `sleep 20 && touch late.txt` was allowed and cancelled 3 s later.
- `stopReason: cancelled` came 14 ms after the cancel.
- The `zsh -c` child and `sleep` were gone 1.5 s later, and `late.txt` was never created.
- The next prompt in the same session worked.

**Resume [ran].** A new process loaded the session that had been told "remember 7341".
- `session/load` replayed the user and agent messages; `session/resume` replayed nothing.
- Both answered 7341.
- **The model and thought level reset to the default `gemini-4-neon-high` / `high`.** The mode
  stayed `default`. Re-sending both with `set_config_option` worked.

**Model, persona, folders [ran].**
- Models: `session/new.models` (27 ids with effort suffixes) and `configOptions` (`model`,
  `thought_level`, `mode`).
- `set_config_option` worked.
- **The standard `session/new.systemPrompt` was silently ignored.**
  `_meta: {antigravity: {systemPrompt: {append: "<string>"}}}` worked.
- `additionalDirectories` worked: a file there was read without asking.
- `cwd` was honoured.

**Modes [ran] + [read].**
- `default` ("Ask before edits and commands"), `accept-edits`, `auto` ("Approve edits and safe
  commands"), `plan`.
- The docs say the default `agentMode` has been `auto` since 1.5.7 "where available". The binary
  has "auto mode is unavailable because the terminal sandbox is unavailable, falling back to
  default". So on a host where the sandbox works (Linux namespaces), a new session may start in
  `auto`. The host must call `set_mode default` on every new and loaded session.

**Files it reads on its own [ran]:**
- `AGENTS.md` and `GEMINI.md` in the repo both steered the reply.
- `.agents/mcp_config.json` in the repo made agy spawn its command, as a child of agy, during the
  first prompt, with no permission request. Without the file, no process was started. It was not
  started at `session/new`.

Per the docs [read], it also loads, in each folder from the start folder up to the repo root:
- `.agents/rules/`, `skills/`, `agents/`, `plugins/` and `hooks.json`.
- `~/.gemini/GEMINI.md`, the user settings in `~/.gemini/antigravity-cli/settings.json`, and the
  global `~/.gemini/config/mcp_config.json`.

**Deny, sandbox and network config [ran] + [read].**
- `agy acp` has no `--settings` flag. Passing it printed usage and the process hung.
- `--app-data-dir` must be relative (to `~/.gemini`). An absolute path created a stray tree under
  `~/.gemini/private/`, which I removed.
- A `settings.json` with `permissions.deny: ["command(touch)", "read_file(<abs>)"]` in that data
  dir had no effect: `touch` still asked and the read completed.
- Running with another `HOME` loses the login.
- So no deny channel was verified. Candidates [read]:
  - `permissions {allow, ask, deny}` in the user settings file.
  - The `admin_settings.json` paths in the binary (`/etc/antigravity/admin_settings.json`,
    `~/Library/Application Support/Antigravity/admin_settings.json`). Their keys were not checked.
  - `--sandbox` (terminal sandbox; outbound network blocked by default per the docs).
- The ACP server's log shows a language server listening on **two random localhost TCP ports**
  (gRPC over HTTPS, and HTTP) [ran].

### Codex (`@agentclientprotocol/codex-acp`)

**Which package [read].**
- `@zed-industries/codex-acp` is the Rust adapter. Its last version, 0.16.0, came out in June
  2026; it is deprecated on npm and its repo is archived. Its README says development moved to
  `agentclientprotocol/codex-acp`.
- That repo is a **different TypeScript codebase**. It started at JetBrains: its early commits
  carry JetBrains issue ids. It drives `codex app-server` and bundles `@openai/codex`.
- It is maintained by people from Zed (the former repo's lead) and from JetBrains. It ships
  daily: 2.7.0 to 2.12.0 between 16 and 24 November.
- Spike 1's 2.9.0 was this same package. Pin **2.12.0**.
- `claude-agent-acp`, by contrast, is a real repo transfer: same repo, same history.

**Defaults and auth [ran].**
- New sessions start in mode **`agent`** ("Auto review"). In the adapter's code this mode uses
  `approvalsReviewer: "auto_review"` [read]: a model reviews the approvals, and the client is not
  asked.
- `INITIAL_AGENT_MODE=read-only` in the adapter's env made both new **and loaded** sessions
  start in `read-only` [ran]. `CODEX_CONFIG` keys `sandbox_mode` and `approval_policy` did not
  change the starting mode [ran].
- The existing ChatGPT login worked with no `authenticate` call. Auth methods: `api-key`,
  `chat-gpt`.

**Permissions [ran], in `read-only` mode.**
- The edit asked: "Edit files", options `allow_once`, `allow_for_session` (`allow_always`),
  `cancel` (`reject_once`).
- MCP tools asked with `kind: execute`, no title, and `_meta.is_mcp_tool_approval`. The options
  added `allow_session` and `allow_always`.
- Shell commands run inside the read-only sandbox without asking.
- A command that needs to write asks for escalation. Options: `allow_once`,
  `accept_execpolicy_amendment` (`allow_always`, which writes a persistent exec-policy rule),
  `cancel`.
- **Answering `cancel` ended the whole turn with `stopReason: cancelled`.** The tool ended
  `failed` and `denied.txt` did not exist. That closes spike 1's open denied-shell case.
- In the first full turn, the model never ran `touch denied.txt` but reported that it "failed
  with Operation not permitted".

**Cancel [ran] — regression versus spike 1.**
- In `workspace-write` mode the command `sleep 20 && touch late.txt` ran in the sandbox without
  asking. `session/cancel` got `cancelled` in 8 ms.
- **But `zsh -c` and `sleep` were still running 1.5 s later, and `late.txt` was created.** This
  was repeated with the same result.
- Spike 1 ran in `read-only`, where the sandbox would have refused the `touch` anyway, so its
  "child killed" result for Codex was probably masked.
- The tool call is `exec_command` with `content: [{type: "terminal"}]`, although the client
  declared no terminal.

**Resume [ran].**
- `session/load` replayed and answered 7341.
- **Both the model (back to `gpt-5.6-sol[medium]`) and the mode (back to `agent`, the
  auto-review mode) reset.**
- The adapter injected "Warning: This session was recorded with model … Consider switching back"
  into the `agent_message_chunk` stream, where it looks like agent text.
- Re-sending the model works.
- Setting `CODEX_CONFIG={"model":…,"model_reasoning_effort":…}` plus `INITIAL_AGENT_MODE` at
  process level made a load start on the right model and mode [ran].

**MCP [ran].**
- stdio and HTTP with a bearer header worked, and no token appeared on argv.
- Tools are titled `mcp.<server>.<tool>`, `kind: execute`, with `rawInput {server, tool,
  arguments}` and `_meta.is_mcp_tool_call`.
- MCP-over-ACP works: `server/discover`, `tools/list`, `tools/call`. But the requests carry no
  `sessionId` or `toolCallId`.

**Network and config [ran].**
- In `workspace-write`, `curl` to a loopback listener failed ("Couldn't connect") without asking,
  and the listener got no request.
- `CODEX_CONFIG={"sandbox_workspace_write":{"network_access":true}}` did **not** open it: the
  mode's sandbox policy wins. So network is decided by the mode; only `agent-full-access` opens
  it.
- `CODEX_CONFIG` is applied: its `model` was used. It travels over the app-server JSON-RPC
  channel, not argv. The exception is `hooks`, which goes on argv as `-c` [read].

**Files it reads on its own [ran].**
- `AGENTS.md` steered the reply.
- `<cwd>/.codex/config.toml` changed the model. Its `[mcp_servers.x]` command was **spawned at
  `session/new`, before any prompt, with no permission request**. The repo has no trust entry in
  the user config.
- The user's `~/.codex/AGENTS.md` and `instructions.md` exist and would apply to polvo runs
  [read].
- Per the docs, project `.codex/` layers (config, hooks, `rules/`) load "only for trusted
  projects" [read]. This run contradicts that for `codex app-server` under the adapter.

**Other [ran].**
- Thoughts stream by default.
- `usage_update` has `used` and `size` (258,400) but no cost.
- `PromptResponse._meta.quota.model_usage` names the model.

### Claude (`claude-agent-acp` 0.112.0)

**Argv and launch defaults [ran].** Through `ps -axww` during the runs:
- With no options, the adapter starts the CLI with:
  - `--setting-sources=user,project,local`
  - `--permission-mode=auto`
  - **`--allow-dangerously-skip-permissions`**
- `bypassPermissions` is now in the mode list. It was not there in 0.109.
- `_meta.claudeCode.options.allowDangerouslySkipPermissions: false` removed both the flag and
  the mode. `settingSources: []` gave `--setting-sources=`.
- `options.permissionMode: "default"` was ignored: the CLI still got `--permission-mode=auto` and
  the session reported `auto`.

**`CLAUDE_CODE_EXECUTABLE` + `mcpServersDelivery` [ran].**
- With the local CLI 2.1.332 and no override, an HTTP MCP server's bearer token was on the CLI's
  argv (`--mcp-config {…headers…}`); the scanner saw it 18 times.
- With `_meta.claudeCode.options.mcpServersDelivery: "initialize"`:
  - the CLI got `--await-initialize` and no `--mcp-config`;
  - **the token was on no process's argv**, through a full turn that called the tool;
  - the local CLI binary was the one running.

**`set_mode default` right after `session/new` [ran].** Three sessions in a row, each asked
to append to `notes.txt`. All three asked (`kind: edit`), the client rejected, and the file was
unchanged.

**Model after load [ran].**
- After `session/load` or `session/resume`, `configOptions` reported `fable`.
- Re-sending `model: haiku` made the next turn run on Haiku: `usage_update._meta._claude/model`
  was `claude-haiku-5-5`, and so was `quota.model_usage`. That fixes spike 1's $0.20 resumes.
- `usage_update.cost` kept growing across the new processes (0.0020, then 0.0040, then 0.0043).
  So it may now be cumulative per session, not per process. This was not checked further.

**`ANTHROPIC_BASE_URL` [ran].** A loopback listener logged only methods and paths:
- `HEAD /api/hello` and `POST /v1/messages?beta=true`.
- It answered 401, and `session/prompt` failed with JSON-RPC `-32000 "Authentication required"`.
  A model-proxy 401 is therefore indistinguishable from a lost login.

**MCP-over-ACP [ran].** A client-hosted tool (`type: "acp"`, `serverId`) worked.
- The client got `mcp/message` requests for `server/discover`, `subscriptions/listen`,
  `tools/list` and `tools/call`. `tools/call` carried `sessionId` and `toolCallId` (new in
  0.111.0).
- The tool asked for permission as `hostpipe: pipe_word`. `ToolSearch` still runs first.
- The client side has no port and no token. Inside, the adapter bridges each `acp` server to a
  127.0.0.1 HTTP endpoint with its own bearer token for the CLI [read].

**Project files [ran].**
- `.claude/settings.json` with `"model": "sonnet"` set the session's model **even with
  `settingSources: []`** (the adapter's own settings reader). Its
  `defaultMode: "acceptEdits"` did not take effect: the session started in `auto`.
- `.mcp.json` plus `enableAllProjectMcpServers` in project settings: the server was launched with
  the default setting sources, and not with `settingSources: []`.
- With `settingSources: []`, the session still listed the **claude.ai account connectors**
  (Gmail, Calendar, Drive, Asana, Docs) as MCP servers.
- A repo `CLAUDE.md` was not in context in either case. The test (asking the model to quote it)
  is weak, so treat it as inconclusive.

**Cancel [ran].** `cancelled` came 15 ms after the cancel. The shell child was killed and
`late.txt` was not created.

**Versions [read].** Changes from 0.109.1 to 0.112.0:
- MCP-over-ACP requests now name the session and the tool call (0.111.0).
- Sessions start without MCP servers that Claude Code refuses.
- Error messages are plain text.
- SDK 0.3.331.
- ACP v2 gap fixes.
- A rewind feature.

Releases come daily. `0.112.1-preview.*` was published during the spike.

## Cross-agent profile table

| Profile field | Claude | Codex | Antigravity |
| --- | --- | --- | --- |
| Launch | `node …/claude-agent-acp/dist/index.js` (+ `CLAUDE_CODE_EXECUTABLE` for polvo's CLI) | `node …/codex-acp/dist/index.js` (+ `CODEX_PATH` to override the codex binary) | `agy acp --disable-telemetry` |
| Pinned version | adapter 0.112.0 (SDK 0.3.331, CLI 2.1.331 bundled) | 2.12.0 (`@openai/codex` 0.171.0) | 1.5.17, self-updating; needs `AGY_CLI_DISABLE_AUTO_UPDATE=true` [read] |
| Mode: read | `plan`? (not tested); `default` + reject edits | `read-only` | `plan`? (not tested); `default` + reject edits |
| Mode: edit | `acceptEdits` | `workspace-write` (shell sandboxed, no network) | `accept-edits` |
| Mode: ask every time | `default` | `read-only` (shell runs sandboxed without asking; asks to escalate) | `default` |
| Starting mode (unsafe) | `auto`, with `--allow-dangerously-skip-permissions` | `agent` (model auto-review); `INITIAL_AGENT_MODE` fixes | `default` here; `auto` likely where the sandbox works [read] |
| Mode after load | kept (`default`) | **reset to starting mode** | kept |
| Permission option kinds | `allow_once`, `allow_always`, `reject_once` (ids `allow-once`, `allow-with-updates`, `reject`) | `allow_once`, `allow_always` (ids vary: `allow_for_session`, `allow_session`, `allow_always`, `accept_execpolicy_amendment`), `reject_once` (id `cancel`, **ends the turn**) | `allow_once` (`allow`), `reject_once` (`deny`, **ends the turn, no text**) |
| MCP tool naming | title `server: tool`; `_meta.claudeCode.toolName = mcp__server__tool`; `kind: other` | title `mcp.server.tool`; `kind: execute`; `_meta.is_mcp_tool_call`; approvals `_meta.is_mcp_tool_approval`, no title | title `Run mcp_server_tool`; `kind: other`; no marker |
| MCP transports | stdio, http, sse, acp (with session and tool-call ids) | stdio, http, acp (no ids) | stdio, http (unadvertised); no acp |
| Tool output in updates | `rawOutput` and content | partial | none for reads and MCP; denial text only |
| Cost | `usage_update.cost` USD (`exact`) | none | none |
| Thought display | off; needs `CLAUDE_CODE_THINKING_DISPLAY` env | on by default | none seen at `thought_level: low` |
| Model set | `set_config_option model` (alias ids) | `set_config_option model` + `reasoning_effort`, or `CODEX_CONFIG.model` at process level | `set_config_option model` + `thought_level` |
| Model restore after load | re-send (verified) | re-send, or `CODEX_CONFIG` (verified) | re-send (verified) |
| Persona | `systemPrompt` (std) | `systemPrompt` (std, spike 1) | `_meta.antigravity.systemPrompt.append` (string); std field ignored |
| Settings to neutralise | `settingSources: []`, `allowDangerouslySkipPermissions: false`, set model + mode explicitly (project `.claude/settings.json` model leaks through); claude.ai connectors | project `.codex/config.toml` (spawns MCP), `AGENTS.md`, `~/.codex/AGENTS.md` + `instructions.md`; needs isolated `CODEX_HOME` or cwd hygiene | `AGENTS.md`, `GEMINI.md`, `.agents/**` (MCP spawn, hooks, rules, skills), `~/.gemini/**`; no isolation channel found |
| Deny / sandbox / network channel | `_meta.claudeCode.options` (`disallowedTools`, `settings.permissions`, `tools`) | the mode decides sandbox and network; `CODEX_CONFIG` cannot override it; exec-policy `.rules` files [read] | user `settings.json` `permissions` / `admin_settings.json` / `--sandbox` [read]; data-dir settings ignored [ran] |
| Model proxy | `ANTHROPIC_BASE_URL` (verified) | `CODEX_CONFIG` `model_providers` / `MODEL_PROVIDER` [read] | none found (`--cloud_code_endpoint` flag) |
| Auth probe | `initialize` + `session/new`; 401 → `-32000` | `session/new`; auth methods listed | `session/new` → `-32000 "Authentication required"` |
| Cancel kills shell child | yes | **no** | yes |
| Linux x64 / arm64 | yes: SDK optional deps `linux-x64`, `linux-arm64` (+ musl) | yes: `@openai/codex` `linux-x64`, `linux-arm64` aliases | yes: release assets `linux_x64`, `linux_arm64` (+ musl), glibc ≥ 2.28 [read] |

## Security findings

1. **Unsafe starting modes on all three.**
   - Claude starts in `auto`, with the CLI launched with `--allow-dangerously-skip-permissions`.
     That makes `bypassPermissions` selectable by anything that can send `set_mode`.
   - Codex starts in `agent`, where a model, not the host, approves.
   - Antigravity starts in `default` here, but its docs make `auto` the default where the
     sandbox works.
   - Codex also **resets to its starting mode on `session/load`**.
   - The profile must:
     - pass Claude's `allowDangerouslySkipPermissions: false`;
     - set Codex's `INITIAL_AGENT_MODE`;
     - call `set_mode` after every `new`, `load` and `resume`;
     - check `currentModeId` in the response.
2. **Project files that execute code with no permission request [ran].**
   - Codex: `<cwd>/.codex/config.toml` `[mcp_servers]` is spawned at `session/new`.
   - Antigravity: `<cwd>/.agents/mcp_config.json` is spawned at the first prompt.
   - Claude: `.mcp.json` is spawned only when project settings enable it and setting sources
     include `project`. `settingSources: []` blocked it.
   - An agent that can write its checkout can therefore run code in the next session, outside
     ACP's permission flow. polvo must run these agents in a checkout whose control files it
     owns or cleans, or under isolated config homes.
3. **Project and user instruction and config files steer sessions.**
   - `AGENTS.md` steers Codex and agy; `GEMINI.md` steers agy.
   - A project `.claude/settings.json` sets Claude's model even with `settingSources: []`.
   - A project `.codex/config.toml` sets Codex's model.
   - The user's `~/.codex/AGENTS.md` and `instructions.md`, and `~/.gemini/GEMINI.md`, would
     apply to polvo runs.
4. **Argv exposure.**
   - Claude with `CLAUDE_CODE_EXECUTABLE` puts MCP bearer headers on the CLI's argv unless
     `mcpServersDelivery: "initialize"` is set. With it, none [ran].
   - Codex, and agy with stdio and HTTP MCP: no token on argv [ran].
   - Codex passes `CODEX_CONFIG.hooks` on argv [read]. The adapter logs its full startup config
     (`codexConfig`) through its logger [read], so no secret may go in `CODEX_CONFIG`.
5. **Cancel does not stop Codex shell commands [ran].** A cancelled command ran to completion
   and wrote its file.
6. **Account-level tools leak into Claude sessions [ran].** With the subscription login, the
   claude.ai connectors (Gmail, Calendar, Drive, Asana, Docs) are attached even with
   `settingSources: []`. The setting that turns them off was not verified.
7. **Local listeners.**
   - agy's language server listens on two random localhost TCP ports [ran].
   - Claude's MCP-over-ACP bridge listens on 127.0.0.1 with a per-server bearer token [read].
   - Both are reachable by other local users unless polvo's uid and firewall wall holds.
8. **"Always" options persist state.**
   - Codex's `accept_execpolicy_amendment` writes an exec-policy rule.
   - Claude's `allow-with-updates` writes settings.
   - The host must only ever choose `allow_once` or `reject_once`.
9. **Silent fallbacks.** Each of these fails silently instead of with an error:
   - agy ignores the standard `systemPrompt` and drops `type: "acp"` MCP servers.
   - Claude ignores `options.permissionMode`.
   - `CODEX_CONFIG` cannot override the mode's sandbox.

   The host must verify each setting from the response, not assume it.

## Surprises

1. Antigravity ends the turn, with no text, right after any denied permission. Codex's reject
   option is called `cancel` and also ends the turn (`stopReason: cancelled`).
2. Two agents made up tool results:
   - Codex claimed a shell command failed when it never ran it.
   - agy, with no tool to call, read the spike's own source from the parent directory and
     reported the tool's answer.
3. `agy` updated itself from 1.5.16 to 1.5.17 in the middle of the spike.
4. Codex's adapter writes a model-mismatch warning into `agent_message_chunk` after a load.
5. The Codex adapter is not the Zed one under a new name. It is JetBrains' TypeScript adapter,
   adopted by the ACP org. All three moving parts (two adapters plus agy) release daily.
6. agy sends non-standard fields (`name`, `args` on tool updates; snake_case capability
   duplicates) and string JSON-RPC ids. A strict schema validator on the client would reject
   them.
7. Claude's `usage_update.cost` looked cumulative across processes after resume, unlike in
   spike 1.

## Not verified

- **Antigravity:**
  - a working deny-rule, settings-isolation or sandbox channel; `admin_settings.json` keys;
    `--sandbox` under ACP;
  - whether `auto` really is the starting mode on Linux;
  - hooks in `.agents/hooks.json`;
  - images, fork, `plan` updates;
  - `AGY_CLI_DISABLE_AUTO_UPDATE`.
- **Codex:**
  - model-proxy routing (`CODEX_CONFIG.model_providers`, `MODEL_PROVIDER`);
  - exec-policy `.rules` deny files;
  - an isolated `CODEX_HOME` that keeps the login;
  - whether the trust check for project config applies to the plain CLI;
  - why cancel leaves the child alive (adapter or app-server).
- **Claude:**
  - how to turn off the claude.ai connectors;
  - whether `CLAUDE.md` loads (test inconclusive);
  - `maxTurns` and `maxBudgetUsd` enforcement, compaction, fork;
  - polvo's pinned CLI 2.1.322 with `mcpServersDelivery: "initialize"`. The adapter says CLIs
    before 2.1.323 fail with this delivery [read], so polvo's pin must move to at least 2.1.323.
- Any run on Linux, as another OS user, or in the workspace container.

## Spend

- **Claude:** about $0.04 API-equivalent on the subscription. That is the sum of each run's last
  `usage_update.cost`, all on Haiku after the resend fix.
- **Codex:** about 510k tokens on `gpt-5.6-luna` at low effort, mostly cache reads. It reports
  no cost.
- **Antigravity:** about 259k tokens on Gemini 3.8 Flash at low thought level. It reports no
  cost.
- **Total:** well under the $2 target.
- **DeepAPI** (web research): a few calls. The balance was above $5.

## Files

The client, MCP servers, scenarios and redacted logs are in the session scratchpad, outside the
repo (`acp-spike2/`). They are not kept:

- `conn.mjs` is the raw client.
- `run.mjs` holds the scenarios `main`, `cancel`, `resume1` and `resume2`.
- The focused probes are `askloop.mjs`, `argv*.mjs`, `baseurl.mjs`, `mcpacp.mjs`, `net.mjs`,
  `cfgprobe*.mjs`, `plant*.mjs`, `instr*.mjs`, `persona.mjs` and `agydeny*.mjs`.
- `logs/raw-<agent>-<scenario>.jsonl` and `logs/summary-<agent>-<scenario>.json` hold the
  results.

## Antigravity gate (spike 3a)

Run on 25 November 2026, after spike 2, to decide one thing: can polvo run `agy acp` safely as a
harness? Same raw client as spike 2, with the environment built from nothing (`PATH`, `HOME`,
`TMPDIR`, `USER`, plus what each probe names). `agy` 1.5.17, sha256 `e6cabc85…7703638eb`,
unchanged at the end. Cheapest model (`gemini-3.8-flash`, thought level low), tiny prompts, one
throwaway git repo per probe. No run skipped permissions and no API key was set. Docs were read
on antigravity.google, docs.cloud.google.com and GitHub issues; strings were read from the binary.

### G1. Login without the user's real HOME: yes on macOS [ran]; unknown on Linux

- On this Mac the login is in the login keychain: an item with service `gemini` and account
  `antigravity` exists [ran, existence only]. No token file exists under `~/.gemini` [ran].
- On Linux the login is in the Secret Service keyring. When no D-Bus session bus is present,
  agy skips the keyring and uses the file `~/.gemini/antigravity-cli/antigravity-oauth-token`
  [read: agy changelog, google-antigravity/antigravity-cli#479, stablyai/orca#44430]. Issue #479
  (still open) says older versions wrote that file but did not read it back.
- There is no environment variable for the config dir. There is a flag: `agy acp --gemini-dir
  <absolute path>` [ran]. It moves all state there: `antigravity-cli/` (conversations, brain,
  logs, settings) and `config/` (the user `mcp_config.json`, projects). Nothing was written to
  `~/.gemini` in those runs.
- `--gemini-dir` does not carry the login:
  - `HOME` empty and `--gemini-dir` pointing at the real `~/.gemini`: `session/new` failed with
    `-32000 "Authentication required"`; the log says "Silent sign-in failed" [ran].
  - Real `HOME` and `--gemini-dir` pointing at a fresh empty folder: `session/new` succeeded [ran].
  - So the login is found through `HOME` (the keychain), not through the data folder.
- A per-run `HOME` works on macOS when it holds only a symlink `Library/Keychains` to the user's
  keychains: `session/new` succeeded, and every file agy wrote went under the per-run `HOME`
  [ran]. This trick is macOS only.
- Routes that need no interactive login [read]:
  - `GEMINI_API_KEY` in the agent's environment. It is the ACP auth method `gemini-api-key`
    ("Reads `GEMINI_API_KEY` from the agent's environment", antigravity.google/docs/ide/extensions/acp,
    section Authentication). The CLI docs also name `modelProvider: "gemini"` in settings.json and
    `GOOGLE_GEMINI_BASE_URL` for a custom endpoint.
  - ACP auth method `agent-platform`: Application Default Credentials with `GOOGLE_CLOUD_PROJECT`
    and `GOOGLE_CLOUD_LOCATION` (same docs page). The CLI changelog calls it `AGY_ADC_AUTH`.
  - An enterprise gateway with `AGY_LLM_GATEWAY_API_KEY` and the other `AGY_LLM_GATEWAY_*`
    variables (Gemini Enterprise docs, "Configure an enterprise gateway").
  - None was run. Whether agy passes these variables on to the shell commands it runs was not
    checked.

### G2. A settings channel for permissions: no [ran]

- Deny rules were ignored in all three places tried. Each file held `agentMode: ""`,
  `toolPermission: "request-review"` and `permissions.deny` for `command(touch)`,
  `mcp(spike/secret_word)`, `write_file(<outside folder>)` and `read_url(example.com)`, in the
  documented syntax:
  - `<gemini-dir>/antigravity-cli/settings.json` [ran];
  - `$HOME/.gemini/antigravity-cli/settings.json` with a per-run `HOME` [ran];
  - `agy --settings '<json>' acp` (the top-level flag placed before the subcommand). It was
    accepted without an error [ran].
  - In each case every denied action still sent `session/request_permission`, was allowed by the
    client, and ran.
- The ACP docs say "your permission rules still apply". The log points to the project config
  instead: "failed to read project file for default-cli-project in GetSandboxConfig". That
  project file (`config/projects/default-cli-project.json`, with a `permissionGrants` field in the
  binary) was not tested.
- `admin_settings.json` (`/etc/antigravity/` on Linux, `/Library/Application Support/Antigravity/`
  on macOS) is documented to enforce permission ceilings and lock settings [read]. It was not
  tested, because writing there needs root.
- `strings` found no `_meta.antigravity.*` key other than `systemPrompt.append` [ran].
- What does work per session:
  - mode, model and thought level through `session/set_mode` and `session/set_config_option`
    [ran];
  - MCP servers through `session/new.mcpServers` [ran];
  - the persona through `_meta.antigravity.systemPrompt.append` (spike 2);
  - user-level state and customizations moved away from `~/.gemini` with `--gemini-dir` or a
    per-run `HOME` [ran].

### G3. Auto-update off: yes [read]; not observable under ACP [ran]

- The variable is `AGY_CLI_DISABLE_AUTO_UPDATE`, and the value must be exactly `true`. Sources:
  the CLI troubleshooting docs, and google-antigravity/antigravity-cli#1046 (open: `1` does not
  work). The binary has "Auto-update disabled via environment variable %s" [ran strings].
- No update check was seen from `agy acp` in four runs, with and without the variable:
  - no `updater/` folder and no `last_check.timestamp` appeared in a fresh `--gemini-dir`;
  - the real `last_check.timestamp` stayed at 15:38, although the documented debounce is 15
    minutes;
  - the binary hash did not change.
- stablyai/orca#44533 reports that `agy acp` and `agy models` launches without the variable
  spawned the updater on Windows and replaced the binary in place [read].

### G4. Repo control files: they cannot be turned off [ran]

- No switch was found. The three settings channels in G2 do not work, the docs name none, and a
  workspace that was never trusted still loads its files.
- Planted in a repo, with a fresh per-run `HOME` (empty `trustedWorkspaces`):
  - `.agents/hooks.json` with `SessionStart` and `PreInvocation` command hooks: both ran;
  - `.agents/mcp_config.json`: its command was spawned during the first prompt;
  - there were zero permission requests [ran].
- The same probe without `.agents/`: agy started no child process at all during `session/new` and
  a prompt [ran].
- Project-level paths agy reads on its own [read: "Customization discovery" docs and changelog].
  It reads them in the working directory and in each parent folder up to the repository root
  (the folder holding `.git`), and in every `--add-dir` folder:
  - `AGENTS.md`, `GEMINI.md`;
  - inside `.agents/`:
    - `rules/*.md`, `rules.json`;
    - `skills/<name>/SKILL.md`, `skills.json`;
    - `agents/<name>.md` and `agents/<name>/agent.md`, `agents.json`;
    - `plugins/`, `plugins.json`;
    - `hooks.json`, `mcp_config.json`;
  - at the repository root, `.gemini/config.json` with `personal_customization_dir`. It loads
    `<that dir>/.agents/` with a higher priority than the project's own folder.
- The changelog says hooks reload "whenever workspaces change". So a file written during a
  session may take effect in the same session. Not tested.

### G5. Host as approver in `default`: yes, except web search [ran]

- New sessions started in `default`. The following each sent `session/request_permission`:
  - `touch` and `cat notes.txt`: `kind: execute`;
  - a file write outside the cwd: `kind: edit`;
  - the MCP tool: `kind: other`.
- The built-in web search (`kind: search`, titled `"…" on Web`) ran without asking, in every
  session.
- Not tried: `read_url`, the browser and subagents.
- `session/load` in a new process returned mode `default`, and the next `touch` asked [ran].
- The docs make `auto` the default `agentMode` wherever the terminal sandbox works. The host
  still has to call `set_mode default` and check `currentModeId`.

### G6. Deny behaviour: confirmed, and the session stays usable [ran]

- A reject made the tool end `failed` with "permission check failed for unsandboxed "touch
  denied.txt": user denied permission…". The turn then ended with `end_turn` and no agent text.
  The file was not created.
- The next prompt in the same session answered normally ("PONG"). After a `session/load`, a
  reject again ended the turn with no text.

### Verdict: GO-with-guards, gated on one Linux login check

The ACP run loop is sound: everything that matters asks, cancel works (spike 2), and denial is
clean. But agy gives the host no in-agent deny list and no way to switch off repo control files.
So all policy has to live in polvo. Guards polvo must implement:

1. **Clean checkout before every run.** Refuse to start, or strip, every path in G4 (at minimum
   `.agents/` and `.gemini/config.json`; also `AGENTS.md` and `GEMINI.md` unless polvo wrote
   them). Check the cwd and each parent up to the repo root, and every `--add-dir` folder.
2. **Approver rules for control files.** Refuse any edit or shell command that touches those
   paths during a run. Re-scan for them after each tool call, and end the session if one
   appears.
3. **Isolated state.** Use a per-run `HOME`, and pass `--gemini-dir <per-run absolute path>` as a
   second fence, so `~/.gemini/config/` (user MCP servers, `GEMINI.md`, skills) never comes from
   a shared home.
4. **Login that fits a per-run HOME on Linux.** Use `GEMINI_API_KEY` (auth method
   `gemini-api-key`) or ADC (`agent-platform`), or a copy of `antigravity-oauth-token` with no
   D-Bus. **Unknown:** none of these was run on Linux. Check that the key does not reach agent
   shell commands before adopting it.
5. **Mode after every new, load and resume.** Call `set_mode default` and check `currentModeId`.
   Answer only `allow_once` or `reject_once`.
6. **Web search.** It runs without asking. Accept it, or rely on the egress allowlist and treat
   search as data leaving the host.
7. **Updates.** Set `AGY_CLI_DISABLE_AUTO_UPDATE=true` exactly, and make the pinned binary not
   writable by the run user, since the updater replaces it in place.
8. **Denials.** Treat a turn that ends with no text right after a `reject_once` as "denied", not
   as an empty answer, and continue the session.

Upstream changes that would remove guards 1 to 3:

- an `agy acp` flag or setting that disables workspace customizations, or that applies
  `trustedWorkspaces` to ACP;
- `settings.json` permission rules honoured under ACP;
- a documented environment variable for the config or data directory.

What a Linux run must still settle: the login route (guard 4), whether `auto` becomes the starting
mode where the sandbox works, and `admin_settings.json` as a root-owned ceiling.

Files from this pass are in the session scratchpad (`acp-spike-agy/`) and are not kept:
`conn.mjs` (spike 2's client, with clean environments), `gate.mjs`, `g1.mjs`, `boot*.mjs`,
`g4*.mjs`, `g5*.mjs`, and redacted logs in `logs/`. A grep of the logs found no token-shaped
string.
