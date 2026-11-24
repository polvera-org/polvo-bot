# Codebase health audit

Step `audit-health` of `docs/plans/health-github.flow.yaml`. Author: Turing. Date: 2026-11-10. Branch `feat/audit-health`.

This is a report. It changes no code. Its findings feed the `design` step, which hands refactors and plugin-system hardening to builders.

**How it was measured.** Scratch tooling, outside the repo:
- eslint 9.39 (`complexity`, `max-depth`, `max-lines-per-function`, `max-params`, `max-lines`, `max-nested-callbacks`) through the Node API, with no type information.
- A TypeScript-compiler-API script for cognitive complexity (SonarSource rules), a module and package import graph, and Tarjan SCC cycle detection. `eslint-plugin-sonarjs` is not installed.
- A script that lists each package's public exports nobody imports (`knip`, `ts-prune` and `madge` need the network; `pnpm dlx` with offline mode fails, so they were skipped).
- `pnpm turbo run test --continue` with `TEST_DATABASE_URL` set.

Scope: `apps/*/src` and `packages/**/src`, excluding tests, `testing/`, `dist` and `vendor/`. That is 727 files, about 126k lines and 9,099 functions.

Numbers note: eslint's `complexity` also counts `?.` and default values, so it runs slightly above the script's cyclomatic count (for example 96 against 92). The tables use eslint's figure for cyclomatic complexity. "Cognitive" means self complexity, with nested functions excluded and scored on their own.

---

## Executive summary

- **The plugin kernel has no timeouts, so a single hang spreads.**
  - What happens: `load`, `enable`, `health`, `action`, disposers, `confirm`, `estimateCost`, `arm` and `channel.send` are awaited with no time limit. A hang in `enable` or a disposer holds the per-space lifecycle lock forever, which blocks every later enable, disable or reconfigure in that space, and blocks shutdown.
  - Boot opens spaces one by one with no try/catch, so one bad space stops the API from starting.
  - Errors are already isolated well. Hangs are not.
- **Least privilege does not exist yet, and some contract checks can be bypassed.**
  - Every plugin gets the global `Services`, with no space binding. It can call `Approvals.decide`, call `Tools.invoke` with `credentials: "plugin_slots"` and a forged origin, emit any kernel event for any space, and `provide` global keys.
  - `register.tool` skips the `everyAgent` and `helperKeeps` checks that only `defineTool` enforces.
  - There is no `apiVersion`, and `HARNESS_CONTRACT_VERSION` is declared but never checked.
- **The host hard-codes its first-party plugins.**
  - Adding a plugin means editing `compose.ts`, `apps/api/src/plugins/facts.ts` (which imports internals of all four plugins), the market service, the web icon map and, for Slack, `routes/settings.ts`.
  - Research bypasses the kernel and reaches the database directly (`@polvo/db/research` plus raw SQL). There is no plugin storage service, no poller, no `plugin` origin and no workspace service, which a GitHub plugin needs.
- **Complexity is concentrated in a few places.** The median function has complexity 1 and the 90th percentile 6. But 89 functions exceed 20, and 5 closure "god factories" exceed 700 lines:
  - engine `createRunner` (1,299 lines, 110 inner functions);
  - `createWorkspaces` (1,189);
  - automations `createRunner` (914);
  - `createAutomations` (772);
  - `createThreads` (628).

  The worst single functions are `validateGraph` (cyclomatic 96, cognitive 164, with a near-copy of 89 in the web mock), the tool pipeline `run` (77 / 109), `WelcomeFlow` (88) and `ThreadFrame` (85).
- **The structure is sound.** There are 0 package cycles and 0 runtime module cycles (1,874 edges). Dependencies flow `apps → engine/automations/pages → kernel/db`. Web imports only `shared` and `ui`. There are 2,576 tests. Under turbo's parallel run, 2,571 pass and 5 fail (web 1, `www` 4); all 5 pass when re-run alone, so they are load-flaky (H-26). There is no coverage tooling (`@vitest/coverage-v8` is absent), and there are no tests for hangs, leaks or `arm` failures.

---

## 1. Numbers

### 1.1 Size and distribution per package (eslint)

`cx` means eslint complexity, and `cx>10` and `cx>20` count the functions over each limit. `fn-lines` is the longest function in lines, without blank or comment lines. `file-lines` is the longest file. `cog p90` and `cog max` are cognitive complexity from the script.

| package | src files | LOC | fns | cx max | cx>10 | cx>20 | cog p90 | cog max | max-depth | fn-lines max | params max | file-lines max |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| apps/api | 39 | 7,222 | 781 | 29 | 33 | 8 | 6 | 32 | 4 | 536 | 7 | 752 |
| apps/web | 259 | 47,689 | 4,085 | 89 | 156 | 43 | 4 | 160 | 4 | 593 | 8 | 2,377 |
| apps/www | 11 | 2,861 | 143 | 16 | 4 | 0 | 4 | 14 | 2 | 112 | 4 | 584 |
| automations | 18 | 5,147 | 421 | 96 | 17 | 3 | 6 | 164 | 5 | 832 | 8 | 960 |
| bundles | 5 | 373 | 36 | 11 | 1 | 0 | 5 | 27 | 3 | 69 | 4 | 92 |
| db | 29 | 6,126 | 450 | 16 | 3 | 0 | 2 | 20 | 3 | 53 | 5 | 877 |
| engine | 63 | 11,107 | 897 | 77 | 47 | 16 | 6 | 109 | 4 | 1,226 | 5 | 1,473 |
| kernel | 37 | 6,562 | 213 | 19 | 8 | 0 | 5 | 24 | 3 | 489 | 6 | 566 |
| pages | 21 | 3,640 | 322 | 38 | 16 | 5 | 7 | 78 | 5 | 274 | 7 | 383 |
| router | 4 | 612 | 27 | 17 | 2 | 0 | 14 | 29 | 4 | 105 | 4 | 197 |
| shared | 20 | 3,395 | 75 | 18 | 1 | 0 | 6 | 20 | 3 | 38 | 3 | 512 |
| site-kit | 8 | 938 | 79 | 26 | 6 | 3 | 11 | 31 | 3 | 116 | 4 | 255 |
| ui | 162 | 11,377 | 578 | 44 | 39 | 5 | 6 | 49 | 3 | 223 | 8 | 1,370 |
| web-tools | 4 | 447 | 30 | 18 | 3 | 0 | 9 | 16 | 2 | 131 | 5 | 272 |
| workspaces | 8 | 2,357 | 171 | 18 | 12 | 0 | 7 | 19 | 4 | 1,046 | 6 | 1,221 |
| plugin-claude | 9 | 1,559 | 106 | 30 | 6 | 1 | 8 | 27 | 3 | 123 | 3 | 313 |
| plugin-cursor | 9 | 1,417 | 105 | 18 | 3 | 0 | 5 | 20 | 5 | 142 | 3 | 315 |
| plugin-research | 26 | 5,546 | 467 | 40 | 24 | 4 | 7 | 55 | 5 | 121 | 5 | 442 |
| plugin-slack | 13 | 2,124 | 113 | 33 | 6 | 1 | 7 | 32 | 3 | 409 | 5 | 533 |
| **all** | 727 | ~126k | 9,099 | 96 | 387 | 89 | 5 | 164 | 5 | 1,226 | 8 | 2,377 |

