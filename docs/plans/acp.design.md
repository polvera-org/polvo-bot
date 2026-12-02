# ACP harnesses: design

Blueprint for `docs/plans/acp.flow.yaml`. Inputs: `docs/research/acp-spike.md`,
`docs/research/acp-spike-2.md` (including "Antigravity gate (spike 3a)"). Spike 3 (Linux) is still
running; everything it must answer is listed under "Open facts" and is confined to one profile
field each.

Marks: **[spike]** measured in a spike; **[open]** not known, see Open facts.

## 0. Shape in one page

```
engine ──RunRequest──▶ plugin (claude | codex | antigravity)
                         │  createAcpHarness(profile, options)          packages/acp
                         ▼
        prepare (profile.launch, per-run home, strip control files)     packages/acp/src/local.ts
                         │
        runHarnessDuplex({ req, prepared, drive })                      packages/kernel (new)
                         │  HarnessTransport: lines in, write, end, kill, closed
                         ▼
        driveAcp(transport, emit)                                       packages/acp/src/session.ts
           initialize → new|resume → harden (mode, model, verify) → prompt → result
           session/update          → events.ts  → HarnessEvent
           session/request_permission → bridge.ts → RunPermissions service (engine) or allow_once
```

- `packages/acp` is a library, not a plugin. It imports `@polvo/kernel`, `@polvo/base`,
  `@agentclientprotocol/sdk` (exact pin) and node builtins. Never the engine.
- Everything above the transport line (`session.ts`, `events.ts`, `bridge.ts`, `profile.ts`) sees
  no pid, no file system and no child process. Only `local.ts` touches `node:fs` and the kernel
  launcher. Sandcrab later supplies its own `HarnessTransport` and its own version of `local.ts`.
  (Status, 2026-11-26: not needed. A Sandcrab launcher sits behind the kernel launcher that
  `local.ts` already calls; see `sandcrab-adoption.design.md`, G26.)
- One process per run, as today. A run is one `session/prompt`. The process is ended after the
  result; the next turn starts a new process and resumes by session id.

## 1. Kernel: the duplex seam (step `kernel-duplex`)

### 1.1 New file `packages/kernel/src/harness/duplex.ts`

`run.ts` stays as it is (the stream-json adapters use it). The duplex runner is a sibling that
shares `spawnHarness`, `eventQueue`, `binOutsideHomeError`, `describeLimitStop`. Move the two
helpers both runners need (the "exit without a result" message and the cleanup wrapper) into small
exported functions in `run.ts` rather than copying them.

```ts
/** A peer that talks in lines for its whole life. Nothing here says it is a local process. */
export interface HarnessTransport {
  /** Each line the peer wrote, without its newline. Ends when the peer's output ends. One consumer. */
  lines: AsyncIterable<string>;
  /** Sends one line (the newline is added). A no-op once the peer has gone. */
  write(line: string): void;
  /** No more input: the peer is expected to finish and exit. */
  end(): void;
  /** Stops the peer and everything it started. Resolves when it is gone. Idempotent. */
  kill(graceMs?: number): Promise<void>;
  /** Resolves when the peer has gone, however it went. Never rejects. */
  closed: Promise<{ code: number | null; signal: string | null; stderrTail: string }>;
}

export interface DuplexRunOptions {
  req: RunRequest;
  prepared: PreparedRun;            // argv, env, cleanup; `stdin` is ignored
  name: string;                     // for messages: "could not start codex"
  /**
   * Drives the conversation. Events go out through `emit`. When it returns the kernel calls
   * `transport.end()`, waits `settleMs` (default 2000) and then kills the group. A throw becomes a
   * fatal `error` event. Never called when the binary cannot start.
   */
  drive(transport: HarnessTransport, emit: (ev: HarnessEvent) => void): Promise<void>;
  /** Called once, synchronously, when `RunHandle.cancel` is called, before the kill. */
  onCancel?(): void;
  settleMs?: number;
  spawnFn?: SpawnFn;
}

export function runHarnessDuplex(o: DuplexRunOptions): RunHandle;
```

Behaviour (mirror `runHarnessProcess` line for line where it applies):

1. Empty argv or `binOutsideHomeError` → `failedHandle`.
2. `spawnHarness({ ..., stdinMode: "open", onLine })`. `onLine` feeds an `eventQueue<string>` that
   backs `transport.lines`; the queue closes when `proc.exit` resolves.
3. `transport.kill = proc.cancel`, `transport.closed = proc.exit` (mapped), `write` =
   `stdin.write(line + "\n")` guarded by `stdin.writable`, `end` = `stdin.end()`.
4. `RunHandle.cancel(grace)` → `o.onCancel?.()` → `proc.cancel(grace)` → await exit. **Cancel is
   always the group kill** (Codex leaves the shell child alive after `session/cancel` [spike]).
5. After `drive` settles: `end()`, wait `settleMs`, `proc.cancel(500)`. So nothing an adapter
   leaves behind outlives the run's handle.
6. On exit: `prepared.cleanup()`; `spawnError` → fatal error; no `result` and not cancelled →
   the same "exited without a result" fatal error with `describeLimitStop`.
7. After a `result` event the kernel drops any later event from `emit` (result must be last).
8. `pid` and `command` are set on the `RunHandle` by the kernel, for recovery. They are not on
   `HarnessTransport`.

Export from `packages/kernel/src/harness/index.ts`: `runHarnessDuplex`, `DuplexRunOptions`,
`HarnessTransport`.

### 1.2 Other kernel contract additions (same step, same owner)

| File | Change |
| --- | --- |
| `packages/kernel/src/points/harness.ts` | `Harness.approvals?: "ask" \| "auto"` — the owner's declaration from plugin settings, read at the start of every run, exactly like `billing`. `checkHarness` validates it. No contract version bump (optional field). |
| `packages/kernel/src/harness/run-permissions.ts` (new) | `RunPermissions` service key, beside `RunNetwork` and read the same way (`services.maybe`). Types in §4.1. |
| `packages/kernel/src/points/run-events.ts` | one notice code, `auto_approved`. Mirror it in `packages/shared/src/run-events.ts` (step `permission-shape` owns the mirror). |
| `packages/kernel/src/testing/fake-harness.ts`, `testing/index.ts` | `FAKE_ACP_PATH`, exported like `FAKE_CLI_PATH`. |
| `packages/kernel/README.md` | the duplex runner, the transport, the fake agent. |

### 1.3 `packages/kernel/bin/fake-acp.mjs`

A scripted JSON-RPC peer over stdio, plain Node, no dependency (the kernel has none). Driven by
env, like `fake-cli.mjs`:

| Variable | Meaning |
| --- | --- |
| `FAKE_ACP_SCRIPT` | path of a JSON file, shape below. Required. |
| `FAKE_ACP_RECORD` | every message received is appended there as a JSON line, plus one first line `{argv, env, cwd}`. Tests assert on it. |
| `FAKE_ACP_PIDFILE` | written by a `hang` step: `<pid>\n<child pid>\n`. |

