# Patterns: recipes for common jobs

Each recipe names a real file to copy from. Read that file first: it is the pattern, and this page
is only the checklist around it. The rules behind the recipes are in
[coding-standards.md](coding-standards.md); the map is [architecture.md](architecture.md).

Every recipe ends the same way:

```sh
pnpm turbo run build
pnpm lint
pnpm typecheck
pnpm test
```

Database tests run on SQLite with `POLVO_TEST_DB=sqlite` (no server), or on Postgres with
`TEST_DATABASE_URL`; see [CONTRIBUTING.md](../CONTRIBUTING.md#tests).

Contents: [API route](#add-an-api-route) · [Web screen](#add-a-web-screen) ·
[Plugin](#add-a-plugin) · [Reach a plugin from an API route](#reach-a-plugin-from-an-api-route) ·
[Automation step](#add-an-automation-step) ·
[Bundled agent or skill](#add-a-bundled-agent-or-skill) · [MCP tool](#add-an-mcp-tool) ·
[Run a command](#run-a-command)

## Add an API route

**Copy from:** `apps/api/src/modules/skills/skills.routes.ts`, a small, complete domain: list,
create, read, patch, delete.

1. **The shape.** Add or extend the zod schemas in `packages/shared/src/<domain>.ts`:
   `<thing>Schema` for what goes out, `<thing>InputSchema` and `<thing>PatchSchema` for what comes
   in. A new file is exported from `packages/shared/src/index.ts`.
2. **The data.** If it needs a table or a column, follow "Adding a table or column" in the
   [db README](../packages/db/README.md): a hand-written migration for each backend, and
   repository functions in `packages/db/src/repos/<domain>.ts` (exported in their `(space, …)`
   form from the index) with a test.
3. **The mapper.** Add `<thing>Dto(row)` to `apps/api/src/dto/map.ts`, or to `<domain>.ts` beside
   it. Rows are mapped to DTOs in `apps/api/src/dto/` and nowhere else.
4. **The route.** In `apps/api/src/modules/<domain>/<domain>.routes.ts`, export
   `<domain>Routes(app: ZApp, ctx: RouteContext)`. A helper only this module uses goes in the same
   folder; one that another module needs goes to `src/http/`, `src/dto/` or a named file at
   `src/` ([AGENTS.md](../AGENTS.md#where-code-goes)). Per route:
   - declare `schema: { params, querystring, body, response }` with the shared schemas;
   - reach the database through `@polvo/db`'s functions with `spaceOf(req)`; when several
     statements must be one transaction, add a usecase in `packages/db/src/usecases/api.ts`;
   - throw `notFound(...)`, `conflict(...)` or `invalid(...)` from `src/http/errors.ts`. Do not
     build an error response by hand.
5. **Register it.** A new route file is imported and called in `apps/api/src/app.ts`, next to the
   others. `apps/api/test/module-layout.test.ts` fails on one that is not.
6. **A package behind it.** A route reaches a package only through `ctx.deps`
   (`apps/api/src/deps.ts`). Something new is added there and built in `apps/api/src/compose.ts`.
7. **Guard options.** Sign-in, the space check and CSRF are done for you by the guard. A route
   that works without a space sets `config: { space: "none" }`. An SSE route sets
   `config: { sse: true }`.
8. **The web side.** Add the client functions and hooks in `apps/web/src/api/<domain>.ts` (copy
   `apps/web/src/api/skills.ts`) and the same route in the mock,
   `apps/web/src/mock/domains/<domain>.ts`.
9. **Tests.** A contract test in `apps/api/test/contract/<domain>.test.ts` (copy
   `skills.test.ts`). It drives the real server with the web app's own client and parses each
   answer with the shared schema. A new or changed route also changes
   `apps/api/test/fixtures/route-table.txt`: rewrite it with `POLVO_UPDATE_ROUTE_TABLE=1 pnpm
   --filter @polvo/api exec vitest run test/route-table.test.ts` and commit the diff.
10. **Docs.** Add the route to the table in `apps/api/README.md`.

A streaming route: copy `GET /api/runs/:id/events` in `apps/api/src/modules/runs/runs.routes.ts` and use
`streamRun` from `apps/api/src/http/sse.ts`.

## Add a web screen

**Copy from:** `apps/web/src/routes/skills/`: a list page, a detail page, their CSS, their routes.

You do not need the server for this. `pnpm --filter @polvo/web dev` starts the app on
http://localhost:4410 against the in-browser mock, which is the default in development. Use
`pnpm dev:stack` when you want the real API behind it.

1. **The folder.** Create `apps/web/src/routes/<area>/` with an `index.tsx` that exports
   `<area>Routes: RouteObject[]`.
2. **Register it.** Add the routes to the table in `apps/web/src/router.tsx`.
3. **A way in.** A screen under Settings is added to `SETTINGS_GROUPS` in
   `apps/web/src/layout/destinations.ts`: a label the owner would use, one plain line under it,
   and a Phosphor glyph. Settings home, the settings sidebar and the jump sheet all read the same
   list.
4. **Data.** Go through `apps/web/src/api` only. Use `useSpaceQuery` for anything inside a space
   and `useInvalidateSpace` after a change. A view never calls `fetch` and never imports
   `src/mock`.
5. **The frame.** Use `PageScaffold` (`src/components/PageScaffold.tsx`) for the title, the back
   link and the main action, and `QueryView` (`src/components/QueryView.tsx`) for loading, error
   and empty.
6. **Components.** Everything on the screen comes from `@polvo/ui`. If a control is missing, add
   it to the kit first: a folder in `packages/ui/src/components/<Name>/` with the component, its
   CSS, an `index.ts`, a `USAGE.md`, an export in `packages/ui/src/index.ts` and a test in
   `packages/ui/test/`.
7. **Styles.** One CSS file in the folder, tokens only: no raw colour, radius or shadow.
8. **Words.** Follow "Writing for the interface" in
   [coding-standards.md](coding-standards.md#writing-for-the-interface).
9. **Mock data.** Add fixtures in `apps/web/src/mock/fixtures/` and routes in
   `apps/web/src/mock/domains/`, so the screen has something to show without a server.
10. **Tests.** `apps/web/test/<area>.test.tsx` with Testing Library, on the mock (copy
    `apps/web/test/skills-screens.test.tsx`).
11. **Look at it.** In light and in dark, at phone width (360 px) and wide. Check every hover
    against its selected state. Tests cannot do this for you; say in the pull request what you
    looked at.

## Give a place its own sidebar

**Copy from:** `apps/web/src/routes/settings/SettingsSidebar.tsx`.

On tablet and desktop the sidebar beside the page shows the agents unless the place you are in
(the icon lit on the strip, `placeOf` in `apps/web/src/layout/places.ts`) brings its own. To give
one:

1. **The body.** A component in the place's route folder that fills the sidebar under its band
   (the space switcher and Search stay). Rows are the kit's `NavRow` (through `LinkRow`) with
   `current` on the open one; the scrolling part carries `polvo-scroll`.
2. **Register it.** One entry in `PLACE_SIDEBARS` in `apps/web/src/layout/sidebars.tsx`: its name
   for assistive tech, the component, and `root`, the list it shows. A page whose `back` is that
   root draws no back arrow while the sidebar is beside it.
3. **Nothing else.** The shell keeps the agents mounted behind it, gives it the resizable edge and
   leaves the phone as it was (no sidebar beside the page there; back arrows stay).
4. **Tests.** Copy `apps/web/test/contextual-sidebar.test.tsx`: which paths get it, the lit row,
   the back arrow wide and on a phone.

## Add a plugin

**Copy from:** `packages/plugins/github` for a plugin with tools, automation steps, a poller,
bundled automations per instance and untrusted runs; `packages/plugins/slack` for a channel;
`packages/plugins/claude` for a harness.

The guide, with the GitHub plugin as the worked example, is [Writing a plugin](writing-a-plugin.md).
The type contracts are in the [kernel README](../packages/kernel/README.md#writing-a-plugin).

1. **The package.** Create `packages/plugins/<name>/` with a `package.json` named
   `@polvo/plugin-<name>` (copy a neighbour's: `"private": true`,
   `"license": "AGPL-3.0-only"`, the `build`, `typecheck` and `test` scripts), `tsconfig.json`,
   `tsconfig.build.json`, `vitest.config.ts`, `src/`, `test/` and a `README.md`.
2. **Dependencies.** A plugin imports `@polvo/kernel`, `zod` and node builtins. It never imports
   the engine or `apps/*`. It reaches runs, tools, approvals and the rest through
   `ctx.services.get(<key>)`.
3. **The plugin.** In `src/plugin.ts`, export `definePlugin({ manifest, enable, health })`:
   - `manifest.id` is short and lower case; `core` is reserved;
   - `manifest.apiVersion: 1` is required, and `manifest.uses` declares the services, secrets,
     hosts and events it uses;
   - `manifest.provides` lists exactly the kinds you register;
   - `manifest.settings.fields` is the settings form, as data. A `secret` field is stored as an
     encrypted credential and read only inside `ctx.secrets.use(slot, fn)`;
   - `enable(ctx)` runs once per space. Keep per-space state in the closure of that call, never
     in module scope. Register with `ctx.register.harness | tool | channel | node` and clean up
     with `ctx.onDispose`;
   - a setting that is missing must not make `enable` throw. Report it from `health`;
   - background work goes through `ctx.jobs`, never a bare timer.
4. **Names.** Tool names start with `<plugin id>_` and step types with `<plugin id>.`.
5. **Tests.** Run `pluginConformance` from `@polvo/kernel/testing`, and the tool, channel, node
   or harness suite for each thing you register (copy
   `packages/plugins/slack/test/conformance.test.ts`). Test against a fake of the outside
   service; never against the real one in the test suite.
6. **Load it.** Add the package to `apps/api/package.json` and one entry to
   `firstPartyPlugins()` in `apps/api/src/plugins/registry.ts`, the only file in `apps/api/src`
   that may import a plugin package.
7. **Say what it gives.** The plugins screen explains a plugin before it is switched on. Give the
   plugin `facts` (abilities, needs, `contributes()`, optionally a `setupGuide()`) and a
   `manifest.icon`, as `GITHUB_FACTS` in `packages/plugins/github/src/plugin.ts` does, and add a
   matching entry to the web mock in `apps/web/src/mock/fixtures/plugins.ts`.
8. **Tables.** Plugins do not own migrations. A plugin's tables go in the tenant schema in
   `packages/db`, created by its migrations (the research plugin's are `rs_*`, GitHub's `gh_*`).
9. **Be honest in the README.** Say what was run against the real service and what was only run
   against a fake. `packages/plugins/cursor/README.md` and `packages/plugins/slack/README.md`
   show the level of detail we want.

A plugin never sends code to the browser. If it needs to show something in a chat, it emits a
card from the closed set (`ctx.emit({ type: "card", card })`). A new kind of card is a change to
`@polvo/shared` and `apps/web`, and needs a discussion first.

## Reach a plugin from an API route

**Copy from:** the Voice calls plugin: `ElevenLabsControl` in
`packages/plugins/elevenlabs/src/control.ts`, provided in `load` in `src/plugin.ts`, used by
`apps/api/src/modules/calls/`. The GitHub plugin does the same with `GitHubControl`
(`packages/plugins/github/src/control.ts`, `apps/api/src/modules/github/github.routes.ts`).

For a plugin whose screens need more than its settings form: the routes stay in `apps/api`, the
plugin keeps its state and secrets, and a service key joins them.

1. **The service.** In the plugin, declare the interface and its key
   (`serviceKey<XControlService>("x-control")`). Every method takes the `SpaceRef` and throws the
   plugin's own coded error (`off`) when the plugin is off in that space: the routes turn that
   into a plain 409.
2. **Provide it in `load(host)`** with `host.services.provide(XControl, impl)`. It is process-wide:
   keep per-space state in a map filled by `enable` and emptied by `ctx.onDispose`.
3. **Re-export it** from `apps/api/src/plugins/registry.ts`, the only file in `apps/api/src` that
   may import a plugin package.
4. **The routes** read it with `deps.kernel.services.maybe(XControl)` (null: the plugin is not
   loaded), in one helper per module (`controlOf` in `apps/api/src/modules/calls/voice-plugin.ts`),
   and map the plugin's errors to `ApiError`s there. No secret crosses the service: the plugin
   uses its keys and returns results.
5. **Tests.** A contract test per route file (`apps/api/test/contract/calls.test.ts`), with the
   plugin pointed at its fake service through the host env (`POLVO_ELEVENLABS_API_BASE`).

## Add an automation step

Two ways. Prefer the first.

### From a tool (a plugin's step)

**Copy from:** `slack.send` in `packages/plugins/slack/src/plugin.ts`.

1. Write the tool ([Add an MCP tool](#add-an-mcp-tool)).
2. In `enable`, register
   `ctx.register.node(nodeFromTool(tool, { type: "<plugin id>.<name>", label }))`. The step's
   form is the tool's input schema, its result is the tool's output, and an outward tool waits
   for its own approval.
3. Describe each input for the editor with zod `.meta()`: `title`, `description`, `examples`,
   `advanced: true`, and a `widget` (`agent`, `workspace`, `tool`, `tool_input`, `textarea`,
   `schedule`, `harness`, `model`). The editor draws the form from the schema; there is no screen
   to write.
4. Make the output a strict object, so a misspelt reference such as `{{find.output.itmes}}` is
   caught when the automation is saved.
5. Run `nodeConformance` on it.

A trigger from a channel uses `channelMessageTrigger` the same way (`slack.message`).

### A core step

**Copy from:** `branchNode` in `packages/automations/src/nodes/actions.ts`, or `scheduleNode` in
`packages/automations/src/nodes/triggers.ts` for a trigger.

1. Define it with `defineNode`: `type` (`core.<name>`), `kind`, `label`, `description`, the
   `config` and `output` schemas, `ports` if it branches, a `policy`, and `summarize`.
2. An action implements `run(ctx)` and answers `succeeded`, `waiting` or `failed`. A step that
   waits (on an approval, a run, a time) also implements `resume`. Pass `ctx.idempotencyKey` to
   every side effect: a step may run again after a restart.
3. A trigger implements `arm(ctx)` and calls `ctx.fire({ key, payload })`. The key makes a firing
   happen exactly once.
4. Add it to `CORE_NODE_TYPES` and `createCoreNodes` in
   `packages/automations/src/nodes/index.ts`.
5. Test it in `packages/automations/test/`, including `nodeConformance`, and update the "Step
   types" table in the [automations README](../packages/automations/README.md).

Either way, a step reaches agents, tools, approvals and budgets through `ctx.services`. Nothing in
a step's settings is ever evaluated as code.

## Add a bundled agent or skill

**Copy from:** `packages/bundles/content/agents/` and `packages/bundles/content/skills/`. The
[bundles README](../packages/bundles/README.md) is the authority on the fields.

1. **Add the file.**
   - An agent is `content/agents/<name>.md`: front matter, then its instructions as the body.
   - A skill is `content/skills/<slug>/SKILL.md`: front matter, then the skill body.
   - An automation is `content/automations/<slug>.json`.
2. **The key** is `core/<slug>` and never changes once published. Installed copies find their
   updates by it.
3. **Front matter.** Every entry has `key`, `version`, `name`, `summary`, `pitch`, `tags` and
   `needs`. A skill's `description` starts with "Use this when". An agent lists only skill keys
   that exist, and the tools it may use.
4. **To change an existing entry,** edit it and raise its `version` by one. Owners who installed
   it are then offered the update, and keep their own names and looks.
5. **Refresh the lock and test:**

   ```sh
   pnpm --filter @polvo/bundles lock
   pnpm --filter @polvo/bundles test
   ```

   A test compares each entry's content hash with `test/versions.lock.json`, so a content change
   without a version bump fails.
6. **Team lines and first-run picks** are in `content/team.json` and `content/starters.json`. The
   team shape must stay free of loops (tested).
7. **Mirror it in the web mock** if the entry shows in the Market:
   `apps/web/src/mock/fixtures/market.ts`.
8. **Keep the text plain.** Short instructions, a "When unsure:" paragraph for an agent, no real
   company or person names, no secrets, and no hard-coded memory path (the host names the memory
   folder at run time).

A plugin can ship its own bundle the same way, as data on `plugin.bundle`; the research plugin
does (`packages/plugins/research/src/bundle`).

## Add an MCP tool

Agents call tools through the engine's MCP proxy. You never register anything with the proxy
itself: you define a tool, register it with the kernel, and the proxy offers it to the runs that
were granted it.

**Copy from:** `packages/plugins/slack/src/tool.ts` for an outward tool with an approval;
`packages/web-tools/src/tools.ts` for a read tool.

1. **Define it** with `defineTool` from `@polvo/kernel`:
   - `name`: `<plugin id>_<verb>`, lower snake case;
   - `description`: the model reads this. Say when to use the tool and what comes back;
   - `input` and `output`: strict zod objects. Describe each field;
   - `effect`: `read` changes nothing, `write` changes the space's own data, `outward` leaves the
     app;
   - `credentialSlots`: the secret settings it reads, if any;
   - `untrusted: true` when the output is text from outside (a web page, a message). It then
     reaches the model as data in a marked block;
   - `estimateCost` when a call costs money, in whole micro-USD.
2. **An outward tool must define `confirm`.** It returns what the approval card says (`action`,
   `summary`, `details`) and a `binding`: exactly what will be done, as plain JSON. After the
   owner says yes, `execute` acts on `ctx.approved.binding`, not on the input. The card describes;
   `execute` does only what the card showed.
3. **`execute(input, ctx)`** returns `{ output, costMicrousd? }`. Read a secret only inside
   `ctx.secrets.use(slot, fn)`. Pass `ctx.idempotencyKey` to anything that must not happen twice.
   Use `ctx.emit` for a progress line or a card, never for a secret.
4. **Register it.**
   - In a plugin: `ctx.register.tool(tool)` inside `enable`.
   - As part of the host: a `HostContribution` in the list given to `createKernel({ host })` in
     `apps/api/src/compose.ts`. Copy `webToolsHost` in `packages/web-tools/src/host.ts` or
     `pagesHost` in `packages/pages/src/host.ts`.
5. **Grant it.** A run is offered only the tools its agent was given, in the agent editor or in a
   bundled agent's `tools` list. A tool marked `everyAgent: true` is granted to every run. It
   must be a `read` tool with no credential slots (`defineTool` refuses anything else). Only the
   two web tools are marked that way today, so talk to the maintainers before adding a third.
6. **Limit where it shows** with `surface: ["agent"]` or `["automation"]`. The default is both.
7. **Test it** with `toolConformance` from `@polvo/kernel/testing`, plus your own tests with
   `createToolContext`.

Tools that are part of the engine itself (`delegate`, `wait`, `permission`) are host tools
registered through the engine's extension point (`packages/engine/src/extension/`). `wait` and
`permission` are reserved names.

## Run a command

Nothing starts a process except through the `Launcher` of `@polvo/kernel/harness`. Only the local
launcher (`packages/kernel/src/harness/local/`) imports `node:child_process`; lint rule
`polvo/no-spawn` fails anywhere else in `apps/api/src` and `packages/**/src`.

**Copy from:** `checkCli` in `packages/plugins/claude/src/harness.ts` for a short command;
`copyAs` in `packages/engine/src/harness-login/file.ts` for `launcher.exec` with a run user.

1. **A short command whose output you read** (a `--version`, a status): `execCapture(bin, args,
   { env, timeoutMs, runAs? })`. It never rejects for a command that fails; read `ok`, `code`,
   `stdout`, `stderr` and `error`. Stdout is capped at 8 MiB.
2. **Anything else** goes to `launcher.exec(spec)` (bounded, captured) or `launcher.spawn(spec)`
   (long-lived, stdout as chunks). Take the launcher you were handed (`EngineDeps.launcher`, an
   option), else `currentLauncher()`. A spec names a `label`, the `argv`, the whole `env`, a
   `cwd` and who runs it: `HOST` for the app's own user, `runIdentity(runAs)` for a run user.
   `exec` needs a `timeoutMs`.
3. **Stopping:** a `spawn` handle's `cancel(graceMs)` stops its whole tree; `launcher.sweep`
   stops every process of a run user. Never `process.kill` a process group yourself.
4. **Test it** with `createFakeLauncher` from `@polvo/kernel/testing` (it records each spec and
   answers from your handlers), or `createLocalLauncher({ spawnFn })` to check a command line.