How many functions exceed each limit (eslint):

| rule | >limit counts |
|---|---|
| complexity | >10: 387, >15: 179, >20: 89, >30: 29, >40: 11, >60: 5 |
| cognitive (script) | >15: 200, >30: 45 |
| max-lines-per-function | >80: 189, >150: 64, >300: 21, >600: 4 |
| max-params | >4: 33, >5: 15, >6: 7 |
| max-depth | >3: 46, >4: 6 |
| max-nested-callbacks | >3: 2, >4: 0 |
| max-lines (file) | >300: 82, >500: 33, >800: 8, >1200: 4 |

### 1.2 Top 25 functions

The list is ranked by cognitive complexity. `cx` is eslint complexity, and `lines` counts raw lines.

| # | cog | cx | lines | location | function |
|---|---|---|---|---|---|
| 1 | 164 | 96 | 345 | packages/automations/src/graph/validate.ts:145 | validateGraph |
| 2 | 160 | 89 | 339 | apps/web/src/mock/domains/automations-validate.ts:355 | validateGraph (mock copy) |
| 3 | 118 | 88 | 648 | apps/web/src/routes/auth/Welcome.tsx:119 | WelcomeFlow |
| 4 | 109 | 77 | 259 | packages/engine/src/tools/pipeline.ts:92 | run (tool pipeline) |
| 5 | 78 | 34 | 75 | packages/pages/src/markup.ts:116 | htmlStartTags |
| 6 | 73 | 85 | 626 | apps/web/src/routes/chat/ThreadScreen.tsx:166 | ThreadFrame |
| 7 | 69 | 43 | 222 | apps/web/src/routes/chat/PageCard.tsx:22 | PageCard |
| 8 | 67 | 37 | 124 | packages/pages/src/tar.ts:261 | readTar |
| 9 | 64 | 35 | 70 | packages/pages/src/markup.ts:258 | scanXml |
| 10 | 63 | 41 | 208 | packages/engine/src/runs/runner.ts:1186 | finalize |
| 11 | 55 | 30 | 88 | packages/plugins/research/src/stages/cluster.ts:124 | clusterItems |
| 12 | 53 | 27 | 157 | packages/automations/src/runner/runner.ts:521 | withSpaceTx callback (node step) |
| 13 | 49 | 30 | 52 | apps/web/src/mock/domains/plugins.ts:330 | validate |
| 14 | 49 | 37 | 138 | packages/engine/src/threads/service.ts:384 | nextSegment |
| 15 | 49 | 44 | 185 | packages/ui/src/components/PolvoCharacter/engine.ts:1384 | polvoFrame |
| 16 | 48 | 39 | 621 | apps/web/src/routes/automations/editor/Editor.tsx:105 | Editor |
| 17 | 48 | 26 | 98 | packages/pages/src/validate.ts:48 | validateEntries |
| 18 | 47 | 22 | 177 | apps/web/src/routes/automations/editor/Settings.tsx:42 | SettingsSheet |
| 19 | 47 | 40 | 526 | apps/web/src/routes/skills/editor/EditorForm.tsx:64 | EditorForm |
| 20 | 47 | 34 | 103 | packages/engine/src/runs/runner.ts:1026 | onEvent |
| 21 | 45 | 34 | 93 | apps/web/src/mock/domains/automations-validate.ts:110 | checkValue |
| 22 | 44 | 35 | 81 | packages/ui/src/components/PolvoCharacter/runtime.ts:211 | advancePolvo |
| 23 | 41 | 34 | 282 | packages/engine/src/runs/runner.ts:392 | startInSession |
| 24 | 40 | 46 | 157 | apps/web/src/routes/chat/run.ts:159 | applyRunEvent |
| 25 | 40 | 39 | 197 | packages/engine/src/runs/runner.ts:822 | execute |

### 1.3 Closure "god factories"

These are functions over 280 lines that return an object of methods. Their own complexity is low, but they hold many inner functions.

| lines | location | inner fns (named) | Σ cyclomatic | hottest inner fns |
|---|---|---|---|---|
| 1,299 | packages/engine/src/runs/runner.ts:281 `createRunner` | 110 (38) | 400 | finalize 63, onEvent 47, startInSession 41 |
| 1,189 | packages/workspaces/src/workspaces.ts:203 `createWorkspaces` | 96 (51) | 249 | listStale 16, saveAttachment 16 |
| 914 | packages/automations/src/runner/runner.ts:175 `createRunner` | 85 (39) | 282 | node-step tx 53, wake 21 |
| 772 | packages/automations/src/automations.ts:263 `createAutomations` | 115 (56) | 242 | flat (max 8) |
| 628 | packages/engine/src/threads/service.ts:171 `createThreads` | 72 (26) | 215 | nextSegment 49 |
| 585 | apps/api/src/market/service.ts:263 `createMarket` | 75 (28) | 231 | installAgent 18 |
| 542 | packages/kernel/src/runtime/kernel.ts:90 `createKernel` | 77 (48) | 176 | load 24 |
| 451 | packages/engine/src/delegation/delegation.ts:133 `createDelegation` | 46 (25) | 108 | onEvent 15 |
| 433 | packages/engine/src/sessions/actions.ts:96 `createSessionActions` | 43 (21) | 115 | executeApproved 22 |
| 429 | packages/plugins/slack/src/plugin.ts:154 `createSlackPlugin` | 29 (22) | 100 | action 17 |
| 377 | packages/engine/src/approvals/service.ts:128 `createApprovals` | 44 (27) | 152 | threadOf 21 |
| 360 | packages/engine/src/tools/proxy.ts:100 `createToolProxy` | 30 (16) | 98 | handle 20 |