```jsonc
{
  "agentInfo": { "name": "fake", "version": "1.0.0" },
  "capabilities": { "loadSession": true, "sessionCapabilities": { "resume": {} } },
  "authRequired": false,            // true: session/new answers -32000 "Authentication required"
  "sessionId": "sess-1",
  "modes": ["default", "acceptEdits", "auto"],
  "startMode": "auto",              // what new sessions report
  "modeAfterLoad": "auto",          // Codex resets; null = keep
  "ignoreSetMode": false,           // true: answers ok but currentModeId stays (fail-closed test)
  "models": ["fast", "deep"],
  "modelAfterLoad": "deep",
  "stringIds": false,               // agy sends string JSON-RPC ids
  "turn": [                         // played on session/prompt, in order
    { "update": { "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "hi" } } },
    { "permission": { "toolCall": { "toolCallId": "t1", "kind": "execute", "title": "touch x" },
                      "options": [ { "optionId": "a", "kind": "allow_once" },
                                   { "optionId": "b", "kind": "allow_always" },
                                   { "optionId": "c", "kind": "reject_once" } ] },
      "onAllow": [ /* steps */ ], "onReject": [ /* steps */ ], "expectOption": "a" },
    { "sleepMs": 50 },
    { "hang": true },               // spawn a child in the same group, never answer
    { "exit": 3, "stderr": "boom" },// crash
    { "stop": "end_turn", "usage": { "inputTokens": 10, "outputTokens": 2 } }
  ]
}
```

It answers `initialize`, `session/new`, `session/load`, `session/resume`, `session/set_mode`,
`session/set_config_option`, `session/prompt`, and takes `session/cancel`. A permission step whose
answer names an option other than `expectOption` (when set) makes the fake exit 9 with a stderr
line, so a test that picks an "always" option fails loudly.

### 1.4 Conformance

`harnessConformance` itself needs no new case: a duplex harness already fits (`prepare` returns
argv and env; `start`/`resume` return handles). Two small changes in
`packages/kernel/src/testing/conformance/harness.ts`:

- the argv secret check also runs against `FAKE_ACP_RECORD`'s recorded argv when the fixture gives
  `recordFile?: (req) => string` (optional new `HarnessFixtures` field): what the child really got;
- the doc comment for `stdin`: a duplex harness sends the prompt after spawn, so `prepared.stdin`
  is absent.

Kernel tests (`packages/kernel/test/harness/duplex.test.ts`): a 30-line sample harness on
`runHarnessDuplex` + `fake-acp.mjs` passes the suite for reply, tool, error, crash, hang; cancel
kills the hang step's child (pidfile); `onCancel` runs before the kill; events after `result` are
dropped; cleanup ran before `exit` resolves.

## 2. `AcpProfile` (in `packages/acp/src/profile.ts`)

Every per-agent difference is one field. A profile is data plus a few pure functions; it never
spawns and never reads the disk.

```ts
export interface AcpProfile {
  id: string;                       // harness id: "claude" | "codex" | "antigravity"
  name: string;
  modelHosts: string[];
  capabilities: HarnessCapabilities;
  models: HarnessModel[];           // static list; ids are what set_config_option takes

  /** argv after resolving the pinned paths, and env on top of req.env. No secret in argv. */
  launch(i: LaunchInput): { argv: string[]; env: Record<string, string> };
  /** Where the agent keeps user-level state for this run. `perRun`: inside req.runDir, removed
   *  with the run. `state`: under req.stateDir/<id> (survives, needed to resume). */
  homes(req: RunRequest): AcpHomes;

  modes: { read: string; edit: string };  // same ids in ask and auto; never a bypass/auto mode
  /** Mode ids that must never be current. Seeing one after hardening is fatal. */
  forbiddenModes: string[];
  /** Extra config options sent with the model (reasoning_effort, thought_level). */
  modelOptions(model: string | null): { configId: string; value: string }[];

  /** session/new|load|resume `_meta`, built per run (Claude's options; agy's persona). */
  sessionMeta(i: SessionInput): Record<string, unknown> | undefined;
  /** `std`: session/new.systemPrompt append. `meta`: the profile put it in sessionMeta. */
  persona: "std" | "meta";
  /** How `req.mcp` becomes a session/new.mcpServers entry. All three: http + bearer header. */
  mcpServer(mcp: NonNullable<RunRequest["mcp"]>): unknown;
  /** The polvo tool behind a tool call or permission request, or null. Drives `origin: "app"`. */
  appTool(call: ToolCallView): string | null;
  /** A stable tool name for rules and cards ("Bash", "shell", "edit"), and the card's input. */
  describe(call: ToolCallView): { toolName: string; input: Record<string, unknown> };

  /** USD cost of the run so far from a usage_update, or null. Absent: capability cost "none". */
  cost?(update: Record<string, unknown>, req: RunRequest): number | null;
  /** Agent text that is the adapter talking, not the model (Codex's model warning). Dropped. */
  noise?(text: string): boolean;
  /** JSON-RPC error → what the owner reads. Default mapping in §3.6. */
  classifyError?(err: { code: number; message: string }): AcpFailure | null;

  /** Paths (relative to a checkout root) removed before the run. §7. */
  controlFiles: string[];
  /** Sign-in. §6.4. */
  auth: AcpAuthProfile;
  /** Model proxy env for a run with req.modelProxy, or null: this agent has no proxy route. */
  proxyEnv?(proxy: { url: string; token: string }): Record<string, string>;
  upstreamAuth?(auth: AcpAuth): UpstreamAuth | null;
}

export interface LaunchInput { req: RunRequest; bins: Record<string, string>; homes: AcpHomes; auth: AcpAuth }
export interface SessionInput { req: RunRequest; mode: "start" | "resume"; options: AcpPluginOptions }
export interface AcpHomes { env: Record<string, string>; args: string[]; make: string[]; perRun: string[] }
export interface ToolCallView {            // tool_call merged with its updates and the request's copy
  toolCallId: string; title: string; kind: string;
  rawInput?: Record<string, unknown>; meta?: Record<string, unknown>; name?: string;
  locations?: { path: string }[]; diff?: { path: string; oldText?: string; newText: string };
}
export type AcpAuth = { kind: "secret"; value: string } | { kind: "login"; home: string; user: string } | { kind: "none" };
export interface AcpAuthProfile {
  /** Env the credential travels in, by its shape (Claude: OAuth token vs API key). */
  env(auth: AcpAuth): Record<string, string>;
  /** True when the secret is billed per token (forces metered billing). */
  metered(auth: AcpAuth): boolean;
  notSignedIn: string;              // the sentence for health and for a -32000 on session/new
}
```

### 2.1 The three profiles

