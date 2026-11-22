# Spike: the Agent Client Protocol as polvo's harness interface

Run on 22 November 2026. A time-boxed research spike. Throwaway code, no product change. The
question: can the Agent Client Protocol (ACP, JSON-RPC over stdio) become polvo's single harness
interface and replace the hand-written Claude and Cursor adapters in `packages/plugins/claude` and
`packages/plugins/cursor`?

**Environment.** An arm64 Mac, Node 22.19. A small TypeScript client outside the repo, built on
the official client library `@agentclientprotocol/sdk` 2.9.1 (ACP v1, the stable entry point). It
drove `@agentclientprotocol/claude-agent-acp` 0.109.1, which bundles Claude Code 2.1.330 through
`@anthropic-ai/claude-agent-sdk` 0.3.330, and `@agentclientprotocol/codex-acp` 2.9.0, which bundles
`@openai/codex` 0.171. Both adapters were installed with `npm i --ignore-scripts` at pinned
versions. All agent work ran in a throwaway git repo with one file. Neither `ANTHROPIC_API_KEY`
nor `OPENAI_API_KEY` was set. No run skipped permissions: every permission answer came from the
client, one request at a time. Every JSON-RPC message was logged, with token-shaped strings
redacted. Total spend on Claude: about $0.46 API-equivalent on the subscription. $0.41 of that came
from the two resume runs, which fell back to the most expensive model (see Surprises). Codex
reports no cost.

Marks: **[ran]** observed in this spike; **[read]** read in the adapters' shipped code, their
READMEs or the OpenHands clone, not executed.

## Verdict

**Partly.** For Claude, ACP covers the run loop well: streaming, tool calls with diffs, permission
requests answered by the host, cancel, resume, MCP tools, model and persona. But all of polvo's
Claude security configuration still has to travel as Claude-specific options in
`_meta.claudeCode.options`, so a Claude profile stays. Codex works over the same client code with
the same message kinds, but its permission and tool shapes differ in ways the mapping has to know
about. Cursor was not tested: the Cursor CLI on this Mac has no ACP mode. So ACP would replace the
event and process plumbing, roughly a quarter of the Claude plugin. It would not remove the need
for a per-harness security profile. The case for doing it now is new harnesses (Codex, Gemini,
OpenCode), not less code for Claude.

## What was measured

### a. Initialize, capabilities, login [ran]

- The Claude adapter answered `initialize` with protocol 1, `loadSession`, image and embedded
  context prompts, MCP over `http`, `sse` and `acp`, and session capabilities `resume`, `fork`,
  `list`, `close`, `delete`, `additionalDirectories`, `systemPrompt`, `status` and `title`.
  `authMethods` was empty.
- The Claude adapter worked with the existing Claude subscription login on this Mac. No API key
  was set and no `authenticate` call was needed. It also sent `auth/status_update` notifications,
  which are not part of the spec.
- The Codex adapter worked with the existing ChatGPT login. I checked only that the login file
  exists; I did not read it. It advertises `api-key` and `chat-gpt` auth methods, `loadSession`,
  `resume`, `fork`, `systemPrompt`, and MCP over `http` and `acp` but not `sse`.

### b. A turn that reads and edits a file [ran]

The prompt read `notes.txt`, changed one word, and called an MCP tool. The file changed on disk.
Update kinds that arrived:

| Kind | Claude | Codex |
| --- | --- | --- |
| `agent_message_chunk` (text deltas) | yes | yes |
| `agent_thought_chunk` (thinking) | only with `CLAUDE_CODE_THINKING_DISPLAY=summarized` in the adapter's env; none by default | yes, by default |
| `tool_call` / `tool_call_update` | yes, with `rawInput`, `rawOutput`, and `diff` content for edits | yes. Edits carry `diff` content; reads and edits carry no `rawInput` |
| `usage_update` (context `used`/`size`, `cost`) | yes, with cost in USD | yes, without cost |
| `plan` | not seen | not seen (the adapter only sends it to a client that declares the plan capability, which I did not) |
| `session_info_update`, `available_commands_update`, `config_option_update` | yes | yes |
| `user_message_chunk` | only during `session/load` replay | not run |

The `session/prompt` response carried `stopReason` and token `usage` (input, output, cache read
and cache write; Codex also `thoughtTokens`), plus a per-model breakdown in `_meta.quota`.