`apps/api/src/compose.ts` (715 lines) mixes three things:
- `compose()` itself (217 lines);
- business logic: `installPluginBundleDeps` (98 lines of database writes, line 358) and `ensureHarnessUser` (line 464);
- plugin-specific probing: `createHarnessProbe` (line 294) builds Claude and Cursor harnesses directly.

### 1.4 Files over 500 lines (raw lines, non-test)

These are 47 files. The production hot spots, excluding mocks, fixtures and goldens:

| lines | file |
|---|---|
| 1,633 | packages/ui/src/components/PolvoCharacter/engine.ts |
| 1,590 | packages/engine/src/runs/runner.ts |
| 1,415 | packages/workspaces/src/workspaces.ts |
| 1,088 | packages/automations/src/runner/runner.ts |
| 1,058 | packages/db/src/schema/tenant.ts (schema; acceptable; removed since: the migrations define the tables) |
| 1,034 | packages/automations/src/automations.ts |
| 880 / 865 / 852 / 801 | apps/web/src/routes/chat/cards.tsx, auth/Welcome.tsx, automations/editor/Editor.tsx, chat/ThreadScreen.tsx |
| 847 | apps/api/src/market/service.ts |
| 798 | packages/engine/src/threads/service.ts |
| 715 | apps/api/src/compose.ts |
| 708 | packages/shared/src/automations.ts |
| 684 | apps/web/src/routes/settings/CredentialsSettings.tsx |
| 631 | packages/kernel/src/runtime/kernel.ts |
| 611 | packages/automations/src/nodes/actions.ts |
| 585 | packages/plugins/slack/src/plugin.ts |
| 583 | packages/engine/src/delegation/delegation.ts |
| 575 | packages/automations/src/graph/validate.ts |
| 530 | packages/engine/src/sessions/actions.ts |
| 504 | packages/engine/src/approvals/service.ts |

Mock, fixture and golden files over 500 lines: `apps/web/src/mock/fixtures/automations-catalog.ts` (2,387), `apps/web/test/automation-validation.golden.ts` (1,367), `mock/fixtures/market.ts` (1,014), `mock/scripts.ts` (839), `mock/domains/{market,automations,threads,automations-validate,chat,plugins,automations-run}.ts` (512 to 799) and `kernel/src/testing/{fake-services,fake-harness}.ts` (715, 546).

### 1.5 Package graph

Actual imports, with counts of import sites in non-test source. There are 0 package-level cycles. At module level, 0 runtime cycles were found across 1,874 relative import edges (type-only imports excluded).

```
api        → shared 38, db 38, kernel 23, engine 13, automations 7, pages 6, router 4, bundles 4,
             plugin-research 4, plugin-slack 3, plugin-claude 2, plugin-cursor 2, web-tools 2, workspaces 1
engine     → kernel 46, db 38, workspaces 11
automations→ kernel 12, db 4
pages      → kernel 6, db 1
plugin-*   → kernel (claude 9, cursor 9, slack 5, research 9)
plugin-research → db/research 7 (subpath), db 1, web-tools 1     ← layering violation (H-07)
bundles, web-tools → kernel
web        → ui 132, shared 88          www → ui 9
kernel, db, shared, router, workspaces, ui → (no @polvo deps)
```

The intended layering holds:
- `kernel` imports only `zod` and Node built-ins;
- the UI never imports `db` or `engine`;
- no package imports an app.

The violations:
- `plugin-research` imports `@polvo/db/research` and `withSpaceDb`, so a plugin owns tables inside the core `db` package and reaches the database outside the kernel.
- `apps/api` imports plugin internals for facts and the market (H-06).

Declared but unused in `src` (hygiene):
- `api → site-kit`
- `pages → site-kit`
- `site-kit → ui`
- `plugin-research → automations` (a devDependency, so acceptable)

### 1.6 Unused public exports

This is approximate. It lists names exported from each package's entry point that no other package (source, tests or scripts) imports. In-package use doesn't count.

| entry | exports | unused outside the package |
|---|---|---|
| @polvo/engine | 252 | 231 |
| @polvo/ui | 341 | 257 |
| @polvo/shared | 457 | 157 |
| @polvo/automations | 111 | 103 |
| @polvo/kernel | 191 | 75 |
| @polvo/pages | 83 | 71 |
| @polvo/db/research | 73 | 50 |
| plugin-claude, cursor, slack, research | 46, 48, 48, 32 | 41, 45, 43, 26 |
| @polvo/site-kit (CLI-only) | 29 | 29 |
| total | 1,895 | 1,268 (67%) |

`export *` barrels expose internals. For example, each plugin exports about 45 names, while the host uses 2 to 5 of them. Plugins also export both `claudePlugin` and `createClaudePlugin`, and the second is unused outside the package. `@polvo/db` is namespace-imported, so it was skipped.

### 1.7 Tests

