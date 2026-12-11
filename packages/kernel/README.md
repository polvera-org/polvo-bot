# @polvo/kernel

The plugin runtime, and every contract a plugin, the engine or the automation runner builds against. It imports `zod`, node builtins and `@polvo/base` (the error base and small helpers), nothing else of ours.

| Import | What is in it |
| --- | --- |
| `@polvo/kernel` | `createKernel`, the extension-point contracts, the service keys and their interfaces, run-event types and schemas |
| `@polvo/kernel/harness` | The `Launcher` every process starts through, and the helpers for harness adapters: env, JSON lines, timeouts |
| `@polvo/kernel/testing` | Fakes for everything above and the conformance suites. No database, no network, no test-runner dependency. Tests only: ESLint refuses it in production sources |

Build it before another package's tests import it (`turbo` does: `test` depends on `^build`).

Contents: [Writing a plugin](#writing-a-plugin) · [Kernel](#kernel) · [Harness](#harness) · [Tool](#tool) · [Channel](#channel) · [Automation node](#automation-node) · [Bundle](#bundle) · [UI as data](#ui-as-data) · [Service keys](#service-keys) · [Run events](#run-events) · [Threads and compaction](#threads-and-compaction) · [Testing](#testing) · [Decisions made in implementation](#decisions-made-in-implementation)

---

## Writing a plugin

A plugin is an object. `apps/api` hands the kernel the list at boot (`apps/api/src/plugins/registry.ts`); there is no discovery. The guide, with the GitHub plugin as the worked example, is [docs/writing-a-plugin.md](../../docs/writing-a-plugin.md); this section is the contract.

```ts
import { definePlugin, defineTool, nodeFromTool } from "@polvo/kernel";
import { z } from "zod";

const web = defineTool({
  name: "research_web",                       // <plugin>_<verb>, ^[a-z][a-z0-9_]{1,47}$
  title: "Search the web",
  description: "Searches the web and returns the top results.",   // the model reads this
  input: z.strictObject({ query: z.string().min(1) }),
  output: z.strictObject({ results: z.array(z.strictObject({ title: z.string(), url: z.string() })) }),
  effect: "read",                             // read | write | outward
  credentialSlots: ["openrouterKey"],         // settings keys of kind "secret" it reads
  untrusted: true,                            // output is wrapped as untrusted content
  estimateCost: () => 2_000,                  // whole micro-USD
  async execute(input, ctx) {
    const results = await ctx.secrets.use("openrouterKey", (s) => search(input.query, s));
    return { output: { results }, costMicrousd: 1_800 };
  },
});

export const research = definePlugin({
  manifest: {
    id: "research",                           // ^[a-z][a-z0-9-]{1,30}$; "core" is reserved
    name: "Research",
    version: "1.0.0",                         // semver
    apiVersion: 1,                            // required: one of KERNEL_API_VERSIONS
    icon: "magnifying-glass",                 // Phosphor icon name, for the plugins page
    summary: "Web research tools and the daily digest.",
    description: "Longer text for the plugin's page.",
    provides: ["tool_provider", "automation_node", "bundled_content", "ui"],
    defaultEnabled: false,
    uses: { services: ["budget"], secrets: ["openrouterKey"], hosts: ["openrouter.ai"] },  // advisory, audited
    settings: { fields: [{ key: "openrouterKey", kind: "secret", label: "OpenRouter key", credentialType: "api_key" }] },
  },
  bundle: { skills: [/* data */] },
  load(host) { /* once per process: check a binary, provide a process-wide service */ },
  enable(ctx) {
    // once per (space, plugin). Everything registered here is removed on disable.
    ctx.register.tool(web);
    ctx.register.node(nodeFromTool(web, { type: "research.web", label: "Search the web" }));
    ctx.onDispose(() => closeWhateverYouOpened());
  },
  async health(ctx) {
    return (await ctx.secrets.has("openrouterKey"))
      ? { status: "ok", message: "Ready." }
      : { status: "unavailable", message: "Add an OpenRouter key." };
  },
});
```

What `enable` gets (`SpaceContext`):

| Field | What it is |
| --- | --- |
| `space` | `{ id, schemaName, slug, timezone }` |
| `config` | The plugin's non-secret settings for this space, defaults applied, frozen. A settings save disposes the scope and calls `enable` again; there is no change callback |
| `secrets` | `has(slot)` and `use(slot, fn)`. The slot is the settings key of a `secret` field. The value exists only inside `fn` |
| `services` | Services by key: `ctx.services.get(Intake)`. The engine provides the keys in [Service keys](#service-keys). Scoped: bound to this space (another space's `SpaceRef` throws `foreign_space`), no `provide`, no `approvals.decide`, no `plugin_slots` grants on `tools.invoke`, and `tools.invokeForCall` only for a tool whose registered effect is `read` (else `effect_refused`). A key missing from `manifest.uses.services` is audited as `plugin.undeclared_service`, or refused with `POLVO_PLUGIN_STRICT=1` |
| `events` | The event bus, filtered to this space. A subscription ends with the scope. `emit` takes only the keys in `manifest.uses.emits` |
| `register` | `harness`, `tool`, `channel`, `node`. Each returns a disposer; the scope disposes it too |
| `jobs` | Kernel-owned background work: `poller(spec)` and `run(key, fn, { timeoutMs })`. Single-flight, backed off, aware of a machine that slept, stopped with the scope (`runtime/jobs.ts`) |
| `onDispose` | Cleanup, run in reverse order of registration when the plugin is disabled |
| `log` | A child logger with the plugin and space ids bound |

Rules a plugin can rely on, and must keep:

- `enable` may be called for many spaces. Keep per-space state in the closure of that call, never in module scope. Two spaces must not see each other's state.
- If `enable` throws, whatever it registered so far is disposed and the plugin shows an error in that space. It stays switched on, so the next boot or settings save retries. Other plugins are not affected.
- A value missing from `config` is normal (a new space, a field never filled). `enable` must not throw for it; report it from `health` instead.
- An id that already exists in the space (two harnesses called `claude`, two tools with one name) throws inside `enable`.
- Tool names start with `<plugin id>_` (hyphens become underscores) and node types with `<plugin id>.`. The plugin conformance suite checks it.
- After disable, work already in flight keeps the object it holds and finishes. New lookups do not find it.
- A plugin with a `manifest`, a `bundle` and no `enable` is data-only.

Run the plugin conformance suite in the plugin's tests (see [Testing](#testing)).

---

## Kernel

```ts
import { createKernel } from "@polvo/kernel";

const kernel = createKernel({
  store,                                   // PluginStateStore: list(space), save(space, { pluginId, enabled, config }), saveData(space, pluginId, data)
  log,                                     // Logger (pino fits)
  secrets: (space, pluginId) => pluginSecrets,   // PluginSecrets scoped to one (space, plugin)
  host: [engineHost, automationsHost],     // optional: host contributions, registered as plugin "core"
  env: { POLVO_CLAUDE_BIN: process.env.POLVO_CLAUDE_BIN },   // optional: what plugins see as host.env
});
kernel.services.provide(Runs, runService); // the engine provides its keys before load
await kernel.load([claude, cursor, slack, research, bundles]);
await kernel.openSpace(space);             // once per active space, at boot and on creation
```

| Method | What it does |
| --- | --- |
| `load(plugins)` | Once. Rejects a bad manifest, a duplicate id, the id `core`, an unknown `requires`, a cycle, a malformed bundle. Then calls each `load`. A plugin whose `load` throws is recorded and stays unavailable; boot continues |
| `manifests()` | The loaded manifests, in the order given |
| `openSpace(space)` | Reads the stored state and enables what is enabled, each plugin after the ones it requires. A plugin with no stored row gets `defaultEnabled`, and that is stored. Emits no events |
| `closeSpace(id)` | Disposes every scope. Stored state is untouched |
| `enable(spaceId, pluginId)` | Stores `enabled`, runs `enable`. Throws `requirement_disabled` when a required plugin is off. A throwing `enable` is not thrown: read `status` |
| `disable(spaceId, pluginId)` | Disposes the scope and stores it. Enabled plugins that require this one are disabled first, and stay off when it comes back |
| `reconfigure(spaceId, pluginId, config)` | Validates against `manifest.settings` (throws `PluginConfigError` with `issues: { key, message }[]`), stores, then rebuilds the scope and those of enabled dependents |
| `status(spaceId)` | `{ pluginId, enabled, state, error?, health?, failures?, jobs?, requiredBy: [] }` per plugin. `state` is `off`, `ok`, `degraded` (degraded health, or 3 failures in a row in the failure ledger) or `error` |
| `health(spaceId, pluginId)` | Runs the plugin's `health` and caches it for `status`. Works for a plugin that is off. Never throws for a plugin failure |
| `action(spaceId, pluginId, actionId)` | Runs a settings button declared in `manifest.settings.actions` |
| `registry(spaceId)` | What is registered in the space now (below) |
| `services`, `events` | The service container and the event bus |
| `dispose()` | Disposes every scope, then what plugins provided in `load` |

```ts
const registry = kernel.registry(space.id);
registry.harnesses();            // Registered<Harness>[]  = { pluginId, value }[]
registry.harness("claude");      // Harness | undefined
registry.tools();   registry.tool("research_web");        // Registered<ToolDef> | undefined
registry.channels(); registry.channel("slack");           // Channel | undefined
registry.nodeTypes(); registry.nodeType("core.schedule"); // Registered<NodeType> | undefined
registry.bundles();              // bundles of enabled plugins
```

A registry object is live: it answers from the scopes that are enabled at the moment of the call. `pluginId` is `core` for host contributions.

**Services.** `serviceKey<T>(id)` makes a typed key. `provide` throws `ServiceTaken` if the key has an implementation, `get` throws `ServiceMissing`, `maybe` returns undefined. Provide process-wide services in `load`. A service provided through `ctx.services` in `enable` is withdrawn when that scope is disposed, so only do that for something a single space owns.

**Events.** `kernel.events.on(type, fn)` returns a disposer. `emit` returns at once; handlers run on the next microtask, each in its own try/catch, so a throwing or rejecting handler is logged and reaches neither the emitter nor the other handlers. There is no ordering and nothing survives a restart. **Events are notifications, never the source of truth**: write the row, then emit, and re-read rows at boot. Every payload carries `spaceId`.

```ts
// A plugin adds its own event by declaration merging.
declare module "@polvo/kernel" {
  interface KernelEvents { "research.run.changed": { spaceId: string; researchRunId: string } }
}
```

Built-in events: `plugin.enabled`, `plugin.disabled`, `plugin.reconfigured`, `thread.changed`, `agent.deleted` (the API emits it after an agent's row is soft-deleted), `session.changed`, `run.started`, `run.finished`, `approval.requested`, `approval.resolved`, `automation.changed`, `automation.run.changed`, `page.changed`. `session.changed`, `run.started` and `run.finished` carry `threadId: string | null`.

**Errors.** Everything the kernel throws is a `KernelError` with a `code` (`unknown_plugin`, `unknown_space`, `requirement_disabled`, `invalid_config`, `duplicate_registration`, ...).

---

## Harness

Contract v2. A harness plugin implements `Harness` and registers it. The engine drives it and never knows which CLI is behind it.

```ts
interface Harness {
  id: string; name: string;                 // "claude", "Claude Code"
  capabilities: HarnessCapabilities;
  modelHosts: string[];                     // bare hosts the CLI must reach, for the egress allowlist
  models(): Promise<HarnessModel[]>;
  probe(opts: { binary?: string; env: Record<string, string> }): Promise<HarnessHealth>;  // never throws
  prepare(req: RunRequest): Promise<PreparedRun>;   // write per-run config, return the command line
  start(req: RunRequest): Promise<RunHandle>;       // req.conversationId is null
  resume(req: RunRequest): Promise<RunHandle>;      // req.conversationId is set
  billing?: HarnessBilling;                         // the owner's declaration, read every run
  approvals?: "ask" | "auto";                       // the same: who answers the agent's permission requests
  ownLoginAutonomy?: boolean;                       // the same: no model-proxy route, and the sign-in in use is the space's own or a stored key
  reservedEnv?: readonly string[];                  // env names it keeps for its own sign-in or removes from its commands
  permissionToolFor?(req: RunRequest): boolean;     // per run: offered the MCP `permission` tool (default: capabilities.permissionPrompt)
  withUpstreamAuth?<T>(fn: (auth: UpstreamAuth) => T | Promise<T>): Promise<T | null>;  // lends model-proxy upstream auth
  contractVersion?: number;                         // checked against HARNESS_CONTRACT_VERSION when set
}
```

`billing` and `approvals` come from the plugin's settings (often getters) and are read at the start of every run; `checkHarness` refuses a value outside `BILLING_MODES` or `APPROVAL_MODES`. `approvals` absent means `ask`: every permission request goes to the owner or a stored rule. `auto`: the adapter may allow what the run's own walls already confine, and records each one (`RunPermissions.allowed`, notice `auto_approved`). `ownLoginAutonomy`, for a harness with no model-proxy route (Codex, Antigravity): `true` (the sign-in in use is the space's own or a stored key) lets the engine's "Work without asking" gate pass its runs without a proxy grant, its agent then holding (and able to copy) that sign-in; `false` means another sign-in is in use and its runs ask as usual; absent, the harness never runs this way. `checkHarness` refuses a non-boolean. `reservedEnv` names the variables the harness reads for its own sign-in or removes from its agent's commands (Codex: `OPENAI_API_KEY`); the engine then offers no granted key through the credential proxy whose variables it names (#394). `checkHarness` refuses anything but a list of variable names.

**Capabilities.** The router, the composer and the budget code branch on these, so they must be true.

| Flag | Meaning |
| --- | --- |
| `resume` | `resume(conversationId)` works. If false, `resume` rejects |
| `tools` | The CLI can reach the MCP proxy |
| `cost` | `exact`: `cost` events carry what was billed (at least one with `estimated: false`). `estimated`: the adapter's own estimate (every `cost` event has `estimated: true`). `none`: no `cost` events at all; the engine estimates |
| `usage` | Emits `usage` events with token counts |
| `textDeltas` | Emits `text` events with `delta: true` |
| `images` | Reads image attachments by path |
| `hardBudget` | The CLI enforces a cost cap itself |
| `toolCallHoldMs` | How long the proxy may hold one tool call before answering with a handle |
| `contextUsage` | Emits `context` events |
| `compaction` | `self`: the CLI compacts its own context and the adapter emits `compacted`. `engine`: it does not, and the engine summarises and starts a new conversation ([Threads and compaction](#threads-and-compaction)) |
| `manualCompact?` | Optional. `true`: `harness.resume(compactRequest(req))` makes it compact its conversation in place (a bare `/compact`). Absent or `false`: the engine writes the summary itself |
| `compactionDropDetect?` | Optional. `true`: it compacts by itself without a `compacted` event (Antigravity), so the engine looks for a sharp drop in `context.usedTokens` |
| `permissionPrompt?` | Optional. `true`: the CLI sends the prompts it would show a person to the proxy's `permission` tool, which is then listed for its runs. `false` or absent: it does not, and the tool is not listed |
| `hostPrompts?` | Optional. `true`: the adapter answers its agent's own permission requests in the host, through the `RunPermissions` service (ACP). Independent of `permissionPrompt`: unless it also sets that, the MCP `permission` tool is neither listed nor served for its runs |
| `untrusted?` | Optional. `true`: implements `RunRequest.profile: "untrusted"` (read/edit tools only, no shell, no app tools, no skills, no memory). Absent or `false`: refused for untrusted runs |
| `extraDirs?` | Optional. `true`: the adapter gives the run `RunRequest.extraDirs` besides its cwd, with the same rules as the cwd (Claude: `--add-dir`). Absent or `false`: the engine sends none, and the agent works in its default folder only |
| `fork?` | Optional. `true`: supports `RunRequest.fork` (resumes a copy of the conversation without modifying the original, e.g. Claude `--fork-session`). Absent or `false`: cannot fork |
| `autonomy?` | Optional. `true`: implements `RunRequest.autonomy` (skips harness permission prompts while deny rules and host walls hold). Absent or `false`: the engine never enables autonomy |
| `unaskedWrites?` | Optional. `true`: the agent changes files in its folder without a permission request (Antigravity), so the adapter refuses `permission: "read"`. The engine then asks it nothing but a guarded summary run with `permission: "edit"` (every request refused) whose folder it compares before and after. Absent or `false`: read runs work |

**Permission modes.** `edit` (may change files in the workdir) and `read` (may not). v1 runs every chat turn in `edit`; the summary run uses `read` (on a harness with `unaskedWrites`, the one guarded ask uses `edit`). `edit` maps to the CLI's "accept edits" mode with an explicit tool allowlist, never to a mode that bypasses permissions (direction file, section 3).

**The request.** `RunRequest` carries everything; the adapter reads nothing from `process.env` or the host's config.

| Field | Note |
| --- | --- |
| `runId`, `prompt`, `attachments` | The prompt goes on stdin where the CLI allows, never on argv if avoidable |
| `workdir`, `home`, `runDir` | cwd, the space's harness HOME, and a private per-run directory for config files |
| `memoryDir?` | The agent's own memory folder (absolute real path, linked at `.polvo/memory/<agent>`). Adapters confining file access to `workdir` allow this folder too |
| `knowledgeDir?` | The space's shared memory folder (absolute real path, `<memory root>/_shared`, linked at `.polvo/memory/_shared`). Allow it exactly like `memoryDir`. Null for an untrusted run |
| `stateDir?` | The space's folder for state a harness keeps across runs (a chat store), host-owned, outside `home`; the run's group may enter it, not write it. The adapter makes its own folder inside (named for the harness) and gives it to `runAs.gid`. Never for an untrusted run |
| `extraDirs?` | The session's checkouts of the agent's extra folders, absolute. Only for a harness with `capabilities.extraDirs`; allow each like `workdir` |
| `mirrorDirs?` | The git mirrors of `workdir` and each extra folder, read-only. Nothing for an adapter to do: `launchSpecOf` declares them, so a sandbox launcher can mount them |
| `conversationId` | Null on the first run of a session (a thread segment) |
| `model`, `instructions`, `skills` | Where each goes is the adapter's knowledge. `instructions` is the same bytes on every run of a session (send it as the system prompt each time; the model's prompt cache holds) |
| `context?` | What changes between runs of a session (the time, a carried summary or hand-over note, the record of earlier turns). Goes with this run's prompt, at its start, in a framed block; never in the system prompt |
| `mcp` | `{ name: "polvo", url, token, tools }` or null. The token goes in a private file, never on argv. Tools reach the model as `mcpToolName(name)` = `mcp__polvo__<name>` |
| `permission`, `network` | `network: false` also removes the CLI's own web tools |
| `env` | The exact child env. `prepare` may add adapter variables (the auth token) but never inherits |
| `limits` | `timeoutMs`, `idleTimeoutMs`, `maxTurns`, `maxCostMicrousd`, `killGraceMs`. The engine enforces them; an adapter may also pass one to the CLI. Defaults in `DEFAULT_RUN_LIMITS` |
| `priorCostMicrousd` | For a CLI whose reported cost is cumulative across resume |
| `runAs` | `{ uid, gid }` or null (development only) |
| `purpose` | `turn` (default), `summary` (`summaryRequest`) or `compact` (`compactRequest`: the prompt is a bare `/compact`, never framed; adapters treat it like a summary, `isAuxiliaryPurpose`) |
| `fork?` | Resume only, for a harness with `capabilities.fork`: continue a copy of the conversation without changing the original |
| `profile?` | `standard` (default) or `untrusted` (requires `capabilities.untrusted`) |
| `modelProxy?` | `{ url, token }` or null: when set, the adapter points the CLI at the engine's model proxy |
| `credentialProxy?` | `{ url }` or null: set when `env` holds credential proxy variables for granted keys (#394); a sandbox launcher forwards its port even without `modelProxy` |
| `autonomy?` | Set only by the engine's fail-closed gate (requires `capabilities.autonomy`): skips the harness's own permission prompts |
| `computer?` | `{ box, credential }` or null: set only by the engine's gate on top of `autonomy` for a computer run |
| `processLimits?` | Per-process limits (`processes`, `dataBytes`, `fileBytes`, `openFiles`), applied by the local launcher for run users on Linux |

**The handle.** `RunHandle` is `{ events, cancel(graceMs?), exit, pid?, command? }`. `pid` is the harness process, the leader of its own process group, and `command` the binary started as it; `runHarnessProcess` fills both. The engine records them so that recovery after a host crash can stop that group, after checking `ps` still shows that binary. Both are optional: a handle without them is fine.

**The event stream.** `RunHandle.events` is an async iterable of `HarnessEvent` that ends when the process ends and never throws.

```ts
type HarnessEvent =
  | { kind: "conversation"; id: string }                                   // at most once, before any text
  | { kind: "text"; messageId: string; text: string; delta: boolean }      // delta false = the whole message, closes it
  | { kind: "tool"; callId: string; name: string; phase: "start" | "update" | "end"; origin: "harness" | "app";
      summary: string; input?: unknown; ok?: boolean;                      // origin "app" = echo of an MCP call
      stepKind?: StepKind; diff?: HarnessDiff[];                           // start/update; HarnessDiff = { path, oldText?, newText }, raw
      output?: { text: string; exitCode?: number } }                       // end only; raw, the engine redacts and cuts it
  | { kind: "turn"; n: number }
  | { kind: "usage"; inputTokens: number; outputTokens: number;
      cacheReadTokens?: number; cacheWriteTokens?: number;                 // part of inputTokens, priced apart (HarnessModel.price)
      mode: "delta" | "total" }
  | { kind: "cost"; microusd: number; mode: "delta" | "total"; estimated: boolean }
  | { kind: "context"; usedTokens: number; limitTokens: number | null }    // tokens the conversation holds now
  | { kind: "compacted"; trigger: "auto" | "manual"; preTokens?: number;
      postTokens?: number; postTokensEstimated?: boolean }               // the CLI compacted itself
  | { kind: "result"; ok: boolean; text: string; stopReason: string; numTurns?: number; durationMs?: number }
  | { kind: "error"; message: string; fatal: boolean; retry?: false };     // retry false: a refusal a fresh attempt would meet again
```

- A run that ends by itself emits exactly one `result`, last. A crashed or cancelled run emits none; a crash ends with a fatal `error`.
- Every tool `start` has an `end` with the same `callId`, and the `end` carries `ok`. An `update` (input, summary, kind or diff learned after the start) comes only between them.
- `cancel(graceMs)` sends SIGTERM to the process group and SIGKILL after the grace period, resolves when the tree is dead, and is safe to call twice or after the end.
- `resume` without a conversation id is a fatal `error` event (`failedHandle`), not a throw and not a process.
- A run refused before it started (`failedHandle(message, prepared, { retry: false })`) carries `retry: false`: the engine does not start a resumed run over as a fresh one, and shows the refusal as it is.
- `harnessEventSchema` (zod) checks an event; the engine and the conformance suite use it.

**Writing an adapter.** `start` and `resume` call `prepare`, then `runHarnessProcess`. All knowledge of the CLI sits in `prepare` (flags, files) and one mapping function (a stdout line to events).

```ts
import { runHarnessProcess, failedHandle, execCapture } from "@polvo/kernel/harness";

async function run(req: RunRequest) {
  const prepared = await prepare(req);              // { argv, stdin, env, cleanup }
  const state = { turns: 0, prior: req.priorCostMicrousd };
  return runHarnessProcess({
    req, prepared, name: "claude",
    initial: [{ kind: "conversation", id }],        // when the id is known before the first byte
    map: (message) => mapLine(message, state),      // one parsed JSON object -> HarnessEvent[]
  });
}
```

`runHarnessProcess` spawns `prepared.argv` in `req.workdir` with exactly `prepared.env`, as `req.runAs`, in its own process group; parses stdout as JSON lines and ignores anything that is not an object; turns "could not start", "exited without a result" and a throwing `map` into `error` events; and has called `prepared.cleanup()` by the time `exit` resolves. A complete adapter for a made-up CLI, sixty lines, is in `test/support/sample-harness.ts`.

**A duplex adapter.** A CLI that talks over stdin and stdout for its whole life (an ACP agent: JSON-RPC, one message per line) uses `runHarnessDuplex` instead. The kernel starts and owns the process exactly as `runHarnessProcess` does (env, run user, limits, group, cleanup, `pid` and `command` on the handle); the adapter only sees a `HarnessTransport`, which says nothing about processes, so a remote runner can supply its own later.

```ts
import { runHarnessDuplex } from "@polvo/kernel/harness";

const handle = runHarnessDuplex({
  req, prepared, name: "codex",                     // prepared.stdin is ignored
  async drive(transport, emit) {                    // the whole conversation
    // transport.lines: AsyncIterable<string>, transport.write(line), transport.end(),
    // transport.kill(graceMs?), transport.closed: Promise<{ code, signal, stderrTail }>
  },
  onCancel() { /* e.g. write session/cancel */ },  // optional, sync, before the kill
  settleMs: 2000,                                   // default
});
```

- `drive` is never called when the binary cannot start. A throw from it is one fatal `error` event.
- When `drive` returns, the kernel ends stdin, waits up to `settleMs` for the child to leave, then kills the group. Nothing the adapter left running outlives the handle.
- `RunHandle.cancel` calls `onCancel` once, then kills the group at once: cancel is always the group kill, whatever the agent was asked first.
- After a `result`, anything else emitted is dropped (the result is last). A child that ends with no result and no fatal error from `drive`, and was not cancelled, gets the same "exited without a result" error as a one-shot run.
- When the child dies while `drive` is still waiting, `drive` has up to `settleMs` to report why (its own fatal error) before the stream closes.

`@polvo/kernel/harness` exports:

| Export | Use |
| --- | --- |
| `buildHarnessEnv({ home, path?, user?, proxyUrl?, noProxy?, extra? })` | The whole child env, built from nothing: PATH, HOME, git transports set to `never`, `GIT_ASKPASS=/bin/false`, `GIT_CONFIG_GLOBAL=/dev/null`, `core.hooksPath=/dev/null`. `extra` adds by name and cannot override what the builder sets. The engine calls it to fill `RunRequest.env` |
| `Launcher`, `LaunchSpec`, `ExecSpec`, `LaunchHandle`, `LaunchIdentity`, `HOST`, `runIdentity(runAs)`, `LauncherError` | The one way a process starts: `spawn` (long-lived, stdout as chunks, `cancel` that stops the tree), `exec` (bounded, captured), `sweep` (every process of a run user), `reap` (an orphan after a crash), `capabilities()` (what isolation is proven). A spec says what runs, as `host` or a `run` identity, and declares the folders and network it needs; never how. The local launcher checks that declaration's shape and does not enforce it: file modes, one uid per space and the firewall are the walls |
| `createLocalLauncher({ bins?, spawnFn? })`, `LocalLauncher` | The launcher on this host (`src/harness/local/`), the only code that starts a process: exact env, own process group, the privilege drop through `setpriv` for a run user, prlimit and choom, a run-user hold around every `exec` with a run user. `prove(fn)` says who earns its capabilities |
| `bindLauncher(launcher)`, `currentLauncher()` | The process's launcher, bound once by the host (`apps/api` compose); everything that was not handed one asks here. Before a bind: a local launcher that has proven nothing |
| `bindRunLauncher(launcher)`, `currentRunLauncher()` | What harness runs (`runHarnessProcess`, `runHarnessDuplex`) start through: the launcher bound for runs (`POLVO_ISOLATION=sandcrab`: the Sandcrab launcher), else `currentLauncher()`. Every other process keeps `currentLauncher()` |
| `launchSpecOf(req, prepared, { stdin })`, `launchNetworkOf(env, urls)` | A run's request as a spec: label `run:<runId>`, its folders with their `role` (nested ones dropped; the mirrors read-only), the loopback ports it was told to use (the tool and model proxies, the egress proxy, the test database). Never an `open` network for a run user |
| `runHarnessProcess(opts)`, `failedHandle(message)` | Above. Starts through `opts.launcher`, else the bound one |
| `runHarnessDuplex(opts)`, `HarnessTransport`, `DuplexRunOptions` | Above: a child that talks over stdin for its whole life |
| `parseJsonLine(line)`, `createJsonLineParser()` | One line to an object or undefined; a chunked stream to objects |
| `createRunWatchdog({ timeoutMs, idleTimeoutMs }, onExpire)` | Wall-clock and idle timers for the engine: `touch(event)` on every event (the idle timer stands still from a tool's `start` to its `end`), `pause()`/`resume()` around a held tool call, `stop()`, `expired` |
| `execCapture(bin, args, { env, timeoutMs, runAs?, launcher? })` | A short command for `probe` (`--version`), through `launcher.exec`: the tree killed at the timeout and when the command ends, stdout capped at 8 MiB. Never rejects for a command that fails: `{ ok, code, stdout, stderr, error }` |
| `eventQueue`, `linesOf`, `createLineSplitter` | The queue, and a byte stream to lines |
| `addRunUserHold`, `NO_USERNS`, `PYTHON_BIN`, `SpawnFn`, `ProcExit` | The few local launcher pieces callers still name: the engine's sweep guard registers its hold, a sandbox step's network setup uses the filter and the python, tests hand `createLocalLauncher` a spawn stand-in. The rest (`dropPrivileges`, `spawnHarness`, `holdRunUser`, `SETPRIV_BIN`, prlimit and choom) stays inside `src/harness/local/`; `@polvo/kernel/testing` exports `dropPrivileges`, `spawnHarness`, `withRunUser`, `SETPRIV_BIN` and `probeChildCaps` for tests that assert a command line |
| `billingSettingsFields(help)`, `billingFromSettings(config, { estimateFactor? })` | The plugin's billing settings (metered or subscription, and the subscription turn and minute limits), and the `Harness.billing` they make |

---

## Tool

```ts
const publish = defineTool({
  name: "page_publish", title: "Publish page",
  description: "Makes a deployed version of a page live.",
  input: z.strictObject({ page: z.string(), version: z.number().int() }),
  output: z.strictObject({ liveUrl: z.string() }),
  effect: "outward",                                  // needs approval, always
  async confirm(input, ctx) {
    if (!(await exists(input))) return { blocked: "That version does not exist." };
    return {
      action: "Publish page",
      summary: `${input.page} v${input.version}`,
      details: [{ label: "Page", value: input.page }],
      binding: { page: input.page, version: input.version },   // exactly what will be done; plain JSON
    };
  },
  async execute(_input, ctx) {
    const { page, version } = ctx.approved!.binding as { page: string; version: number };  // act on the binding
    const liveUrl = await swap(page, version, ctx.idempotencyKey);
    ctx.emit({ type: "card", card: { kind: "page", pageName: page, version, previewUrl: liveUrl, liveUrl } });
    return { output: { liveUrl } };
  },
});
```

- `effect`: `read` changes nothing, `write` changes the space's own data, `outward` leaves the app. `defineTool` throws for an outward tool without `confirm`.
- A tool also needs approval when `estimateCost` exceeds the space's per-call cap.
- After approval `execute` acts on `ctx.approved.binding`, not on `input`. The card describes, `execute` does only what the card showed.
- `ToolCallContext`: `callId`, `space`, `origin`, `run?` (`{ runId, sessionId, agentId, checkoutPath, credentialIds }` when an agent called; `credentialIds` = the run's granted credential ids), `call?` (`{ callSessionId, agentId, credentialIds }` when a voice call's talker called through `invokeForCall`: no run, the agent on the call and its granted credential ids; never set with `run`), `signal`, `idempotencyKey`, `approved?`, `secrets` (the tool's own plugin), `services`, `emit` (a card or a progress line, never a secret), `log`.
- `surface: ["agent"]` or `["automation"]` limits where it is offered; the default is both.
- Nothing calls `execute` directly. Agents reach tools through the MCP proxy, automations through `Tools.invoke`.

---

## Channel

A channel plugin does transport only. The owner gate, dedup, commands, session binding and mirroring are host code behind `Intake`.

```ts
const channel: Channel = {
  id: "slack", name: "Slack",
  capabilities: { threads: true, edit: true, maxTextLen: 3900 },
  send: async (msg) => ({ externalId: await api.post(msg.placeId, msg.text, msg.conversationKey) }),
  update: async (externalId, msg) => api.edit(externalId, msg.text),   // present exactly when capabilities.edit
};

enable(ctx) {
  ctx.register.channel(channel);
  const intake = ctx.services.get(Intake);
  hub.onMessage((m) => intake.receive(ctx.space, {
    channelId: "slack",
    externalId: `${m.channel}:${m.ts}`,                 // the dedup key
    conversationKey: `${m.channel}:${m.thread_ts ?? m.ts}`,
    place: { id: m.channel, kind: m.isDm ? "dm" : "channel", name: m.channelName },
    sender: { externalId: m.user, name: m.userName, isOwner: m.user === ctx.config.ownerUserId },
    text: m.text, isThreadReply: Boolean(m.thread_ts), receivedAt: new Date().toISOString(),
  }));
  ctx.onDispose(() => hub.close());
}
```

`inboundMessageSchema` and `outboundMessageSchema` are the zod forms. `OutboundMessage` is `{ placeId, text, conversationKey? }`. Optional methods on `Channel`:

- `trustedSenders?(): readonly string[]`: sender ids (from `TRUSTED_SENDERS_KEY` / `parseTrustedSenders`) whose messages may start a computer run.
- `answeringAgent?(): string | null`: the agent id that answers this channel (from `ANSWERING_AGENT_KEY` / `parseAnsweringAgent`), overriding the space's default agent for new chats.

Set `keepChat: true` on `InboundMessage` when the chat it creates should be protected from deletion in the app (marked with the plugin's id).

---

## Automation node

One contract for triggers and actions.

```ts
const branch = defineNode({
  type: "core.branch",                    // <plugin>.<name>
  kind: "action",
  label: "Branch", description: "Chooses a path by comparing two values.",
  config: z.strictObject({ left: z.string(), op: z.enum(["eq", "ne"]), right: z.string() }),  // the editor form
  output: z.strictObject({ result: z.boolean() }),     // what templates can reference
  ports: ["true", "false"],                            // default ["out"]
  policy: { retries: 0, backoffMs: 5000, timeoutMs: 120_000, onFailure: "stop" },
  summarize: (c) => `${c.left} ${c.op} ${c.right}`,    // one line for lists
  async run(ctx) {
    const result = (ctx.config.left === ctx.config.right) === (ctx.config.op === "eq");
    return { status: "succeeded", output: { result }, port: result ? "true" : "false" };
  },
});
```

`run` and `resume` answer with a `NodeResult`:

| Status | Fields |
| --- | --- |
| `succeeded` | `output` (at most 64 KB; bulk data goes through tables), `port?`, `summary?`, `costMicrousd?`, `sessionId?`, `runId?` |
| `waiting` | `wait: { kind: "approval" \| "run" \| "until", ref }`. The node holds no worker. On a wake-up the runner calls `resume(ctx, wait)`, which may answer `waiting` again |
| `failed` | `error`, `reason?: "budget" \| "denied" \| "expired" \| "timeout" \| "error"` |

`NodeRunContext`: `space`, `automation`, `automationRunId`, `nodeId`, `attempt`, `idempotencyKey` (`<automationRunId>:<nodeId>:<attempt>`, pass it to every side effect), `config` (templates resolved), `trigger`, `services`, `signal`, `log`, `holdTimeout?`, and `deadline?`: the attempt's start plus the step's `timeoutMs`. The runner times each `run` and `resume` call on its own, so a node that answers `until` and asks again later checks `deadline` to bound its whole wait.

A trigger defines `arm` instead of `run`:

```ts
const schedule = defineNode({
  type: "core.schedule", kind: "trigger", label: "Schedule", description: "Starts at set times.",
  config: z.strictObject({ at: z.string() }),
  output: z.strictObject({ scheduledFor: z.string(), firedAt: z.string() }),
  async arm(ctx) {                       // TriggerContext: space, automation, config, services, fire
    const stop = onSlot(ctx.config.at, ctx.space.timezone, (slot) =>
      ctx.fire({ key: slot, payload: { scheduledFor: slot, firedAt: new Date().toISOString() } }));
    return { dispose: stop };            // key makes a firing exactly-once
  },
});
```

Helpers, so a plugin writes no wrapper per tool or channel:

| Helper | Result |
| --- | --- |
| `nodeFromTool(tool, { type, label, policy? })` | An action whose config is the tool's input and whose output is the tool's output. `run` calls `Tools.invoke` with `grants: { tools: [tool.name], credentials: "plugin_slots" }` and the node's idempotency key. `needs_approval` becomes `waiting` on that approval; `resume` checks the approval and invokes again with its id. Default retries: 2 for a `read` tool, 0 otherwise |
| `channelMessageTrigger(channel, { type, label })` | A trigger with config `{ place?, contains? }` and the `InboundMessage` as payload. It listens on `Intake`, fires with key `<channelId>:<externalId>`, and claims the message so it does not also start a chat |
| `channelSendNode(channel, { type, label })` | An action with config `{ place, text, conversationKey? }`. It raises its own approval bound to the redacted text and place, and sends only what was approved. Prefer `nodeFromTool(<plugin>_post)` where the plugin has a post tool |

The graph types (`AutomationGraph`, `GraphNode`, `GraphEdge`), `automationGraphSchema` (shape and the 100 node / 200 edge limits) and `GRAPH_NODE_ID_RE` are here because bundles carry graphs. Full validation (`validateGraph`) belongs to `packages/automations`.

---

## Bundle

Data a plugin ships: agents, skills, automations.

```ts
const bundle: Bundle = {
  skills: [{ key: "research/digest", version: 1, name: "Digest", summary: "Writes the daily digest.",
             description: "Use when asked for a digest.", body: "# Digest\n...", files: [{ path: "refs/tone.md", content: "..." }] }],
  agents: [{ key: "research/editor", version: 1, name: "Editor", summary: "Edits the digest.", description: "...",
             instructions: "...", avatarSeed: "editor", tools: ["research_web"], skills: ["research/digest"], directChat: true }],
  automations: [{ key: "research/routine", version: 1, name: "Daily research", summary: "...",
                  graph, agents: ["research/editor"], installOnEnable: true }],
};
```

- `key` is stable for ever (`^[a-z][a-z0-9-]*(/[a-z0-9][a-z0-9-]*)*$`); `version` is a positive integer that goes up with every published change.
- `checkBundle(bundle)` returns readable problems (schema, duplicate keys, skill files that escape the skill). `kernel.load` refuses a plugin whose bundle has any.
- `contentHash(value)` is the sha-256 of `canonicalJson(value)` (keys sorted at every level, undefined dropped). Whoever installs an entry computes `source_hash` with it and recomputes `content_hash` with it on every save, over the same projection of the entry, so "edited" is `content_hash <> source_hash`.

---

## UI as data

A plugin never sends code to the browser. It contributes two things, both data.

**Settings form.** `manifest.settings`:

```ts
settings: {
  fields: [
    { key: "binaryPath", kind: "text", label: "Binary path", default: "claude" },
    { key: "estimateFactor", kind: "number", label: "Estimate factor", default: 1 },
    { key: "mirror", kind: "toggle", label: "Mirror replies" },
    { key: "defaultAgent", kind: "select", label: "Default agent", options: { from: "agents" } },
    { key: "model", kind: "select", label: "Model", options: [{ value: "sonnet", label: "Sonnet" }] },
    { key: "botToken", kind: "secret", label: "Bot token", credentialType: "token", required: true },
  ],
  actions: [{ id: "test", label: "Test connection" }],   // calls plugin.action(ctx, "test")
}
```

A `secret` field is stored as a credential, never in the config, and is write-only in the API. `validatePluginConfig(schema, input)` is what `reconfigure` runs; the API can call it first to show field errors. It rejects unknown keys, secret keys, wrong types and missing required values, and applies defaults.

**Transcript cards.** A tool calls `ctx.emit({ type: "card", card })` with a card from the closed set. Adding a kind is a change to `shared` and `apps/web`.

```ts
type Card =
  | { kind: "document"; title: string; body: string /* markdown */; fields?: { label; value }[]; links?: { label; url }[] }
  | { kind: "link"; title: string; url: string }
  | { kind: "page"; pageName: string; version: number; previewUrl: string; liveUrl?: string }
  | { kind: "approval"; approvalId: string }
  | { kind: "automation_run"; automationId: string; automationRunId: string }
  | { kind: "call"; callSessionId: string; startedAt: string; durationMs: number;
      tasks: { title; state: "running" | "done" | "failed"; sessionId }[]; carried: boolean;
      summary?: string };
```

`call` is the voice call card the host posts in the agent's chat at hang-up; `summary` is the fast
model's summary of the call, absent when none was written and on older cards. The schema accepts
it from anyone, but the engine carries a call to the agent (its summary from the call session, else
its transcript) only for the host's own card message (`call:<id>:card`) of a call of that chat's
agent (`packages/engine/src/runs/carried.ts`).

---

## Service keys

The seams between packages. The engine provides them; everyone else consumes them and never imports the engine.

| Key | Interface | Used for |
| --- | --- | --- |
| `Runs` | `RunService` | `start`, `wait` (null = still running), `cancel` |
| `Tools` | `ToolInvoker` | `invoke`: the only way a tool runs. For a voice call's talker: `readToolsFor(space, agentId)` (the agent's granted `read` tools, as model tools) and `invokeForCall(space, { tool, input, userId, agentId, callSessionId, idempotencyKey? })` (the agent's own grants, `read` only, origin the owner, no approval: what would need one is refused; an audit row and spend `voice` per call) |
| `Approvals` | `ApprovalService` | `request`, `get`, `decide` (first decision wins), `wait`. An `Approval` carries `runId` (the run that asked) and read-only `rootRunId` (the top of that run's chain: itself when nobody delegated to it), so a voice call can match approvals from runs its hand-off started in turn |
| `Sessions` | `SessionService` | `post`, `routineThread`, `agentThread`, `thread`, `startSegment`, `mainAgent(space)` (the space's main agent now as `{ id }`, or null: what a step holding `MAIN_AGENT_REF` asks; the fake answers what `setMainAgent` set); for voice calls `createCall(space, { agentId, userId, threadId? })` (a session of kind `call`, harness label `CALL_HARNESS` = `polvo-voice`, outside any thread, origin the owner; no run starts in it) and `endCall` (sets its end; a second call changes nothing) |
| `Budget` | `BudgetService` | `check`, `record` (an entry may name the `agentId` whose week it counts toward) |
| `Intake` | `ChannelIntake` | `receive` (channel plugins), `listen` (triggers) |
| `Audit` | `AuditLog` | `write` |
| `Redact` | `Redactor` | `redact`, `redactJson`, `isSensitivePath` |
| `BundledAgents` | `BundledAgentService` | `ensure(space, { pluginId, key })`: installs a bundled agent if missing and returns its id (provided by the host). One the owner deleted is not installed again: it throws, naming the agent and the Market (#100) |
| `ManagedWorkspaces` | `ManagedWorkspaceService` | `ensure`, `remove`, `commitFix`, `publishFix`, `discardFix`: plugin-owned workspaces and untrusted fix branches |
| `Sandbox` | `SandboxService` | `available`, `exec`, `dropCache`: runs repository check commands as an untrusted slot user |
| `RunNetwork` | `RunNetworkService` | For a host-side tool: `network(space, runId)` is the live run's network policy (`on` or `off`) and `profile(space, runId)` its profile; both null outside a live run. Read with `services.maybe` |
| `RunPermissions` | `RunPermissionsService` | For a duplex adapter whose agent requests a permission: `ask(space, runId, request)` (a `RunPermissionRequest`) resolves `{ allow, message }` and never rejects; `allowed(space, runId, request)` records an approval the host gave itself (`approvals: "auto"`). Read with `services.maybe`; absent, the adapter refuses what it would have asked |
| `FastModel` | `FastModelService` | A voice call's fast model (provided by the API, not the engine): `stream(space, { agentId, model, fallbackModel?, reasoning, messages, tools?, signal?, ref? })` gives `text` deltas, `usage`, whole `tool_call`s, then one `done` or `error` (`no_key`, `budget` with `cap`, `timeout`, `aborted`, ...), and never throws; `ready(space, { agentId? })` says whether a key is there: with an agent, a key that agent may use (else `no_key`, whose message tells "not granted to this agent" from "no key"); without one, any key, with `someAgentsOnly` when only keys granted to some agents exist. The host finds the OpenRouter key, checks the agent's budget first and records the cost as spend `voice`; the plugin never sees the key. Fake: `createFakeFastModel` |
| `AgentFiles` | `AgentFilesService` | What a voice call's talker may read (provided by the engine): `roots(space, agentId)` (`memory`, the agent's own memory folder, and `shared`, the space's shared folder, when they exist), `list(space, agentId, path)`, `read(space, agentId, path, { fromLine?, maxLines? })` (lines of a text file, at most 500 a read, of its first 256 KB) and `search(space, agentId, query, { path?, maxHits? })` (plain text, any case, at most 50 hits). Paths are `memory/...` or `shared/...`; refusals are answers (`{ ok: false, reason }`: `not_found`, `not_allowed`, `not_a_folder`, `not_a_file`, `binary`, `unreadable`). Every path rule is in `@polvo/workspaces` (`memory-files.ts`): no `..`, absolute path, link, dotfile or sensitive file; read as the run user; text redacted. Fake: `createFakeAgentFiles` (in `createFakeServices`) |
| `PluginFailures` | `PluginFailureSink` | `report(spaceId, pluginId, op, error)`, `ok(spaceId, pluginId, op)`: where plugin failures go (from `src/guard.ts`; provided by the host, whose ledger is `FailureLedger` in `src/runtime/failures.ts`) |
| `VoiceKeys` | `VoiceKeyStore` | The voice route's keys (`src/points/voice.ts`): `lookup(keyId)` in any space, `put(space, entry)` replaces the space's entry. Provided in `load` by the plugin that keeps them; the API's voice route reads it with `services.maybe` and answers 404 without it. `createVoiceKey`, `checkVoiceKey` (shape, key id, then a constant-time SHA-256 compare) and `rotateVoiceKey` (publish the new key, then store its hash, then audit) are the helpers both sides use; only the hash is ever stored |
| `VoiceControl` | `VoiceControlService` | The voice route's second lock: `reached(space, at)` for every request whose key passed, then `respond({ space, conversationId, body, signal })`, which answers a `VoiceReply` (a string or a stream) for a live call, or null (the route's 404) |

```ts
const { sessionId, runId, threadId, segmentIndex } = await services.get(Runs).start(space, {
  agentId, prompt, origin: { kind: "automation", automationId, automationRunId, nodeId },
  threadId,            // continue this thread's current segment; or sessionId for one exact session; or neither
                       // or parentSessionId: a new child session under the same agent's live call session (a voice hand-off)
  workspaceId: null,   // null = scratch
  idempotencyKey,      // a repeat returns the first result
});
const outcome = await services.get(Runs).wait(space, runId, { timeoutMs: 30_000 });   // RunOutcome | null

const result = await services.get(Tools).invoke(space, { tool, input, origin, grants, idempotencyKey, approvalId });
// { status: "ok", output, text, costMicrousd }
// { status: "needs_approval", approvalId }       -> wait for the decision, invoke again with approvalId
// { status: "refused", reason, message }         -> reason: grant | budget | denied | expired | blocked | unavailable
// { status: "error", message }
```

`Author` (who posted a message) is `owner`, `channel`, `automation`, `system` or `agent` (`{ kind: "agent", agentId }`, a message an agent posts outside a run).

`Origin` says where something came from: `owner`, `channel`, `automation` or `delegation`. `Grants` is `{ tools: string[]; credentials: string[] | "plugin_slots" }`; `plugin_slots` is what a tool node passes, and means exactly the credential slots of the plugin that owns the tool.

---

## Run events

A run's transcript is an append-only log keyed `(runId, seq)`. The same events are stored, streamed and replayed.

```ts
type RunEvent = { runId: string; seq: number; at: string } & RunEventBody;
```

| `type` | Fields |
| --- | --- |
| `run.status` | `status`, `endReason?`, `error?` |
| `segment.started` | `threadId`, `segmentIndex`, `reason`, `previousSessionId`, `summary?` |
| `router.picked` | `harness`, `model`, `source: owner \| router \| fallback \| agent_default`, `reason` |
| `text.delta` | `messageId`, `text` |
| `text.done` | `messageId` |
| `tool.started` | `toolCallId`, `name`, `origin: harness \| app`, `summary`, `input?`, `kind?` (one of `STEP_KINDS`), `diff?: ToolDiff[]` |
| `tool.updated` | `toolCallId`, `summary?`, `kind?`, `input?`, `diff?`: what an open call learned after it started. Each field it carries replaces the step's; one it leaves out stays |
| `tool.progress` | `toolCallId`, `message` |
| `tool.finished` | `toolCallId`, `name`, `ok`, `summary?`, `error?`, `durationMs?`, `output?: ToolOutput` (a terminal call's redacted tail) |
| `approval.requested` | `approvalId`, `toolCallId?`, `action`, `summary`, `details?`, `expiresAt` |
| `approval.resolved` | `approvalId`, `status: approved \| denied \| expired \| cancelled`, `via?` |
| `delegation.started` | `delegationId`, `toAgentId`, `childSessionId`, `childRunId`, `task` |
| `delegation.finished` | `delegationId`, `state`, `summary`, `costMicrousd` |
| `run.queue` | `ahead`: queued runs that start before this one (0 = next) |
| `child.started` | `childId`, `childThreadId`, `agentId`, `title`, `kind: stacked \| independent \| scratch`, `branch`, `task` |
| `child.merged` | `childId`, `childThreadId`, `title`, `sha`, `files`, `additions`, `deletions` |
| `review.requested` | `reviewItemId`, `childId`, `childThreadId`, `title`, `kind: child_merge \| pull_request`, `reasons`, `files`, `lines` |
| `card` | `toolCallId?`, `card` |
| `usage` | `turns`, `costMicrousd`, `estimated`, `apiEquivalentMicrousd?`, `inputTokens?`, `outputTokens?`, `contextTokens?`, `contextLimitTokens?` |
| `context.compacted` | `trigger: auto \| manual`, `preTokens?`, `postTokens?`, `postTokensEstimated?` |
| `notice` | `code` (one of `NOTICE_CODES`), `message`, `toolCallId?` (`auto_approved` only). Includes `workspace`, `router_skipped`, `commits_folded`, `restart`, `budget_warning`, `harness_note`, `delegation_refused`, `delegation_stopped`, `delegation_interrupted`, `test_db_unavailable`, `autonomy`, `auto_approved` |
| `report` | `report: FinalReport` |
| `error` | `message` |

Tool rows: `STEP_KINDS` is `terminal`, `edit`, `read`, `search`, `web`, `skill`, `app`, `other`, set on the server per transport. `ToolDiff` is `{ path, oldText?, newText, startLine? }` (the changed region plus 3 lines of context; `startLine` 1-based within the `oldText` the harness sent, which is the file's line only when the harness sent the whole file) or `{ path, omitted: sensitive | binary | too_large }`. `ToolOutput` is `{ text, truncated, exitCode? }`: at most the last 4096 characters, redacted. Every one of these fields is optional, so stored runs still parse.

Run states: `queued`, `running`, `succeeded`, `failed`, `cancelled`, `capped`, `timed_out`. End reasons: `user`, `timeout`, `idle`, `cap`, `turns`, `budget`, `restart`, `shutdown`, `parent`, `error`. Money is integer micro-USD.

`runEventBodySchema` and `runEventSchema` are strict zod schemas (an unknown field fails), the types are inferred from them, `RUN_EVENT_TYPES` lists every type, `RunEventOf<"tool.started">` narrows, `isRunEvent(v)` guards.

Invariants every writer keeps; `checkRunLog(events)` and `assertRunLog(events)` in `@polvo/kernel/testing` check them:

- `seq` starts at 1 and has no gaps.
- The first event is `run.status` `queued`. The last is a terminal `run.status`, and nothing follows it.
- `report` comes immediately before the terminal `run.status`.
- Every `tool.started` has a `tool.finished` before the terminal status.
- `segment.started`, when present, is the second event.

---

## Threads and compaction

The product's unit is a **thread**: one default chat per (space, agent) plus any number of extra chats (owner chats, channel threads, children), and one per routine. A thread is an ordered list of **segments**. A segment is one engine session: one harness conversation, one checkout, one pinned harness and model. `segmentIndex` is 0-based with no gaps. This is where the kernel's contracts carry it:

| Where | What |
| --- | --- |
| `StartRunInput.threadId` | Continue a thread: the run goes to its current segment. `sessionId` still targets one exact session; with neither, the session belongs to no thread (a node's or a delegated child's) |
| `StartedRun`, `RunOutcome` | `threadId: string \| null`, `segmentIndex: number \| null` |
| `SessionService.agentThread(space, agentId)` | The one thread with that agent, created on first use. Returns `ThreadRef` = `{ threadId, sessionId, segmentIndex }` of the current segment |
| `SessionService.routineThread(space, automationId)` | The routine's thread. Now also a `ThreadRef`; `post` to its `sessionId` |
| `SessionService.startSegment(space, threadId, { reason, workspaceId?, summary? })` | Ends the current segment and opens the next. `/new`, `/clear`, a workspace change and engine compaction all go through it |
| Kernel events | `thread.changed`; `threadId` on `session.changed`, `run.started`, `run.finished` |
| Run event `segment.started` | The divider. Second event of the first run of every segment with index 1 or more. `reason`: `new` (`/new`: earlier messages stay above it), `clear` (`/clear`: earlier messages are hidden), `compact` (carries `summary`), `workspace-changed` |
| Run event `context.compacted` | The divider when the harness compacted by itself and the segment continues |
| Run event `router.picked` | The pick, in the first run of each segment |
| Run event `usage` | `contextTokens`, `contextLimitTokens`: how full the conversation is |
| Harness capabilities | `contextUsage`, `compaction: "self" \| "engine"` |
| Harness events | `context` (tokens held now, and the limit or null), `compacted` |
| `HarnessModel.contextWindowTokens` | The limit, when `context` events carry none |

A segment can begin with no run yet (the owner types `/new` and nothing else), so the reason is also stored on the session row; the run event repeats it in the transcript.

**How the engine gets a summary.** There is no `summarise` method on the harness. For a harness with `compaction: "engine"`, when a segment's context is nearly full (the engine picks the threshold from `context` events), before the next prompt:

1. `harness.resume(summaryRequest(req))` on the old conversation. `summaryRequest` keeps the env, workdir and conversation id and sets `purpose: "summary"`, the fixed `SUMMARY_PROMPT`, `permission: "read"`, `mcp: null`, no skills, no attachments, at most 4 turns and 5 minutes.
2. The summary is the `text` of that run's `result` event. Its cost is real and is recorded.
3. `Sessions.startSegment(space, threadId, { reason: "compact", summary })`.
4. The next run starts with `conversationId: null` and the summary in `context`. Its log has `segment.started` with `reason: "compact"`.

`SUMMARY_PROMPT` is `buildSummaryPrompt()`: seven fixed sections (goal, decisions, files, commands, current state, progress, standing instructions), its word range set by `targetWordsLow` / `targetWordsHigh`, and an instruction to merge into an earlier summary when `hasEarlierSummary`.

A harness with `manualCompact` can be asked to compact in place instead: `harness.resume(compactRequest(req))` is a `purpose: "compact"` run with the prompt `/compact`, no context frame, read-only, no tools. Its `compacted` event carries `preTokens` and, when the harness says, `postTokens` (`postTokensEstimated` when it is the harness's own estimate).

A harness that cannot resume cannot be asked; the engine then writes the summary from the stored transcript. A harness with `compaction: "self"` needs none of this: the engine turns its `compacted` event into `context.compacted`.

---

## Testing

Everything here runs without a database, a network or a real CLI.

### One call to host a plugin

```ts
import { createTestHost } from "@polvo/kernel/testing";

const host = await createTestHost({
  plugins: [slack],
  config: { slack: { ownerUserId: "U1" } },
  secrets: { slack: { botToken: "xoxb-test" } },     // a string is stored as an api_key
});
host.registry.channel("slack");                      // the real kernel, a memory store
host.fakes.intake.received;                          // what the plugin handed to Intake
host.kernel.status(host.space.id);
await host.kernel.disable(host.space.id, "slack");
const other = await host.openSpace();                // a second space
await host.dispose();
```

Options: `enable: "all" | "defaults" | string[]` (default all), `host` (contributions registered as `core`), `space`, `env`. Also exported on their own: `testSpace()`, `createMemoryPluginStateStore()`, `createFakeSecrets()`, `createMemoryLogger()` (`entries`, `text()`).

### Fake services

`createFakeServices({ into?, events? })` returns `{ services, runs, tools, approvals, sessions, budget, audit, redact, intake }` with all eight keys provided. `into` provides them on a kernel's services; `events` makes them emit the kernel events the engine emits.

| Fake | Behaviour | Test hooks |
| --- | --- | --- |
| `runs` | Idempotency by key; `threadId` resolves to the thread's current segment; every run succeeds at once with summary `ok` | `started`, `cancelled`, `respond(fn)` (return null to leave a run running), `finish(runId, outcome)`, `outcome(runId)` |
| `tools` | `add(tool)` runs a real `ToolDef` through grants, input validation, budget, approval with `confirm` and the binding, consume-once, execute, output validation and redaction. `handle(name, fn)` scripts an outcome instead. `readToolsFor` and `invokeForCall` use the added tools an agent lists (`agentTools`) plus every added `everyAgent` one | `calls`, `callCalls`, `emitted`, `perCallCapMicrousd`, `agentTools(agentId, names)` |
| `approvals` | Compare-and-set decision; waiters wake | `all()`, `pending()`, `settle(id, "expired" \| "cancelled")`, `consume(id)` |
| `sessions` | One thread per agent and per routine; `startSegment` increments the index; `post` is idempotent by key; `createCall` and `endCall` keep call sessions | `messages`, `segments`, `current(threadId)`, `calls` |
| `budget` | Allows everything | `refuse(cap, resetsAt?)`, `allow()`, `checks`, `recorded` |
| `audit` | Records | `rows` |
| `redact` | Replaces known values with `[redacted]`; `.env*`, `*.pem`, `*.key`, `id_*` are sensitive paths | `addSecret(value)` |
| `intake` | Offers a message to listeners of its space and channel; the first that returns true claims it | `received`, `unclaimed` |

Also for the voice route: `createMemoryVoiceKeys()` (a `VoiceKeyStore` in memory, `entries` by space id) and `createFakeVoiceControl()` (`open(spaceId, conversationId, reply?)`, `end`, `requests`, `lastReached`).

### Fake fast model

`createFakeFastModel({ turns?, reply?, ready?, wordMs? })` plays scripted turns with no network: each
turn's `text` word by word, then `usage`, its `toolCalls` (arguments given as objects are sent as JSON
text) and `done`; `error: { code }` ends a turn with that error instead. Queued turns (`turns`, `push`)
play first, then `reply(request, space)` answers (default `FAKE_FAST_MODEL_REPLY`). An aborted signal
ends the stream with `aborted`. `setReady("message")` makes `ready` and every stream answer `no_key`.
Provide it as the sandbox fake is: `host.kernel.services.provide(FastModel, createFakeFastModel())`;
`calls` holds every request.

### The fake harness

```ts
import { createFakeHarness, fakeScripts, collectRun, tempRunRequest, removeRunDirs } from "@polvo/kernel/testing";

const fake = createFakeHarness();                    // id "fake"; pass { id, capabilities, models, health, defaultScript }
fake.script(fakeScripts.reply("Done."));             // the next run that starts plays this
fake.script((req, mode) => [...]);                   // or decide from the request
const { events, exit } = await collectRun(await fake.start(tempRunRequest()));
fake.runs; fake.calls; fake.toolResults; fake.open;  // what it was asked, what its tool calls got back
```

A script is a list of steps:

| Step | Effect |
| --- | --- |
| `{ emit: HarnessEvent }` | Emits it |
| `{ sleepMs }` | Waits; cancel interrupts |
| `{ callTool: { name, input, follow? } }` | A real MCP `tools/call` over HTTP to `req.mcp.url` with the run's bearer token, between `tool` start and end events with `origin: "app"`. When the answer is a pending handle it calls `wait` until the result arrives (`follow: false` turns that off) |
| `{ writeFile: { path, content } }` | Writes inside the workdir |
| `{ gitCommit: message }` | `git add -A` and commit in the workdir |
| `{ hang: true }` | Waits for cancel |
| `{ exit: { code, signal, stderrTail } }` | Ends now with that exit |

The conversation id is emitted first (`fake-conv-1`, or the request's on resume). A script that ends without a `result` ends with a fatal `error`, as a real crash does. Cancel ends the stream with signal `SIGTERM`.

Ready-made scripts in `fakeScripts`:

| Script | Situation |
| --- | --- |
| `reply(text)` | Two text deltas, a turn, usage, cost, a successful result |
| `harnessTool(name?, summary?)` | One of the harness's own tool calls, then a reply |
| `appTool(name, input)` | An app tool through the MCP proxy, then a reply |
| `approval(name, input)` | The same with an outward tool: the proxy raises the approval and the script continues once it is decided |
| `delegation(toAgentId, task)` | Calls the host tool `delegate` with `{ agentId, task }` |
| `failedResult(message?, stopReason?)` | The harness reports a result with `ok: false` |
| `crash(stderrTail?, code?)` | The process dies without a result |
| `hang()` | One event, then silence: for the wall-clock and idle timeouts and for stop |
| `slow(ms, everyMs?)` | Keeps emitting for a while, then succeeds |
| `compaction({ limitTokens? })` | Context near the limit, a `compacted` signal, context low again, a reply |
| `contextNearlyFull({ limitTokens? })` | A turn that ends at 95 % of the context, for a harness with `compaction: "engine"` |
| `summary(note?)` | The answer to a `summaryRequest` |

The queue is first in, first out, and a script is taken when a run starts. If a test may start runs it does not script, pass a function as `defaultScript` and decide from the request instead.

`FAKE_CLI_PATH` is `bin/fake-cli.mjs`, a stand-in binary for adapter tests. It replays a recorded JSONL fixture on stdout and is driven by env, which an adapter passes through from `RunRequest.env`:

| Variable | Meaning |
| --- | --- |
| `FAKE_CLI_FIXTURE` | The JSONL file to replay |
| `FAKE_CLI_SCENARIO` | `replay` (default), `junk` (garbage lines around it), `crash` (some lines, stderr, exit 3), `hang` (some lines, a child in the same group, then sleep), `stubborn` (hang that ignores SIGTERM), `echo` (print nothing) |
| `FAKE_CLI_LINES` | How many lines `crash` and `hang` print first (default 1) |
| `FAKE_CLI_ECHO_FILE` | Writes `{ argv, stdin, env, cwd }` there, to assert what the adapter passed |
| `FAKE_CLI_REPLACE` | JSON `{ "from": "to" }` applied to every line. `"@flag:--resume\|--session-id"` as the value means the argument after the first of those flags, so the fixture's conversation id becomes the one on argv |
| `FAKE_CLI_DELAY_MS`, `FAKE_CLI_PIDFILE`, `FAKE_CLI_STDERR`, `FAKE_CLI_EXIT_CODE` | Pause between lines; where `hang` writes its two pids; the crash text and code |

`FAKE_ACP_PATH` is `bin/fake-acp.mjs`, a scripted ACP agent for duplex adapters: a JSON-RPC 2.0 peer over stdio, plain Node. It answers `initialize`, `session/new`, `session/load`, `session/resume`, `session/set_mode`, `session/set_config_option` and `session/prompt`, takes `session/cancel`, and exits 0 when its stdin ends (unless a `hang` step holds it).

| Variable | Meaning |
| --- | --- |
| `FAKE_ACP_SCRIPT` | The script, a JSON file (below). Required |
| `FAKE_ACP_RECORD` | Appends every message it receives there, one JSON line each, after a first line `{ argv, env, cwd }`. Pass `recordFile: (req) => ...` to `harnessConformance` and the secret check also runs on the argv the child really got |
| `FAKE_ACP_PIDFILE` | Where a `hang` step writes `<pid>\n<child pid>\n` |

```jsonc
{
  "agentInfo": { "name": "fake", "version": "1.0.0" },
  "protocolVersion": 1,                     // what initialize answers
  "capabilities": { "loadSession": true, "sessionCapabilities": { "resume": {} } },  // agentCapabilities
  "authRequired": false,                    // true: session/new, load and resume answer -32000 "Authentication required"
  "errors": { "session/resume": { "code": -32002, "message": "Session not found" } },  // any method, scripted
  "sessionId": "sess-1",
  "modes": ["default", "acceptEdits", "auto"],
  "startMode": "auto",                      // what new sessions report
  "modeAfterLoad": "auto",                  // after load or resume; absent: startMode
  "ignoreSetMode": false,                   // true: set_mode answers ok, the mode stays
  "modeReply": "update",                    // set_mode answers {} then sends current_mode_update; "none": no update
  "models": ["fast", "deep"],               // configOptions "model"; set_config_option echoes currentValue
  "modelAfterLoad": "deep",
  "configEcho": { "claude-deep-1": "deep" },  // set_config_option stores (and echoes) that value for the one sent
  "stringIds": false,                       // its own requests (request_permission) use string ids
  "turn": [ /* steps, played on session/prompt */ ]
}
```

| Step | Effect |
| --- | --- |
| `{ "update": {...} }` | A `session/update` notification with that `update` |
| `{ "permission": { toolCall, options }, onAllow?, onReject?, expectOption? }` | A `session/request_permission` request; then plays `onAllow` (an `allow_*` option picked) or `onReject` (anything else). Picking an option other than `expectOption` makes it exit 9 with a stderr line, so a test that picks an "always" option fails loudly |
| `{ "sleepMs": n }` | Waits; a `session/cancel` ends the turn with `stopReason: "cancelled"` |
| `{ "raw": "text" }` | Writes that line as is (a banner, a broken line) |
| `{ "hang": true }` | Starts a child in the same process group, writes the pidfile, never answers |
| `{ "exit": 3, "stderr": "boom" }` | Crashes |
| `{ "error": { code, message } }` | Answers the prompt with that JSON-RPC error |
| `{ "stop": "end_turn", "usage": {...} }` | Answers the prompt `{ stopReason, usage }`. A turn that runs out of steps answers `end_turn` |

### Conformance suites

Each suite is a list of named checks, so it runs under any runner.

```ts
import { describe, it } from "vitest";
import { harnessConformance, registerConformance, tempRunRequest, FAKE_CLI_PATH } from "@polvo/kernel/testing";

describe("claude conformance", () => {
  registerConformance(
    harnessConformance(() => createClaudeHarness({ bin: FAKE_CLI_PATH }), {
      request(scenario) {                              // a fresh request per call
        const req = tempRunRequest({ mcp: { name: "polvo", url, token, tools: ["page_publish"] } });
        req.env.FAKE_CLI_FIXTURE = fixtureFor(scenario);
        if (scenario === "crash" || scenario === "hang") req.env.FAKE_CLI_SCENARIO = scenario;
        if (scenario === "resume") req.conversationId = "0c0e...";
        return req;
      },
      probe: { env },                                  // a probe expected to be ok
      secrets: [token],                                // must never appear in argv
    }),
    it,
  );
});
```

Outside a runner: `await runConformance(cases)` or `await runHarnessConformance(harness, fixtures)`; both throw one `ConformanceError` naming every failed check.

| Suite | Fixtures | What it checks |
| --- | --- | --- |
| `harnessConformance(make, fixtures)` | `request(scenario)` for `reply`, `resume`, `tool`, `error`, `crash`, `hang`; `skip?`; `secrets?`; `recordFile?` (the fake's record of what the child got); `probe?`; `cancelWithinMs?` | Id, capabilities, model list; `probe` never throws and reports a missing binary; `prepare` puts no secret and no prompt on argv, keeps `req.env`, leaks nothing from `process.env`, and `cleanup` removes what it wrote; `start` gives a conversation id before text and exactly one result last; events match the declared capabilities; `resume` continues the given conversation or rejects; tool events pair; a failed result is reported; a crash ends with a fatal error; cancel stops a hanging run in time and is idempotent; the idle timeout ends a silent run |
| `toolConformance(tool, fixtures)` | `input`, `invalidInput?`, `pluginId?`, `context?` (`services`, `secrets`, `run`, `space`), `execute?: false`, `secrets?` | Name, prefix, description, effect; schemas convert to JSON Schema and the input is an object; an outward tool has `confirm`; `confirm` gives an action, a summary and a plain-JSON binding; `estimateCost` and `costMicrousd` are whole numbers; `execute` (with the binding) returns an output that matches the schema; emitted cards are in the closed set; no fixture secret in the output |
| `channelConformance(channel, fixtures)` | `outbound`, `inbound?()` returning what reached `Intake` | Id and capabilities; `update` exists exactly when `edit` is true; `send` returns an external id; inbound messages match the schema, carry the channel id, have distinct `externalId`s and include one from the owner |
| `nodeConformance(node, fixtures)` | `config`, `invalidConfig?`, `pluginId?`, `services?`, `space?`, `trigger?`, `run?: false`, `settle?(wait)`, `stimulate?()` | Type, prefix, kind and its methods, ports, policy; schemas convert to JSON Schema and the config is an object; `summarize` is one line; an action's result is valid (output matches, port exists, a `waiting` node has `resume`, and after `settle` it finishes); a trigger arms, fires with a key and a payload that matches `output` after `stimulate`, and stops after dispose |
| `pluginConformance(plugin, fixtures?)` | `config?`, `secrets?`, `with?` (plugins it requires), `actions?` (press every settings button; only with faked fixtures) | Manifest and bundle are valid; `enable` works and registers exactly the kinds `provides` lists, with the plugin's prefixes; disable removes everything and enable restores it; a second space is independent; `health` answers within its deadline; `apiVersion` is known and `uses` is declared; no undeclared service is used; saving the same settings rebuilds the same contributions; nothing leaks (active handles, listeners, scopes, registrations, jobs) across 5 disable, enable and reconfigure cycles |

Helpers for a plugin's own tests: `createToolContext(over)` gives `{ ctx, emitted }` over fakes; `createNodeRunContext(config, over)` gives a `NodeRunContext`; `tempRunRequest(over)` builds a complete `RunRequest` over fresh temp directories (`removeRunDirs(req)` deletes them); `collectRun(handle)` reads a run to its end; `listFiles(dir)` lists a directory for before-and-after checks.

---

## Decisions made in implementation

Where the architecture left a detail open, this is what was chosen. Items marked **(added)** are not in the architecture document.

**Kernel**

1. **Host contributions (added).** `createKernel({ host })` takes host code that registers under the reserved id `core` in every open space: enabled before any plugin, disposed after all, never disabled, not listed in `manifests()`. The architecture reserves `core` and lists host tools and nodes, but gave the host no way to register them.
2. **`kernel.health` and `kernel.action` (added).** `Plugin.health` and `Plugin.action` take a `SpaceContext` only the kernel can build, so the kernel runs them. `status()` returns the last health result. Both work for a plugin that is switched off, with a throwaway context.
3. **`plugin.reconfigured` (added event).** A settings save rebuilds the scope without emitting `plugin.disabled`, because that event switches automations off (PLG-3). Whoever holds something from the old scope (an armed trigger) listens for `plugin.reconfigured` and re-reads the registry.
4. **`defaultEnabled`** is applied the first time a space sees a plugin (no stored row), and the result is stored. That covers space creation and a plugin that is new to the app.
5. **A throwing `enable`** is recorded in `status`, not thrown from `kernel.enable`. `kernel.enable` throws only for an unknown plugin or space, or a requirement that is off.
6. **`requires`.** Enabling needs every required plugin enabled. Disabling disables enabled dependents first and stores them as off. A dependent whose requirement is on but failed is recorded as an error and started once the requirement runs.
7. **`reconfigure`** enforces `required` and types. Building a scope from stored state does not: it applies defaults and drops unusable values, so a new space can enable a plugin before its settings are filled.
8. **`load`**: a plugin whose `load` throws is unavailable in every space with `load failed: ...`; boot continues. A host contribution whose `load` throws fails boot.
9. **Registrations become visible when `enable` returns**, so a lookup never sees a half-enabled plugin.
10. **`openSpace` on an open space throws.** To pick up a changed time zone or slug, close and open.
11. **`HostContext.env`** is what the composition root passes as `env`, default empty. The kernel does not read `process.env`.
12. **`PluginStatus.requiredBy`** is always `[]` from the kernel, which does not know automations. `apps/api` fills it.
13. **`ctx.events.on` and `ctx.services.provide`** join the scope, like registrations.
14. **Lifecycle changes of one space run one at a time**, in call order.

**Contracts**

15. **`ToolOutcome.refused` is `{ reason, message }`** with `reason` one of `grant`, `budget`, `denied`, `expired`, `blocked`, `unavailable`. The architecture had one free string; a node has to map it to a failure reason and a model needs a sentence.
16. **`Grants.credentials` may be `"plugin_slots"`.** `nodeFromTool` cannot know credential ids, and the architecture says a tool node's grant is the owning plugin's slots.
17. **`ChannelIntake.listen` (added).** `channelMessageTrigger` needs a source of inbound messages and a way to keep a message from also starting a chat. The listener runs after the owner gate and dedup and returns true to claim.
18. **`channelSendNode` asks for approval itself.** As specified it would call `channel.send` directly, which is an outward action with no approval. Section 9.2 builds `slack.send` from `nodeFromTool(slack_post)` instead, and that stays the better path.
19. **`defineTool`, `defineNode` and the registrar** refuse an outward tool without `confirm`, a trigger without `arm`, an action without `run`.
20. **`Registry` uses the names of section 2.2** (`nodeTypes()`, `nodeType(type)`). Section 9.2 writes `registry.nodes(spaceId)`; that is `kernel.registry(spaceId).nodeTypes()`.
21. **Zod schemas are strict.** An event, card or message with an unknown field fails. Run-event and card types are inferred from the schemas.
22. **`contentHash` and `canonicalJson` (added)** so every package hashes bundled content the same way.
23. **`RunLimits`, `HarnessEvent` and the rest follow section 4**, plus: capabilities `contextUsage` and `compaction`; events `context` and `compacted`; `HarnessModel.contextWindowTokens`; `RunRequest.purpose`. `END_REASONS` and `RUN_STATES` are unchanged.
24. **Threads** are as described in [Threads and compaction](#threads-and-compaction). A summary is an ordinary read-only resume, not a new harness method.

**Helpers and testing**

25. **`buildHarnessEnv` takes explicit options** and reads nothing from `process.env`, where agentd's read named variables. `user` sets `USER` and `LOGNAME`; `proxyUrl` sets the proxy variables and keeps loopback direct.
26. **`runHarnessProcess`, `createRunWatchdog`, `execCapture`, `createJsonLineParser` (added)** are the generic halves of agentd's Claude adapter and runner, so two adapters and the engine do not each rewrite them.
27. **Conformance suites return cases** instead of importing a test runner. `runHarnessConformance(harness, fixtures)` exists as the architecture names it.
28. **The fake harness's `script()` queues**, one script per run that starts, and accepts a function. `FakeStep` is as specified, with `follow` added to `callTool`.
29. **How the fake reads a tool result.** `callTool` takes the tool's payload from `result.structuredContent`, or else parses the first text block of `result.content` as JSON. A payload `{ status: "pending", handle }` is a held call, and the fake then calls the tool `wait` with `{ handle }`.
30. **`fake-cli.mjs` is CLI-agnostic** and lives in `bin/`, outside `src`, so the built package and the sources point at the same file.
31. **Added suites and helpers:** `pluginConformance`, `createTestHost`, `checkRunLog`, `createToolContext`, `createNodeRunContext`, `tempRunRequest`.
