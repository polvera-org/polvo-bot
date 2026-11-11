# Architecture

This page is the map: what each part is, how a message becomes a run, and where the extension
points are. Each package's own README has the detail; this page links to them instead of repeating
them.

One rule shapes everything: **Polvo never runs the agent loop.** It starts a coding agent you
already have (Claude Code or Cursor) as a child process, gives it a prompt, a folder and a short
list of tools, and records what it does. Polvo is the host around that process: threads, approvals,
budgets, secrets, automations and pages.

## The pieces

```mermaid
flowchart LR
  browser["Browser<br/>apps/web"] -- "HTTP + SSE" --> api["API<br/>apps/api"]
  api --> engine["Engine<br/>runs, tools, approvals"]
  api --> automations["Automations"]
  api --> pages["Pages"]
  engine -- "starts a process" --> harness["Harness CLI<br/>Claude Code or Cursor"]
  harness -- "MCP over loopback" --> proxy["Tool proxy<br/>in the engine"]
  proxy --> tools["Tools<br/>host and plugin"]
  kernel["Kernel<br/>plugins, registry, services"] --- engine
  kernel --- automations
  kernel --- pages
  engine --> db[("Postgres")]
  automations --> db
  pages --> db
```

The API, the kernel, the engine with its tool proxy, automations and pages are one Node process,
built by `apps/api/src/compose.ts`. The harness CLIs are separate processes it starts and stops.

### Apps

| Path | Package | What it is |
| --- | --- | --- |
| `apps/web` | `@polvo/web` | The app: React 19, Vite, React Router, TanStack Query. Talks to the API only through `src/api`. Runs against an in-browser mock when `VITE_MOCK=1` |
| `apps/api` | `@polvo/api` | The HTTP API: Fastify 5 with zod schemas, BetterAuth for the single owner, thin routes, and the composition root that wires every package into one process ([README](../apps/api/README.md)) |
| `apps/www` | `@polvo/www` | The landing page. Every word is in `src/content.ts` |

### Packages