`pnpm turbo run test --continue --env-mode=loose` with `TEST_DATABASE_URL` set. (`TEST_DATABASE_URL` is not in turbo's `globalPassThroughEnv`; in the default strict mode, API database tests could silently lose it. See H-26.)

| package | files | tests | result |
|---|---|---|---|
| api (unit + contract) | 7 | 49 | pass |
| api e2e | 17 | 141 | pass |
| web | 43 | 609 | 1 fail under parallel load, passes alone: `onboarding.test.tsx` "keyboard alone, at phone width" (focus assertion) |
| www | 4 | 107 | 4 fail under parallel load (5 s timeouts), pass alone: `App.test.tsx` demo and diagram tests time out at 5 s under parallel load |
| engine | 26 | 244 | pass |
| automations | 10 | 159 | pass |
| kernel | 5 | 155 | pass |
| ui | 57 | 428 | pass |
| research, claude, cursor, slack | 4, 5, 4, 6 | 121, 78, 81, 66 | pass |
| pages, db, workspaces, bundles, site-kit, router, web-tools, shared | 7, 8, 4, 3, 1, 1, 1, 1 | 72, 58, 60, 79, 16, 19, 18, 16 | pass |

Line coverage was not measured: `@vitest/coverage-v8` isn't installed, and installing it needs the network. Every `src` module is reached through some test's import closure. That is a weak signal because of the barrels. Gaps in critical paths, found by searching the tests:
- **Kernel:** no test for a hanging `load`, `enable`, `health`, `action` or disposer (no timeouts exist to test). No test that a second space's `enable` survives a plugin that calls `services.provide` in `enable`. No leak test.
- **Engine tool pipeline:** the execute timeout (`pipeline.ts:265-307`) is exercised only through automations (`runner.test.ts`). No test covers `confirm()` or `estimateCost()` throwing or hanging inside the engine, or a caller passing `credentials: "plugin_slots"`.
- **Automations triggers:** no test where `arm()` throws or hangs (`triggers/manager.ts:165`).
- **Boot:** no test where one space fails to open (`compose.ts:656`).
- **Conformance** (`kernel/src/testing/conformance/plugin.ts`) checks the manifest, provides against registrations, a disable/enable round trip, two-space isolation and that health answers. It doesn't check: timers, listeners and handles left after disable; reconfigure; that every declared action runs; health within a deadline; `apiVersion`; or name prefixes enforced by the kernel.

---

## 2. Findings

Each finding is rated for value (`V`), risk (`R`) and effort (`E`) on high/medium/low (H/M/L) or small/medium/large (S/M/L).

### Plugin system

**H-01 · No timeouts on plugin lifecycle calls · `packages/kernel/src/runtime/kernel.ts:288,443,586,604,257` · V H · R M · E M**

- **What's wrong:** `enable`, `load`, `health`, `action` and each disposer are awaited without a time limit.
  - `enable` and the disposers run inside `locked()` (`kernel.ts:125`), the per-space promise chain. One hang freezes every lifecycle change in that space: settings saves, enable, disable, and `closeSpace` during shutdown (`compose.ts` `stop` → `kernel.dispose`).
  - `load` hangs boot.
  - `health` is called inline by HTTP routes (`routes/plugins.ts:115`, `routes/agents.ts:106`), so a hanging check hangs the request.
- **Change:** add a kernel `guard(pluginId, op, ms, fn)` that applies an `AbortSignal` and a timeout, with per-operation defaults (for example `load` 10 s, `enable` 15 s, `health` 5 s, `action` 30 s, `dispose` 5 s). After a timeout:
  - mark the slot `error` with "timed out after N s";
  - dispose the half-built scope;
  - release the lock.

  A late resolution after the timeout must be ignored and its registrations disposed (`scope.disposed` already refuses new registrations).

**H-02 · Plugin callbacks outside the kernel are not bounded · `engine/src/tools/pipeline.ts:168,190`; `automations/src/triggers/manager.ts:165`; `engine/src/intake/index.ts:79`; `kernel/src/points/node.ts:356`; `api/src/routes/agents.ts:113` · V H · R M · E M**

- **What's wrong:** only `tool.execute` and node `run` and `resume` have timeouts. These are unbounded:
  - `tool.confirm()` and `estimateCost()`, run before the approval;
  - trigger `arm()`, awaited in a loop at space open and on automation save;
  - `channel.send` and `update`, used for reply mirroring and the `channelSendNode`;
  - `harness.models()`, called in the agents route.

  A slow Slack call stalls the intake reply path, and a hung `arm` stalls `automations.openSpace`.
- **Change:** route every plugin callback through the H-01 `guard`. Most of them already handle errors, so they only need the timeout.

**H-03 · One bad space or plugin blocks boot · `apps/api/src/compose.ts:656`; `kernel/src/runtime/kernel.ts:478` · V H · R L · E S**

- **What's wrong:** `for (const space of active) await deps.spaces.open(space)` has no try/catch, so if any space fails to open, `compose()` rejects and the whole API stays down. A throwing host-part `enable` (`kernel.ts:478`) is fatal by design. But `engine.openSpace` and `automations.openSpace` (recovery and arming) are also fatal to every other space.
- **Change:** catch each space separately, log, mark the space degraded (health endpoint), keep booting, and retry on first request.

**H-04 · No "degraded" state from runtime failures · `kernel/src/types.ts:59`; `kernel/src/runtime/kernel.ts:562` · V H · R L · E M**

- **What's wrong:** `PluginStatus` knows only `enabled`, an `error` from enable or load, and the last cached `health`. When a tool, node, channel or event handler of a plugin keeps failing, nothing records it against the plugin. The event bus logs handler errors with no plugin id (`events.ts:37`). The owner sees "ok" until somebody presses "check".
- **Change:** add a per-slot failure ledger (`lastError`, `failures` in a window, `degradedSince`), fed by the guard, the tool pipeline, the node runner, intake and the event wrapper (`spaceEvents` knows the scope). Expose `status: ok | degraded | error` and show it on the plugins page. Don't auto-disable.

**H-05 · Plugins reach everything; least privilege is not enforced · `kernel/src/runtime/kernel.ts:219-220,433`; `kernel/src/runtime/events.ts:66`; `engine/src/tools/pipeline.ts:153`; `engine/src/secrets/store.ts:277` · V H · R M · E M**

- **What's wrong:** `ctx.services` is the process-wide registry, with only `provide` tracked. Any plugin can:
  - `get(Approvals).decide(...)`: approve its own outward action;
  - `get(Tools).invoke(anySpace, { grants: { tools: [...], credentials: "plugin_slots" }, origin: forged })`: run another plugin's tools with that plugin's credential slots (the outward approval gate still applies);
  - `get(Runs).start` and `get(Sessions).post` in **any** space, because each method takes a `SpaceRef` argument that isn't checked against `ctx.space`;
  - `ctx.events.emit` any event with any `spaceId` (`approval.resolved`, `plugin.disabled`), which spoofs notifications other code reacts to.

  `HostContext.env` is filtered well (`compose.ts:238`). Secrets are scoped to (space, plugin).
- **Change:**
  - Add a manifest field `uses: { services, secrets, hosts, events }`.
  - Give each scope a proxy: undeclared `get` → audit row (`plugin.undeclared_service`) and, behind a flag, refuse.
  - Bind service calls to `ctx.space`, or reject a foreign `space.id`.
  - Restrict `emit` to the plugin's own declared events, with `spaceId` forced to the scope's.
  - Never let a non-host caller pass `plugin_slots`.
  - Don't hand `Approvals.decide` to plugins at all (split `ApprovalService` into a request side and a decide side).
  - The docs say plainly that all of this is advisory and in-process.

**H-06 · The host hard-codes its first-party plugins · `apps/api/src/compose.ts:64-67,294,607`; `apps/api/src/plugins/facts.ts:7-11`; `apps/api/src/market/service.ts:36`; `apps/api/src/routes/settings.ts:265`; `apps/web/src/routes/plugins/model.tsx:49-52`; `packages/engine/src/core/context.ts:81` · V H · R L · E M**

- **What's wrong:** the facts shown for a plugin that is off (its abilities, needs, contributions and setup guide) are written in the API from plugin internals (`CLAUDE_MODELS`, `buildContributions`, `createSlackPostTool`, `slackAppManifest`). The market imports research `listings`, the harness probe builds Claude and Cursor directly, `settings.ts` special-cases `slack`, the web keeps an icon map by id, and the engine defaults `permissionHarnesses: ["claude"]`. A new plugin, such as GitHub, touches about 6 host files.
- **Change:** move this data into the plugin.
  - Static facts go in the manifest: `abilities`, `needs`, `icon`, `setupGuide`, `listings`, and `contributes` as declarations that are inert while the plugin is off.
  - The harness probe becomes `plugin.health` or a harness `probe` reached through the registry.
  - One `plugins.ts` list in `apps/api`, and nothing else names a plugin.

**H-07 · Research reaches the database directly · `packages/plugins/research/src/store/db.ts:5`; `research/src/stages/{collect,cluster,score,enrich,corroborate,dossier}.ts`; `research/src/tools.ts:20`; `packages/db/src/schema/*research*` · V M · R M · E L**

- **What's wrong:**
  - The plugin imports `@polvo/db/research` (73 exports) and runs raw SQL through `withSpaceDb`. Its tables live in the core `db` package and its migrations.
  - A disabled plugin's tables stay, and any plugin could do the same.
  - The kernel can't scope it.
- **Change, short term:** add a kernel `PluginStore` service scoped to (space, plugin), backed by key-value data plus JSON documents. That covers GitHub's cursors and seen-PR state.
- **Change, long term:** add plugin-owned migrations under a `plugin_<id>_*` prefix, run by the host. Research moves when it's cheap. Until then, document it as a sanctioned exception.

**H-08 · Registration validation is weaker than `define*` · `kernel/src/runtime/kernel.ts:222-234` vs `kernel/src/points/tool.ts:70-83`, `points/node.ts` (`defineNode`) · V H · R L · E S**

- **What's wrong:** `register.tool` checks only the name pattern and `outward ⇒ confirm`. A plugin that builds a `ToolDef` without `defineTool` can register `everyAgent: true` on a write tool with credential slots, which grants it to every agent. It can also register `helperKeeps` with slots, which bypasses DEL-4. Other gaps:
  - `input` and `output` are not checked to be Zod types;
  - a `channel` isn't checked for `update` being present exactly when `capabilities.edit` is set;
  - a `harness` isn't checked against `harnessCapabilitiesSchema`;
  - the tool `<plugin>_` and node `<plugin>.` prefixes are checked only by conformance, so plugin A can take plugin B's name first.
- **Change:** move every `define*` invariant into shared `check*` functions, called by both `define*` and `register.*`, and enforce the prefixes in the kernel.

**H-09 · No API versioning · `kernel/src/plugin.ts:26-43`; `kernel/src/points/harness.ts:5`; `runtime/kernel.ts:61` · V H · R M (breaking) · E S**

- **What's wrong:**
  - `manifest.version` is any non-empty string.
  - There is no `apiVersion`.
  - `HARNESS_CONTRACT_VERSION = 2` is exported and never read.
  - `validateManifest` is hand-written. It doesn't check `requires` ids, the type of `defaultEnabled`, or semver.
- **Change:** move to a Zod `manifestSchema` with `apiVersion: 1` (required) and semver `version`. Add `KERNEL_API_VERSIONS = [1]` and refuse others with `invalid_manifest`. Check `harness.contractVersion` at registration. Update the four plugins in the same step (per the plan).

**H-10 · Services a plugin provides in `enable` are global · `kernel/src/runtime/kernel.ts:219`; `runtime/services.ts:8` · V M · R L · E S**

- **What's wrong:** `SpaceContext.services.provide` writes to the process-wide map. The second space that enables the same plugin gets `ServiceTaken`, and its `enable` fails. That is latent today (no plugin does this) and is tested only for a single space (`kernel.test.ts:622`).
- **Change:** remove `provide` from `SpaceContext` (process-wide services belong in `load`), or key per-space services by `space.id`.

**H-11 · No kernel-owned background work · `packages/plugins/slack/src/hub.ts:85-153,240`; `slack/src/client.ts:57` · V H · R L · E M**

- **What's wrong:** plugins hand-roll timers (Slack's reconnect and hello timers, and sleeps) and must remember `onDispose`. Nothing stops a raw `setInterval` from outliving a scope. There is no single-flight, jitter or backoff helper, and health doesn't show poller state. GitHub polling needs all of these.
- **Change:** add `ctx.jobs.every({ id, everyMs, jitter, backoff: { baseMs, maxMs }, run(signal) })` and `ctx.jobs.once(...)`. Each job is single-flight per (space, plugin, id), aborted and awaited on dispose, and reports `lastOkAt`, `lastError` and `nextAt` into H-04 status. Add a lint rule banning `setInterval` and `setTimeout` in `packages/plugins/*/src` outside an allowlist.