### c. Permission requests [ran]

- Claude, mode `default` ("Manual"): the edit and the MCP tool each produced a
  `session/request_permission`. Options were `allow-once`, `allow-with-updates` (allow always) and
  `reject`. The read did not ask, because Claude allows reads in the working directory.
- **Denied Claude shell command:** the client rejected `touch denied.txt`. The tool call ended
  `failed`, the agent said it was refused, and `denied.txt` did not exist afterwards.
- Codex, mode `read-only`: the edit asked ("Edit files") and the client allowed it. The MCP tool
  call asked with `kind: execute` and no title, marked only by `_meta.is_mcp_tool_approval`.
  My client denied every `execute` request, so this denied the MCP tool. The tool call ended
  `failed`, and the MCP server's call log stayed empty: the tool did not run. When asked to run
  `touch denied.txt`, Codex refused on its own without asking. That is not a permission-request
  test, so the denied-shell case for Codex rests on the MCP denial above.

### d. Cancel mid-turn [ran]

- Claude: the shell command `sleep 20 && touch late.txt` was allowed, and `session/cancel` was
  sent 3 s later. The prompt returned `stopReason: cancelled` 26 ms after the cancel. `late.txt`
  did not exist 25 s later, so the shell process was killed. The next prompt in the same session
  worked.
- Codex: same test. The prompt returned `cancelled` within 15 ms and `late.txt` was never
  created.
- My first Claude cancel attempt waited for a `tool_call_update` with status `in_progress`. Claude
  never sent one: its Bash calls went from `pending` to `completed` or `failed`. A client cannot
  rely on `in_progress` to know a tool is running.

### e. Resume in a new process [ran]

The first process was told "remember 7341". It then ended. A new adapter process loaded the same
session id:

- `session/load` replayed 16 updates (user messages, tool calls, agent text). Then "What number
  did I ask you to remember?" got `7341`.
- `session/resume` (no replay) also answered `7341`.
- The permission mode came back as `default`, taken from the transcript.
- The model did not come back. Both resumed turns ran on the adapter's default model (Fable
  5.2), not the Haiku the first process had set. OpenHands works around the same gap: it re-sends
  the model after every load (`acp_agent.py`, "load_session() carries no model _meta") [read].

### f. A client-supplied MCP server [ran]

- A stdio MCP server with one tool, passed in `session/new.mcpServers`: Claude called it and
  repeated the word it returned. The server logged the call.
