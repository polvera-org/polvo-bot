# Project structure refactor plan

Status: draft revised after review, awaiting owner sign-off. No code has been moved yet.

Revised by the specs: [`project-structure/`](project-structure/README.md) turns the four steps
into sub-steps and departs from this plan in five places, each an open owner decision there
(L1, L3, M1, M2, X1): a local lint rule instead of `no-restricted-imports` blocks; seven
back-edges, not six; `market/`, `push/` and `plugins/registry.ts` stay outside `modules/`, so
step 4 no longer waits for step 2; step 2 covers every process, not only those of a run user;
two guards this plan does not have (a package table, a path-keys check). Where they differ, the
specs are newer.

The first draft split `@polvo/engine` and `@polvo/kernel` into five new packages. A review against
the code, and a read of Sandcrab itself, reduced it: **no new packages now**. The seam Sandcrab
needs is an interface, not a package, and most of the code the new packages would have held is
deleted or rewritten when Sandcrab lands. This plan does four small steps and defers the rest,
with a date or an event for each.

Paths are relative to the repository root. "Sandcrab" is the sibling repository `sandcrab`
(Rust sandbox manager); its paths are written `sandcrab:<path>`.

---

## Decisions

| # | Question | Answer | Why |
| --- | --- | --- | --- |
| 1 | Egress proxy | Keep in polvo for now. It moves to Sandcrab later | Sandcrab has no allowlist yet (`egress_restricted` is refused at spawn, `sandcrab:crates/sandcrab-core/src/policy.rs`). Polvo's proxy also carries the per-run token, the per-folder policy and the egress log. Keep `packages/engine/src/egress/` a cohesive area with no imports from other engine areas (true today), so it can be lifted out whole |
| 2 | What runs in Sandcrab | Both checks and the harness; checks first | Checks need the least (`StepRuntime` exists). The harness in a sandbox per run is what removes the uid, setpriv and nftables machinery |
| 3 | `POLVO_ISOLATION=users` | Kept through a transition, then deleted | It stays behind the `Launcher` until Sandcrab passes live on a VPS and a Mac. A short-lived implementation needs no package of its own |
| 4 | `@polvo/acp` into a `harness-kit` package | Later | About 160 files would change their imports to move code that Sandcrab deletes or rewrites (see Deferred) |
| 5 | Route file names | `modules/<domain>/<domain>.routes.ts` | Twenty-one files named `routes.ts` cannot be told apart in an editor or a search |
| 6 | `@polvo/orchestration` package | After the new roster. Only the back-edge inversion now | The roster reshapes delegation and orchestration. The inversion is useful either way |
| 7 | How polvo talks to Sandcrab | Through a TypeScript SDK that Sandcrab ships first. How that SDK reaches Sandcrab (daemon, stdio) is Sandcrab's design | Sandcrab is a Rust SDK and a one-shot CLI today. `crabd` is the daemon inside each sandbox, not a host service (see Prerequisites) |
| 8 | Firecracker | Out of scope. libkrun or Docker, decided by a spike | Firecracker workspaces are copied in at spawn and synced back at teardown; polvo's host works on a checkout during a run (`merge_child`) |

---

## What this refactor does

Four steps, each its own branch off `dev`, after `feat/acp` has merged. Each step changes its
tooling and docs itself; there is no "sync docs" step at the end.

Checks: `node scripts/checks-remote.mjs` runs the changed packages' build, lint, typecheck and
tests on the check box. No pull requests: a green branch is merged locally. Steps 1 and 2 touch
`packages/kernel`, which every package depends on, so "changed only" is close to everything there.

### Step 1: `RunNetwork` and `RunPermissions` join the kernel's service keys

- Move `packages/kernel/src/harness/run-network.ts` and `run-permissions.ts` into
  `packages/kernel/src/services.ts`, exported from `@polvo/kernel`.
- Why: `packages/plugins/research/src/tools.ts` is not a harness and imports
  `@polvo/kernel/harness` only for `RunNetwork`.
- Importers to change: `packages/engine/src/compose/index.ts`, `runs/types.ts`,
  `tools/permission.ts`; `packages/acp/src/bridge.ts`, `profile.ts`; the `plugin.ts` of the
  claude, codex and antigravity plugins; `packages/plugins/claude/src/acp-harness.ts`;
  `packages/plugins/research/src/tools.ts`.