**H-12 · Lifecycle races in the throwaway context · `kernel/src/runtime/kernel.ts:319-336,573-608` · V M · R L · E S**

- **What's wrong:** `health` and `action` run outside `locked()`. Against a live scope, a concurrent `reconfigure` can dispose `ctx` mid-call, and `register`, `onDispose` or `services` then throw `scope_disposed`. For a plugin that is off, each call builds a throwaway scope whose `ctx.register` really registers into a non-live scope. The cached `slot.health` can be written after a disable.
- **Change:** take the lock for the scope snapshot only, or keep a generation counter and drop stale results. Give the throwaway context a no-op `register` that throws a clear error.

**H-13 · The conformance suite misses the robustness checks · `kernel/src/testing/conformance/plugin.ts:64-161` · V H · R L · E M**

- **Missing checks:**
  - nothing left behind after N enable/disable/reconfigure cycles: `process.getActiveResourcesInfo()` counts, event-bus listener counts and registry counts;
  - every declared action runs and returns `{ok, message}` within its deadline;
  - health answers within its deadline;
  - kernel-enforced prefixes;
  - `apiVersion`;
  - declared `uses` against actual service calls (spy proxy);
  - `enable` that is idempotent across reconfigure.
- **Change:** add these to `pluginConformance`. Add kernel tests with fixture plugins that hang or throw in each hook.