| Path | Package | What it is |
| --- | --- | --- |
| `packages/kernel` | `@polvo/kernel` | The plugin runtime and every contract a plugin, the engine or the automation runner builds against: harness, tool, channel, automation node, bundle, service keys, run events. Depends on `zod` only ([README](../packages/kernel/README.md)) |
| `packages/engine` | `@polvo/engine` | Runs, threads and sessions, the run event log, the MCP tool proxy, approvals, delegation, and the safety layer under them: secrets, redaction, budget, egress proxy ([README](../packages/engine/README.md)) |
| `packages/db` | `@polvo/db` | Drizzle schemas, migrations, the Postgres pool, the per-space tenant context and typed repositories ([README](../packages/db/README.md)) |
| `packages/workspaces` | `@polvo/workspaces` | Git and files: mirrors of your repositories, per-session checkouts, scratch folders, agent memory, attachments ([README](../packages/workspaces/README.md)) |
| `packages/automations` | `@polvo/automations` | Automation graphs: validation, the runner, triggers and schedules, recovery after a restart ([README](../packages/automations/README.md)) |
| `packages/pages` | `@polvo/pages` | Static pages an agent builds: validation, the read-only deploy store, previews, the page tools, the API routes and the sandboxed pages listener ([README](../packages/pages/README.md)) |
| `packages/site-kit` | `@polvo/site-kit` | The page template and the `polvo-site` CLI an agent runs in its checkout to build a page ([README](../packages/site-kit/README.md)) |
| `packages/web-tools` | `@polvo/web-tools` | `search_web` and `ask_web`, the two web tools every agent has ([README](../packages/web-tools/README.md)) |
| `packages/router` | `@polvo/router` | Picks a harness and model for the first prompt of a conversation, and drafts agent instructions and skills, through OpenRouter ([README](../packages/router/README.md)) |
| `packages/bundles` | `@polvo/bundles` | The catalog behind the Market: ready-made agents, skills and automations, as data ([README](../packages/bundles/README.md)) |
| `packages/shared` | `@polvo/shared` | The zod schemas and types the API and the web app share: the DTO contract |
| `packages/ui` | `@polvo/ui` | The design kit (components, tokens, blocks) and the Polvo character engine ([DESIGN-A.md](../packages/ui/DESIGN-A.md)) |
| `packages/plugins/claude` | `@polvo/plugin-claude` | The Claude Code harness ([README](../packages/plugins/claude/README.md)) |
| `packages/plugins/cursor` | `@polvo/plugin-cursor` | The Cursor harness. Less tested than Claude Code; its README says exactly what was and was not run ([README](../packages/plugins/cursor/README.md)) |
| `packages/plugins/slack` | `@polvo/plugin-slack` | Slack: a channel, the `slack_post` tool, a message trigger and a send step. Tested against a fake only ([README](../packages/plugins/slack/README.md)) |
| `packages/plugins/research` | `@polvo/plugin-research` | A research pipeline: each stage is a tool and an automation step, plus a bundled routine ([README](../packages/plugins/research/README.md)) |
| `packages/plugins/github` | `@polvo/plugin-github` | Pull-request reviews and small fixes by a bot account: a trigger, review, escalate and fix steps, four tools, the Reviewer agent and two ready-made automations ([README](../packages/plugins/github/README.md), owner's guide: [github.md](github.md)) |

Other folders: `scripts/dev-stack.mjs` (the development stack, see [dev.md](dev.md)) and
`deploy/homelab` (a setup for a Linux home server, plain or behind a reverse proxy such as
Caddy; its README says what has been run).

### Who may import whom

- `kernel` imports nothing of ours. Plugins import `kernel` and never the engine.
- `engine` imports `kernel`, `db` and `workspaces`. It does not import Fastify, a plugin or
  `shared`.
- `automations` and `pages` import `kernel` and `db`. They reach the engine only through the
  kernel's service keys.
- `shared` and `router` import `zod` only.
- `apps/api` is the only place that imports everything and wires it together.
- `apps/web` imports `shared` and `ui`. It never imports a server package.

Across packages, import the public entry (`@polvo/<pkg>`) only. ESLint refuses
`@polvo/*/src` and `@polvo/*/dist/*`.

## Ports and processes

| Port | What listens | Reachable from |
| --- | --- | --- |
| 4400 | landing page (`apps/www`, Vite) | this machine |
| 4410 | the app (`apps/web`, Vite; proxies `/api` to 4420) | this machine |
| 4420 | the API (`POLVO_PORT`) | `POLVO_HOST`, default `127.0.0.1` |
| 4421 | the MCP tool proxy (`POLVO_MCP_PORT`) | loopback only |
| 4422 | the egress proxy (`POLVO_EGRESS_PORT`), only with `POLVO_ISOLATION=users` | loopback only |
| 4423 | the model proxy (`POLVO_MODEL_PROXY_PORT`; off with `POLVO_MODEL_PROXY=off`) | loopback only |
| 4430 | published pages and previews (`POLVO_PAGES_PORT`) | `POLVO_HOST` |

Postgres 17 with pgvector runs in Docker on `127.0.0.1:5440`.

## Boot

`apps/api/src/main.ts` reads the configuration (`src/config.ts`, every problem reported together),
then `compose()` builds the process in this order:

1. The redactor, and a logger that writes through it.
2. Database migrations (`migrateAll`), then the pool.
3. The safety layer: credential store, budget, workspaces, and the egress proxy when isolation is
   `users`.
4. The pages service.
5. The kernel, with three host contributions registered as plugin `core`: the automation step
   types, the page tools and the web tools.
6. The engine, with delegation added through its extension point. The engine provides the
   kernel's service keys. The host adds `PluginFailures` (the failure ledger) and
   `BundledAgents`.
7. `kernel.load(firstPartyPlugins())`: Claude, Cursor, Slack, Research, GitHub and the bundles,
   from `apps/api/src/plugins/registry.ts`.
8. The MCP proxy and the model proxy start (`engine.start()`). The Web Push notifier starts
   listening, when VAPID keys are set.
9. Each existing space is opened in the kernel, then the engine, then automations. A space that
   fails to open is logged, marked degraded and retried on its next request; the other spaces
   boot. Pages are reconciled with the database. The scheduler tick starts.
10. `createApp(deps)` builds the Fastify app, and `start()` makes the API and the pages listener
    listen.

Tests swap parts through `ComposeOptions`: a fake harness in place of Claude and Cursor, the Slack
plugin pointed at its fake, a clock for the scheduler.

## A request

Every request passes one guard (`apps/api/src/http/guard.ts`) before any route:

1. The `Host` header must be the host of `POLVO_PUBLIC_URL` or `POLVO_PAGES_URL`, one in
   `POLVO_ALLOWED_HOSTS`, or a loopback name. This stops DNS rebinding. The path must be in
   normal form.
2. Public paths pass: `/health`, setup, sign-in and sign-out, and static files.
3. A state-changing request that carries a cookie must come from the app's own origin
   (`POLVO_PUBLIC_URL`), or it is refused as `csrf_forbidden`.
4. Everything else under `/api` needs a session (BetterAuth, one owner, no sign-up).
5. Space-scoped routes need `x-space-id` naming a space the owner belongs to. SSE and attachment
   GETs may pass `?space=` instead, because `EventSource` and `<img>` cannot set headers.

The guard pins the request's database context to that space. Each space is its own Postgres
schema, and all tenant SQL runs on a client whose `search_path` is that schema.

A route validates its input and its response with zod schemas from `@polvo/shared`, calls a
repository or a package, maps rows to DTOs, and returns. Errors are always
`{ error: { code, message, details? } }`.

## A message becomes a run

```mermaid
sequenceDiagram
  participant W as Web app
  participant A as API
  participant E as Engine
  participant H as Harness CLI
  participant P as Tool proxy
  W->>A: POST /api/threads/:id/messages
  A->>E: threads.send
  E->>E: pick harness and model, plan the budget, write the run row
  A-->>W: the message and the run it started
  W->>A: GET /api/runs/:id/events (SSE)
  E->>H: start or resume the process
  H-->>E: events on stdout (text, tool, usage, result)
  H->>P: tools/call (MCP, bearer run token)
  P-->>H: result, or a held call
  E-->>A: run events: redacted, numbered, stored, then published
  A-->>W: id / event / data frames
```

1. **Thread.** The product's unit is a thread: one per agent in a space, and one per routine. A
   thread is a list of segments, and a segment is one engine session: one harness conversation,
   one folder, one pinned harness and model. `/new`, `/clear`, a workspace change and compaction
   each start a new segment.
2. **Send.** `engine.threads.send` either starts a run or queues the message behind the run in
   progress. A session has at most one active run, enforced in the database.
3. **Pick.** The harness and model come from, in order: a pick by hand, the segment's pinned pick,
   the router, the agent's default.
4. **Run.** The engine builds a `RunRequest` (prompt, folder, exact environment, limits, the MCP
   address and a token) and calls the harness plugin's `start` or `resume`. The plugin turns that
   into a command line, and maps each line of the CLI's output to a `HarnessEvent`.
5. **Log.** Each event becomes a `RunEvent` in the run's log. Appending does, in order: redact,
   merge small text deltas, number it (`seq`), store it, then publish it. Nothing streams that was
   not stored, and nothing is stored that was not redacted.
6. **Finish.** The run ends with a `report` event and a terminal `run.status`. Cost is recorded;
   memory changes are committed; queued messages go next.

### The event stream (SSE)

`GET /api/runs/:id/events` (`apps/api/src/http/sse.ts`) replays the run's stored events after a
cursor, then follows live. The cursor is `?after=<seq>`, else the `Last-Event-ID` header, else 0.
Each frame is `id: <seq>`, `event: <type>`, `data: <the whole event>`. A `: ping` comment goes out
every 15 seconds, and the stream ends after the terminal `run.status`.

Because the log is the source and the stream is a replay of it, a reload or a dropped connection
loses nothing: the client reconnects with the last `seq` it drew (`apps/web/src/api/sse.ts`).

The event types (`run.status`, `text.delta`, `tool.started`, `approval.requested`,
`delegation.started`, `card`, `usage`, `report` and the rest) are zod schemas in the kernel, with a
mirror in `@polvo/shared` for the web app. The table is in the
[kernel README](../packages/kernel/README.md#run-events).

## The harness contract

A harness plugin implements `Harness` from `@polvo/kernel` and registers it. The engine drives it
and never knows which CLI is behind it.

- `probe` says whether the CLI is installed and signed in. `models` lists what it can run.
- `prepare(req)` writes per-run config files and returns the command line. `start` and `resume`
  run it.
- `capabilities` tell the engine what is true of this CLI: can it resume, does it report cost,
  does it stream text, does it compact its own context, can it send permission prompts to the
  host. The engine branches on them, so they must be honest.
- The adapter reads nothing from `process.env`. Everything arrives in the `RunRequest`, including
  the exact child environment.
- The prompt and the tokens never go on the command line where that can be avoided.
- The event stream never throws, and a run that ends by itself emits exactly one `result`, last.

`@polvo/kernel/harness` has the shared process helpers (spawn in its own process group, JSON
lines, timeouts, kill the tree). `@polvo/kernel/testing` has a fake harness, a stand-in CLI that
replays recorded output, and a conformance suite every harness must pass. See
[the kernel README](../packages/kernel/README.md#harness).

## The MCP tool proxy

Agents reach Polvo's tools through one small MCP server inside the engine
(`packages/engine/src/tools/proxy.ts`): `POST /mcp` on loopback, JSON-RPC, no SDK.

- The bearer token is the run's own. A missing, unknown or ended run's token answers 401.
- `tools/list` answers only what this run was granted, plus host tools (`delegate`, `wait`) and
  `permission` for a harness that can use it.
- Every call goes through one pipeline, the same for an agent and for an automation:
  exists → granted → input valid → budget → approval if needed → execute → output valid and
  redacted → cost and audit.
- A tool is `read`, `write` or `outward`. An **outward** tool (publish a page, post to Slack)
  always needs the owner's approval. The approval stores a *binding*: exactly what will be done.
  After the yes, the tool acts on the binding, not on whatever the model sends the second time.
- A call that takes longer than the harness allows is *held*: the model gets a handle and calls
  `wait`.
- Output from a tool marked `untrusted` (web results) reaches the model wrapped in a delimited
  block, so it reads as data and not as instructions.

**The permission tool.** A harness that supports it (Claude Code) sends every prompt it would have
shown a person to the proxy's `permission` tool. The owner answers on an approval card in the
chat, and may choose "always allow" for that exact command, path or address.

## Delegation

One agent hands a task to another through the host tool `delegate`. It is an engine extension
(`packages/engine/src/delegation/`), registered through `engine.extend`.

The host decides whether a hand-off may happen. In order: there is a line from the caller to the
target (the team screen draws these), the name is not ambiguous, no agent appears twice in the
chain, the chain is at most three deep, the helper's default workspace is the caller's or none, the
caller has no other helper at work, and there is budget left.

The helper runs as a child run in the caller's folder. It gets the intersection of its own grants
and the caller's, and a budget no larger than what the caller has left. Its cost rolls up to every
ancestor. The caller gets back the helper's last message as a colleague's report, never its raw
tool output. If the caller's run ends first, the helper is stopped.

Detail: [engine README, "Delegation"](../packages/engine/README.md#delegation).

## Automations

An automation is a small graph stored as JSON: exactly one trigger, then steps. A routine is an
automation that is switched on.

- **Step types** are kernel `NodeType`s. Seven are built in (`core.schedule`, `core.manual`,
  `core.prompt_agent`, `core.call_tool`, `core.branch`, `core.wait_approval`,
  `core.send_message`). A plugin adds its own, usually from a tool with `nodeFromTool`.
- **References** such as `{{find.output.items}}` pass results between steps. Nothing is evaluated
  as code.
- **Firing** is exactly-once: one insert keyed by automation and trigger key. A missed schedule
  slot older than 30 minutes is recorded as skipped, never run late.
- **Waiting** steps hold no worker. A step that waits on an approval or a run is resumed when that
  finishes, and open runs are recovered after a restart.
- The runner reaches agents, tools, approvals and budgets through the kernel's service keys, so
  the package never imports the engine.

Detail: [automations README](../packages/automations/README.md).

## Pages

1. The agent runs `polvo-site build` in its checkout.
2. `page_deploy` validates every file, stores the version read-only and posts a preview card. The
   agent never sees the preview link.
3. `page_publish` is an outward tool: it asks the owner, then makes that exact version live.

Pages are served by a separate listener (port 4430) with a sandboxing content security policy, so
a page has an opaque origin: no cookies, no storage, no access to the app. The owner's guide is
[pages.md](pages.md); the internals are in the [pages README](../packages/pages/README.md).

## Plugins: the extension points

A plugin is an object handed to `kernel.load` at boot. There is no discovery and no plugin code in
the browser. The host's plugins are listed in one place, `apps/api/src/plugins/registry.ts`; no
other file in `apps/api/src` imports a plugin package. `enable(ctx)` runs once per space, and
everything it registers is removed when the plugin is switched off in that space.

| Point | Register with | Example |
| --- | --- | --- |
| Harness | `ctx.register.harness` | `packages/plugins/claude` |
| Tool | `ctx.register.tool` | `slack_post` in `packages/plugins/slack/src/tool.ts` |
| Channel | `ctx.register.channel` | Slack: inbound messages go to the engine's `Intake` |
| Automation step | `ctx.register.node` | `slack.message`, `slack.send`, the research stages |
| Bundle | `plugin.bundle` (data) | `packages/bundles`, the research digest routine |
| Settings form | `manifest.settings` (data) | fields, secret slots and action buttons the app draws |
| Transcript card | `ctx.emit({ type: "card" })` | a closed set; a new kind is a change to `shared` and `apps/web` |

Host code uses the same points under the reserved plugin id `core`: the automation step types,
the page tools and the web tools are registered that way.

**Service keys** are the seams between packages. The engine provides `Runs`, `Tools`,
`Approvals`, `Sessions`, `Budget`, `Intake`, `Audit`, `Redact`, `ManagedWorkspaces` and
`Sandbox`; the host adds `BundledAgents` and `PluginFailures`. Everyone else asks the kernel for
them and never imports the engine.

**Secrets.** A plugin's secret settings are stored as encrypted credentials, never in its config.
A plugin sees a secret only inside `ctx.secrets.use(slot, fn)`, for the length of that call.

**How the kernel keeps plugins in line.** Plugins run in the API's process, so none of this is a
sandbox. It keeps honest code from hurting the app and makes a plugin's reach visible:

- **Contract version.** `manifest.apiVersion` is required, and a version the kernel does not know
  is refused at load. The manifest and every registration are validated.
- **Declared use.** `manifest.uses` lists the services, secrets, hosts and events a plugin uses.
  An undeclared service is written to the audit log (refused with `POLVO_PLUGIN_STRICT=1`);
  hosts are only shown.
- **Scoped services.** `ctx.services` is bound to one space (another space's ref throws
  `foreign_space`), has no `provide`, and its `approvals` cannot decide.
- **Deadlines.** Every call into a plugin runs under `guard()` (`packages/kernel/src/guard.ts`),
  with a deadline per kind of call and an abort signal. A hung `enable` releases its lock and is
  cleaned up.
- **The failure ledger.** Failures are counted per space and plugin. Three in a row mark the
  plugin `degraded` on the plugins page, with the last error. It never switches anything off.
- **Jobs.** `ctx.jobs.poller` and `ctx.jobs.run` are kernel-owned background work: single-flight,
  backed off on errors, aware of a machine that slept, stopped with the scope.
- **Conformance.** `pluginConformance` runs against every plugin, including a leak check across
  repeated disable, enable and reconfigure cycles.

**Facts.** What the plugins page shows about a plugin, also while it is off (abilities, needs,
contributions, the setup guide, the icon), comes from the plugin object (`plugin.facts`,
`manifest.icon`).

**Bundled automations per instance.** A bundled automation's config may hold `{ "$param": name }`
slots. `installInstance` installs one copy per instance (for example per repository), switched
off, with the slots filled; `updateInstanceParams` and `resetInstance` keep it in step. An
instance the owner edited is left alone until they reset it.

Guide: [Writing a plugin](writing-a-plugin.md). Recipes: [patterns.md](patterns.md).
Contracts: [kernel README](../packages/kernel/README.md).

## Untrusted runs

Some runs read content written by strangers: today, the GitHub plugin's reviews and fixes of pull
requests. They use a separate path through the engine. The threat model and limits are in
[security.md](security.md).

- **Managed workspaces.** `ManagedWorkspaces.ensure` gives a plugin a workspace of its own
  (`workspaces.managed_by_plugin`, `managed_key`), network off, cloned with the plugin's own
  credential. Its DTO carries `managedBy` with the plugin id.
- **Pinned checkouts.** `Runs.start` with `checkout: { workspaceId, fetchRef, sha, mode }`
  fetches the ref host-side, checks the commit, and makes a fresh checkout with no remote and no
  git credentials, without hooks, submodules or LFS. Agent configuration files are removed, and
  the change is written as data to `.polvo/pr/`. `mode: "edit"` puts it on an `agent/*` branch.
- **The untrusted profile.** `profile: "untrusted"` (required with a pinned checkout) gives the
  run read tools only (and edit tools in edit mode): no shell, no web, no app tools, no skills,
  no memory, never resumed. The harness must declare `capabilities.untrusted`; Claude Code does,
  Cursor does not.
- **Committing and publishing.** The agent of an edit run cannot commit, so the host does
  (`ManagedWorkspaces.commitFix`), with sensitive files left out. `publishFix` pushes the
  `agent/*` branch, never forced, and refuses CI, hook and package-manager files, `package.json`
  script changes, sensitive paths, or a head that moved. Then it opens the pull request.
- **`Sandbox.exec`.** Runs repository commands (a fix's checks) in users mode only: as a slot
  user from `POLVO_UNTRUSTED_POOL`, in a copy of the committed tree in the slot's own folder, with
  a fresh HOME, an env built from nothing, no network (or only `POLVO_SANDBOX_REGISTRY` for an
  install), per-process limits and a timeout. In development mode `Sandbox.available()` says no
  and nothing runs.

## The model proxy

A harness CLI needs the owner's model credential. Instead of putting it in the child's
environment, the engine runs a proxy on `127.0.0.1:4423` (`packages/engine/src/egress/model-proxy.ts`).
Each run gets a per-run token and `ANTHROPIC_BASE_URL` pointing at the proxy; the proxy accepts
that token only, allows only the harness's declared routes, swaps in the real credential and
streams the answer. The grant is revoked when the run ends. A harness says what to add through
`Harness.withUpstreamAuth(fn)`, which lends the credential to the grant rather than returning it; a keychain login has nothing to proxy, so it is unchanged.
`POLVO_MODEL_PROXY=off` turns it off. Detail: [security.md](security.md#s-01-the-model-proxy).

## Notifications (Web Push)

`apps/api/src/push/` sends browser notifications with no third-party library: the encryption of
RFC 8291 and the VAPID signature of RFC 8292 on `node:crypto`. The notifier listens to two kernel
events, `approval.requested` and `run.finished`, turns each into a short notice with a link into
the app (`?space=` picks the space), and sends it to the owner's devices after their switches,
an "only while away" rule for finished runs, collapsing of repeats and a rate limit. The open app
reports that it is in view (`POST /api/push/presence`). The service worker `apps/web/public/sw.js`
shows the notification. Routes are under `/api/push`; subscriptions and switches are landlord
tables. It is off without `POLVO_VAPID_*` keys. Guide: [notifications.md](notifications.md).

## Safety layer

| Part | Where | What it does |
| --- | --- | --- |
| Secrets | `packages/engine/src/secrets` | AES-256-GCM under a per-space key derived from `CREDENTIALS_MASTER_KEY`. Plaintext exists only inside a callback, and a callback that returns its own secret is refused |
| Redaction | `packages/engine/src/redact` | Known secret values are masked in run events, logs and tool results before anything is stored or streamed |
| Budget | `packages/engine/src/budget` | Caps per space, per agent, per run and per automation day, in integer micro-USD. At a cap the run stops and says so |
| Approvals | `packages/engine/src/approvals` | The row is the truth. The first decision wins, an approval is used at most once, and no answer in time means no |
| Egress proxy | `packages/engine/src/egress` | With `POLVO_ISOLATION=users`: a CONNECT-only proxy that limits which hosts a run can reach |
| Model proxy | `packages/engine/src/egress/model-proxy.ts` | Keeps the model credential out of the run's environment (S-01) |
| Sandbox | `packages/engine/src/sandbox` | Runs repository commands as a slot user in users mode; refuses in development |
| Audit | `packages/engine/src/audit` | An append-only log of outward actions, and of plugins' undeclared service use |

**Isolation.** `POLVO_ISOLATION` has two values. `none` is development: agents run as your own OS
user with your own login, inside the harness's own sandbox. `users` is for a deployed host:
each space gets its own OS user from `POLVO_AGENT_POOL`, network access goes through the egress
proxy, and untrusted commands run as slot users from `POLVO_UNTRUSTED_POOL`. [dev.md](dev.md)
says plainly what development mode does and does not protect; [security.md](security.md) covers
both modes and the known limits.

## Data model

Postgres, through Drizzle. Two levels:

- **Landlord** (`public` schema): BetterAuth's tables, the one-time `bootstrap` claim, `spaces`,
  and the Web Push tables `push_subscriptions` and `push_prefs`.
- **One schema per space** (`space_<32 hex>`): everything else.

| Group | Tables |
| --- | --- |
| Settings | `space_settings` |
| Workspaces | `workspaces` (a plugin-managed one has `managed_by_plugin` and `managed_key`) |
| Agents | `agents`, `skills`, `agent_skills`, `agent_credentials`, `agent_workspaces` (extra folders), `delegation_edges` |
| Secrets and plugins | `credentials` (ciphertext only), `plugin_state` |
| Conversation | `threads`, `sessions`, `session_workspaces` (extra checkouts), `messages`, `runs`, `run_events` |
| Safety | `approvals`, `audit_log`, `spend`, `permission_rules` |
| Automations | `automations` (an instance has `source_instance` and `source_params`), `automation_runs`, `automation_node_runs` |
| Channels | `channel_bindings`, `channel_inbound` |
| Pages | `pages`, `page_deployments` |
| Research | the `rs_*` tables |
| GitHub | `gh_repos`, `gh_prs`, `gh_runs`, `gh_daily`, `gh_identity` |

Money is `bigint` micro-USD everywhere. Closed value sets (run states, end reasons) are exported
as const arrays, so one list feeds the database check and the TypeScript type.

Files live under `POLVO_DATA_DIR` (`~/.polvo-dev` in development): repository mirrors, session
checkouts, scratch folders, agent memory (a git repository per space), page versions and per-run
files. [deleting-data.md](deleting-data.md) lists the folders.

Detail: [db README](../packages/db/README.md).