- Docs: `packages/kernel/README.md`.
- Not verified: both files say they sit outside `services.ts` so the plugin-facing service list
  does not change. Check that `manifest.uses` and the scoped services treat the two keys as they
  do today (plugins read them with `services.maybe`) before moving them.
- Size: small. A code change, not only a move.

### Step 2: the `Launcher` interface, with today's code behind it

The one step that prepares Sandcrab. It is step B1 of `docs/plans/agent-computer.design.md`
(section 14, slice 2), without the daemon.

- New in `packages/kernel/src/harness/`: a `Launcher` with `spawn` (a long-lived process with
  stdin open; a superset of `HarnessTransport` in `duplex.ts`), `exec` (one bounded command) and
  `sweep` (stop everything of a run user). The request is an argv, an exact env, the run's
  folders, limits, who it runs as, and the network as "none" or a list of host endpoints.
- The local implementation is today's code, unchanged in behaviour: `spawnHarness`,
  `dropPrivileges`, `withProcessLimits`, `execCapture` (`proc.ts`) and `run-user-holds.ts`.
- Callers move to the interface: `run.ts` and `duplex.ts` in the same folder,
  `packages/acp/src/local.ts`, `packages/workspaces/src/proc.ts`, and in the engine
  `checks/index.ts`, `harness-login/`, `harness-install/`, `isolation/probes.ts` and
  `sandbox/slot-copy.ts`. After this step no file outside the local implementation builds a
  `setpriv` command line.
- Capabilities: the launcher says what it guarantees (runs are isolated from the app and from
  each other; the computer checks passed). `runs/autonomy.ts` and `runs/computer.ts` read that
  instead of `isolationProven` and `computerSelfTestPassed` from `isolation/`. The boot self-test
  keeps running; it becomes how the local launcher earns its capabilities.
- `StepRuntime` (`packages/engine/src/sandbox/runtime.ts`) stays as it is. Do not fold it into
  the `Launcher` yet.
- Tests: a fake launcher in `packages/kernel/src/testing/`; the existing suites must pass
  unchanged, including the isolation suites (`pnpm test:isolation` in the workspace container).
- Tooling: `ISOLATION_PATHS` in `scripts/ci-scope.mjs` already covers
  `packages/kernel/src/harness/`. Nothing moves between packages, so `scripts/test-lanes.mjs`
  and `scripts/checks.mjs` do not change.
- Docs: `docs/architecture.md` ("The harness contract"), `packages/kernel/README.md`,
  `docs/security.md` where it names `proc.ts`.
- Size: large, and the riskiest step: it touches every place a process starts as a run user.
  Split it: the interface and the harness callers first, then workspaces, then the engine sites.

### Step 3: the engine's core stops importing its product areas

`delegation/`, `orchestration/`, `proposals/`, `checks/` and `queue/` are the product layer.
Six imports point the wrong way today:

| From | To |
| --- | --- |
| `packages/engine/src/sessions/actions.ts` (lines 18, 60) | `proposals/service.js` (`createProposals`), `proposals/publish.js` |
| `sessions/actions/ctx.ts` (lines 17, 20, 21) | `checks/index.js`, `orchestration/refusals.js`, `proposals/service.js` (type) |
| `sessions/actions/pull-requests.ts` (line 19) | `proposals/publish.js` |
| `compose/index.ts` (line 35) | `proposals/index.js` (type) |

- Invert them: session actions take what they need as arguments (a proposals port, the refusal
  texts, the audit action name) from `createEngine`'s wiring. Only `delegation` and
  `orchestration` go through `engine.extend` today; `proposals` is built inside
  `sessions/actions.ts`, and that is what changes.
- Add the rule to `eslint.config.js` (a `no-restricted-imports` block per group of folders, as
  the file already does for the database drivers):
  - core areas never import the five product areas;
  - `secrets/`, `redact/`, `budget/`, `egress/` never import another engine area (true today);
  - the rule has tests in `eslint-rules/index.test.mjs` or beside the existing boundary tests.
- Docs: `packages/engine/README.md`, `docs/coding-standards.md` ("Module layout").
- Size: medium. A code change inside one package.

### Step 4: `apps/api` domain modules

Pure moves, plus the import paths they force.