**H-14 · Writing a new plugin is harder than it should be (GitHub as the example) · V H · R L · E (sum of the above)**

The concrete gaps, for a plugin that polls, starts harness runs and raises approvals:
1. No poller, which H-11 fixes.
2. No state storage, so it would need a migration in `@polvo/db` (H-07).
3. `Origin` has no `plugin` kind (`kernel/src/services.ts:20`). Runs and approvals started by the plugin would have to pose as an `automation` or `owner`, which breaks audit and budget attribution. Add `{ kind: "plugin"; pluginId; ref }`.
4. No workspace service. Clone, checkout, diff and the open-PR code live in `@polvo/workspaces` (`remote.ts`), which only the engine reaches. Add a `Workspaces` service key, or move the GitHub remote code into the plugin behind a narrow service.
5. No inbound HTTP or webhook extension point, so it can only poll. That is fine for v1, and the gap is worth naming.
6. Host edits from H-06 (about 6 files).
7. No authoring guide or template package. `plugin-slack` is the best example, but its `plugin.ts` is 585 lines.

### Structure and abstractions

**H-15 · Engine `createRunner` is a 1,299-line closure · `packages/engine/src/runs/runner.ts:281` · V H · R M · E L**

- **What's wrong:** 110 inner functions share mutable closure state. `finalize` (cognitive 63, line 1186), `onEvent` (47, line 1026), `startInSession` (41, line 392) and `execute` (40, line 822) are the most changed and least testable units in the engine. This file is the run state machine.
- **Change:** split along existing seams into `runs/start.ts`, `runs/events.ts`, `runs/finalize.ts` and `runs/execute.ts`. They share an explicit `RunnerCore` object, which holds the deps and the maps that are now in the closure. The public `Runner` stays the same.

**H-16 · `tools/pipeline.ts` `run` has complexity 77 / cognitive 109 · `packages/engine/src/tools/pipeline.ts:92-350` · V H · R M · E M**

- **What's wrong:** the security-critical path is one 259-line function with 8 numbered steps: lookup, grants, validate, budget, approval, execute, output and record. H-02 needs to add timeouts to `confirm` and `estimate`.
- **Change:** make each numbered step a named function that returns `ToolOutcome | Continue`. `run` becomes a fold over the steps. This is behaviour-preserving, and the existing engine tests (244) cover it.

**H-17 · Duplicated graph validator, web against automations · `apps/web/src/mock/domains/automations-validate.ts:355` (696 lines) vs `packages/automations/src/graph/validate.ts:145` (575 lines) · V M · R L · E M**

- **What's wrong:** two validators of about 340 lines each (cyclomatic 89 and 96) must agree, and a 1,367-line golden file (`apps/web/test/automation-validation.golden.ts`) exists to keep them aligned.
- **Change:** move the pure graph rules into a browser-safe module (`@polvo/shared/automations-graph`, or an `@polvo/automations/graph` subpath with no database imports). Have both use it, and drop the mock copy. Then split `validateGraph` into a rule table (`[code, check(node, ctx)]`).


**H-18 · `createWorkspaces` is a 1,189-line closure · `packages/workspaces/src/workspaces.ts:203` · V M · R M · E L**

51 named inner functions cover mirrors, checkouts, diff, commit, push, attachments and stale listing. Each one is moderate (max cognitive 16). The size alone is the problem: 51 operations in one scope, plus GitHub PR code in `remote.ts` that the GitHub plugin will want.
- **Change:** split into `mirror.ts`, `checkout.ts`, `diff.ts`, `commit.ts`, `push.ts` and `attachments.ts`, sharing a `WsCore` (locks, options, the `git` runner). Keep the `Workspaces` interface.

**H-19 · Automations runner closure · `packages/automations/src/runner/runner.ts:175` (914 lines); node step at `:521` (cognitive 53) · V M · R M · E M**

- **Change:** extract the per-node step (`withSpaceTx` callback) into `step.ts` with `applyResult`, `wake` and `retry`. The node policy and timeout logic go in one place.

**H-20 · The composition root holds business logic · `apps/api/src/compose.ts:358` `installPluginBundleDeps` (98 lines of database writes), `:464` `ensureHarnessUser`, `:294` `createHarnessProbe` · V M · R L · E S**

- **Change:** `installPluginBundleDeps` → `market/service.ts` (it already owns catalog installs). `ensureHarnessUser` → `engine` or `ops`. The harness probe → the registry (H-06). After this, `compose.ts` contains only wiring.

**H-21 · Duplicated helpers across packages · V M · R L · E S**

- **Harness adapters:** `resolveBin`, `runPath`, `deepCheck`, `outsideDenies`, `SENSITIVE_HOME`, `closeOpenTools`, `createStreamState` and `toolSummary` are near-identical in `plugins/claude/src/{harness,args,stream}.ts` and `plugins/cursor/src/{harness,permissions,stream}.ts`. Move them to `@polvo/kernel/harness`.
- **Sensitive paths:** `isSensitivePath` has two lists: `engine/src/redact/patterns.ts:79` (directories plus 12 basename patterns) and `workspaces/src/paths.ts:83` (7 basename patterns). They are combined with OR (`workspaces.ts:215`), and they drift. Keep one list, owned by `workspaces` or `shared`.
- **Constants:** `RUN_STATES` and `END_REASONS` are defined 3 times (`db/schema/tenant.ts`, `kernel/points/harness.ts`, `shared/run-events.ts`). `SETPRIV_BIN` is defined twice (`kernel/harness/proc.ts:14`, `workspaces/proc.ts:13`). `DiffStat` is defined twice (`kernel/types.ts:71`, `workspaces.ts`).
- **Small helpers:** `usdToMicrousd` (router, web-tools), `clip` (5 copies) and `FetchLike` (11 declarations).

**H-22 · Inconsistent error-to-text handling and silent catches · V M · R L · E S**

- **What's wrong:** four idioms exist for turning an error into text: `errorMessage` (kernel, 24 uses), `errorText` (automations and research, 38), `redactor.redactError` (51) and inline `instanceof Error ? e.message` (24 sites). There are also 178 empty `catch {}` blocks and 72 `.catch(() => undefined)` calls in source:
  - web 67;
  - engine 41;
  - api 33;
  - research 24;
  - workspaces 18.

  Some are deliberate (best-effort reactions). Many hide failures that H-04 needs to count.

  There are 15 error classes across 8 packages with no common base. `apps/api/src/http/errors.ts` maps them by `code`, which works.