| Field | Claude (`transport: acp`) | Codex | Antigravity |
| --- | --- | --- | --- |
| launch argv | `node <claude-acp>/dist/index.js` | `node <codex>/dist/index.js` | `<agy> acp --disable-telemetry --gemini-dir <runDir>/agy-gemini` |
| launch env | `CLAUDE_CODE_EXECUTABLE=<pinned claude>`, `CLAUDE_ADAPTER_ENV` (today's), `CLAUDE_CODE_THINKING_DISPLAY=summarized`, auth or proxy env | `INITIAL_AGENT_MODE=<modes.read\|edit>`, `CODEX_HOME=<state>`, `CODEX_CONFIG={"model":…,"model_reasoning_effort":…}` (no secret ever), auth env | `AGY_CLI_DISABLE_AUTO_UPDATE=true` (exactly), `HOME=<runDir>/agy-home`, `GEMINI_API_KEY` |
| homes | HOME = `req.home` (today's) | `CODEX_HOME = <stateDir>/codex/home` (state) | per-run HOME and `--gemini-dir`, both in `runDir`; sessions: **[open]** O-7 |
| modes.read / edit | `default` / `acceptEdits` | `read-only` / `workspace-write` | `default` / `default` |
| forbiddenModes | `auto`, `bypassPermissions` | `agent`, `agent-full-access` | `auto` |
| modelOptions | — | `reasoning_effort` when the model id carries one | `thought_level` likewise |
| sessionMeta | `{ claudeCode: { options } }`, §9 | — | `{ antigravity: { systemPrompt: { append: req.instructions } } }` |
| persona | `std` | `std` | `meta` |
| mcpServer | `{type:"http", name, url, headers:[Authorization]}` | same | same (HTTP works though unadvertised [spike]) |
| appTool | `meta.claudeCode.toolName` = `mcp__polvo__<t>` | `meta.is_mcp_tool_call`/`is_mcp_tool_approval` and `rawInput.server === "polvo"` → `rawInput.tool`; else title `mcp.polvo.<t>` | title `Run mcp_polvo_<t>` or `name === mcp_polvo_<t>` |
| describe.toolName | `meta.claudeCode.toolName` (same names as the CLI, so existing "always allow" rules keep matching) | by kind: `shell`, `edit`, `read`, `fetch` | `name` field, else kind |
| cost | `usage_update.cost` → §3.5 | absent (`cost: "none"`) | absent |
| noise | — | `/^Warning: This session was recorded with model/` | — |
| controlFiles | none (`.claude/**` is handled by `settingSources: []` + deny rules) | `.codex` | `.agents`, `.gemini/config.json` |
| proxyEnv / upstreamAuth | today's `proxyEnv`, `upstreamAuthOf` | absent **[open]** O-3 | absent |
| modelHosts | `api.anthropic.com` | `api.openai.com`, `chatgpt.com` **[open]** O-4 | `generativelanguage.googleapis.com` **[open]** O-4 |

Capabilities:

| | Claude acp | Codex | Antigravity |
| --- | --- | --- | --- |
| resume / tools / usage / textDeltas / contextUsage | yes | yes | yes |
| cost | `exact` | `none` | `none` |
| images | true (by path, as today) | false | false |
| hardBudget | true (`maxBudgetUsd` in `_meta`) | false | false |
| compaction | `self` (unchanged; see §3.4) | `engine` | `engine` |
| permissionPrompt | true | true | true |
| untrusted | true, served by the `cli` transport (§9) | false | false |
| extraDirs | true (`additionalDirectories`) | true | true |
| fork | true, served by `cli` (§9) | false | false |
| autonomy | true | false | false |
| toolCallHoldMs | 600 000 (today's) | 110 000 **[open]** O-5 | 110 000 **[open]** O-5 |

## 3. `packages/acp`

### 3.1 Files

| File | Lines (cap 600) | Responsibility |
| --- | --- | --- |
| `src/index.ts` | 30 | public entry |
| `src/profile.ts` | 150 | `AcpProfile` and friends (types only), `AcpPluginOptions` |
| `src/connection.ts` | 150 | `HarnessTransport` ⇄ the SDK's `ClientSideConnection`: a `ReadableStream`/`WritableStream` pair over `lines`/`write`; a lenient pre-parse that drops non-JSON lines and logs nothing of their content; request timeout helper |
| `src/session.ts` | 300 | `driveAcp`: the lifecycle in §3.2, hardening, error mapping |
| `src/events.ts` | 300 | `createEventState`, `mapUpdate(update, state, profile)` → `HarnessEvent[]`, `closeOpenTools`, usage/cost/context |
| `src/bridge.ts` | 200 | `session/request_permission` → answer; option picking; host-side denies; auto |
| `src/local.ts` | 250 | the only file with `node:fs`: resolve bins, make homes, strip control files, build `PreparedRun`, call `runHarnessDuplex` |
| `src/harness.ts` | 250 | `createAcpHarness(profile, options): Harness`: start/resume/prepare/probe/models/billing/approvals/withUpstreamAuth, the auth loan (same pattern as `createClaudeHarness`) |
| `src/settings.ts` | 60 | `approvalsSettingsField()`, `approvalsFromSettings(config)`, shared by the three plugins |
| `src/errors.ts` | 30 | `AcpError` (`CodedError`): `refused_run`, `hardening_failed`, `bad_path` |
| `src/testing.ts` | 120 | `fakeAcpFixtures(profile, …)`: builds `HarnessFixtures` and scripts for `fake-acp.mjs`; second entry `@polvo/acp/testing` |

`max-params 5`: every function above takes one options object.

```ts
export interface AcpPluginOptions {
  /** id → absolute path of each pinned artifact the profile's launch names. */
  bins: Record<string, string>;
  searchPath?: string;
  auth?: AcpAuthLender;                 // same lender shape as Claude's AuthLender
  approvals: "ask" | "auto";
  billing?: HarnessBilling;
  permissions?: RunPermissionsService | null;   // ctx.services.maybe(RunPermissions)
  space?: SpaceRef;
  log: Logger;
  extra?: Record<string, unknown>;      // profile-specific (Claude: extraAllowedTools, sandbox)
}
export function createAcpHarness(profile: AcpProfile, o: AcpPluginOptions): Harness;
```

### 3.2 Lifecycle (`driveAcp`)

```
1  initialize            { protocolVersion: 1, clientCapabilities: { fs: false×2, terminal: false } }
                         → keep agentInfo.version; protocol ≠ 1 → fatal, retry:false
2a start   session/new    { cwd, additionalDirectories, mcpServers, systemPrompt?, _meta? }
2b resume  session/resume { sessionId, cwd, additionalDirectories, mcpServers, _meta? }
           (no replay; falls back to session/load when resume is not advertised — replayed
            updates are ignored until the load response arrives)
3  emit { kind: "conversation", id }           (start: the new id; resume: req.conversationId)
4  HARDEN (fail closed, every time, start and resume alike)
   a. session/set_mode { modeId: req.permission === "edit" && purpose !== "summary" ? modes.edit : modes.read }
   b. the current mode (set_mode response, else the next current_mode_update / config_option_update,
      waited ≤ 5 s) must equal the id sent, and must not be in forbiddenModes
   c. session/set_config_option model (when req.model) + profile.modelOptions; the response's
      currentValue must equal what was sent
   d. any mismatch, error or timeout → kill, fatal error "… did not accept the permission mode
      polvo set, so the run was not started", retry:false
   e. after hardening, a current_mode_update naming another mode → kill, fatal
5  session/prompt { sessionId, prompt: [text(promptWithAttachments)] }
6  updates → events.ts ; permission requests → bridge.ts (concurrently with 5)
7  prompt response → usage event, closeOpenTools, result { ok, text, stopReason, numTurns }
8  return → kernel ends stdin and kills the group
```

- **summary** (`purpose: "summary"`): the same path with `mcpServers: []`, `modes.read`, and the
  bridge rejecting everything. Used by the engine for `compaction: "engine"` harnesses.
- **fork**: not on ACP in this PR (`session/fork` is unstable and was not run). Claude serves it
  on `cli` (§9); Codex and Antigravity declare `fork: false`.
- **cancel**: `onCancel` writes `session/cancel` (best effort, so the agent can save its
  transcript) and the kernel kills the group at once. No result is emitted. The next turn resumes
  by session id and hardens again.
- **mode after load**: Codex resets to its starting mode on load [spike]; `INITIAL_AGENT_MODE`
  makes that starting mode a safe one, and step 4 sets it again anyway.

### 3.3 Update → event

`state` holds: open tool calls by id, the current text message id, turn count, collected reply
text, last context numbers, `deniedLast` (§4.3).

| ACP | HarnessEvent | Notes |
| --- | --- | --- |
| `agent_message_chunk` | `text { delta: true }` | `messageId` = the chunk's `messageId` (Claude) or `m<n>`, bumped after every tool call. Dropped when `profile.noise(text)`. Appended to the reply text. |
| `agent_thought_chunk` | — | not shown in v1 (no thinking event in the contract) |
| `tool_call` (new id) | `turn { n }` then `tool { phase: "start" }` | `origin: profile.appTool(call) ? "app" : "harness"`; `name` = `describe().toolName`; `summary` = title, clipped; `input` = `rawInput` |
| `tool_call_update` status `completed` / `failed` | `tool { phase: "end", ok }` | once per id. `pending`/`in_progress` only merge fields into the open call (Claude never sends `in_progress`; Codex has no `rawInput` on reads). |
| `usage_update` | `context { usedTokens: used, limitTokens: size }`; plus `cost` when `profile.cost` | §3.5 |
| `plan`, `available_commands_update`, `session_info_update`, `config_option_update`, `user_message_chunk` | — | `current_mode_update` / mode in `config_option_update` feed the hardening check only |
| unknown `sessionUpdate`, extra fields, snake_case duplicates, string ids | ignored | agy sends all of these [spike]; `connection.ts` must not validate strictly |
| prompt response | `usage { mode: "total" }` from `usage.inputTokens/outputTokens`, then `result` | |

- `turn`: ACP has no model-turn event. `n` goes up by one per new tool call. The engine's
  `maxTurns` therefore counts tool calls for ACP agents, which is at least as strict.
- `result`: `ok` = `stopReason === "end_turn"`; `max_tokens`, `max_turn_requests`, `refusal` →
  `ok: false`. `cancelled` from the agent without a host cancel (Codex ends the turn when a
  request is rejected [spike]) → `ok: true`, text = collected text or the denied line (§4.3).
- `closeOpenTools` before the result: every still-open call gets an `end` with `ok: false`.

### 3.4 Compaction

Codex and Antigravity: `compaction: "engine"`. The engine already asks for a summary through
`harness.resume(summaryRequest(req))` and starts a new segment; `context` events tell it when.
No `compacted` event is ever emitted by the base. Claude keeps `self`: the adapter compacts on
its own [read], and one harness id cannot declare two values while two transports are live.
Whether the adapter reports compaction is O-6; nothing depends on it.

### 3.5 Usage, cost, context

- Tokens: the prompt response, once, `mode: "total"`.
- Context: every `usage_update`.
- Cost (Claude only): `usage_update.cost.amount` in USD. Spike 2 saw it grow across processes of
  one session, spike 1 saw it restart. The Claude profile's `cost()` returns
  `max(0, amount − req.priorCostMicrousd/1e6)` when the first value seen is ≥ the prior cost, else
  `amount` (per-process). Emitted as `cost { mode: "total", estimated: false }`. O-2 settles it;
  the function is the only place to change.
- Codex, Antigravity: no cost events; the engine estimates. Their plugins default
  `billing.mode` to `subscription`.

### 3.6 Errors

| What happened | Event |
| --- | --- |
| `-32000 "Authentication required"` on `session/new` or `prompt` | fatal, `retry: false`, `profile.auth.notSignedIn`. For Claude through the model proxy the message adds "or polvo's model proxy refused the request" (a proxy 401 looks the same [spike]). |
| resume/load: session unknown | fatal, retry allowed: the engine's fresh-chat retry starts over (`freshRetryAllowed`) |
| hardening mismatch, protocol mismatch, stripped-file failure, missing pinned artifact | fatal, `retry: false` |
| any other JSON-RPC error on `prompt` | `result { ok: false, stopReason: "error", text: message }` (the "error" conformance scenario) |
| a request unanswered for 60 s before the prompt starts | kill, fatal |
| process died | the kernel's "exited without a result" |
| a line that is not JSON-RPC | dropped; counted; one non-fatal `error` event at the end if any |

Catch policy: every catch in `session.ts` either rethrows `AcpError` with `cause`, or turns the
error into one of the events above (returning the failure as a value counts as handling it).

## 4. Permission bridge

### 4.1 Chosen path: a kernel service, not the MCP tool

```ts
// packages/kernel/src/harness/run-permissions.ts
export interface RunPermissionRequest {
  toolCallId: string | null;
  /** Stable per agent; what an "always allow" rule is keyed on. */
  toolName: string;
  /** ACP tool kind: read | edit | delete | move | search | execute | fetch | think | other. */
  kind: string;
  title: string;
  /** Canonical keys when known: command, file_path, url, query, description. Else the raw input. */
  input: Record<string, unknown>;
  diff?: { path: string; text: string };
}
export interface RunPermissionsService {
  /** Asks the owner (or a stored rule). Resolves when decided, expired, or the run ends. Never rejects. */
  ask(space: SpaceRef, runId: string, request: RunPermissionRequest): Promise<{ allow: boolean; message: string }>;
  /** Records on the run that the host allowed this itself (approvals: auto). */
  allowed(space: SpaceRef, runId: string, request: RunPermissionRequest): void;
}
export const RunPermissions = serviceKey<RunPermissionsService>("run-permissions");
```

Why a service and not `tools/call permission` over `req.mcp`: the bridge runs in the API process,
so an HTTP call to our own loopback proxy adds a bearer token to handle, a held request that
outlives Node's default 300 s header timeout, and no way to log an auto-approval on the run.
`RunNetwork` is the precedent for exactly this kind of host-side question about a live run. The
MCP `permission` tool stays for Claude's `cli` transport; both go through one function.

### 4.2 Engine changes (step `permission-shape`)

`packages/engine/src/tools/permission.ts`:

- Split `ask`: `parseClaudeRequest(args, meta) → RunPermissionRequest | null` and
  `askRequest(scope, request) → { allow, message }` (rules, card, wait, consume — today's body).
  The MCP `ask` becomes parse → `askRequest` → serialise to Claude's `behavior` JSON.
- `describePermission(agentName, request, workdir)`: takes the request. Uses `kind` first
  (`execute` → "Run a command"; `edit|delete|move` → "Change a file"; `read|search` → "Read a
  file"; `fetch` → "Fetch a page"), then today's key and tool-name tests as the fallback (Claude's
  MCP shape has no kind). A `diff` adds one detail, `{ label: "Change", value: clip(text, 2000) }`.
  Otherwise the title is the action: `Use <title || toolName>`.
- `tooLongForCard(request)`: unchanged rules on the canonical keys.
- `createRunPermissions({ scopes, permission, log })`: `ask` = `scopes.byRun(runId)` →
  `askRequest`; unknown run → `{ allow: false }`. `allowed` = `scope.log.append({ type: "notice",
  code: "auto_approved", message: "<action>: <summary>" })`, summary clipped to 300, through the
  redactor like every run event.
- `PERMISSION_SCHEMA` in `proxy.ts`: unchanged (Claude `cli` only).

Registered where `RunNetwork` is (`packages/engine/src/core/` composition). `ScopeRegistry.byRun`
already exists.

`packages/engine/src/core/context.ts`: drop `permissionHarnesses` from `EngineConfig` and the
default. `execute.ts:205` becomes `harness.capabilities.permissionPrompt === true`. Claude `cli`
already sets the capability explicitly; Cursor does not prompt.

### 4.3 The bridge (`bridge.ts`), in order

```
view  = merge(open tool call by id, request.toolCall)
app   = profile.appTool(view)
1  app && req.mcp?.tools.includes(app)        → allow_once, no card, no notice
       (polvo's tool pipeline is the gate for its own tools: grants, approvals, budget)
2  purpose === "summary" || profile === "untrusted" → reject_once
3  req.permission === "read" && kind ∈ {edit, delete, move, execute} → reject_once
4  the path or command names a control file (profile.controlFiles, `.claude/`, req.runDir) → reject_once
5  unasked(req, options)                       → permissions.allowed(…) ; allow_once
6  permissions present                         → permissions.ask(…) → allow_once | reject_once
7  otherwise                                   → reject_once
```

- **Picking the option**: by `kind` only. `allow_once` is required to allow; when the agent
  offers no `allow_once` the answer is `reject_once`. When it offers no `reject_once`, answer
  `{ outcome: "cancelled" }`. Never `allow_always`, never by `optionId`.
- **After a reject**: `state.deniedLast = message`. If the turn then ends with no text
  (Antigravity `end_turn`, Codex `cancelled` [spike]) the result is `ok: true` with text
  "Stopped: <message>" so the owner sees why and the session continues.
- Step 4 is a string check on what is being approved, nothing more. No file watching and no
  re-scan during a run.

### 4.4 `ask`, `auto`, and the engine's "work without asking"

The setting is a plugin setting, read in the plugin's `harnessFor(ctx)` with
`approvalsFromSettings(ctx.config)` and passed as `AcpPluginOptions.approvals`; the harness
exposes it as `Harness.approvals` (a getter, like `billing`).

```ts
function unasked(req: RunRequest, o: AcpPluginOptions, profile: AcpProfile): boolean {
  if (req.purpose === "summary" || req.profile === "untrusted" || req.permission !== "edit") return false;
  if (req.autonomy === true) return true;                 // the engine's gate said yes
  // No proxy route (Codex, Antigravity): the engine's gate can never say yes (its condition 7),
  // so the owner's plugin setting decides, but only for a run with its own low-power user.
  return o.approvals === "auto" && !profile.proxyEnv && req.runAs != null && req.runAs.uid !== 0;
}
```

| | `ask` | `auto` |
| --- | --- | --- |
| Claude acp | cards for what the allow rules do not cover | `packages/engine/src/runs/request.ts`: `agentSetting \|\| harness.approvals === "auto"` feeds `decideRunAutonomy`. The whole fail-closed gate still applies (container, self-test, model proxy, run user). Yes → `req.autonomy` → host answers allow_once. **No `--dangerously-skip-permissions`, ever, on this transport.** |
| Codex, Antigravity | cards (Codex: only sandbox escalations and edits outside; agy: everything) | decided by `unasked` above. Without a run user (`POLVO_ISOLATION=none`, the Mac) it asks as usual. |

- The agent-level switch ("Work without asking") keeps working for Claude and still means what
  it meant. `capabilities.autonomy` stays false for Codex and Antigravity, so the agent switch
  says "asks as usual" there and points at the plugin setting (`autonomyUnsupported` wording
  changes; step `permission-shape`).
- `scope.autonomous` (engine) is true only for gate-approved runs. `RunPermissions.ask` keeps
  refusing those; the bridge never calls it for them (step 5 comes first).
- Deny rules in both modes: Claude's `disallowedTools` and path denies; Codex's mode sandbox;
  bridge steps 2–4 for all three.
- **The run-env guard is unchanged.** A Codex or Antigravity run has no proxy grant, so it is
  recorded as carrying a credential: gate-autonomous runs in the space ask while it runs, and it
  is not started beside one. What this leaves open is in Pushback 1.

## 5. polvo's tools over MCP

One delivery for all three: `session/new.mcpServers` (and again on resume/load) with one entry,
`{ type: "http", name: "polvo", url: req.mcp.url, headers: [{ name: "Authorization", value:
"Bearer <token>" }] }`. The token travels inside a JSON-RPC message on the child's stdin. It is
never in `prepared.argv`, never in env, never in a file.

- Claude needs `mcpServersDelivery: "initialize"` in `_meta.claudeCode.options`, or the adapter
  puts the headers on the CLI's argv [spike]. Requires CLI ≥ 2.1.323.
- MCP-over-ACP is not used in v1: Antigravity has none, Codex's carries no session id, and it
  would add an MCP server to the base. It is the natural route once the agent sits in a Sandcrab
  box with no path to the loopback proxy; `profile.mcpServer` is where it would switch.
  (Status, 2026-11-26: a Sandcrab sandbox reaches the proxy at the same `127.0.0.1:<port>`
  through a forward, so this route is not needed for it; `sandcrab-adoption.design.md`, G27.)
- No `mcpServers` for summary runs or when `req.mcp` is null.
- Test: the argv-has-no-token check reads `FAKE_ACP_RECORD` (child argv and env) and
  `prepared.argv`, for every profile.

## 6. Install and sign-in

### 6.1 npm-package recipe (step `install-recipe`)

```ts
// packages/engine/src/harness-install/npm.ts (new; recipes.ts is near its size limit)
export interface NpmPin {
  id: string;            // recipe id and folder under /opt/polvo-harness: "codex", "claude-acp"
  plugin?: string;       // the plugin that owns it when different from id ("claude")
  name: string;
  package: string;       // "@agentclientprotocol/codex-acp"
  version: string;       // exact
  entry: string;         // "dist/index.js", relative to the package
  sizeMb: number;
  /** package.json and package-lock.json for a project with this one dependency, committed. */
  manifest: string;
  lockfile: string;
}
export function npmRecipe(pin: NpmPin, o?: { registry?: string; npm?: string }): HarnessRecipe;
```

`fetch(dir, step)`:

1. write `dir/package.json` and `dir/package-lock.json` from the pin (0644);
2. `npm ci --ignore-scripts --omit=dev --no-audit --no-fund --registry <registry>` in `dir`, via
   `execCapture`, exact env (`PATH`, `HOME=step.work`, `npm_config_cache=step.work/cache`). npm
   checks every tarball's `integrity` from the lockfile; a mismatch fails the install
   (`InstallFailure("integrity", …)`);
3. read `dir/node_modules/<package>/package.json`: its `version` must equal the pin;
4. `chmod -R go-w`, nothing writable by a run user.

Layout: `/opt/polvo-harness/<id>/<version>/node_modules/<package>/<entry>`, `current` symlink as
today. `HarnessRecipe` gains two optional fields, both in `installer.ts`:

- `plugin?: string` — which plugin's page shows and installs it (default: `id`);
- `verify?(dir): Promise<boolean>` — replaces the `<bin> --version` run when present (an adapter
  has no documented `--version`); `bin` is then the entry path, for `binPath`.

`HarnessInstaller` gains `idsOf(plugin: string): string[]`. Pins are plain data: a plugin's
`pin.ts` exports the `NpmPin`, its `manifest`/`lockfile` strings come from two files committed
next to it (`pins/<id>/package.json`, `pins/<id>/package-lock.json`, read at build into a
generated `.ts`, or inlined as template strings — Ada picks the one that needs no build step:
inline). A Sandcrab template bakes the same two files.

Node for the adapters: the launch uses the first `node` on `POLVO_BUILD_PATH` (already given to
plugins), resolved to an absolute path at `prepare`.

### 6.2 Pins in this PR

| Recipe id | Plugin | Kind | Pin |
| --- | --- | --- | --- |
| `claude` | claude | signed binary (today's) | **2.1.332** for both transports (≥ 2.1.323 needed; the newest release on 2026-11-26; spikes 2 and 3 ran it). O-1 closed: the `cli` transport re-checked on it |
| `claude-acp` | claude | npm | `@agentclientprotocol/claude-agent-acp` 0.112.0 |
| `codex` | codex | npm | `@agentclientprotocol/codex-acp` 2.12.0 (bundles `@openai/codex` 0.171.0; no `CODEX_PATH` override) |
| `antigravity` | antigravity | sha256 binary, like `cursorRecipe` | 1.5.17, sha256 per arch **[open]** O-8: download URL and the Linux hashes |

`claude-acp` installs with `--omit=optional` if the adapter starts without its bundled CLI
(O-9); it is never run, `CLAUDE_CODE_EXECUTABLE` always points at recipe `claude`. If the pinned
CLI is missing while transport is `acp`, the run is refused (`retry: false`), never the bundled
one.

Antigravity: the installed binary is polvo's, 0755, on a volume no run user can write, so the
in-place updater cannot replace it even if the env switch failed.

### 6.3 Install wiring (step `wiring`)

`harnessRecipes()` returns all four. The plugin page's install status and Install button work on
`installer.idsOf(pluginId)`: status is the worst of them, Install starts each. `AUTO_INSTALLABLE`
becomes the recipe ids from the registry.

### 6.4 Sign-in

| | v1 | Later, without touching the base |
| --- | --- | --- |
| Claude | unchanged: token secret (`setup-token` from the page, or pasted), dev login | — |
| Codex | secret field `apiKey` (OpenAI API key, metered). ChatGPT login: only if spike 3 shows an isolated `CODEX_HOME` keeps it; then the plugin's sign-in action runs `codex login` with `CODEX_HOME=<stateDir>/codex/home` (O-10). Dev (`isolation: none`): the owner's own `~/.codex` login via `{ kind: "login" }` → `CODEX_HOME` unset. | a `HarnessLoginRecipe` for the device login |
| Antigravity | secret field `apiKey` → `GEMINI_API_KEY` in the child env (ACP auth method `gemini-api-key`). Dev on macOS: `{ kind: "login" }` → per-run HOME holding one symlink `Library/Keychains` → the owner's [spike 3a]. | OAuth token file copied into the per-run HOME: a second `AcpAuth` kind handled in `profile.homes`, nothing else changes |

Probe (`harness.ts`, shared): artifact present → `initialize` (15 s) → version from `agentInfo`;
with a credential or login, `session/new` in a temp cwd → ok or `notSignedIn`. No prompt, no
tokens spent. The probe runs through `runHarnessDuplex` with the same launch as a run.

Known: an API key in the agent's env is readable by any shell command the agent runs. For Codex
and Antigravity that is today's `carriesRawCredential` case. Whether agy forwards
`GEMINI_API_KEY` to its shell children is O-11; the design assumes yes.

## 7. Per-run isolation

| | Claude acp | Codex | Antigravity |
| --- | --- | --- | --- |
| HOME | `req.home` (unchanged) | `req.home` | `<runDir>/agy-home` (per run) |
| Agent state | under HOME, as today | `CODEX_HOME=<stateDir>/codex/home`, made by the plugin, group = run gid, 2770; holds sessions (resume) and, if used, the login | `--gemini-dir <runDir>/agy-gemini` (per run) |
| User-level steering neutralised | `settingSources: []`, model and mode set explicitly every session | fresh `CODEX_HOME`: no `~/.codex/AGENTS.md`, `instructions.md`, user `config.toml` | fresh HOME and gemini dir: no `~/.gemini/GEMINI.md`, user MCP config, skills |
| Repo control files | `.claude/**` edits denied by rule; `.mcp.json` inert with `settingSources: []` | `.codex/` removed before the run | `.agents/`, `.gemini/config.json` removed before the run |
| Accepted steering | `CLAUDE.md` | `AGENTS.md` | `AGENTS.md`, `GEMINI.md` |
| untrusted runs | `cli` transport | not offered | not offered |

**Stripping, in one place**: `stripControlFiles({ roots, paths })` in `packages/acp/src/local.ts`,
called from `prepare` for every profile with a non-empty `controlFiles`, before anything is
spawned. `roots` = `req.workdir` + `req.extraDirs`. For each root and each parent up to the
folder holding `.git` (never above `req.workdir`'s checkout root, never outside polvo's data
folder), `rm -rf` each listed path. It uses `lstat` and removes a symlink itself, never its
target. A failure to remove (EACCES) refuses the run, `retry: false`, with the path in the
message. When something was removed, one line is appended to `req.instructions` for the run:
"polvo removed <paths> from this folder before the run: they can start programs."

`packages/workspaces/src/pinned.ts`: add `.agents` to `STRIPPED_DIRS` (`.codex` and `.gemini` are
there). That keeps pinned (untrusted) checkouts clean for any future agent; it is independent of
the pre-run strip.

No mid-run scan. What stays open is in Risks.

## 8. Hard-coded harness ids → data

| File | Today | Change | Step |
| --- | --- | --- | --- |
| `packages/engine/src/core/context.ts:70,166` | `permissionHarnesses: ["claude"]` | removed; capability only | permission-shape |
| `packages/engine/src/runs/execute.ts:205` | fallback on the list | `capabilities.permissionPrompt === true` | permission-shape |
| `packages/engine/src/runs/autonomy.ts:33` | "Only Claude Code can" | names the plugin's approvals setting | permission-shape |
| `packages/shared/src/github/params.ts` | `GITHUB_HARNESSES` enum | `githubHarness = z.string().regex(HARNESS_ID_RE)` (copy the regex; shared does not import the kernel). Validity is checked server-side where the repo setting is saved and where a run starts: the id must be a registered harness with `capabilities.untrusted` (the engine already refuses otherwise, `start.ts:188`). | permission-shape |
| `apps/api/src/config.ts:193` | `AUTO_INSTALLABLE` | recipe ids from `harnessRecipes()`, passed into `loadConfig`'s caller for validation, or validated in `compose/harness.ts` with a boot warning for an unknown id | permission-shape |
| `apps/api/src/config.ts` `claudeBin`/`cursorBin` | two fields | `harness.bins: Record<string, string>` read from `POLVO_<ID>_BIN` for each first-party harness id; the two old variables keep working | permission-shape |
| `apps/api/src/config/plugins.ts` | `harnessBins` returns `{claude, cursor}` | returns `Record<recipeId, string \| null>`; `pluginHostEnv` emits `POLVO_<ID>_BIN` for each (`POLVO_CLAUDE_ACP_BIN`, `POLVO_CODEX_BIN`, `POLVO_ANTIGRAVITY_BIN`) | permission-shape |
| `apps/api/src/compose/harness.ts` | `createHarnessProbe(config, {claude,cursor}, …)` | takes the record | permission-shape |
| `apps/api/src/plugins/registry.ts` | plugins, `harnessesForProbe`, recipes, login recipes | add the two plugins; `harnessesForProbe({ bins, … })` maps a list of `{ id, make }`; `harnessRecipes()` returns four | wiring |
| `apps/api/package.json` | deps | `@polvo/plugin-codex`, `@polvo/plugin-antigravity` | wiring |
| `apps/web/src/routes/plugins/model.tsx:62,72` | glyph maps | add `codex`, `antigravity`; unknown id falls back to the plugin's `manifest.icon` | wiring |
| `apps/web/src/routes/settings/GithubRepos.tsx:50,235` | two options, ternary | options from the live harness list (plugins API `contributes.harnesses`), filtered by a new `untrusted: boolean` on the shared harness contribution (`packages/shared/src/plugins.ts`, beside `reportsCost`) | wiring |
| `apps/web/src/routes/settings/CredentialsSettings.tsx:63` | label map | label from the plugin list; the map stays only as a fallback | wiring |
| `apps/web/src/routes/auth/Welcome.tsx` | copy | names the harnesses from the setup probe's list | wiring |
| `apps/web/src/mock/**` | fixtures | two plugins, their settings (approvals), harness list with `untrusted` | wiring |
| `eslint.config.js` | plugin globs | add `packages/acp/src/**/*.ts` to the `max-params`, `max-lines 600`, `complexity`, `max-depth` and `max-lines-per-function` blocks; `packages/plugins/*` already covers the new plugins | acp-base |

Approvals control (web, step `wiring`): the setting is an ordinary `select` field in
`manifest.settings.fields` (`approvalsSettingsField()`), so the existing settings form draws it
with the kit's `Select`. The warning is the field's `help` plus a new optional `warn?: string` on
select options, shown in flame under the control when that option is selected. Light and dark.

## 9. Claude cut-over

Plugin setting `transport`: `select`, `cli` (default) | `acp`. `harnessFor(ctx)` builds:

```ts
const cli = createClaudeHarness({...});                       // unchanged
if (transport !== "acp") return cli;
const acp = createAcpHarness(claudeAcpProfile, {...});
return { ...cli,                                              // id, models, billing, withUpstreamAuth
  capabilities: { ...cli.capabilities, permissionPrompt: true },
  get approvals() { return approvals; },
  probe: (o) => acp.probe(o),
  prepare: (r) => pick(r).prepare(r),
  start: (r) => pick(r).start(r),
  resume: (r) => pick(r).resume(r) };
const pick = (r) => (r.profile === "untrusted" || r.fork === true ? cli : acp);
```

Untrusted and fork runs stay on `cli` in this PR: the untrusted profile's guarantees are proven
there, and the claude.ai connectors question (O-12) is open on ACP. Session ids are the same
store on both transports (the adapter drives the same CLI); a resume that fails goes through the
engine's fresh-chat retry.

New file `packages/plugins/claude/src/acp.ts` (profile). It reuses, unchanged:

| From | Used for |
| --- | --- |
| `args.ts` | a new exported `claudeRules(input) → { tools, allow, deny, addDirs }`, extracted from `buildClaudeArgs` (which then calls it). The ACP profile maps it to `_meta.claudeCode.options`. `DEFAULT_BASH_ALLOW`, `DENIED_*`, `outsideDenies`, `runDirDenies`, `writeDeniesWithoutEdit` come along untouched. |
| `settings.ts` | `claudeSettings(req, sandbox)` → `options.settings` (inline object; no settings file) |
| `auth.ts` | `authEnv`, `proxyEnv`, `upstreamAuthOf`, `isApiKeyAuth`, `NOT_SIGNED_IN` |
| `harness.ts` | `CLAUDE_ADAPTER_ENV`, `withoutForbidden`, `effectiveBilling`, `uncappedOnApiKey`, `promptWithAttachments` |
| `files.ts` | `writeSkillsPlugin` only (skills plugin dir in `runDir`, passed as `options.plugins`) **[open]** O-13 |
| `models.ts` | `CLAUDE_MODELS` |

`_meta.claudeCode.options` per session (new, load and resume):

```ts
{ settingSources: [], allowDangerouslySkipPermissions: false, mcpServersDelivery: "initialize",
  strictMcpConfig: true,
  tools, allowedTools: allow, disallowedTools: deny,
  settings: claudeSettings(req, sandbox),
  maxTurns: req.limits.maxTurns, maxBudgetUsd: cap + prior,   // as args.ts computes it
  model: req.model ?? undefined,
  plugins: skillsDir ? [{ type: "local", path: skillsDir }] : [] }
```

Mode and model are still set and verified in hardening; `options.model` only avoids a first turn
on the wrong model. `options.permissionMode` is not used (the adapter ignores it [spike]). With
`req.autonomy` the options are the same; only the bridge's answer changes.

Not deleted in this PR: `stream.ts`, the `cli` half of `harness.ts`, `--permission-prompt-tool`
routing, the `permissionTool` setting. They go in a later PR once the default has flipped, along
with moving untrusted and fork onto ACP.

## 10. The two new plugins

Each is `packages/plugins/<id>/src/`: `plugin.ts` (manifest, settings, facts, health, `harnessFor`),
`profile.ts`, `pin.ts`, `models.ts`, `index.ts`; `README.md` saying what was run for real.
Copy the structure of `packages/plugins/claude/src/plugin.ts` (`hostSettings`, `authLender`,
`withProbeEnv`, `billingFromSettings`).

Settings fields, both: `binaryPath` (text), `apiKey` (secret), `approvals` (select, from the
base), billing fields (`billingSettingsFields`, default subscription for Codex with a ChatGPT
login, metered with an API key — `profile.auth.metered`). `defaultEnabled: false`.

Facts: honest abilities; Antigravity's says "asks before every command and file change unless
you set approvals to auto", and that it reads `AGENTS.md` and `GEMINI.md` from the folder.

## 11. Test plan

Nothing needs a real CLI or the network. Every harness test runs `fake-acp.mjs` with a script.

| Step | Tests |
| --- | --- |
| kernel-duplex | §1.4. `checkHarness` accepts and validates `approvals`. |
| install-recipe | `npmRecipe` against a fake `npm` executable (a script that checks its argv has `ci --ignore-scripts`, writes a `node_modules/<pkg>/package.json`): success, wrong version → integrity failure, non-zero exit, `verify` used instead of `--version`, `idsOf`, layout and modes. |
| permission-shape | `describePermission` table test: every kind, Claude's legacy shape gives byte-identical cards to today (snapshot of current output first); `askRequest` via the service: rule allows, card approved, denied, expired, run aborted, unknown run; `allowed` appends the notice, redacted; MCP `ask` unchanged (existing tests stay green untouched); config: `POLVO_<ID>_BIN`, old names still read; github harness id validation. |
| acp-base | `harnessConformance` for a neutral test profile (all scenarios). Unit: hardening — mode not accepted → fatal `retry:false` and no `session/prompt` in the record; `modeAfterLoad` reset → set again; forbidden mode mid-turn → kill. Bridge — never answers `allow_always` (fake's `expectOption`); no `allow_once` offered → reject; read run rejects edit; app tool allowed without a card and only when granted; auto: `allowed` called once per request, no `ask`; auto without `runAs` asks; denied-then-empty turn → "Stopped: …". Events — table test per row of §3.3, agy quirks (string ids, extra fields), Codex noise dropped. Record — bearer token in no argv and no env. Strip — removes listed paths in root and parents, not above the checkout, symlink not followed, EACCES refuses. |
| claude-acp | conformance with transport `acp`; `_meta` options snapshot for read / edit / autonomy / network off; `claudeRules` equals what `buildClaudeArgs` emitted before the extraction (existing `args.test.ts` unchanged and green); untrusted and fork go to `cli`; missing pinned CLI refuses; argv-has-no-token. |
| codex-plugin, agy-plugin | `pluginConformance` + `harnessConformance` with the profile; launch env snapshot (`INITIAL_AGENT_MODE`, `CODEX_HOME` inside `stateDir`; `AGY_CLI_DISABLE_AUTO_UPDATE === "true"`, HOME inside `runDir`); `appTool` and `describe` on recorded tool-call shapes from the spikes (scrubbed fixtures); persona in `_meta` (agy). |
| wiring | registry test (only `registry.ts` imports plugins); contract tests for the plugins list and GitHub repo settings with a non-Claude id; web tests on the mock: picker shows only `untrusted` harnesses, approvals warning renders. |

Lint rules that will bite:

- `polvo/catch-policy`: the JSON-RPC plumbing has many catches; each returns the failure as a
  value, rethrows `AcpError` with `cause`, or carries `// ignore: <why>`.
- `polvo/log-shape`: static messages, `{ err }` only; never log a JSON-RPC message body (it can
  hold the bearer token).
- `polvo/no-helper-copies`: `sleep`, `errorMessage`, `isRecord`, `clip` from `@polvo/base`.
- `polvo/no-process-env`: `local.ts` builds env from `req.env` only; the fake agent lives in
  `bin/`, outside `src`.
- `max-lines 600`, `max-params 5`, `max-lines-per-function`: `driveAcp` is split into
  `open`, `harden`, `prompt`, each taking one context object.
- The cross-read rule (AGENTS.md): `packages/acp` and the plugins that run `fake-acp.mjs` depend
  on `@polvo/kernel` already; the plugins' tests import `@polvo/acp/testing`, so `@polvo/acp` is
  a dependency of each.

## 12. Risks

1. **Three moving pins.** Daily releases; the lenient parser and the fail-closed hardening are
   what make an unnoticed behaviour change a refused run, not an unasked one.
2. **Stripping deletes tracked files.** A repo that commits `.codex/` or `.agents/` shows them
   as deleted in the run's checkout, and the agent may commit that. Stated in the plugin facts.
3. **Control files written mid-run** (agy reloads hooks when workspaces change [read]). Bridge
   step 4 refuses the obvious edits; a shell command that writes one by an indirect path is not
   caught until the next run's strip. In `ask` mode the owner sees each command; in `auto` this
   is inside what the owner accepted.
4. **Antigravity web search does not ask** [spike 3a]. With network off for the folder the egress
   allowlist is the only stop.
5. **`turn` means tool calls** on ACP agents; subscription `maxTurns` defaults may need raising.
6. **Claude cost baseline** (§3.5) could under- or over-count until O-2 is answered.
7. **GitHub loop**: only harnesses with `untrusted` can run it, so Codex and Antigravity cannot,
   whatever the picker used to hard-code. The flow's live step ("a GitHub fix run" per agent)
   applies to Claude only.
8. **Resume across the transport flip** is assumed, not run; the fresh-chat retry is the net.

## 13. Pushback

1. **`auto` on Codex and Antigravity sits outside the engine's autonomy gate.** The gate needs
   the model proxy; these agents have none, so the plugin decides (`unasked`, §4.4). Consequence:
   such a run is recorded by the run-env guard as a credential run, not as an unasked one, so a
   run of *another* harness that carries a raw credential (a Cursor key, a Claude token with the
   proxy off) may start beside it, and its environment is then readable without a card. Fix if
   wanted: the guard keys credentials by harness id and treats an unasked run as conflicting
   with any other harness's credential run (about 50 lines in `autonomy.ts` plus tests). I left
   it out as over-engineering for a one-user box; say if it should go in.
2. **`auto` without a run user asks.** The decision says the sandbox is the boundary; on a Mac
   with `POLVO_ISOLATION=none` there is none, so `unasked` is false there. One line to relax.
3. **Strip versus refuse.** The coordinator's scoping is strip; the Cursor plugin's precedent is
   refuse. Strip is silent data loss in a checkout (Risk 2). Refuse with a clear message would be
   safer for repos that commit these folders; strip is what is designed.
4. **"Antigravity asks for everything" in `ask`.** `accept-edits` exists and would cut the cards
   for edits, but has no path rules, so the design follows the decision (`default`).
5. **Per-plugin approvals plus the per-agent switch are two ways to say the same thing for
   Claude.** Kept both as decided; for Claude they feed one gate.

## 14. Open facts

| # | Fact needed | Isolated to |
| --- | --- | --- |
| O-1 | ~~Claude `cli` transport still passes its checks on CLI 2.1.332 (pin bump)~~ **Closed 2026-11-26**: yes; evidence in `packages/plugins/claude/README.md` ("Checked against") and `test/fixtures/cli-2.1.332.jsonl` | `pin.ts` |
| O-2 | Is `usage_update.cost` cumulative per session or per process | `claudeAcpProfile.cost` |
| O-3 | Codex model-proxy route (`CODEX_CONFIG.model_providers`) | `codexProfile.proxyEnv/upstreamAuth` |
| O-4 | Exact egress hosts for Codex (ChatGPT login vs API key) and Antigravity (API key) | `modelHosts` |
| O-5 | How long Codex and agy wait on one MCP tool call before giving up | `toolCallHoldMs` |
| O-6 | Does the Claude adapter report compaction in v1 | none (ignored) |
| O-7 | With a per-run `--gemini-dir`, sessions are lost between runs. Can conversations alone live under `stateDir` (a sub-path, or a persistent gemini dir with only `config/` per run) | `antigravityProfile.homes`; until answered agy resume uses a persistent `<stateDir>/antigravity/gemini` and strips its `config/` before each run |
| O-8 | agy download URL scheme and Linux sha256 values | `pin.ts`, recipe |
| O-9 | Does `claude-agent-acp` start with `--omit=optional` (no bundled CLI) | `NpmPin` |
| O-10 | Does an isolated `CODEX_HOME` keep a ChatGPT login; does a repo `.codex/config.toml` still load with `projects.<path>.trust_level = "untrusted"` | codex sign-in; `controlFiles` |
| O-11 | Does agy pass `GEMINI_API_KEY` to the shell commands it runs | security doc row |
| O-12 | Are claude.ai connectors attached with polvo's token and `strictMcpConfig`; the option that turns them off | when untrusted moves to ACP |
| O-13 | The `_meta.claudeCode.options` key for a local plugin dir (skills), and for `strictMcpConfig` | `claude/src/acp.ts` |
| O-14 | Do the approval requests Codex sends for MCP tools carry `rawInput.server/tool` (else matched through the tracked tool call) | `codexProfile.appTool` |
| O-15 | Starting mode of agy on Linux (`auto`?) | none: hardening covers both |