```text
apps/api/src/
├── app.ts  main.ts  index.ts  deps.ts  auth.ts  logger.ts  static.ts  purge.ts
├── web-keys.ts  pages-makers.ts
├── compose.ts  compose/          # unchanged
├── config.ts   config/           # unchanged
├── http/                         # unchanged: guard, errors, sse, context, rate-limit, trusted-proxy
├── ops/                          # unchanged: the `polvo` CLI commands
├── dto/                          # unchanged and shared: map.ts, load.ts, automation.ts, proposal.ts, pending.ts
└── modules/
    ├── account/      account.routes.ts
    ├── agents/       agents.routes.ts, agent-profile.routes.ts
    ├── automations/  automations.routes.ts
    ├── children/     children.routes.ts
    ├── github/       github.routes.ts
    ├── instance/     instance.routes.ts
    ├── market/       market.routes.ts + today's market/ files
    ├── office/       office.routes.ts
    ├── pages/        pages-open.routes.ts
    ├── plugins/      plugins.routes.ts, facts.ts, registry.ts
    ├── proposals/    proposals.routes.ts
    ├── push/         push.routes.ts + today's push/ files
    ├── review/       review.routes.ts
    ├── runs/         runs.routes.ts
    ├── sessions/     sessions.routes.ts
    ├── settings/     settings.routes.ts, folders.ts
    ├── skills/       skills.routes.ts
    ├── spaces/       spaces.routes.ts
    ├── team/         team.routes.ts
    ├── threads/      threads.routes.ts
    └── work/         work.routes.ts
```

- No controller or service layer: routes are 49 to 522 lines and call packages directly. Schemas
  stay in `@polvo/shared`, because the web app shares them. `http/` keeps its name, because
  "plugins" means Polvo plugins here.
- `dto/` stays shared: `dto/map.ts` has 27 mappers used by ten route files, and modules already
  import each other (`review` uses `children`, `skills` uses `agents`, `settings` and `spaces`
  use `instance`, five routes use `market/service.ts`). Splitting it per domain is a rewrite,
  not a move.
- `compose.ts` and `config.ts` stay where they are: twenty test imports and the docs name them.
- `plugins/registry.ts` moves with its folder. The rule "no other file imports a plugin package"
  keeps its meaning; the docs name the new path.
- All of it or none: a half-moved `routes/` is worse than either layout.
- Changes with it: the registrations in `app.ts`; about 14 imports in `apps/api/test`; the
  "Route module" and "DTO mapper" rows in `docs/coding-standards.md`; the paths in
  `docs/architecture.md`, `docs/patterns.md` and `apps/api/README.md`.
- Size: medium, mechanical. Serialize after step 2 (both touch `apps/api/src/compose/harness.ts`
  or its neighbours).

`apps/web` and `apps/www` do not change. `apps/web/src` already has the feature shape:
`routes/<area>/` is a feature, `layout/` the shell, `api/` and `mock/` shared (the mock mirrors
the client, and ESLint names those paths), `state/`, `components/`, `lib/`, with `main.tsx`,
`router.tsx` and `pwa.ts` at the root.

---

## Deferred, and when