- **Change:**
  - Use one `errorMessage` (kernel) everywhere outside the engine, and `redactError` where the text might hold a secret.
  - Ban an empty `catch` without a comment (lint: `no-empty` with `allowEmptyCatch: false`, as a warning).
  - Add a `KernelError`-style `code` base for the plugin-facing errors.

**H-23 · Barrel exports are too wide · section 1.6 · V L · R L · E S**

67% of public exports are unused outside their package. The plugins export about 45 names each, so every internal becomes part of the API surface, which makes the H-09 versioning harder.
- **Change:** each plugin's `index.ts` exports only the plugin factory, the id, and what the host truly needs (until H-06 removes that need). Move test helpers to `./testing`.

**H-24 · Big UI components · `apps/web/src/routes/auth/Welcome.tsx:119` (cyclomatic 88, 648 lines), `chat/ThreadScreen.tsx:166` (85, 626), `automations/editor/Editor.tsx:105` (39, 621), `skills/editor/EditorForm.tsx:64` (40, 526), `chat/PageCard.tsx:22` (43) · V M · R L · E M**

- **Change:** turn the steps and panels into child components, and move state into reducers (`useReducer` with a pure reducer, testable without the DOM). The flaky `onboarding.test.tsx` focus test touches `WelcomeFlow`.

**H-25 · The `pages` parsers are complex but security-relevant · `packages/pages/src/markup.ts:116` (cognitive 78), `:258` (64); `tar.ts:261` (67); `validate.ts:48` (48) · V M · R H · E M**

These are hand-written HTML, XML and tar scanners on the publish path. Their complexity is inherent to what they parse. Refactoring them carries security risk for little gain.
- **Change:** don't refactor this round. Add property and fuzz tests first, then reconsider. Mark the files with an eslint override.

**H-26 · Test harness hygiene · `turbo.json:3`; `apps/www/test/App.test.tsx:219`; `apps/web/test/onboarding.test.tsx` · V M · R L · E S**

- **What's wrong:**
  - `TEST_DATABASE_URL` is not in turbo's pass-through env. In the default strict env mode, `turbo run test` can drop it, and API database tests then run without it.
  - Five UI tests fail under turbo's parallel run and pass alone: four `www` demo tests that hit the 5 s default timeout, and one web focus assertion. A red `pnpm check` that goes green on rerun teaches people to ignore red.
  - There is no coverage tool.
- **Change:**
  - Add `TEST_DATABASE_URL` to `tasks.test.env`, or to `globalPassThroughEnv`.
  - Give the `www` demo tests fake timers or an explicit timeout.
  - Make the focus test wait for focus (`await waitFor(...)`).
  - Propose adding `@vitest/coverage-v8` (a new dev dependency, which needs approval) and reporting coverage for `kernel`, `engine/tools` and `engine/runs`.

---

## 3. Proposed lint ratchet

The goal is that nothing gets worse while the build stays unblocked.
- **Tier A** is a warning everywhere, at the target limit.
- **Tier B** is an error only in packages that already meet the target today.

The counts come from this audit's eslint run, so every Tier B entry passes today.

```js
// eslint.config.js: append (no type info needed)
const TARGET = {
  complexity: ["warn", 20],                                   // 89 fns over today
  "max-depth": ["warn", 4],                                    // 6 over
  "max-lines-per-function": ["warn", { max: 150, skipBlankLines: true, skipComments: true }], // 64 over
  "max-params": ["warn", 5],                                   // 15 over
  "max-lines": ["warn", { max: 500, skipBlankLines: true, skipComments: true }],            // 33 files over
  "max-nested-callbacks": ["warn", 4],                         // 0 over
  "no-empty": ["warn", { allowEmptyCatch: false }],            // 178 sites; comment the deliberate ones
};
export const healthRatchet = [
  { files: ["apps/*/src/**/*.{ts,tsx}", "packages/**/src/**/*.{ts,tsx}"], rules: TARGET },
  // Tier B, errors where the code already meets the target:
  { files: ["packages/{kernel,db,shared,router,web-tools,workspaces,bundles}/src/**/*.ts",
            "packages/plugins/cursor/src/**/*.ts", "apps/www/src/**/*.{ts,tsx}"],
    rules: { complexity: ["error", 20] } },
  { files: ["packages/{db,shared,router,web-tools,bundles,site-kit}/src/**/*.ts",
            "packages/plugins/{claude,cursor,research}/src/**/*.ts", "apps/www/src/**/*.{ts,tsx}"],
    rules: { "max-lines-per-function": ["error", { max: 150, skipBlankLines: true, skipComments: true }] } },
  { files: ["packages/{bundles,router,shared,site-kit,web-tools,engine,db}/src/**/*.ts",
            "packages/plugins/*/src/**/*.ts", "apps/www/src/**/*.{ts,tsx}"],
    rules: { "max-params": ["error", 5] } },
  { files: ["apps/**/src/**/*.{ts,tsx}", "packages/{kernel,db,shared,router,web-tools,workspaces,bundles,engine,ui,site-kit}/src/**/*.ts",
            "packages/plugins/{claude,slack}/src/**/*.ts"],
    rules: { "max-depth": ["error", 4] } },
  { files: ["packages/{bundles,router,web-tools,pages,site-kit}/src/**/*.ts", "packages/plugins/*/src/**/*.ts"],
    rules: { "max-lines": ["error", { max: 600, skipBlankLines: true, skipComments: true }] } },
  // Plugins: no hand-rolled timers once ctx.jobs exists (H-11). Warn for now.
  { files: ["packages/plugins/*/src/**/*.ts"],
    rules: { "no-restricted-globals": ["warn", { name: "setInterval", message: "Use ctx.jobs (H-11)." }] } },
  // Security parsers: exempt until fuzz tests exist (H-25).
  { files: ["packages/pages/src/{markup,tar,validate}.ts"], rules: { complexity: "off" } },
];
```