- A loopback HTTP MCP server that checks `Authorization: Bearer <token>`, like polvo's tool proxy,
  passed with `headers`: every request carried the right token, and the tool was called. During
  the run the token did not appear on any process's command line (`ps -axww`). That holds only
  for the CLI bundled with the adapter. The README says that with `CLAUDE_CODE_EXECUTABLE` set
  (a CLI of our choosing, such as polvo's pinned one) the MCP servers, with their headers, go on
  the CLI's argv. The adapter's code lets a client override this with
  `_meta.claudeCode.options.mcpServersDelivery: "initialize"`, but I did not run that [read].
- Claude first called `ToolSearch` before the MCP tool (deferred tool loading). That costs an
  extra tool call per new tool.

### g. Model, persona, working directory, env

| Setting | How | Evidence |
| --- | --- | --- |
| Model | ACP `session/set_config_option` with `configId: "model"`. The list comes back in `session/new`'s `configOptions` (Claude: 14 entries; Codex: its own list) | [ran] Haiku was used after the call |
| Model, at creation | Claude only: `_meta.claudeCode.options.model` | [ran] Sonnet was used, but `configOptions.currentValue` still reported the default model |
| Persona / system prompt | ACP `session/new.systemPrompt: {mode: "append", content: [...]}`, a standard v1 field | [ran] both agents ended replies with the persona's word. Claude's capability lists only `override` as a mode, but `append` was accepted |
| Permission mode | ACP `session/set_mode`. Claude: `default`, `acceptEdits`, `plan`, `auto`. Codex: `read-only`, `workspace-write`, `agent`, `agent-full-access` | [ran] |
| Working directory | ACP `session/new.cwd` | [ran] |
| Extra folders | ACP `additionalDirectories` | advertised by both, not run |
| Claude tool allow/deny rules, `settingSources`, `tools`, `maxTurns`, `maxBudgetUsd`, `settings`, `env`, `extraArgs`, `allowDangerouslySkipPermissions: false` | Claude only: `_meta.claudeCode.options`, passed to the Claude Agent SDK. The adapter itself controls `cwd`, `permissionMode`, `canUseTool`, `includePartialMessages` and the executable, and merges `hooks`, `mcpServers` and `disallowedTools` | [ran] a `Read(/<abs path>)` deny rule plus `Bash` in `disallowedTools` blocked a read with no permission request, and the file's content did not leak. `maxTurns` was passed but not exercised |
| Thinking display, thinking budget | adapter env: `CLAUDE_CODE_THINKING_DISPLAY`, `MAX_THINKING_TOKENS` | [ran] for the display |
| Model API base URL (polvo's model proxy) | Claude: `ANTHROPIC_BASE_URL` in env. Codex: `CODEX_CONFIG` / `MODEL_PROVIDER` env. Both also advertise ACP's unstable `providers` | [read] not run |
| Codex approval and sandbox details | `CODEX_CONFIG` env (JSON merged into Codex's config), `INITIAL_AGENT_MODE`, permission profiles | [read] |
| Child env | Claude: the adapter's process env plus `_meta.claudeCode.options.env`. polvo already sets the adapter's env exactly | [read] |

### h. Usage and cost

- Tokens: present for both, per turn, in the `session/prompt` response [ran].
- Context fill: `usage_update.used` and `.size`, for both [ran]. This maps onto polvo's `context`
  event.
- Cost: Claude sends `usage_update.cost` in USD at the end of each turn. It is the SDK's
  API-equivalent figure and grows across the turns of one adapter process. In a new process
  after resume it starts again from that process's own turns. Codex sends no cost [ran].

## Mapping onto polvo's harness contract

Contract: `packages/kernel/src/points/harness.ts` (contract v2) on `origin/dev`.

| polvo needs | ACP | Notes |
| --- | --- | --- |
| Start a run (`start`) | **As-is**: `initialize` + `session/new` + `session/prompt` | [ran] |
| Prompt on stdin, never argv | **As-is**: the prompt is a JSON-RPC message | [ran] |
| `conversation` event | **As-is**: `sessionId` | [ran] |
| `text` deltas | **As-is**: `agent_message_chunk` (Claude chunks carry a `messageId`) | [ran] |
| `tool` start/end, input, ok | **As-is, uneven**: `tool_call` / `tool_call_update`. Codex reads and edits have no `rawInput`; Claude never sends `in_progress` for Bash | [ran] |
| `origin: "app"` for MCP echoes | **Adapter-specific**: Claude marks the tool name in `_meta.claudeCode.toolName` and titles it `server: tool`; Codex titles it `mcp.server.tool` | [ran] |
| `usage` | **As-is**: `PromptResponse.usage` (an unstable field in the v1 schema) | [ran] |
| `cost` (`exact`) | **Claude only**, `usage_update.cost`, cumulative per process. Codex: none, so the engine estimates | [ran] |
| `context` | **As-is**: `usage_update.used/size` | [ran] |
| `compacted` | **Not verified**. The Claude adapter has compaction code and advertises compaction in v2 | [read] |
| `turn` count | **Not covered**: ACP has no model-turn event. Count tool rounds or drop the event | |
| `result` | **As-is**: `stopReason` plus the collected text | [ran] |
| `error` with `retry: false` | **Partly**: JSON-RPC errors. Claude has an opt-in "session failure" extension | [read] |
| `cancel` | **As-is**: `session/cancel`; the turn stops in under 30 ms and the shell child is killed. polvo still keeps its process-group kill as the backstop | [ran] |
| `resume` | **As-is**: `session/load` or `session/resume` across processes. The model must be sent again each time | [ran] |
| `fork` | **As-is on paper**: both advertise `session/fork` (unstable in v1) | not run |
| `extraDirs` | **As-is on paper**: `additionalDirectories` | not run |
| Permission prompts to the owner (`permissionPrompt`) | **As-is, and simpler**: the host answers `session/request_permission` directly. No `--permission-prompt-tool` MCP round trip | [ran] |
| `permission: read` / `edit` | **Adapter-specific**: mode ids differ per agent (`default`/`acceptEdits` vs `read-only`/`workspace-write`) | [ran] |
| Deny list, path rules, credential paths | **Claude-specific config**: `_meta.claudeCode.options.disallowedTools` and the other SDK options; `args.ts`'s rules carry over. Codex: sandbox modes and `CODEX_CONFIG` | [ran] for one Claude deny rule |
| No user/project settings (`--setting-sources ""`) | **Partly**: `settingSources: []` reaches the CLI, but the adapter reads user and project settings itself for the model and the default mode (see Surprises) | [ran] + [read] |
| `untrusted` profile (file tools only) | **Claude-specific config**: `_meta.claudeCode.options.tools` | [read] |
| `autonomy` | **Adapter-specific**: a mode such as `acceptEdits`, or the host allows each request itself. The ACP bypass mode is not needed | |
| `network: false` | **Adapter-specific**: Claude deny rules for web tools; Codex sandbox network setting | [read] |
| `hardBudget`, `maxTurns` | **Claude-specific config**: `maxBudgetUsd`, `maxTurns` in `_meta` | [read]; `maxTurns` passed, not exercised |
| Model choice, `models()` | **As-is**: `configOptions` from `session/new` (no tokens spent) and `set_config_option` | [ran] |
| `instructions` (persona) | **As-is**: `systemPrompt` append | [ran] |
| `skills` | **Not covered**: ACP has no skills. Claude: plugin dir via `_meta` options; OpenHands writes skill files plus a catalog into the prompt (`acp_skills.py`) | [read] |
| `mcp` tool proxy with bearer token | **As-is**: HTTP MCP with headers. MCP-over-ACP (`type: "acp"`) could serve polvo's tools over the same pipe, with no token and no port | HTTP [ran], MCP-over-ACP not run |
| `images`, `attachments` | **As-is**: `promptCapabilities.image`, resource links | not run |
| `workdir` | **As-is**: `cwd` | [ran] |
| Exact child env, `runAs`, process limits, process group | **Outside ACP**: polvo still spawns the adapter itself. `spawnHarness` writes stdin once and closes it; ACP needs stdin kept open, so the kernel needs a duplex variant | [read] |
| Pinned, signed CLI | **Conflict**: the adapter bundles its own Claude CLI from npm (2.1.330 here; polvo pins 2.1.322 and checks its GPG signature). Using polvo's CLI means `CLAUDE_CODE_EXECUTABLE`, which puts MCP headers on argv unless `mcpServersDelivery` is overridden. The adapter itself is a second pinned dependency | [read] |
| `probe` / health | **Partly**: `initialize` plus the auth status notifications. A real check still needs a session | [ran] |
| `withUpstreamAuth` / model proxy | **Outside ACP**: env (`ANTHROPIC_BASE_URL`) or the unstable `providers` methods | [read] |
| Cursor | **Not covered here**: the local `cursor-agent` (2025.09.12) has no ACP mode. A third-party npm package says newer Cursor CLIs have `agent acp`; polvo's pinned build 2026.11.17 was not checked | not run |

## Rough code estimate

Line counts are from `origin/dev`, source files only, tests not counted.

**`packages/plugins/claude` (2,535 lines).** Would go: `stream.ts` (364, replaced by the ACP
update mapping), about half of `harness.ts` (about 250 of 540: process, stdin and event plumbing),
`models.ts` (62, replaced by `configOptions`). That is about 650 lines, a quarter. Would stay:
`args.ts` (322) as the builder for `_meta.claudeCode.options`, `settings.ts` (142), `auth.ts` and
`setup-token.ts` (570, since login is outside ACP), `plugin.ts` (269), `files.ts` (146) and
`pin.ts` (45, plus a pin for the adapter).

**`packages/plugins/cursor` (3,595 lines).** Only if a pinned Cursor CLI speaks ACP, which is not
verified. Would likely go: `stream.ts` (386), `prompt.ts` (58), about half of `harness.ts` (about
400 of 787), and maybe `resume-check.ts` (440) and `mcp-check.ts` (290) if ACP resume and MCP
behave as they do for Claude. About 850 to 1,550 lines. `permissions.ts` (536) would likely stay:
it writes Cursor's own permission config, which ACP does not carry.

**A new `packages/plugins/acp`, estimated:** spawning and the JSON-RPC connection on a duplex
`spawnHarness` (about 150), ACP updates to `HarnessEvent` (about 250), permission requests to
the engine's approvals (about 120), session new, load, resume, fork, mode and model calls (about
150), usage, cost and context (about 80), probe (about 60), and one profile per agent with its
mode ids, `_meta` options and MCP tool naming (about 150 each). Total about 900 to 1,100 lines
plus tests. The kernel also needs a stdin-kept-open option in `spawnHarness` (about 30 lines).

Net for Claude alone: roughly even (about 650 out, about 1,000 in). The gain comes with the second
and third harness: each new agent costs about one profile instead of a whole plugin.

## Surprises

1. **The Claude adapter starts sessions in `auto` mode.** With no `defaultMode` in settings, a new
   session is in Claude's `auto` mode, where Claude decides permissions itself, and the client
   is not asked. A host must call `session/set_mode` on every new and loaded session before the
   first prompt [ran]. OpenHands goes the other way: it sets `bypassPermissions`
   (`agent-full-access` for Codex) and its permission handler approves everything
   (`acp_agent.py`) [read]. The reference implementation does not use ACP permissions as a
   boundary at all.
2. **`settingSources: []` does not stop the adapter from reading settings.** The adapter's own
   settings manager reads the user settings file and the project's `.claude/settings.json` and
   `.claude/settings.local.json`. It uses them for the starting model and for the default
   permission mode [read]. In this spike the session started on a model that was not the CLI's
   default (Fable 5.2), most likely from the user's settings [ran]. The adapter applies the CLI's
   trust filter to escalating `defaultMode` values and can be told to drop bypass with
   `allowDangerouslySkipPermissions: false` [read]. Still, an agent-written
   `.claude/settings.json` in a checkout can steer the next session's mode and model unless the
   host sets both explicitly every time. polvo's current `--setting-sources ""` closes this; the
   adapter does not fully.
3. **The model is lost on resume.** Both resumed runs went back to the default model and cost
   $0.20 each instead of under one cent [ran].
4. **The reported model can be wrong.** With `_meta.claudeCode.options.model: "sonnet"` the turn
   ran on Sonnet, but `configOptions` reported the default model [ran].
5. **The two agents disagree on details a mapping must handle.** Codex sends MCP approvals as
   `kind: execute` with no title. Claude never sends `in_progress` for Bash. Codex omits
   `rawInput` for reads and edits. Option ids differ (`allow-once` vs `allow_once`, `reject` vs
   `cancel`). Pick options by `kind`, never by id [ran].
6. **The adapters move fast.** Claude's adapter is at 0.109 and its README calls ACP v2 a Preview
   that "changes incompatibly". The adapter answers v1 or v2 depending on what the client asks
   for. polvo would pin two moving packages (adapter plus SDK-bundled CLI) instead of one CLI.
7. **Thinking text is off by default for Claude over ACP** and needs an env var on the adapter
   [ran].

## Not verified

- Cursor over ACP (no ACP mode in the local CLI; the pinned build was not checked).
- Codex: resume, cost, model selection, persona beyond one reply, deny rules, sandbox config.
- Claude: `fork`, `additionalDirectories`, `maxBudgetUsd`, `maxTurns` enforcement, compaction
  events, images, `plan` updates, MCP-over-ACP, `providers` / `ANTHROPIC_BASE_URL` through
  polvo's model proxy, `mcpServersDelivery: "initialize"` with `CLAUDE_CODE_EXECUTABLE`.
- Running the adapter as a separate OS user, under `prlimit`, or in the workspace container.
  Nothing was run on Linux.
- Behaviour with polvo's pinned Claude CLI 2.1.322 instead of the bundled 2.1.330.
- Whether an agent-written `.claude/settings.json` really changes the next session's mode under
  the adapter. This came from reading code. I did not run it, because doing so needs a session
  that may start without asking.

## Files

The spike's client, logs and summaries are in the session scratchpad, outside the repo. They are
not kept:

- `acp-spike/client.ts`: the client and all scenarios (`main`, `cancel`, `resume`,
  `resume-noreplay`, `thinking`, `http-mcp`, `deny-rule`).
- `acp-spike/mcp-server.mjs`, `acp-spike/mcp-http.mjs`: the stdio and HTTP MCP servers.
- `acp-spike/raw-<agent>-<scenario>.jsonl`: every JSON-RPC message, redacted.
- `acp-spike/summary-<agent>-<scenario>.json`: what each run observed.