| What | When | Evidence that deferred it |
| --- | --- | --- |
| `@polvo/harness-kit` (kernel `harness/` + `@polvo/acp` + harness fakes) | After Sandcrab lands | `@polvo/kernel/testing` imports the harness helpers (`testing/fake-harness.ts`, `testing/runs.ts`, `testing/conformance/harness.ts`), so the fakes must move too: about 119 test files and 40 source files change imports. Sandcrab then deletes the privilege half of `proc.ts`, `run-user-holds.ts` and the launch half of `acp/src/local.ts`. `@polvo/kernel`'s root entry is already free of process code |
| `@polvo/proc` | Probably never | The whole `workspaces → kernel/harness` coupling is one line (`packages/workspaces/src/proc.ts:6`, three names). Step 2 replaces it with the `Launcher` |
| `@polvo/sandbox` | Decide inside the Sandcrab project | It is not the Sandcrab boundary: the machinery also lives in `kernel/src/harness/proc.ts`, about twelve files of `engine/src/runs/`, `egress/`, `acp/src/local.ts`, `workspaces/src/proc.ts`, `apps/api/src/ops/` and `deploy/workspace`. `sandbox/index.ts` throws `EngineError`; the `isolation` and `computer` tests import `runs/`, `tools/`, `secrets/` and `audit/` and could not move with it |
| `@polvo/safety` | Not planned | `secrets/`, `redact/`, `budget/`, `egress/` do import no other engine area, but only the engine and `apps/api` use them, and 45 engine files would change imports. The lint rule of step 3 gives the same guarantee. Note for any later move: they depend on `@polvo/workspaces` (`redact/patterns.ts:65`, `secrets/store.ts:30`) |
| `harness-install/`, `harness-login/` out of the engine | With `harness-kit`, if at all | Only `apps/api` calls them. `harness-login` needs `EgressProxy` (`session.ts:51`) and two helpers from `runs/` (`file.ts:27-28`) |
| `@polvo/orchestration` | After the new roster | About 10,300 of the engine's 35,300 lines. The five areas import about twenty engine internals (`sessions/writeup`, `sessions/workdir`, `tools/scope`, `core/context` and others), and 20 of their 22 test files use `packages/engine/test/support/engine.ts`. It also needs `@polvo/workspaces` and the launcher |
| Kernel `contract/` and `runtime/` folders, `services.ts` split by domain | Not planned | `runtime/` and `points/` exist already. `points/node.ts` imports `guard.ts` as a value, so `guard.ts` under `runtime/` would make the contract depend on the runtime. `services.ts` is 446 lines |
| Moving helpers out of `apps/web/src/lib/` | Not planned | Only `reloadGuard.ts` and `toasts.ts` have a single consumer area. `agents.ts`, `skills.ts`, `children.ts` and `work.ts` are used by two to nine areas |

---

## The Sandcrab seam

Three interfaces. Sandcrab implements the first two; the third is how the engine asks what it got.

| Interface | Where | Behind it today | With Sandcrab |
| --- | --- | --- | --- |
| `Launcher` (step 2) | `packages/kernel/src/harness/` | `setpriv`, `prlimit`, the `NO_USERNS` filter and run-user holds in one container, a uid per space | A sandbox per run: the run's folders mounted, the harness started inside, the three proxies reached as host endpoints |
| `StepRuntime` (exists) | `packages/engine/src/sandbox/runtime.ts` | `sandbox/netns.ts`: a network namespace per check step, as a slot uid | A sandbox per batch of steps. Milestone one of the Sandcrab project |
| Launcher capabilities (step 2) | with the `Launcher` | The boot self-test in `packages/engine/src/isolation/` | What the backend reports, plus a few probes |

**Deleted when Sandcrab lands** (after the transition of decision 3):

- the privilege code of `packages/kernel/src/harness/proc.ts`, and `run-user-holds.ts`;
- `packages/engine/src/sandbox/netns.ts`, the slot uid pool, its cleaning and quarantine;
- most of `packages/engine/src/isolation/`;
- `packages/engine/src/runs/untrusted-home.ts`, and the ownership work in `harness-state.ts`
  and `run-dir.ts`;
- conditions 1, 2, 3 and 5 of `runs/autonomy.ts` and the run-env guard: the planned cleanup of
  the autonomy and overlap guards;
- the privilege drop in `packages/workspaces/src/proc.ts`;
- `apps/api/src/ops/harness-user.ts`, `held-uids.ts`, `isolation.ts` and the pools in
  `apps/api/src/config/isolation.ts`;
- `deploy/workspace/polvo.nft`, the seccomp change for namespaces, the uid pools and the extra
  capabilities; `scripts/test-isolation.mjs`;
- slice B of `docs/plans/agent-computer.design.md` (`polvo-boxd`), which was never built.

**Stays in polvo:**

- the egress proxy (decision 1), the model proxy and the MCP tool proxy, reached from the
  sandbox through host endpoints, each still behind a per-run token;
- the credential broker (`packages/engine/src/computer/broker.ts`). Sandcrab replaces the box,
  not the broker: its `secrets` are refused at spawn today, and the broker lends per command;
- the egress log, redaction, budgets, the computer gate (`runs/computer.ts`, simpler), slot
  copies and caches of `sandbox/`, and the test database wiring.

Model-proxy routes for Codex and Antigravity are polvo work on `egress/model-proxy.ts`. Sandcrab
does not provide them.

---

## Prerequisites on the Sandcrab side