Each Tier B entry was checked against the per-package maxima in 1.1:
- complexity ≤ 20 in kernel (19), db, shared, router, web-tools, workspaces, bundles, cursor and www;
- function length ≤ 150 in db, shared, router, web-tools, bundles, site-kit, claude, cursor, research and www;
- max-params ≤ 5 everywhere listed;
- max-depth ≤ 4 everywhere listed (automations, pages, cursor and research have 5, so they're excluded);
- file length ≤ 600 in the listed packages.

Cognitive complexity has no eslint rule without `eslint-plugin-sonarjs`, which would be a new dependency and needs approval. Until then, run the scratch script in CI as a report with no gate.

**Ratchet rule:** when a refactor brings a package under a target, move that package's glob into Tier B in the same PR.

---

## 4. Ranked refactor list for this round

These keep behaviour unchanged, are ranked by value against risk, and are ordered so that plugin hardening lands on cleaner code.

| rank | item | finding | V | R | E | why now |
|---|---|---|---|---|---|---|
| 1 | Split `pipeline.ts` `run` into named steps | H-16 | H | M | M | H-02 timeouts for `confirm`/`estimate` slot in cleanly; security path |
| 2 | Merge `define*` checks into `register.*` and enforce prefixes | H-08 | H | L | S | closes the `everyAgent` bypass; needed before the GitHub plugin |
| 3 | Move business logic out of `compose.ts` | H-20 | M | L | S | prerequisite for H-06; makes boot isolation (H-03) a 10-line change |
| 4 | Shared harness helpers into `@polvo/kernel/harness`; one `isSensitivePath`; one set of run-state constants | H-21 | M | L | S | removes drift in safety lists |
| 5 | Split engine `createRunner` into start, events, finalize and execute | H-15 | H | M | L | largest hot spot; 244 engine tests guard it |
| 6 | One graph validator shared by web and automations; rule-table `validateGraph` | H-17 | M | L | M | removes 700 duplicated lines and the golden-sync burden |
| 7 | Split `createWorkspaces` into modules | H-18 | M | M | L | GitHub code (`remote.ts`) becomes liftable for the plugin |
| 8 | Extract the automations runner node step | H-19 | M | M | M | node policy and timeout logic in one place |
| 9 | Error-text helper unified; comment or log empty catches | H-22 | M | L | S | feeds the H-04 failure ledger |
| 10 | Trim plugin barrels to factory, id and facts | H-23 | L | L | S | shrinks the surface before `apiVersion` freezes it |

Deferred: H-24 (UI components) goes to its own UI round, and H-25 (`pages` parsers) waits for fuzz tests.

---

## 5. Plugin-system hardening list

This is the input for the design step. It maps to the plan's minimum bar, items 1 to 7.

| # | change | bar item | findings | where |
|---|---|---|---|---|
| P-01 | `guard(pluginId, op, ms, fn)`: timeout, `AbortSignal`, error boundary; used for `load`, `enable`, `health`, `action` and disposers; the lock is released on timeout; late results are disposed | 1 | H-01 | kernel/runtime/kernel.ts |
| P-02 | The same guard around `confirm`, `estimateCost`, `arm`, `channel.send`/`update`, `harness.models`/`probe` and event handlers in plugin scopes | 1 | H-02 | engine/tools/pipeline.ts, automations/triggers/manager.ts, engine/intake, kernel/points/node.ts, api/routes/agents.ts |
| P-03 | Per-slot failure ledger → `status: ok, degraded or error` with reason, `lastError` and counts; shown in the UI | 1 | H-04 | kernel/types.ts, runtime, api plugins DTO, web plugins page |
| P-04 | Boot isolation: per-space try/catch at boot; per-plugin `load` timeout; a degraded space shows on health | 1 | H-03 | api/compose.ts:656 |
| P-05 | Zod `manifestSchema` with `apiVersion` (required), semver `version`, valid `requires` ids; `KERNEL_API_VERSIONS`; harness `contractVersion` checked; all 4 plugins updated in the same step | 2 | H-09 | kernel/plugin.ts, runtime/kernel.ts:61 |
| P-06 | Shared `check*` used by `define*` and `register.*`; Zod type checks; channel `edit`⇔`update`; harness capabilities schema; kernel-enforced `<id>_` and `<id>.` prefixes | 2 | H-08 | kernel/points/*, runtime/kernel.ts:222 |
| P-07 | Lock or generation counter for `health` and `action`; inert `register` on the throwaway context; no `provide` from `SpaceContext` | 3 | H-10, H-12 | runtime/kernel.ts:319, services.ts |
| P-08 | Manifest `uses: {services, secrets, hosts, events}`; per-scope service proxy (audit undeclared, optional refuse); space-bound service calls; `emit` scoped; no `plugin_slots` from non-host callers; split `Approvals` into request and decide; docs: "advisory, not a sandbox" | 4 | H-05 | kernel/runtime, engine/tools/pipeline.ts, engine/approvals |
| P-09 | `ctx.jobs.every` and `ctx.jobs.once`: interval, jitter, exponential backoff, single-flight per (space, plugin, id), aborted and awaited on dispose, state in status; Slack hub and research move only if cheap | 5 | H-11 | kernel (new `runtime/jobs.ts`), plugin.ts |
| P-10 | `PluginStore` service (key-value and JSON per space and plugin) as the sanctioned state API; research's direct database access documented as an exception | 4, 5 | H-07 | kernel/services.ts, engine impl, db |
| P-11 | `Origin` gains `{ kind: "plugin", pluginId, ref }`; audit and budget attribute it | 4 | H-14 | kernel/services.ts:20, engine |
| P-12 | Conformance additions: leak check (active resources, listeners, registry) after N enable/disable/reconfigure cycles; every action runs; health deadline; prefixes; `apiVersion`; `uses` spy. Kernel tests with hang and throw fixture plugins for every hook | 6 | H-13 | kernel/testing/conformance/plugin.ts, kernel/test |
| P-13 | Manifest-declared facts (`abilities`, `needs`, `icon`, `setupGuide`, `listings`, static `contributes`); one host plugin list; remove `facts.ts` imports, the `settings.ts` Slack special case and the web icon map | 7 | H-06 | api/plugins/facts.ts, compose.ts, market, web plugins model |
| P-14 | Authoring guide `docs/plugins/writing-a-plugin.md` plus a minimal `packages/plugins/_template` that passes conformance; GitHub is the first consumer | 7 | H-14 | docs, packages/plugins |
| P-15 | `Workspaces` capability for plugins (a narrow service for clone, checkout, diff and PR), or GitHub remote code moved behind the GitHub plugin | (GitHub) | H-14, H-18 | workspaces/remote.ts, kernel/services.ts |

Suggested order: P-05 and P-06 first (the breaking contract change, done once), then P-01 to P-04, then P-07 to P-11, then P-12 (which proves all of them), then P-13 to P-15 together with the GitHub plugin.
