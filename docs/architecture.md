# Architecture

This page is the map: what each part is, how a message becomes a run, and where the extension
points are. Each package's own README has the detail; this page links to them instead of repeating
them.

One rule shapes everything: **Polvo never runs the agent loop.** It starts a coding agent you
already have (Claude Code, Codex, Antigravity or Cursor) as a child process, gives it a prompt, a folder and a short
list of tools, and records what it does. Polvo is the host around that process: threads, approvals,
budgets, secrets, automations and pages.

There is one named exception: the **talker** of a voice call. While you talk with an agent, a small
fast model inside the Voice calls plugin answers each spoken turn itself, through the host's
`FastModel` service, and hands real work to the agent's harness as an ordinary run. See
[Voice calls](#voice-calls).

## The pieces

```mermaid
flowchart LR
  browser["Browser<br/>apps/web"] -- "HTTP + SSE" --> api["API<br/>apps/api"]
  api --> engine["Engine<br/>runs, tools, approvals"]
  api --> automations["Automations"]
  api --> pages["Pages"]
  engine -- "starts a process" --> harness["Harness CLI<br/>Claude Code, Codex,<br/>Antigravity or Cursor"]
  harness -- "MCP over loopback" --> proxy["Tool proxy<br/>in the engine"]
  proxy --> tools["Tools<br/>host and plugin"]
  kernel["Kernel<br/>plugins, registry, services"] --- engine
  kernel --- automations
  kernel --- pages
  engine --> db[("Database<br/>SQLite or Postgres")]
  automations --> db
  pages --> db
```

The API, the kernel, the engine with its tool proxy, automations and pages are one Node process,
built by `apps/api/src/compose.ts`. The harness CLIs are separate processes it starts and stops.

### Apps

| Path | Package | What it is |
| --- | --- | --- |
| `apps/web` | `@polvo/web` | The app: React 19, Vite, React Router, TanStack Query. Talks to the API only through `src/api`. Runs against an in-browser mock when `VITE_MOCK=1` ([README](../apps/web/README.md)) |
| `apps/api` | `@polvo/api` | The HTTP API: Fastify 5 with zod schemas, BetterAuth for the single owner, thin routes, and the composition root that wires every package into one process ([README](../apps/api/README.md)) |
| `apps/www` | `@polvo/www` | The landing page. Every word is in `src/content.ts` ([README](../apps/www/README.md)) |

### Packages

| Path | Package | What it is |
| --- | --- | --- |
| `packages/kernel` | `@polvo/kernel` | The plugin runtime and every contract a plugin, the engine or the automation runner builds against: harness, tool, channel, automation node, bundle, service keys, run events. Depends on `zod` and `@polvo/base` only ([README](../packages/kernel/README.md)) |
| `packages/base` | `@polvo/base` | The error base (`CodedError`) and the small helpers every package shares (`errorMessage`, `sleep`, `clip`, `isRecord`, `slugify`; node-only `exists`, `isErrno`, `sha256Hex` in `@polvo/base/node`). Imports nothing ([README](../packages/base/README.md)) |
| `packages/engine` | `@polvo/engine` | Runs, run slots, threads and sessions, the run event log, the MCP tool proxy, approvals, delegation, orchestration (leads and children), the check command, per-slot test databases, and the safety layer under them: secrets, redaction, budget, egress proxy ([README](../packages/engine/README.md)) |
| `packages/db` | `@polvo/db` | The only package that touches the database: SQLite (default) and Postgres adapters behind one port, hand-written migrations for each, repositories and usecases. No SQL, driver or handle leaves it ([README](../packages/db/README.md)) |
| `packages/workspaces` | `@polvo/workspaces` | Git and files: mirrors of your repositories, per-session checkouts, scratch folders, agent memory, attachments ([README](../packages/workspaces/README.md)) |
| `packages/automations` | `@polvo/automations` | Automation graphs: validation, the runner, triggers and schedules, recovery after a restart ([README](../packages/automations/README.md)) |
| `packages/pages` | `@polvo/pages` | Static pages an agent builds: validation, the read-only deploy store, previews, the page tools, the API routes and the sandboxed pages listener ([README](../packages/pages/README.md)) |
| `packages/site-kit` | `@polvo/site-kit` | The page template and the `polvo-site` CLI an agent runs in its checkout to build a page ([README](../packages/site-kit/README.md)) |
| `packages/web-tools` | `@polvo/web-tools` | `search_web` and `ask_web`, the two web tools every agent has ([README](../packages/web-tools/README.md)) |
| `packages/router` | `@polvo/router` | Picks a harness and model for the first prompt of a conversation, and drafts agent instructions and skills, through OpenRouter ([README](../packages/router/README.md)) |
| `packages/bundles` | `@polvo/bundles` | The catalog behind the Market: ready-made agents, skills and automations, as data ([README](../packages/bundles/README.md)) |
| `packages/shared` | `@polvo/shared` | The zod schemas and types the API and the web app share: the DTO contract ([README](../packages/shared/README.md)) |
| `packages/ui` | `@polvo/ui` | The design kit (components, tokens, blocks), and `PolvoCharacter` and `AgentAvatar` over the character engine, which it re-exports ([README](../packages/ui/README.md), [DESIGN-A.md](../packages/ui/DESIGN-A.md)) |
| `packages/character` | `@polvo/character` | The character engine and the style contract every style implements, with two styles registered: `silhouette`, the default every agent is drawn in (a familiar flat shape in one muted colour with an ink face), and `polvo` (the octopus as a seeded blob: drawing, motion, idle scheduler, a mouth that follows a voice), which still draws the kit's `PolvoCharacter`. An agent with no style, `polvo`, the removed `dither` or an unknown style is drawn as `silhouette` (`styleIdFor`). Depends on no workspace package; React is a peer ([README](../packages/character/README.md)) |
| `packages/launcher-sandcrab` | `@polvo/launcher-sandcrab` | A `Launcher` that runs each harness run in a Sandcrab sandbox of its own, for `POLVO_ISOLATION=sandcrab`. The only package that imports the Sandcrab SDK ([README](../packages/launcher-sandcrab/README.md)) |
| `packages/acp` | `@polvo/acp` | The base for harnesses that speak the Agent Client Protocol: a plugin describes its agent as an `AcpProfile`, and `createAcpHarness` gives the engine an ordinary `Harness`. A library, not a plugin ([README](../packages/acp/README.md)) |
| `packages/plugins/claude` | `@polvo/plugin-claude` | The Claude Code harness, with two transports: `cli` (the default, the CLI's own JSON stream) and `acp` (the Claude Code ACP adapter over `@polvo/acp`). Both run one pinned CLI ([README](../packages/plugins/claude/README.md)) |
| `packages/plugins/codex` | `@polvo/plugin-codex` | The Codex harness, on `@polvo/acp`. Off until switched on ([README](../packages/plugins/codex/README.md)) |
| `packages/plugins/crabagent` | `@polvo/plugin-crabagent` | The crabagent harness (Sandcrab's own agent), on `@polvo/acp`. Its process starts on the host and its tools run in a Sandcrab sandbox it makes itself. Off until switched on ([README](../packages/plugins/crabagent/README.md)) |
| `packages/plugins/antigravity` | `@polvo/plugin-antigravity` | The Antigravity CLI harness, on `@polvo/acp`. Off until switched on ([README](../packages/plugins/antigravity/README.md)) |
| `packages/plugins/cursor` | `@polvo/plugin-cursor` | The Cursor harness. Less tested than Claude Code; its README says exactly what was and was not run ([README](../packages/plugins/cursor/README.md)) |
| `packages/plugins/slack` | `@polvo/plugin-slack` | Slack: a channel, the `slack_post` tool, a message trigger and a send step. Tested against a fake only ([README](../packages/plugins/slack/README.md)) |
| `packages/plugins/research` | `@polvo/plugin-research` | A research pipeline: each stage is a tool and an automation step, plus a bundled routine ([README](../packages/plugins/research/README.md)) |
| `packages/plugins/github` | `@polvo/plugin-github` | Pull-request reviews, automated fixes, CI fixes and base sync by a bot account: a trigger, review, escalate, fix and sync steps, four tools, and three ready-made automations running Vero and Ayan from the core catalog ([README](../packages/plugins/github/README.md), owner's guide: [github.md](github.md)) |
| `packages/plugins/elevenlabs` | `@polvo/plugin-elevenlabs` | Voice calls and dictation with ElevenLabs: the API key, the voice key (Set up, Regenerate key), Check, one ElevenLabs agent per Polvo agent, the talker, and hand-offs as runs. Provides `VoiceKeys`, `VoiceControl` and `ElevenLabsControl`; registers no tool or route. Off until switched on. Tested against a fake only ([README](../packages/plugins/elevenlabs/README.md), owner's guide: [voice.md](voice.md)) |

Other folders: `scripts/dev-stack.mjs` (the development stack, see [dev.md](dev.md)),
`deploy/workspace` (the image, its Compose stack, `install.sh` and the `polvo` command: how polvo
is installed and run, [README](../deploy/workspace/README.md)), `deploy/agent` (the tools the
agent's computer gets inside the image, [README](../deploy/agent/README.md)) and `deploy/checks`
(the launcher that runs `pnpm checks` on a server, see
[CONTRIBUTING.md](../CONTRIBUTING.md#the-whole-check-on-one-machine-pnpm-checks)).

### Who may import whom

- `base` imports nothing. Every other package may import it; its `.` entry runs in the browser
  too, and `@polvo/base/node` is for server code only.
- `kernel` imports `base` only. Plugins import `kernel` and never the engine. The Claude Code,
  Codex, Antigravity and crabagent plugins also import `acp`; the GitHub plugin imports `db`,
  `automations` and `shared`; the research plugin imports `db`, `automations` and `web-tools`;
  the Voice calls plugin imports `db` and `shared`.
- `engine` imports `kernel`, `db` and `workspaces`. It does not import Fastify, a plugin or
  `shared`. Inside it, areas import one way by group:
  [coding-standards.md](coding-standards.md#module-layout) has the rule, `polvo/engine-areas`
  checks it. The core imports no product area (delegation, orchestration, proposals, checks,
  the queue); those register with it through `engine.extend`.
- `automations` imports `kernel`, `db` and `shared`; `pages` imports `kernel` and `db`
  (it uses `site-kit` only in its tests). They reach the engine only through the kernel's service
  keys.
- `shared` and `router` import `zod` and `base` only.
- `launcher-sandcrab` imports `kernel`, `base` and the Sandcrab SDK (`@sandcrab/sdk`), never the
  engine. It is the only package that imports the SDK; ESLint refuses `@sandcrab/*` anywhere else.
  Only `apps/api` imports it.
- `apps/api` is the only place that imports everything and wires it together.
- `apps/web` imports `shared`, `ui` and `character` (the call screen draws a style directly). It
  never imports a server package.
- `ui` imports `character`. `character` imports no workspace package (React is a peer).

Across packages, import the public entry (`@polvo/<pkg>`) or an entry in its `exports`. ESLint
refuses `@polvo/*/src` and `@polvo/*/dist/*`. Package edges are the `dependencies` of each
`package.json`; a new edge is a change there.

A package's edges are the workspace packages in its `package.json`. `scripts/package-edges.mjs`
(part of `pnpm lint:root`) checks four of them: only `apps/api` depends on `engine` or on a
plugin, `kernel` depends on `base` only, and `character` on no workspace package. The other lines
above are kept by review.

## Ports and processes

| Port | What listens | Reachable from |
| --- | --- | --- |
| 4400 | landing page (`apps/www`, Vite) | this machine |
| 4410 | the app (`apps/web`, Vite; proxies `/api` to 4420) | this machine |
| 4420 | the API (`POLVO_PORT`) | `POLVO_HOST`, default `127.0.0.1` |
| 4421 | the MCP tool proxy (`POLVO_MCP_PORT`) | loopback only |
| 4422 | the egress proxy (`POLVO_EGRESS_PORT`), only with `POLVO_ISOLATION=sandcrab` (or the internal `users`) | loopback only |
| 4423 | the model proxy (`POLVO_MODEL_PROXY_PORT`; `POLVO_MODEL_PROXY=off` turns off only the harnesses' route, the listener still serves granted keys' `/cred/…`) | loopback only |
| 4430 | published pages and previews (`POLVO_PAGES_PORT`) | `POLVO_HOST` |
| 4440 | the voice listener (`POLVO_VOICE_PORT`), ElevenLabs' one route, only when `POLVO_VOICE_URL` is set | `POLVO_HOST`; in the container published on `127.0.0.1` for a Funnel or proxy |

The database is SQLite files under `POLVO_DATA_DIR/db` by default (no port). With `POLVO_DB`
naming a Postgres, Postgres 17 with pgvector; the development stack runs one in Docker on
`127.0.0.1:5440`.

Ports 20000 and up belong to runs, not to Polvo: each run slot owns 100 ports from its
`POLVO_PORT_BASE` (20000 + 100 × slot) for the test servers the agent starts. Nothing of
Polvo's listens there. With `POLVO_TEST_PG_URL` set, a second, throwaway Postgres serves the runs'
test databases ([orchestration.md](orchestration.md#a-test-database-per-slot)).

## Boot

`apps/api/src/main.ts` reads the configuration (`src/config.ts`, the one parser of the server's
environment; every problem is reported together and the process exits with code 2), then `compose()` builds the process in this order:

1. The redactor, and a logger that writes through it.
2. The database from `POLVO_DB` (`dbConfigFrom`): the boot log line `database opened` (its
   `database` field is `sqlite <dir>` or `postgres <host>/<db>`), a warning when
   SQLite was picked only by default but the host looks like it meant Postgres, then the
   migrations and the open. Postgres: every schema migrated (`migrateAll`), then the pool.
   SQLite: the landlord migrates as it opens, each space file on first use; the process lock
   (`polvo.db.lock`) is taken, so a second polvo on the same folder stops with
   `DatabaseLockedError`.
3. The safety layer: credential store, budget, workspaces, the local launcher, and the egress
   proxy when isolation is `sandcrab` (or the internal `users`). With `sandcrab`, before the egress proxy, the Sandcrab server
   (`apps/api/src/sandcrab.ts`): polvo connects, checks the server can run its runs (it answers,
   the template's self-test passed, it mounts folders and forwards ports) and destroys the
   sandboxes an earlier process of this install left (by the owner label). A server that cannot be
   used stops the start with what to check; there is no fallback to `users`.
4. The pages service.
5. The kernel, with three host contributions registered as plugin `core`: the automation step
   types, the page tools and the web tools.
6. The engine, with delegation and orchestration added through its extension point. Before
   orchestration, `assertGit` stops the start on git older than 2.38. The engine provides the
   kernel's service keys. The host adds `PluginFailures` (the failure ledger), `BundledAgents`,
   `OrchestrationService` and `FastModel` (a voice call's model turn, `src/fast-model.ts`).
7. `kernel.load(firstPartyPlugins())`: Claude, Cursor, Codex, Antigravity, crabagent, Slack, Research,
   GitHub, Voice calls and the bundles,
   from `apps/api/src/plugins/registry.ts`.
8. The MCP proxy and the model proxy start (`engine.start()`). With `POLVO_TEST_PG_URL` set,
   the test server is checked first (never the live one) and the start fails if it is. The Web
   Push notifier starts listening, when VAPID keys are set.
9. Each existing space is opened in the kernel, then the engine, then automations. A space that
   fails to open is logged, marked degraded and retried on its next request; the other spaces
   boot. Opening a space never waits on long work: automation steps left waiting (a GitHub fix
   about to run its checks) resume in the background. Every voice call a restart cut off is ended
   and listed (`callsLeft`, `src/call-write-up.ts`); `start()` writes them up in the background
   once the server listens (`writeUpCalls`). Pages are reconciled with the database. The scheduler
   tick starts.
10. `createApp(deps)` builds the Fastify app (and `createVoiceApp(deps)` the voice listener's,
    when `POLVO_VOICE_URL` is set), and `start()` makes the API, the pages listener and the voice
    listener listen.

Tests swap parts through `ComposeOptions`: a fake harness in place of the harness plugins, the Slack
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

The guard resolves that space to a `SpaceRef` (`spaceOf(req)`), and routes pass it to
`@polvo/db`'s functions. Each space is its own Postgres schema (all its SQL runs on a client whose
`search_path` is that schema) or its own SQLite file.

A route validates its input and its response with zod schemas from `@polvo/shared`, calls a
repository or a package, maps rows to DTOs, and returns. Errors are always
`{ error: { code, message, details? } }`.

Routes are grouped by domain in `apps/api/src/modules/<domain>/`, one folder per resource
family, and registered by hand in `apps/api/src/app.ts`. A module imports host code (`http/`,
`dto/`, `market/`, `push/`) and packages, never another module.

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

1. **Thread.** The product's unit is a thread, called a chat in the app. An agent has one default
   chat and any number of others (New chat; a Slack thread; a child a lead started); a routine has
   one. A thread is a list of segments, and a segment is one engine session: one harness
   conversation, one folder, one pinned harness and model. `/clear`, a workspace change and
   the engine's compaction each start a new segment; a harness that compacts its own
   conversation (automatically, or on `/compact` when it can) keeps it. There is no `/new`:
   another conversation is another chat.
2. **Send.** `engine.threads.send` either starts a run or queues the message behind the run in
   progress. A session has at most one active run, enforced in the database. Two chats of one
   agent can run at once.
3. **Pick.** The harness and model come from, in order: a pick by hand, the segment's pinned pick,
   the router, the agent's default.
4. **Slot.** At most `POLVO_MAX_RUNS` harness processes run at once (default 4). A run waits for a
   numbered slot in one of two queues: **first** (the owner's and channel messages, a lead's runs)
   or **background** (children's runs, which never take the last slot). A waiting run writes
   `run.queue` with how many start before it. A `delegate` helper takes no slot: it runs in its
   caller's. The slot gives the run `POLVO_RUN_SLOT`, `POLVO_PORT_BASE` and, with a test server
   configured, `POLVO_TEST_DATABASE_URL`; the run also gets `POLVO_RUN_ID`.
5. **Run.** The engine builds a `RunRequest` (prompt, folder, exact environment, limits, the MCP
   address and a token) and calls the harness plugin's `start` or `resume`. The plugin turns that
   into a command line, and maps each line of the CLI's output to a `HarnessEvent`. A run that a
   person started in a chat holding voice calls not yet carried gets their summaries (else their
   transcripts) in front of its prompt, once ([Voice calls](#voice-calls)).
6. **Log.** Each event becomes a `RunEvent` in the run's log. Appending does, in order: redact,
   merge small text deltas, number it (`seq`), store it, then publish it. Nothing streams that was
   not stored, and nothing is stored that was not redacted.
7. **Finish.** The run ends with a `report` event and a terminal `run.status`. Cost is recorded;
   memory changes are committed; the slot is freed; queued messages go next. Every shell command
   the run started stops with it (its process group), and no shell command starts the agent
   again (a lead is still woken by its children's reports): Claude Code's background commands
   are off (`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`), and the run's instructions tell the agent to
   run long commands in the foreground.
8. **Stop and restart.** On SIGTERM (every deploy) the engine ends each active run as
   `cancelled` / `shutdown`. It first writes a `restart` notice ("The app restarted while this
   run was active. Your work is kept on branch …", or "… Files in the working folder are kept."),
   then ends the run as any other: pending approvals `cancelled`, open tool calls closed, report,
   terminal status. It waits up to `shutdownWaitMs` (15 s). A run still active at the next start
   (a crash, or a stop that ran out of time) is ended by recovery (`packages/engine/src/recovery`)
   as `failed` / `restart`, with the same notice unless the stop already stored it. Folders,
   branches and the harness conversation are kept either way, so the next message resumes it.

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

### Tool calls

A harness reports each tool call as a `tool` event with `start`, then any number of `update`s,
then `end`. The engine writes them as `tool.started`, `tool.updated` and `tool.finished`; the web
app draws each call as a row in the agent's turn.

- **An update carries what a call learned after it started**: its input, summary, kind or diff.
  ACP agents send a call's input in a frame after its first, so `packages/acp/src/events.ts` sends
  an `update` whenever what the row shows changed, before the `end`. Each field an update carries
  replaces the one before; a field it leaves out stays. The `cli` transport has the whole input at
  the start and sends none.
- **The kind is set on the server**, by the transport that knows its own tool names: one of
  `terminal`, `edit`, `read`, `search`, `web`, `skill`, `app`, `other` (`STEP_KINDS`). Claude's
  tool names map in `packages/plugins/claude/src/step-kind.ts` for both its transports; other ACP
  agents go by the ACP kind (`stepKindOf`); polvo's own tools are always `app`. A run stored
  before kinds is worded by its tool's name in the web app (`legacyKind` in
  `apps/web/src/routes/chat/steps.ts`).
- **An edit carries its diff** (path, old and new text per file), and a terminal call's `end`
  carries what it printed.
- **The `RunLog` bounds all of it**, for every producer (`packages/engine/src/events/log.ts`, the
  rules in `tool-payload.ts`). Text is redacted before it is cut, so a cut never splits a secret
  the redactor would have found. A diff keeps the changed lines plus 3 lines of context. A file
  over 24 000 characters a side, or past 64 000 for the whole call, keeps its path only
  (`too_large`), as does a binary one; files past the 50th are dropped (the run's report still
  lists them). A summary keeps 200 characters, and a call at most 20
  updates. Output is kept for a terminal call only: the last 4 096 characters, redacted, with
  `truncated` when earlier output was cut. A call on a sensitive file keeps that file's path and
  nothing else: no diff text, no input content, no output. A terminal call whose command names a
  sensitive file (`cat ~/.aws/credentials`) keeps its command but no output.
- **An `auto_approved` notice names the call it allowed** (`toolCallId`, when the harness gave
  one), so the web app says it on that call's row instead of a row of its own.

## The harness contract

A harness plugin implements `Harness` from `@polvo/kernel` and registers it. The engine drives it
and never knows which CLI is behind it.

- `probe` says whether the CLI is installed and signed in. `models` lists what it can run.
- `prepare(req)` writes per-run config files and returns the command line. `start` and `resume`
  run it. A CLI that answers one prompt and exits runs under `runHarnessProcess`; one that talks
  over stdin for its whole life (an ACP agent) under `runHarnessDuplex`, which hands the adapter a
  transport that shows no pid or path.
- `capabilities` tell the engine what is true of this CLI: can it resume, does it report cost,
  does it stream text, does it compact its own context, can it send permission prompts to the
  host, can it work without asking. The engine branches on them, so they must be honest.
- The adapter reads nothing from `process.env`. Everything arrives in the `RunRequest`, including
  the exact child environment.
- The prompt and the tokens never go on the command line where that can be avoided.
- The event stream never throws, and a run that ends by itself emits exactly one `result`, last.

`@polvo/kernel/harness` has the shared process helpers (JSON lines, timeouts) and the `Launcher`:
every process polvo starts, a harness run, a probe or a file helper, goes through it. The local
launcher (`src/harness/local/`) runs it on this host, in its own process group, as a run user
through the privilege drop, and is the only code that imports `node:child_process` (lint rule
`polvo/no-spawn`); a plugin never sees a launcher, only `runHarnessProcess`, `runHarnessDuplex`
and `execCapture`. With `POLVO_ISOLATION=sandcrab`, `apps/api` binds a second launcher for harness
runs alone (`bindRunLauncher`): `runHarnessProcess` and `runHarnessDuplex` start a space's run in a
Sandcrab sandbox of its own ([`@polvo/launcher-sandcrab`](../packages/launcher-sandcrab/README.md)),
while every other process (git, checks, memory commands, sign-ins, probes) stays on the local
launcher. A run whose sandbox went away ends with one error that says so. `@polvo/kernel/testing` has a fake harness, a fake launcher, a stand-in CLI
that replays recorded output, and the conformance suites every harness and every launcher must
pass; ESLint refuses it in production sources, as it does `@polvo/db/testing`. See
[the kernel README](../packages/kernel/README.md#harness).

**Harnesses over ACP.** Codex, Antigravity and Claude Code's `acp` transport are written on
`@polvo/acp`. The plugin is a profile: how to launch the agent, its folders, its modes, its tool
names, its sign-in. The base speaks the protocol, hardens every session (the mode that asks, the
model, both checked on the agent's own report), maps its updates to `HarnessEvent`s and answers
every permission request in the host through the `RunPermissions` service (`hostPrompts`). An
agent's skills reach Codex and Antigravity as a read-only session folder
(`<hash>/.agents/skills/<slug>/SKILL.md`); Claude Code gets them as its `polvo` plugin, in the
same kind of hashed folder (`<stateDir>/claude/skills/<hash>`), placed by the base's code. The base's
one host-side file is `src/local.ts`. See [the ACP README](../packages/acp/README.md).

## The MCP tool proxy

Agents reach Polvo's tools through one small MCP server inside the engine
(`packages/engine/src/tools/proxy.ts`): `POST /mcp` on loopback, JSON-RPC, no SDK.

- The bearer token is the run's own. A missing, unknown or ended run's token answers 401.
- `tools/list` answers only what this run was granted, plus host tools (`delegate`, `wait`, and
  in a lead's own chat `spawn`, `children`, `message_child`, `stop_child`, `sync_child`,
  `merge_child`, `run_checks`) and `permission` for a harness that can use it.
- Every call goes through one pipeline, the same for an agent and for an automation:
  exists → granted → input valid → budget → approval if needed → execute → output valid and
  redacted → cost and audit.
- A tool is `read`, `write` or `outward`. An **outward** tool (publish a page, post to Slack)
  always needs the owner's approval. The approval stores a *binding*: exactly what will be done.
  After the yes, the tool acts on the binding, not on whatever the model sends the second time.
- A call that takes longer than the harness allows is *held*: the model gets a handle and calls
  `wait`. The proxy sends no progress while it holds a call, so each harness's hold
  (`toolCallHoldMs`) is set under its client's idle timeout: Claude Code gives up on a silent call
  after 5 minutes, so its hold is 4.
- Output from a tool marked `untrusted` (web results) reaches the model wrapped in a delimited
  block, so it reads as data and not as instructions.

**The permission tool.** A harness that supports it (Claude Code on the `cli` transport) sends every prompt it would have
shown a person to the proxy's `permission` tool. The owner answers on an approval card in the
chat, and may choose "always allow" for that exact command, path or address. An ACP harness does
not get the tool: its adapter asks the same question in the host (`RunPermissions`), and the owner
gets the same card.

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
tool output. If the caller's run ends first, the helper is stopped, and the caller's chat says
why (the owner stopped it, a limit, or the caller ended its turn without waiting).

Detail: [engine README, "Delegation"](../packages/engine/README.md#delegation).

## Orchestration: leads and children

Delegation is one helper, in the caller's folder, while the caller waits. Orchestration is the
other shape: a lead starts **children** that work in parallel, in the background, and report back.
It is an engine extension (`packages/engine/src/orchestration/`), registered next to delegation
in `apps/api/src/compose.ts`; the API reaches it through `OrchestrationService`. Pull request
proposals come with it: `createOrchestration` builds them and registers them through
`engine.extend` as the `proposals` extension, whose `pullRequests` port the owner's "Open a pull
request" card reads. The API reads them as `orchestration.proposals`.

- **Who leads.** An agent with `can_lead`, in its own chat (depth 0, not a child chat). Only the
  owner sets `can_lead`; setup sets it for the main agent, and so does "Make main agent".
- **The main agent.** One per space, found by `getMainAgent` (`@polvo/db`) and nowhere else: the
  agent `space_settings.default_agent_id` names while it is live and has direct chat, else the
  oldest live agent with `can_lead` and direct chat, else none. Setup stores the lead it installs;
  `POST /api/agents/:id/main` stores another (it turns `can_lead` on and adds the catalog lead's
  skills). Channel intake, the lines drawn to a plugin's agents, the agent a routine added from
  the catalog asks (`core/lead` resolves to it; the lead is installed only when there is none) and
  the web app (`mainAgentId` on `GET /api/space/settings`) all read it.
- **A child** is a chat of its own (`threads.parent_thread_id`) with a row in `children`, its own
  copy on its own `agent/*` branch and a background-class run. **Stacked** children are cut from
  the lead's branch and merged back into it; **independent** ones start from the base branch and
  end as a pull request.
- **Reports.** When a child's chat goes idle its last answer is stored on its row. When the lead's
  chat is idle, every undelivered report goes in one host message (after a 3-second batch window),
  each report fenced in a block tagged with a random nonce. That message starts a run of the lead.
- **Merges** happen host-side, in `@polvo/workspaces`: a trial merge (`git merge-tree
  --write-tree`), then a merge commit into the lead's copy, pinned to the measured tips. The tool
  call holds the lead run's **lease** on its copy, so it can act during the run.
- **Limits.** A merge over 1000 lines or 25 files, or touching CI, package scripts, migrations,
  sensitive files or agent config, becomes a row of `review_items` that only the owner decides.
- **Scratch children** (`folder: "none"`) have no copy and no merge; `done` frees their place.
- **Restart.** Working children become `failed` with a restart report; undelivered reports and
  approved merges are handled when the space opens (`spaceOpened`).

Guide: [orchestration.md](orchestration.md). Detail:
[engine README, "Orchestration"](../packages/engine/README.md#orchestration).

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

## Voice calls

A call is the one path where Polvo runs a model turn itself. ElevenLabs does speech to text, text
to speech and turn-taking; for every reply it calls Polvo's voice listener, where the plugin's
talker answers through the host's `FastModel`. Real work goes to the agent's harness as a run.

```mermaid
sequenceDiagram
  participant W as Web app (LiveCall)
  participant A as API
  participant X as ElevenLabs
  participant V as Voice listener
  participant T as Talker (plugin)
  participant F as FastModel (OpenRouter)
  participant E as Engine
  W->>A: POST /api/calls
  A->>X: conversation token for the agent's ElevenLabs agent
  A->>E: Sessions.createCall (kind call, harness polvo-voice)
  A-->>W: token, call id
  W->>X: WebRTC audio (@elevenlabs/client)
  X->>V: POST /v1/responses (voice key, X-Conversation-Id)
  V->>T: VoiceControl.respond, for a live call only
  T->>F: stream one turn
  F-->>T: text, tool calls
  T->>E: Tools.invokeForCall (read tools) or Runs.start (ask_agent)
  T-->>X: the reply as a Responses stream
  X-->>W: speech, and screen tools as client tools
  W->>A: PUT /api/calls/:id/screen (on each change)
  A->>T: ElevenLabsControl.setScreen (memory only, read by the next turn)
  W->>A: POST /api/calls/:id/end
  A->>F: summarise the transcript (call-summary.ts)
  A->>E: summary on the call session, card in the chat, transcript in the call session
```

- **The call lives in the shell.** `apps/web/src/layout/LiveCall.tsx`, mounted by the shell above
  the routes, holds the call, so it goes on while the owner moves around the app; the call screen
  (`routes/call/`) and the call bar (`layout/CallBar.tsx`) are two views of it. A reload, closing
  the tab, a space switch or sign-out hangs it up. `layout/ScreenReport.tsx` sends what the owner
  sees (names only) to `PUT /api/calls/:id/screen`.
- **Two listeners, two kinds of auth.** The app's calls routes (`apps/api/src/modules/calls/`)
  are signed in and space-scoped like every other. The voice listener (`createVoiceApp`, port
  `POLVO_VOICE_PORT`) serves only `POST /v1/responses`, with a voice key and a live call instead of
  a session ([security.md](security.md#voice-calls)).
- **The plugin owns the call.** `@polvo/plugin-elevenlabs` keeps the voice keys (`VoiceKeys`),
  answers the voice route (`VoiceControl`) and gives the calls routes the rest
  (`ElevenLabsControl`). It registers no tool and no route; the API reaches it through
  `apps/api/src/plugins/registry.ts`, as it reaches the GitHub plugin.
- **The talker** (`src/talker/`) builds the prompt per call, streams each turn through `FastModel`
  (`apps/api/src/fast-model.ts`: the host finds the OpenRouter key, checks the agent's budget and
  records spend `voice`), and may use a fixed set of tools: the screen tools, handed back to
  ElevenLabs as client tools that run in the page; `ask_agent` and `stop_work` (`Runs.cancel` of one
  of the call's hand-offs); and the agent's granted `read` tools, run host-side through
  `Tools.invokeForCall`.
- **A call is a session** of kind `call` with harness label `polvo-voice`, outside any thread. No
  run starts in it. A hand-off is `Runs.start({ parentSessionId })`: a child session under the
  call, on the agent's own harness, with owner origin.
- **Hang-up**: however the call ends, the plugin cancels its hand-offs still running
  (`Runs.cancel`, reason `parent`; the engine stops what they delegated to), waiting at most 5 s.
  The write-up (`apps/api/src/call-write-up.ts`) has the fast model summarise the call
  (`call-summary.ts`, up to 20 s, stored on the call session), posts the transcript in the chat the
  call came from with a `call` card holding the summary, then in the call session, then ends it.
  The engine carries the summary (the end of the transcript when there is none) into that chat's
  next run started by a person, once (`engine/src/runs/carried.ts`). The chat holds a message sent
  right after the hang-up until that answer comes (at most 25 s), so the run finds the card.
  A reaper in `live-calls.ts` ends calls nobody follows. A call ended by shutdown is written up
  without a summary; calls a crash or restart cut off are written up once the server listens.
- **Silence turns** (`talker/silence.ts`): ElevenLabs' `...` after 30 s of silence is answered in
  code, with `skip_turn` or an empty reply, unless news waits. No model call.
- **Dictation** is `POST /api/dictation` on the app's listener: one recording, written out by the
  plugin with ElevenLabs speech to text. It needs neither the voice listener nor the talker.

Owner's guide: [voice.md](voice.md). Detail: the
[plugin README](../packages/plugins/elevenlabs/README.md) and the
[API README](../apps/api/README.md#routes-by-domain).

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
| Transcript card | `ctx.emit({ type: "card" })` | a closed set (`document`, `link`, `page`, `approval`, `automation_run`, and `call`, which only the host's hang-up posts in a way the engine trusts); a new kind is a change to `kernel`, `shared` and `apps/web` |

Host code uses the same points under the reserved plugin id `core`: the automation step types,
the page tools and the web tools are registered that way.

**Service keys** are the seams between packages. The engine provides `Runs`, `Tools`,
`Approvals`, `Sessions`, `Budget`, `Intake`, `Audit`, `Redact`, `ManagedWorkspaces`,
`Sandbox`, `RunNetwork`, `RunPermissions` and `AgentFiles`; the host adds `BundledAgents`, `PluginFailures`,
`OrchestrationService` and `FastModel`. The Voice calls plugin provides `VoiceKeys` and
`VoiceControl` in its `load`, for the API's voice route. Everyone else asks the kernel for them and
never imports the engine.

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
  no memory, never resumed. The harness must declare `capabilities.untrusted`; Claude Code does
  (its untrusted runs stay on the `cli` transport); Cursor, Codex and Antigravity do not.
- **Committing and publishing.** The agent of an edit run cannot commit, so the host does
  (`ManagedWorkspaces.commitFix`), with sensitive files left out. `publishFix` pushes the local
  `agent/<slug>` branch as `polvo/<slug>`, never forced, and refuses CI, hook and package-manager files, `package.json`
  script changes, sensitive paths, or a head that moved. Then it opens the pull request.
- **`Sandbox.exec`.** Runs repository commands (a fix's checks) with the pool walls only (`sandcrab`, or the internal `users`): as a slot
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
Codex and Antigravity have no model-proxy route: their sign-in (the space's own, stored by
polvo's sign-in from the plugin page, or an API key) is in the run's reach, which is why
"Work without asking" warns about it ([security.md](security.md#work-without-asking-one-space-no-secrets-beside-it)).
`POLVO_MODEL_PROXY=off` turns off only the harnesses' model route (S-01): the listener on 4423
still starts and serves granted keys' `/cred/…` routes. Detail: [security.md](security.md#s-01-the-model-proxy).

## Notifications (Web Push)

`apps/api/src/push/` sends browser notifications with no third-party library: the encryption of
RFC 8291 and the VAPID signature of RFC 8292 on `node:crypto`. The notifier listens to three kernel
events, `approval.requested`, `run.finished` and `review.requested`, turns each into a short notice with a link into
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
| Budget | `packages/engine/src/budget` | Caps per space, per agent, per run and per automation day, in integer micro-USD. At a cap the run stops and says so. A harness set to subscription billing counts $0 for its own work and stops on turns and time instead ([engine README](../packages/engine/README.md#budget-srcbudget)) |
| Approvals | `packages/engine/src/approvals` | The row is the truth. The first decision wins, an approval is used at most once, and no answer in time means no |
| Egress proxy | `packages/engine/src/egress` | With `POLVO_ISOLATION=sandcrab` (or the internal `users`): a CONNECT-only proxy that limits which hosts a run can reach |
| Model proxy | `packages/engine/src/egress/model-proxy.ts` | Keeps the model credential out of the run's environment (S-01) |
| Sandbox | `packages/engine/src/sandbox` | Runs repository commands as a slot user with the pool walls; refuses in development |
| Audit | `packages/engine/src/audit` | An append-only log of outward actions, and of plugins' undeclared service use |

**Isolation.** `POLVO_ISOLATION` has two modes (#572). `sandcrab`, the default and what a server
install runs ([deploy/sandcrab](../deploy/sandcrab/README.md)), is the pool walls plus a sandbox
per harness run: each space gets its own OS user from `POLVO_AGENT_POOL`, network access goes
through the egress proxy, untrusted commands run as slot users from `POLVO_UNTRUSTED_POOL`, and
each harness run sees only its own folders and reaches nothing but polvo's proxies. Inside polvo
the walls are the `Isolation` value `users`; `POLVO_ISOLATION=users` alone (the walls without
Sandcrab) is an internal value, not a mode for installs, for the stacks with no Sandcrab server:
an install made as a normal user, CI's image smoke, the isolation suite and the development stack
(`pnpm dev:stack`); the API logs a warning when it runs on it. `none` is the explicit unsafe option, by
hand on the host with `POLVO_UNSAFE_NO_ISOLATION=1`: agents run as your own OS user with your own
login, inside the harness's own sandbox. [dev.md](dev.md#without-the-container-unsafe) says
plainly what `none` does and does not protect; [security.md](security.md) covers every mode and
the known limits.

## Data model

SQLite by default, Postgres when `POLVO_DB` (or `DATABASE_URL`) names one. Both have the same
tables, from hand-written migrations per backend (`packages/db/drizzle/` for Postgres,
`packages/db/migrations/sqlite/` for SQLite; a parity test compares them). Two levels:

- **Landlord**: BetterAuth's tables, the one-time `bootstrap` claim, `spaces`, and the Web Push
  tables `push_subscriptions` and `push_prefs`. Postgres: the `public` schema. SQLite: `polvo.db`.
- **One per space**: everything else. Postgres: the schema `space_<32 hex>`. SQLite: the file
  `spaces/space_<32 hex>.db`.

| Group | Tables |
| --- | --- |
| Settings | `space_settings` (with the orchestration numbers `max_children`, `merge_max_lines`, `merge_max_files`, `merge_max_conflict_files`) |
| Workspaces | `workspaces` (a plugin-managed one has `managed_by_plugin` and `managed_key`; `check_command` is the folder's check command) |
| Agents | `agents` (`can_lead`; `character_style`, `character_look` and `voice_id` for its look and voice), `skills`, `agent_skills`, `agent_credentials`, `agent_workspaces` (extra folders), `delegation_edges` |
| Secrets and plugins | `credentials` (ciphertext only), `plugin_state` |
| Conversation | `threads`, `sessions`, `session_workspaces` (extra checkouts), `session_work`, `messages`, `runs`, `run_events`, `run_egress` |
| Orchestration | `children` (one row per child: lead chat, child chat, kind, state, grants, report, checks, merge result), `review_items` (the owner's review queue: reasons, files, lines, the measured tips, state), `pr_proposals` (pull request proposals from chats) |
| Safety | `approvals`, `audit_log`, `spend`, `permission_rules` |
| Automations | `automations` (an instance has `source_instance` and `source_params`), `automation_runs`, `automation_node_runs` |
| Channels | `channel_bindings`, `channel_inbound` |
| Pages | `pages`, `page_deployments` |
| Research | the `rs_*` tables |
| GitHub | `gh_repos`, `gh_prs`, `gh_runs`, `gh_daily`, `gh_identity`, `gh_checks`, `gh_questions` |

A thread is an agent's default chat (`is_default`, at most one per agent), another chat of the
owner's (`origin` `owner`), a chat a channel made (`origin` `channel`, keyed by `origin_key` =
`<channelId>:<conversationKey>`), or a child (`origin` `child`, `parent_thread_id` set). Checks
in the database keep those combinations consistent. `protected_by` says who keeps a chat from
being deleted: `default` for a default chat, a plugin's id for a chat the plugin keeps (Slack's
direct message), else nothing, and the owner may delete it (`DELETE /api/threads/:id`). A deleted
chat's cost moves to `spend` (kind `deleted_chat`), so budget caps still count it.

A session is of kind `chat` (a thread's segment, or a helper or hand-off session), `routine`, or
`call` (a voice call: outside any thread, harness label `polvo-voice`, its transcript as messages,
the work handed off as child sessions). A voice call's fast-model turns and lookups are `spend` of
kind `voice` against the agent.

Money is `bigint` micro-USD everywhere. Closed value sets (run states, end reasons) are exported
as const arrays, so one list feeds the database check and the TypeScript type.

Files live under `POLVO_DATA_DIR` (`~/.polvo-dev` in development): repository mirrors, session
checkouts, scratch folders, agent memory (a git repository per space), page versions and per-run
files. [deleting-data.md](deleting-data.md) lists the folders.

### The database boundary

No SQL, driver or database handle outside `packages/db`. Every other package calls its
repositories (one statement, or a few that need no transaction) and its usecases (several
statements in one transaction, `src/usecases/`) with a `SpaceRef`; none of them receives a
connection. Inside, repositories are written once against the `Db` port with the package's own
`sql` tag (bound parameters only) and codecs per backend; an adapter per backend (`src/pg`,
`src/sqlite`) implements the port. Drizzle is used only to apply the Postgres migrations.

Three checks keep it: ESLint (no driver import, `sql` tag or SQL-shaped string outside the
package, no `@polvo/db/testing` in production sources), `scripts/db-boundary.mjs --strict` in
`pnpm lint:root` (no driver dependency outside the package, no driver named in a form the import
rule misses), and `packages/db/test/boundary.test.ts` (no public export takes or returns a handle).
`@polvo/db/testing` is the tests' door: throwaway databases and fixture rows by table.

Detail: [db README](../packages/db/README.md).