> **Status, 2026-11-26.** Sandcrab has since shipped a host server and a TypeScript SDK. Items 1
> and 2 below are met, and so is every smaller gap of item 3 except the template, which is polvo
> work. Decision 7's "a Rust SDK and a one-shot CLI today" and decision 8's spike are settled the
> same way: polvo talks to a host daemon over a Unix socket; Docker on Linux, libkrun on a Mac.
> The text below is kept as it was written. The current state, with evidence, is in
> [`sandcrab-adoption.design.md`](sandcrab-adoption.design.md).

Polvo moves to Sandcrab only after these exist. None of them is polvo work.

1. **A TypeScript SDK.** Today there is a Rust SDK (`sandcrab:crates/sandcrab-sdk`) and a CLI
   whose `run` and `tool` commands spawn a sandbox, do one thing and destroy it
   (`sandcrab:docs/cli.md`). `crabd` is the guest daemon inside each sandbox
   (`sandcrab:crates/sandcrab-guest`); it exists only after a host process has spawned that
   sandbox, and it cannot create one. A server and other-language SDKs are Phase 3 in
   `sandcrab:docs/ROADMAP.md`.
2. **Guest-to-host endpoints.** A sandbox with its network off that can still reach named host
   sockets or ports (polvo's 4421, 4422, 4423). Today tunnels go from host to guest only
   (`tunnel.open`, `sandcrab:docs/protocol.md`). Needed for the harness, and for a check step
   that installs from the registry.
3. Smaller gaps:
   - output is polled, with a 1 MiB buffer that drops the oldest bytes; `stream_event` is
     reserved and never sent;
   - no way to close a process's stdin;
   - `process_start` takes a shell string; polvo passes an argv and an exact env;
   - `/tmp` is `noexec` on the Docker backend; polvo mounts it with exec for builds;
   - mounts are registered workspaces at disjoint guest paths, and registered folders may not
     nest; polvo has a checkout per chat, so registration has to be cheap per run;
   - a template with the harness CLIs, git and the gh shim.

Maturity, for planning: version 0.1.0, three backends with passing e2e suites, no backend
reports `multi_tenant_safe` (acceptable for one owner).

---

## Mac deployment note

Sandcrab runs on an Apple Silicon Mac with the libkrun backend (microVMs on
Hypervisor.framework, live virtio-fs folders); its e2e suite passes there. Three limits:

- template images are still built with Docker;
- the helper is signed ad hoc, not notarized;
- polvo on a Mac is a Linux container in Colima or Docker Desktop (`deploy/workspace/install.sh`),
  and that container cannot use a Sandcrab on the Mac itself. A Mac deployment needs either
  polvo as a host process, or Sandcrab's Docker backend inside the VM.

On a VPS without KVM only the Docker backend works, and it needs access to the Docker engine,
which is root on the host. Both are for the backend spike (decision 8), not this refactor.

---

## Ground rules to carry into AGENTS.md

To add after sign-off, when the steps have landed:

- **API modules.** A domain is `apps/api/src/modules/<domain>/` with `<domain>.routes.ts` and
  its HTTP-only helpers. No controller or service files. DTO mappers live in `apps/api/src/dto/`,
  schemas in `@polvo/shared`.
- **Web features.** A feature is `apps/web/src/routes/<area>/` with its screens, components,
  hooks and CSS. `lib/` holds helpers used by more than one area; `api/` and `mock/` stay shared.
- **Tests** live in the package's `test/`, named `<subject>.test.ts(x)`. A test moves with the
  source it covers. A test that needs another package declares it (`scripts/cross-reads.mjs`).
- **Exports.** Other packages import `@polvo/<pkg>` or an entry listed in its `exports`. A new
  entry is a line in `exports` and in `docs/coding-standards.md`.
- **A new package needs a second consumer**, or a dependency rule that a folder cannot enforce.
  A folder with a lint rule comes first.
- **Enforcement.** Package edges are the `dependencies` in each `package.json`; edges between
  the engine's areas are the ESLint rule of step 3. A new edge is a change to one of those two,
  reviewed as such.
- **Process spawning.** Nothing starts a process as a run user except through the `Launcher`.

---

## Out of scope

- Any new package, and any package rename.
- The Sandcrab integration itself, the backend spike, and Sandcrab's TypeScript SDK.
- Removing `POLVO_ISOLATION=users`, the guard cleanup, model-proxy routes for Codex and
  Antigravity.
- The new roster and prompts, and the orchestration package.
- `apps/web`, `apps/www`, `packages/db`, `packages/ui`, the plugins' layout.
- The deploy image and `install.sh`.
