# Spec 03: `apps/api` modules, the ground rules, and path-keyed tooling

Status: draft for owner sign-off. Nothing has moved. No build, lint or test was run for this
spec; every path and line number was read from the tree of `plan/project-structure`
(`origin/dev` with the ACP work).

Base: step 4 and "Ground rules to carry into AGENTS.md" of
[project-structure.design.md](../project-structure.design.md). The engine's import rules are in
`02-engine-boundaries.spec.md`; this spec only points at it. `README.md` in this folder has the
order of all sub-steps across the three specs.

Paths are relative to the repository root unless they start with `src/` or `test/`, which are
relative to `apps/api/`.

---

## Goal

1. Every API route file lives at `apps/api/src/modules/<domain>/<name>.routes.ts`. `src/routes/`
   is gone.
2. One written rule says where a new route, mapper or helper goes, and a test fails when it is
   broken.
3. The rules for the API, the web app, tests and packages are short text in `AGENTS.md` and
   `docs/coding-standards.md`.
4. A guard fails when a path written into a script, the lint config or `turbo.json` matches no
   file. It serves steps 1 to 3 as well.

## Non-goals

- No behaviour change: the same routes, the same guard flags, the same responses.
- No controller or service layer, no per-module schema files, no `index.ts` per module.
- No rename of `http/`, `dto/`, `compose.ts`, `config.ts`, `main.ts` or `ops/`.
- No move in `apps/web` or `apps/www`. No new package.
- No rename of the exported route functions (`skillRoutes`, `agentRoutes`): docs and tests name
  them.
- No edit to `docs/plans/`, `docs/research/`, `docs/design/`, `docs/reviews/` or `CHANGELOG.md`:
  they are history and keep the old paths.

---

## Current state

`apps/api/src` has 22 route files in `src/routes/` (49 to 534 lines), each exporting one
`<name>Routes(app: ZApp, ctx: RouteContext): void`. `src/app.ts` imports all 22 and calls them in
a fixed order (lines 158 to 179), then registers `pagesRoutes` from `@polvo/pages` and the static
files.

Route files are not only routes. Other files import helpers out of them:

| Helper | Defined in | Imported by |
| --- | --- | --- |
| `spaceRefOf` | `src/routes/instance.ts:108` | `src/compose.ts:79`, `src/purge.ts:44`, `src/push/notices.ts:20`, `src/routes/settings.ts:47` |
| `createSpace` (uses `slugify`) | `src/routes/instance.ts:116` | `src/routes/spaces.ts:10` |
| `assistFailure` | `src/routes/agents.ts:63` | `src/routes/skills.ts:17` |
| `childDto` | `src/routes/children.ts:18` | `src/routes/review.ts:24` |
| `loadAgentDto`, `programOptions` | `src/routes/agents.ts:34`, `:144` | `src/routes/agentProfile.ts:34` |

The folders beside `routes/` are of two kinds:

| Folder | Imported by | Kind |
| --- | --- | --- |
| `src/market/` (6 files) | `app.ts`, `compose.ts`, `index.ts`, and the agents, instance, skills and plugins routes | host service |
| `src/push/` (5 files) | `config.ts`, `config/vapid.ts`, `deps.ts`, `compose.ts`, `ops/cli.ts`, and the push routes | host service |
| `src/plugins/registry.ts` | `compose.ts`, `compose/harness.ts`, and the github, review and plugins routes | host wiring |
| `src/plugins/facts.ts` | the plugins routes only | route helper |
| `src/settings/folders.ts` | the settings routes only | route helper |

Tests are all in `apps/api/test/` (`contract/`, `e2e/`, `isolation/`, `support/`, `fixtures/`
and 45 test files at the top). They import `src` 75 times; 6 of those name a file that moves (see
"Tests"). `test/kernel-registry.test.ts:33` also reads the folder `src/routes` from disk.

`app.polvoRoutes` (`src/app.ts:128-142`) already lists every route with its guard flags.
`test/auth.test.ts:138` uses it. Nothing pins the list.

---

## The rule

One sentence decides every case:

> A module holds its route files and what only those route files use. Anything a second module,
> `compose/`, `config/` or `ops/` needs is host code and lives outside `modules/`.

So `market/`, `push/` and `plugins/registry.ts` **stay where they are**, and `facts.ts` and
`folders.ts` move into their modules. This departs from the tree in the design, which put the
market and push services and the registry inside `modules/`. The reasons:

- With the services inside modules, `config.ts` would import `modules/push/webpush.js`, four
  modules would import `modules/market/service.js`, and three would import
  `modules/plugins/registry.js`. "Modules may import each other, but only some files" cannot be
  checked by a simple test. "A module never imports another module" can.
- It is the rule the web app already has: `routes/<area>/` for one area, `lib/` for what two
  areas share.
- It is the smaller move: 24 files, not 36. The 15 references to `plugins/registry.ts` in docs,
  READMEs, tests and package comments stay true, `src/index.ts` does not change, and 6 test imports change
  instead of about 23.

The cost: `src/push/` and `src/modules/push/` both exist (and the same for `market` and
`plugins`). The rule tells them apart: the module is the HTTP surface, the folder at the top is
the service the host builds at boot. This is decision 1 for the owner.

### What a module folder may contain

- One or more route files, `<name>.routes.ts`. The first is `<domain>.routes.ts`. A second one is
  named for its sub-resource (`agent-profile.routes.ts` in `agents/`).
- Each route file exports exactly one `<name>Routes(app: ZApp, ctx: RouteContext): void` and may
  export helpers for its own module and for tests.
- Helper files that only this module's route files import (`folders.ts`, `facts.ts`), with their
  types.

### What it may not contain

- An import from another module. A file in `modules/a/` never imports `modules/b/`.
- Anything imported from outside `modules/`, except by `src/app.ts`. Tests may import any file.
- `index.ts`, `*.controller.ts`, `*.service.ts`, `*.schema.ts`.
- A row-to-DTO mapper: those are in `src/dto/`. A zod wire shape: those are in `@polvo/shared`.
- Logic that outlives the request or that a package should own. Routes stay thin: validate,
  call, map, answer (`docs/coding-standards.md`, "Routes and services").

### Where a file goes when a second consumer appears

| It is | It goes to |
| --- | --- |
| Fastify plumbing or an error mapping (`ApiError`, guards, SSE, rate limits) | `src/http/` |
| A row or view mapped to a DTO | `src/dto/` (`map.ts`, or `<domain>.ts` beside it, as `proposal.ts`) |
| Anything else the host needs | a file or folder at `src/` named for what it does (`market/`, `push/`, `spaces.ts`, `purge.ts`) |
| Logic with no HTTP in it that a package could own | the package |

### What a domain is

A domain is a resource family the owner would name, and it matches the web client file
`apps/web/src/api/<domain>.ts` where one exists. A new route joins the module that owns its
resource. A new module is for a new resource family, not for a new URL prefix: `settings` serves
`/api/workspaces`, `/api/credentials` and `/api/budget` today, and that is fine.

### The five cross-imports, decided

| Import today | Decision | Why |
| --- | --- | --- |
| `review` → `children` (`childDto`) | Move `childDto` to new `src/dto/child.ts` | It is a mapper. The standards already say mappers live in `src/dto/` and nowhere else. `dto/proposal.ts` is the precedent for a small file per domain; `map.ts` is 551 lines |
| `skills` → `agents` (`assistFailure`) | Move to `src/http/errors.ts` | It maps a failed writing-help call to an `ApiError`. Both callers throw it at once |
| `settings`, `spaces` → `instance` (`spaceRefOf`, `createSpace`) and `compose.ts`, `purge.ts`, `push/notices.ts` → `instance` (`spaceRefOf`) | Move `spaceRefOf`, `slugify` and `createSpace` to new `src/spaces.ts` | Boot, purge and push use `spaceRefOf` with no request at all. Today the composition root imports a route file to get it |
| agents, instance, skills, plugins routes → `market/service.ts` | Allowed, no change | `market/` is host code, built in `createApp` and handed to routes as `ctx.market` |
| github, review, plugins routes → `plugins/registry.ts` | Allowed, no change | The registry is the one file that may import a plugin package; routes get the GitHub service keys through it |
| `agentProfile` → `agents` (`loadAgentDto`, `programOptions`) | Allowed: same module after the move | Both serve `/api/agents` |

Revised after cross-check, not decided: `routes/review.ts:32,42` exports two mappers
(`reviewDto`, `queueEntryDto`) and stays as it is, while the rule below says a module holds no
mapper. No test checks that line of the rule. Either they move to `src/dto/` in 4.1 with
`childDto`, or the rule says "a mapper a second file needs". Listed for the owner in `README.md`.

`src/purge.ts` has one importer in `src` (the account routes) and stays at the top: it deletes a
space or the whole install on disk, with no HTTP in it, five test imports name it, and the
design's tree keeps it. The rule is applied to new files and to the moves listed here,
not used to pull more existing files into modules.

### Registration

- Explicit, in `src/app.ts`: one import and one call per route file, in today's order. No
  autoload. Reasons: no new dependency, the list can be searched, a missing file is a compile
  error, and the order of hooks stays visible.
- A route function stays a plain synchronous function called with `(z, ctx)`. It does not become
  a Fastify plugin: `app.register` would give each module its own encapsulation scope, which is a
  behaviour change.
- The layout test (below) fails if a `*.routes.ts` file exists that `app.ts` does not import, so
  a module cannot be written and never served.

### The check: `apps/api/test/module-layout.test.ts`

A new test that reads `src/` from disk, the way `test/kernel-registry.test.ts` already does for
plugin imports. It asserts:

1. `src/routes/` does not exist.
2. Every folder in `src/modules/` holds at least one `*.routes.ts`, and every `*.routes.ts` in
   `src/` is at `src/modules/<domain>/`.
3. Every `*.routes.ts` is imported by `src/app.ts` and has exactly one
   `export function <name>Routes(`.
4. For every `.ts` file in `src/`, each relative import is resolved with `path.resolve`. If it
   lands in `src/modules/<b>/`, the importing file is `src/app.ts` or is itself in
   `src/modules/<b>/`.
5. Every file name under `src/` matches `^[a-z0-9]+(-[a-z0-9]+)*(\.routes)?\.ts$`.
6. `ALLOWED`, an array of `{ from, to, why }` at the top of the file, lists exceptions to 4. It
   starts empty.

Why a test and not ESLint: the rule needs the import resolved to a folder, which
`no-restricted-imports` patterns do poorly, and a second block that sets that rule for
`apps/api` files would replace the database driver ban for them (see the tooling checklist). The
repository already checks the plugin-import rule this way.

---

## Move map

`git mv` only. 24 files move, 2 are new (from sub-step 4.1), everything else stays.

### Moves

| Current path (`apps/api/src/`) | Target path (`apps/api/src/`) | Why |
| --- | --- | --- |
| `routes/account.ts` | `modules/account/account.routes.ts` | |
| `routes/agents.ts` | `modules/agents/agents.routes.ts` | |
| `routes/agentProfile.ts` | `modules/agents/agent-profile.routes.ts` | Serves `/api/agents/:id/profile` and imports `agents`; kebab-case |
| `routes/automations.ts` | `modules/automations/automations.routes.ts` | |
| `routes/children.ts` | `modules/children/children.routes.ts` | |
| `routes/github.ts` | `modules/github/github.routes.ts` | `/api/plugins/github/*`, with its own web client file |
| `routes/instance.ts` | `modules/instance/instance.routes.ts` | |
| `routes/market.ts` | `modules/market/market.routes.ts` | The HTTP surface of `src/market/` |
| `routes/office.ts` | `modules/office/office.routes.ts` | |
| `routes/pages-open.ts` | `modules/pages/pages-open.routes.ts` | The one pages route the API owns; the rest is `pagesRoutes` in `@polvo/pages`. The folder is `pages` so a later pages route has a home |
| `routes/plugins.ts` | `modules/plugins/plugins.routes.ts` | |
| `routes/proposals.ts` | `modules/proposals/proposals.routes.ts` | |
| `routes/push.ts` | `modules/push/push.routes.ts` | The HTTP surface of `src/push/` |
| `routes/review.ts` | `modules/review/review.routes.ts` | |
| `routes/runs.ts` | `modules/runs/runs.routes.ts` | |
| `routes/sessions.ts` | `modules/sessions/sessions.routes.ts` | |
| `routes/settings.ts` | `modules/settings/settings.routes.ts` | |
| `routes/skills.ts` | `modules/skills/skills.routes.ts` | |
| `routes/spaces.ts` | `modules/spaces/spaces.routes.ts` | |
| `routes/team.ts` | `modules/team/team.routes.ts` | |
| `routes/threads.ts` | `modules/threads/threads.routes.ts` | |
| `routes/work.ts` | `modules/work/work.routes.ts` | |
| `settings/folders.ts` | `modules/settings/folders.ts` | Only the settings routes import it |
| `plugins/facts.ts` | `modules/plugins/facts.ts` | Only the plugins routes import it |

### New files (sub-step 4.1)

| File | Holds | From |
| --- | --- | --- |
| `spaces.ts` | `spaceRefOf`, `slugify`, `createSpace` | `routes/instance.ts:99-137` |
| `dto/child.ts` | `childDto` | `routes/children.ts:17-25` |

`assistFailure` moves into the existing `http/errors.ts`.

### Stays

| Path (`apps/api/src/`) | Why it stays |
| --- | --- |
| `app.ts`, `main.ts`, `index.ts`, `deps.ts`, `auth.ts`, `logger.ts`, `static.ts` | Wiring. `main.ts` is named by `deploy/workspace/Dockerfile:72`, `entrypoint.sh:234`, `compose.dev.yaml:36`, `.github/workflows/image.yml:272`, `scripts/dev-stack.mjs:458` and two `package.json` scripts |
| `compose.ts`, `compose/` (5 files) | Decided. `API_VERSION` is read from `compose.ts` by `image.yml:112`, `install.sh:941-945`, `deploy/workspace/polvo:545`, `release-assets.sh:35` |
| `config.ts`, `config/` (6 files) | Decided. `test/config.test.ts:368` reads the folder from disk |
| `http/` (6 files) | Decided |
| `dto/` (`map.ts`, `load.ts`, `automation.ts`, `proposal.ts`, `pending.ts`) | Decided: shared mappers |
| `ops/` (5 files) | The `polvo` CLI; `bin/polvo.mjs` imports `dist/ops/cli.js` and `dist/ops/env-file.js`, and `eslint.config.js:113` names `ops/cli.ts` |
| `market/` (6 files) | Host service (the rule above) |
| `push/` (5 files) | Host service (the rule above) |
| `plugins/registry.ts` | Host wiring: `compose.ts` and `compose/harness.ts` build from it |
| `purge.ts`, `web-keys.ts`, `pages-makers.ts` | Host code with one importer each (`account` routes, `compose.ts`, `app.ts`); see the note on `purge.ts` above |

After the move `src/settings/` is gone and `src/plugins/` holds `registry.ts` alone.

---

## Tests

Tests stay in `apps/api/test/`. No test file moves or is renamed.

- Not beside the source: `tsconfig.build.json` compiles all of `src` into `dist`, vitest collects
  `test/**/*.test.ts`, and `scripts/test-lanes.mjs:24`, `scripts/test-isolation.mjs:63` and
  `ISOLATION_PATHS` in `scripts/ci-scope.mjs:59` are keyed to `test/isolation/`.
- Not mirrored into `test/modules/<domain>/`: most files test a behaviour across routes
  (`chat.test.ts`, `autonomy.test.ts`, `lead.test.ts`), not one route file. The per-domain file
  already exists and is the rule from now on: **a module's routes are covered by
  `test/contract/<domain>.test.ts`**; a helper's unit test is `test/<subject>.test.ts`.
- `test/contract/agentProfile.test.ts` keeps its name: it is named after the web client file it
  loads (`api/agentProfile.ts`).
- `support/` and `fixtures/` do not change. One fixture is added: `test/fixtures/route-table.txt`.

Rewrites forced by the move (sub-step 4.2):

| File | Line | Change |
| --- | --- | --- |
| `test/office.test.ts` | 13 | `../src/routes/office.js` → `../src/modules/office/office.routes.js` |
| `test/rate-limit.test.ts` | 5 | `../src/routes/instance.js` → `../src/modules/instance/instance.routes.js` |
| `test/folders.test.ts` | 8 | `../src/routes/agents.js` → `../src/modules/agents/agents.routes.js` |
| `test/folders.test.ts` | 61, 72, 84 | `../src/settings/folders.js` → `../src/modules/settings/folders.js` |
| `test/kernel-registry.test.ts` | 33 | `path.join(SRC, "routes")` → `path.join(SRC, "modules")`. It throws `ENOENT` if forgotten |

The other 69 test imports (`config.js` 15, `compose.js` 5, `purge.js` 5, `push/*` 12,
`plugins/registry.js` 4, `ops/*` 11, and the rest) do not change.

---

## One move or domain by domain

**One branch, one merge, the move itself in one commit.** Not domain by domain.

- A half-moved tree has two homes for a route for as long as it lasts, and the layout test
  cannot be switched on until the last domain lands.
- Every sub-step would edit the import block of `src/app.ts`, so parallel domain branches collide
  on the same 22 lines.
- The move is small: 24 renames and about 150 changed import lines. Splitting it buys nothing a
  reviewer needs.
- Git follows a rename when the content is mostly the same. Each file changes only its import
  lines, so `git log --follow` and `git blame -M` keep working. A commit that moved and edited
  logic together would lose that.

What is split out is what is **not** a move: pinning the route table (before), pulling shared
helpers out of route files (before), and the docs (after).

### Sub-steps

Branch `refactor/api-modules` off `dev`. Each sub-step is one commit and one step check:
`node scripts/checks-remote.mjs --scope step --ref HEAD --base origin/dev`, then
`node scripts/checks-remote.mjs result <run-id> --wait`.

#### 4.0 Pin the route table

- **Changes.** New `test/route-table.test.ts`: start the world as `test/auth.test.ts` does, map
  `w.app.polvoRoutes` to one line per route (`METHOD url public|private space|no-space
  redirect|-`), sort, and `expect(text).toMatchFileSnapshot("./fixtures/route-table.txt")`.
  Commit the fixture it writes.
- **Docs.** One line in `docs/patterns.md`, "Add an API route", step 9: a new route changes
  `test/fixtures/route-table.txt` (`vitest -u`).
- **Acceptance.** The test passes on the check box. The fixture has more than 60 lines and
  includes `/health`, the `/api/pages/*` routes of `@polvo/pages` and `/api/pages/open/*`.
- **Not verified.** That vitest on the check box fails on a mismatch instead of rewriting the
  file. It does so without `-u`; confirm by changing one line of the fixture once.

The test stays after the refactor. It costs one `-u` per new route and shows the API surface in
every diff.

#### 4.1 Shared helpers leave the route files

A small code move in the old layout, so the move in 4.2 creates no module-to-module import.

- **Changes.**
  - New `src/spaces.ts` with `slugify`, `spaceRefOf` and `createSpace`, cut from
    `src/routes/instance.ts`. Signatures unchanged (`createSpace` keeps `ctx: RouteContext`).
    Importers: `src/routes/instance.ts`, `src/routes/spaces.ts`, `src/routes/settings.ts`,
    `src/compose.ts:79`, `src/purge.ts:44`, `src/push/notices.ts:20`.
  - `assistFailure` cut from `src/routes/agents.ts` into `src/http/errors.ts`. Importers:
    `src/routes/agents.ts`, `src/routes/skills.ts`.
  - New `src/dto/child.ts` with `childDto`, cut from `src/routes/children.ts`. Importers:
    `src/routes/children.ts`, `src/routes/review.ts`.
- **Tests.** No test imports any of the five names from a route file, so no test changes. The
  whole API suite must pass unchanged.
- **Acceptance.**
  - `git grep -nE 'from "(\./|\.\./)routes/' -- apps/api/src ':!apps/api/src/app.ts'` prints
    nothing.
  - `git grep -nE 'from "\./[a-zA-Z-]+\.js"' -- apps/api/src/routes` prints one line:
    `agentProfile.ts` importing `./agents.js`.
  - `test/fixtures/route-table.txt` is unchanged.

#### 4.2 The move

- **Changes, in this order.**
  1. The 24 `git mv` of the move map.
  2. In every file under `src/modules/`: `from "../` becomes `from "../../`. Then three fixes by
     hand: `agent-profile.routes.ts` imports `./agents.routes.js`; `settings.routes.ts` imports
     `./folders.js`; `plugins.routes.ts` imports `./facts.js` (and `../../plugins/registry.js`).
     `folders.ts` and `facts.ts` have no relative imports.
  3. `src/app.ts`: the 22 import lines. The 22 calls and their order do not change.
  4. The test rewrites in the table above.
  5. New `test/module-layout.test.ts`.
  6. Comments in `apps/api` that name an old path: `src/plugins/registry.ts:45`,
     `plugins.routes.ts:4`, `proposals.routes.ts:4`, and the title of the test at
     `test/kernel-registry.test.ts:32`.
- **Not in this commit.** No renamed symbol, no reordered import, no reformatting, no fix of a
  lint warning, no edit to a line that is not an import, a path string or a comment naming a
  path.
- **Acceptance.**
  - `test ! -e apps/api/src/routes && test ! -e apps/api/src/settings`.
  - `git diff -M --name-status HEAD~1 -- apps/api/src` shows 24 lines starting with `R` and two
    with `M` (`app.ts`, `plugins/registry.ts`). No `A`, no `D`.
  - `git diff HEAD~1 -- apps/api/test/fixtures/route-table.txt` is empty, and
    `test/route-table.test.ts` passes: the route table is identical.
  - `git diff -M HEAD~1 -- apps/api/src | grep -E '^[+-]' | grep -vE '^(\+\+\+|---)' | grep -vE 'from "|import\("|^[+-]\s*(//|\*)'`
    prints nothing: only import lines and comments changed.
  - `test/module-layout.test.ts`, `test/kernel-registry.test.ts`, the contract suites
    (`test/contract/`) and the e2e suites pass on the check box, on SQLite in the step check.
  - After the build, `ls apps/api/dist/modules/*/*.routes.js | wc -l` prints 22.

#### 4.3 Docs and ground rules

- **Changes.** The doc edits listed under "Docs to change" and the text under "Ground rules".
- **Acceptance.**
  `git grep -nE 'apps/api/src/(routes|settings)/|(src|\.\.)/plugins/facts|routes/[a-zA-Z-]+\.ts' -- . ':!docs/plans' ':!docs/research' ':!docs/design' ':!docs/reviews' ':!CHANGELOG.md' ':!apps/web' ':!apps/www'`
  prints nothing.
- **Cost to know.** Two of the edits are comments in `packages/plugins/claude/src/plugin.ts:184`
  and `packages/plugins/github/src/plugin.ts:4`, and two are READMEs under `packages/`. The scope
  script counts those packages as changed, so their tests run in this step's check.

#### After the last sub-step

`node scripts/checks-remote.mjs --scope full --ref refactor/api-modules --base origin/dev`, then
a local merge into `dev`.

### Order against steps 1 to 3

With `market/`, `push/` and `registry.ts` staying, this step touches one line of `src/compose.ts`,
`src/purge.ts` and `src/push/notices.ts` and does not touch `src/compose/harness.ts`. It no
longer needs to wait for step 2. It can run beside steps 1 and 2 in its own worktree.

Revised after cross-check: not beside all of step 3. Sub-step D of
`02-engine-boundaries.spec.md` edits `src/routes/proposals.ts:38` and `src/routes/review.ts:71`
(they stop reading `engine.proposals`), and 4.1 edits `routes/review.ts` as well. 4.2 and D run
one after the other, in either order; the later one uses the paths the earlier one left. Steps
2a, 2c and 2e of `01-launcher.spec.md` edit other lines of `src/compose.ts` (and 2c may touch
`src/purge.ts`); git merges those, and this branch merges `dev` before its full check.

The other shared
files are the docs: `AGENTS.md`, `docs/coding-standards.md` and `docs/architecture.md` are also
edited by steps 1 to 3, so the docs commit (4.3) merges after whichever of them is open, with a
merge, not a rebase.

Do not start 4.2 while another branch has open work in `apps/api/src/routes/`. A branch that
adds a file there after the move fails `test/module-layout.test.ts`, which is the intended
signal.

### Docs to change (4.3)

The review counted 36 references for the design's tree. With the registry, `market/` and `push/`
staying, 11 existing lines in 8 files name a moved path. With the new text:

| File | Lines | Change |
| --- | --- | --- |
| `docs/coding-standards.md` | 85 | The "Route module" row (text below) |
| `docs/coding-standards.md` | 56-77, 98-99, 219, 244-258 | Text below |
| `docs/patterns.md` | 25, 37, 59, and steps 3, 5 | `modules/skills/skills.routes.ts`, `modules/<domain>/<domain>.routes.ts`, `modules/runs/runs.routes.ts`; one sentence on helpers |
| `docs/architecture.md` | 39 or 170 | One sentence: routes are in `apps/api/src/modules/<domain>/` |
| `docs/orchestration.md` | 623 | The five route paths |
| `docs/writing-a-plugin.md` | 97, 319 | `modules/github/github.routes.ts` |
| `packages/engine/README.md` | 1084 | `modules/children/children.routes.ts`, `modules/review/review.routes.ts` |
| `packages/workspaces/README.md` | 137 | `apps/api/src/modules/settings/folders.ts` |
| `packages/plugins/claude/src/plugin.ts`, `packages/plugins/github/src/plugin.ts` | 184, 4 | The path in a comment |
| `AGENTS.md` | new section; line 19 | Text below; add `docs/reviews/` to the list of history folders |

`apps/api/README.md` names no moved path (its route table is by URL) and does not change.

---

## Tooling checklist

Flat ESLint config, the scope scripts and the deploy files hold paths as strings. A move that
forgets one usually fails **silently**: a rule stops applying, a suite stops running. Read this
list before any step moves or renames a file.

### For this step

| Where | What matches `apps/api` today | Step 4 |
| --- | --- | --- |
| `eslint.config.js:21`, `:68`, `:101`, `:225`, `:234`, `:382` | `apps/*/src/**`, `apps/**/src/**`, `apps/api/src/**` | Still match. No change |
| `eslint.config.js:113` | `apps/api/src/main.ts`, `apps/api/src/ops/cli.ts` (`no-process-env` off) | Neither moves. If one did, lint would fail loudly |
| `scripts/ci-scope.mjs:59` `ISOLATION_PATHS` | `apps/api/test/isolation/` | Does not move |
| `scripts/test-lanes.mjs:24` | `"@polvo/api": ["test/isolation/"]` | Does not move |
| `scripts/test-isolation.mjs:63` | `apps/api`, `--project api test/isolation/` | Does not move |
| `scripts/checks.mjs:113`, `:118`, `:128` | `SHARDS`, `SHARD_WEIGHT`, `NARROWED` by package name | No path. A step check narrows the API to `vitest --changed`; after 4.2 that is nearly every API test, which is right |
| `turbo.json:70-75` | `@polvo/api#test` inputs `apps/web/src/**` | No change |
| `scripts/cross-reads.mjs:33-35` | `"@polvo/web": ["@polvo/api"]` | No change |
| `deploy/workspace/Dockerfile:72`, `entrypoint.sh:234`, `compose.dev.yaml:36`, `image.yml:112`, `:272`, `install.sh:941-945`, `deploy/workspace/polvo:545-546`, `release-assets.sh:35`, `scripts/dev-stack.mjs:458-459`, `apps/api/bin/polvo.mjs`, `package.json:18`, `apps/api/package.json` scripts | `dist/main.js`, `dist/ops/cli.js`, `dist/ops/env-file.js`, `src/compose.ts`, `src/main.ts`, `src/ops/cli.ts` | None of those files moves. This is why they stay |
| `apps/api/tsconfig.json`, `tsconfig.build.json`, `tsconfig.base.json` | `include: ["src", "test"]`, `rootDir: "src"`; no `paths` | No change |
| `apps/api/vitest.config.ts`, `test/e2e/vitest.config.ts` | `test/**` globs | No change |
| `test/kernel-registry.test.ts:33` | reads `src/routes` | Changes in 4.2; loud if forgotten |

So step 4 changes no script, no lint block and no deploy file. One thing to know: `tsc` does not
delete old output, so a host that builds in place keeps `apps/api/dist/routes/*.js`. Nothing
imports them. The image builds from a clean tree.

### For steps 1 to 3

| Where | What it is keyed to | What breaks silently |
| --- | --- | --- |
| `scripts/ci-scope.mjs:59` `ISOLATION_PATHS` | `packages/kernel/src/harness/`, `packages/workspaces/`, `packages/engine/src/(runs\|egress\|sandbox\|isolation)/`, the three `test/isolation/` folders, `deploy/workspace/`, `scripts/test-isolation.mjs` | Step 2: launcher code placed outside `packages/kernel/src/harness/` no longer triggers the isolation suites. The engine callers that move to the launcher (`checks/`, `harness-login/`, `harness-install/`) and `packages/acp/src/local.ts` are not in the list today. The comment says `ci.yml`'s PR filter repeats the list |
| `scripts/test-lanes.mjs:17-31` `SERIAL` | `test/sandbox/`, `test/isolation/` (engine), `test/isolation/` (api, cursor plugin), two web test files | A renamed serial test runs in the parallel lane, and the serial job passes with no files (`--passWithNoTests`, `scripts/checks.mjs:224`). `scripts/test-lanes.test.mjs:89` checks the paths exist, but the script tests run only when a file outside the packages changed (`ci-scope.mjs:233`) |
| `scripts/test-isolation.mjs:61-63` `SUITES` | `packages/engine`, `packages/plugins/cursor`, `apps/api`, each with `test/isolation/` | A moved isolation folder: vitest finds no file |
| `eslint.config.js:42-47` | Tier B `complexity` error: `packages/{kernel,db,…,acp}/src/**`, ignoring `packages/kernel/src/testing/**` | Step 2's fake launcher belongs in `src/testing/` (ignored). Code moved out of a listed package loses the error tier |
| `eslint.config.js:52`, `:60`, `:69`, `:76` | Tier B for `max-lines-per-function`, `max-params`, `max-depth`, `max-lines` by package name | Same: a file that changes package changes tier |
| `eslint.config.js:30` | `max-lines` warns at 500 | Step 1: `packages/kernel/src/services.ts` is 446 lines and gains about 54. Expect one new warning, not an error |
| `eslint.config.js:101-108` | `polvo/*` policy on `apps/api/src/**` and `packages/**/src/**`, ignoring `**/src/testing/**` | A helper moved into `src/testing/` leaves the policy |
| `eslint.config.js:223-262`, `:323-333`, `:354-378` | `no-restricted-imports` (driver ban) and `@typescript-eslint/no-restricted-imports` (package internals, the web mock) | **Step 3.** In flat config a later block replaces a rule's options for the files it matches (the comment at line 353 says so). A new engine block that sets `no-restricted-imports` before `...dbBoundary` (line 400) is overwritten by it; after it, it removes the driver ban from the engine. The engine rule must be built into the same options (as `banDrivers(keys, extraPaths)` does) and must restate the package-internals pattern if it uses the typescript-eslint rule. `packages/db/test/boundary.test.ts` lints probe files with the exported `dbBoundary`; add a probe that expects both a driver error and an area error on one engine file. Revised after cross-check: `02-engine-boundaries.spec.md` avoids the trap with a local rule (`polvo/engine-areas`). The same trap was in step 2: the first `01-launcher.spec.md` set both core rules in a block after `dbBoundary`; it now uses a local rule too (`polvo/no-spawn`). This row applies as written only if the owner picks `no-restricted-imports` (decision L1 in `README.md`) |
| `eslint.config.js:355-358` | `apps/web/src/routes/**`, `components/**`, `layout/**` (no mock imports) | Not touched by this refactor. A rename of `routes/` to `features/` would switch the rule off |
| `turbo.json:44`, `:58-59`, `:66`, `:72` | `$TURBO_ROOT$` inputs: `packages/site-kit/AGENT_GUIDE.md`, `docs/design/moodboard-a/polvo-engine.js`, `packages/bundles/content/agents/**`, `apps/web/src/**` | A moved input: turbo serves a cached test result after the file changed |
| `turbo.json:86-89` | `//#lint:root` inputs are root files only | `scripts/db-boundary.mjs` reads every `package.json`, which is not an input: `pnpm lint` can serve a cached pass. `pnpm lint:root` from `scripts/checks.mjs:1414` is not cached |
| `vitest.shared.ts:30-35` `sourceOf` | Maps each `exports` entry `./dist/x.js` to `src/x.ts` | An `exports` entry whose source is not at the same path under `src/` gets no alias, and tests import that package from `dist/` (stale, or missing) with no warning. Step 1 keeps `@polvo/kernel`'s three entries; check this if an entry is ever added |
| `scripts/cross-reads.mjs:33-39`, `:66-69`; `scripts/ci-scope.mjs:54` | `EXTRA_DEPENDENTS`, `NOT_TESTS` (`apps/web/test/automations-gen/`), `CROSS_PATHS` (`docs/design/`) | A moved folder drops out of the list |

### The guard: `scripts/path-keys.mjs`

One script that fails when a path written into the tooling matches no file. It reads the lists
from where they live, so there is no second copy:

- `SERIAL` (`test-lanes.mjs`), `SUITES` (`test-isolation.mjs`, to be exported), `NOT_TESTS`
  (`cross-reads.mjs`), `CROSS_PATHS` (`ci-scope.mjs`): each path exists.
- `ISOLATION_PATHS`: rewritten as an exported array of prefixes that the regex is built from;
  each prefix exists. Revised after cross-check: an entry is a folder prefix or one file (the
  list has `scripts/test-isolation.mjs` today, and step 2a adds `packages/acp/src/local.ts`), so
  the array keeps the two kinds apart.
- `eslint.config.js`: every `files` and `ignores` glob of every block that does not start with
  `**`, with its braces expanded so each alternative is checked alone, matches at least one
  tracked file (`git ls-files`).
- `turbo.json`: every `$TURBO_ROOT$/…` input matches at least one tracked file.
- A short `PINNED` list of source files that deploy files name, each with who reads it:
  `apps/api/src/main.ts`, `apps/api/src/ops/cli.ts`, `apps/api/src/ops/env-file.ts`, and
  `apps/api/src/compose.ts` containing `const API_VERSION = "`.

It prints one line per dead path and exits 1. It runs at the end of `lint:root`
(`package.json:26`), which `scripts/checks.mjs` runs uncached in every step check
(`ci-scope.mjs:231`). Set `"cache": false` on `//#lint:root` in `turbo.json` so `pnpm lint` does
not skip it. A test file `scripts/path-keys.test.mjs` covers the brace expansion and one dead path
of each kind.

This is its own small step (`chore/path-keys`), independent of 4.0 to 4.3, and best merged
before step 1. It edits `scripts/ci-scope.mjs`, `scripts/test-isolation.mjs`, `package.json` and
`turbo.json`; steps 1 to 3 may touch `scripts/ci-scope.mjs` too, so it goes first. Step 2a adds
five entries to `ISOLATION_PATHS`, and sub-step B of step 3 appends to the same `lint:root` line
in `package.json`: both after this step.

Not verified: that `fs.globSync` on Node 26 expands braces; the spec assumes the script expands
them itself.

---

## Ground rules (text to paste)

Each step adds the lines it makes true. Step 4 adds everything below except the two lines marked
for steps 2 and 3.

### `AGENTS.md`: new section after "Rules", before "Look and voice"

```markdown
## Where code goes

One home for each kind of file. The check named in brackets fails when the rule is broken.

- **An API route** is in `apps/api/src/modules/<domain>/<domain>.routes.ts`. It exports one
  `<name>Routes(app, ctx)`, imported and called in `apps/api/src/app.ts`. A second route file of
  the same domain is `<sub-resource>.routes.ts` in that folder. No controller, service or schema
  files, and no `index.ts`.
- **A module** holds its route files and what only they use. It never imports another module,
  and only `app.ts` and tests import it. When a second module, `compose/`, `config/` or `ops/`
  needs a helper, move it out: Fastify plumbing to `src/http/`, a mapper to `src/dto/`, anything
  else to a file or folder at `apps/api/src/` named for what it does (`market/`, `push/`,
  `spaces.ts`). [`apps/api/test/module-layout.test.ts`]
- **Shapes and mappers.** A wire shape is a zod schema in `packages/shared/src/<domain>.ts`. A
  row becomes a DTO in `apps/api/src/dto/` and nowhere else.
- **A web feature** is `apps/web/src/routes/<area>/`: its screens, components, hooks and CSS, and
  an `index.tsx` that exports its routes. It reaches the server through
  `apps/web/src/api/<domain>.ts`, with the same route in `apps/web/src/mock/domains/<domain>.ts`.
  What more than one area uses goes to `lib/` (helpers), `components/` (components) or `layout/`
  (the shell).
- **File names.** Server files are kebab-case (`agent-profile.routes.ts`). In the web app a
  component is `PascalCase.tsx`; other files match their folder.
- **Tests** are in the package's `test/`, named `<subject>.test.ts(x)`. An API module's routes
  are covered by `apps/api/test/contract/<domain>.test.ts`. Move or rename a test in the commit
  that moves its subject.
- **Across packages** import `@polvo/<pkg>` or an entry in its `exports`, never `src/` or `dist/`
  [ESLint]. A new entry is a line in `exports` and in `docs/coding-standards.md`.
- **A new package needs a second consumer**, or a dependency rule a folder cannot enforce. Try a
  folder with a check first.
- **Who may import whom** is written in three places and nowhere else: each `package.json`'s
  `dependencies` (checked against the table in `scripts/package-edges.mjs`), the
  `polvo/engine-areas` rule for the engine's areas, and the module test above. A new edge is
  a change to one of them, named in the commit message.
- **An exception** is an entry with a one-line reason in the list beside the check (`ALLOWED` in
  the module test, `except` in `ENGINE_AREAS`, `EXTRA_DEPENDENTS`). There are no
  exceptions in prose.
- **When you move or rename a file**, fix the scripts, lint blocks and deploy files that name its
  path in the same commit. `node scripts/path-keys.mjs` (part of `pnpm lint:root`) fails on a
  path that matches nothing.
```

Line for step 3 (with `02-engine-boundaries.spec.md`): the ESLint rule exists only then; until it
lands, the "Who may import whom" line says "two places" and omits the engine. The words about
`scripts/package-edges.mjs` go in with that spec's sub-step B, if the owner keeps it.

Revised after cross-check: the two bullets above were written before the other specs and named
"the ESLint rule" and "the `ignores` of the ESLint block"; they now name what
`02-engine-boundaries.spec.md` builds.

Line for step 2, added by sub-step 2f of `01-launcher.spec.md`. Revised after cross-check: this
spec had "Starting a process as a run user goes through the `Launcher`". Step 2 as specified
covers every process, and its lint rule refuses any `node:child_process` import, so one wording
is used:

```markdown
- **Starting a process.** Nothing starts a process except through the `Launcher`
  (`@polvo/kernel/harness`). Tests and scripts are exempt. [`polvo/no-spawn`]
```

Also in `AGENTS.md` line 19: "`docs/plans/`, `docs/research/`, `docs/design/` and `docs/reviews/`
are build history."

### `docs/coding-standards.md`

"Naming", replace the "Route module" row and the sentence under the table:

```markdown
| Route module | `<name>Routes(app, ctx)` in `apps/api/src/modules/<domain>/<domain>.routes.ts` | `skillRoutes` in `modules/skills/skills.routes.ts` |
| DTO mapper | `<thing>Dto(row)` in `apps/api/src/dto/` (`map.ts`, or `<domain>.ts` beside it) | `skillDto` |
```

```markdown
Server files are kebab-case; `apps/api/test/module-layout.test.ts` checks `apps/api/src`. In the
web app and the kit a component is `PascalCase.tsx` and other files match the folder they are in.
```

"Routes and services (`apps/api`)", replace the first bullet and the mapper bullet, and add two:

```markdown
- A route module is a folder, `src/modules/<domain>/`, with `<domain>.routes.ts` and the helpers
  only its routes use. A route file exports one function `xRoutes(app, ctx)`, registered by hand
  in `src/app.ts`. `ctx` carries `deps` (`src/deps.ts`): the packages, already built. A route can
  reach a package only through what `deps` lists.
- A module never imports another module, and nothing but `src/app.ts` imports a module. Code
  that two modules share, or that boot, config or the ops CLI also needs, is host code outside
  `modules/`: `src/http/` for Fastify plumbing and errors, `src/dto/` for mappers, a named file or
  folder at `src/` for the rest (`market/`, `push/`, `spaces.ts`).
  `test/module-layout.test.ts` checks both rules; an exception is an entry in its `ALLOWED` list
  with a reason.
- Rows are mapped to DTOs in `src/dto/` and nowhere else.
- The route table is pinned in `test/fixtures/route-table.txt`. A new or changed route updates it
  (`vitest -u`), so the API surface shows in the diff.
```

"Tests", extend the first bullet:

```markdown
- Tests live in a `test/` folder beside `src/`, not next to the files they test. The engine keeps
  `test/<area>/` to mirror `src/<area>/`. The API keeps one contract test per module,
  `test/contract/<domain>.test.ts`. A test moves in the commit that moves its subject.
```

"Module layout", add after the second bullet:

```markdown
- A new package needs a second consumer, or a dependency rule that a folder cannot enforce. A
  folder with a check comes first.
- When a file moves, the scripts and lint blocks that name its path change in the same commit.
  `scripts/path-keys.mjs` fails on a path that matches no file.
```

### `docs/architecture.md`

In "A request", after the paragraph that starts "A route validates its input":

```markdown
Routes are grouped by domain in `apps/api/src/modules/<domain>/`, one folder per resource
family, and registered by hand in `apps/api/src/app.ts`. A module imports host code (`http/`,
`dto/`, `market/`, `push/`) and packages, never another module.
```

In "Who may import whom", replace the last paragraph:

```markdown
Across packages, import the public entry (`@polvo/<pkg>`) or an entry in its `exports`. ESLint
refuses `@polvo/*/src` and `@polvo/*/dist/*`. Package edges are the `dependencies` of each
`package.json`; a new edge is a change there.
```

Revised after cross-check: sub-step B of `02-engine-boundaries.spec.md` edits the same paragraph
(the list is checked by `scripts/package-edges.mjs`). Whichever lands second keeps both
sentences.

### Where this departs from the owner's target structure

Stated once, here and nowhere else:

| Target (`project-structure-targets.md`) | This repository | Why |
| --- | --- | --- |
| `modules/<domain>/` with `.routes`, `.controller`, `.service`, `.schema` | `.routes` only | Routes are thin and call packages; the logic is in `packages/*`. Schemas are in `@polvo/shared` because the web app uses the same ones |
| A service inside its module | Host services (`market/`, `push/`) outside `modules/` | They are built at boot and used by config, the ops CLI and several modules. Inside a module they would make modules import each other |
| `fastify-plugins/` | `http/` | "Plugins" means Polvo plugins here |
| `shared/` | `http/`, `dto/`, and named folders at `src/` | `@polvo/shared` already means the wire contract; a second "shared" would be a place to put anything |
| `server.js` | `main.ts` | The deploy files name `dist/main.js` |
| `features/<domain>/` with `api/`, `components/`, `hooks/`, `types/`, `index.ts` | `routes/<area>/`, flat, with `index.tsx` exporting its routes | Areas are 3 to 38 files; subfolders add depth, not order. Types come from `@polvo/shared` |
| A feature owns its `api/` | `src/api/` and `src/mock/` shared | The mock mirrors the client file for file, and ESLint names both paths |
| `pages/` beside `features/` | One folder: the area holds its screens | Avoids two homes for one screen |
| `components/ui/`, `components/layout/` | `@polvo/ui` (a package), `src/layout/` | The kit is shared with `apps/www` |
| `hooks/`, `utils/`, `types/`, `assets/`, `app/` | `lib/`, `state/`, and `main.tsx`, `router.tsx` at the root | Already so; renaming is churn with no gain |

---

## `apps/web`: nothing moves

Read against the rule "what more than one area uses goes to `lib/`":

| File | Used by | Verdict |
| --- | --- | --- |
| `src/lib/reloadGuard.ts` | `routes/chat/Composer.tsx`, `lib/update.ts`, `test/update.test.ts` | Leave. Two consumers; it is the other half of `lib/update.ts` |
| `src/lib/toasts.ts` | `routes/skills/` only (two files) | Leave. Fifteen lines, a general `useFailureToast`; moving it saves nothing and the next area would move it back |
| `src/lib/pushFingerprint.ts` | `lib/push.ts`, `mock/domains/push.ts` | Leave. Correct place |
| `src/lib/signals.ts` | No importer found in `apps/web/src` or `apps/web/test` | Dead code by this search. Delete in a one-line commit of its own, not in this refactor |
| The other 16 files in `lib/` | Two or more of the areas, `layout/`, `components/` and `api/` | Correct place |

One thing the rule does not cover today: areas import each other in 12 places (`office` → `team`
4 files, `pages` → `chat` 2, and one each for `chat` → `pages`, `review` → `chat`, `market` →
`skills`, `plugins` → `market`, `team` → `agents`, `agents` → `auth`). Nothing checks it and
`apps/web` is out of scope, so the ground rule for the web says where shared code goes and does
not forbid these. If the owner wants the web held to the API's rule, that is a separate step with
its own check.

---

## Risks, verification, rollback

### Risks

| Risk | Likelihood | What contains it |
| --- | --- | --- |
| A route is dropped or registered twice in the move | Low | `test/route-table.test.ts` against the fixture from 4.0; Fastify throws on a duplicate route at boot |
| A route file exists but is never registered | Low | `test/module-layout.test.ts`, assertion 3 |
| An import path is wrong | Low | `tsc` (typecheck and build) fails; NodeNext needs the exact `.js` path |
| Another branch edits `src/routes/*` during the move | Medium | Git's merge follows renames with small edits. A file added under `src/routes/` fails the layout test. Do 4.2 when no API branch is open |
| Blame is lost | Low | Move and import edits only, in one commit; `git blame -M`, `git log --follow` |
| A doc keeps an old path | Medium | The `git grep` of 4.3 |
| The 4.1 extraction changes behaviour | Low | Three functions cut and pasted with unchanged signatures; the whole API suite and the route table pass before the move starts |
| `module-layout.test.ts` is too strict for a real case later | Medium | `ALLOWED` with a reason; widening the rule is a reviewed change to the test |

Existing gap, not introduced here: `apps/api/src/purge.ts` and `apps/api/src/ops/` are covered by
`apps/api/test/isolation/` but are not in `ISOLATION_PATHS`, so a change to them does not run the
isolation suites. The path-keys step is the place to add them if the owner wants.

### Verification

1. Each sub-step: a step check on the check box, green.
2. The merged branch: `--scope full`, green on both database backends.
3. After the next deploy to a running install, a live pass:
   - `curl -fsS http://127.0.0.1:4420/health` and `/api/about` answer.
   - In a browser with `agent-browser`: sign in, open a chat and send a message (threads,
     sessions, runs and the event stream), then open Team, Skills, Market, Plugins, Automations,
     Review, Pages, and Settings with its folders, keys and notifications. Each screen loads data
     from its own module, so a 404 names the module that is missing.
   - `polvo` on the host still runs (`apps/api/bin/polvo.mjs` imports `dist/ops/`).
   Say in the hand-over which of these were done and which were not.

### Rollback

- Before the merge: drop the branch.
- After the merge: `git revert -m 1 <merge commit>` on `dev`. It is clean while no later commit
  has edited a moved file. If one has, fix forward: the move changes no behaviour, so a failure
  is an import path or a registration, and both are one-line fixes that `tsc` and the two new
  tests point at.
- 4.0 and the path-keys guard are safe to keep if 4.1 to 4.3 are reverted.

---

## Decisions

### Decided in this spec

| # | Question | Answer |
| --- | --- | --- |
| a | `agentProfile.ts` | `modules/agents/agent-profile.routes.ts` |
| b | `pages-open.ts` | `modules/pages/pages-open.routes.ts` |
| c | `plugins/facts.ts` | `modules/plugins/facts.ts` (one consumer) |
| d | Registration | Explicit list in `app.ts`; one `<name>Routes` per route file; no autoload, no per-module `index.ts`, not Fastify plugins |
| e | Tests | Stay in `apps/api/test/`; no file moves; one contract test per module |
| f | One move or many | One branch; the move is one commit, between a pin commit, an extraction commit and a docs commit |
| g | How the module rule is checked | A test that resolves imports, not ESLint |
| h | Route-table snapshot | Kept after the refactor |
| i | `docs/reviews/` | History: not edited; named as such in `AGENTS.md` |

### For the owner

1. **Host services stay outside `modules/`.** The design's tree moved `market/*`, `push/*` and
   `plugins/registry.ts` into their modules.
   - Option A (recommended, this spec): they stay; a module is routes plus what only its routes
     use; "no module imports another" is checked by a test. 24 moves, 6 test imports, 11 doc
     lines.
   - Option B (the design's tree): they move in. One folder per domain, but modules, `config.ts`,
     `compose.ts` and the ops CLI then import module files, and the only rule left to check is
     "do not import a `*.routes.ts`". 36 moves, about 23 test imports, about 36 doc lines, and
     step 4 must wait for step 2 again (`compose/harness.ts`).
2. **The path-keys guard as its own step before step 1**, with `"cache": false` on
   `//#lint:root`. Recommended: yes. The alternative is the checklist above read by hand at each
   step.
3. **`apps/web/src/lib/signals.ts`** has no importer. Delete it in a separate commit, or leave
   it. Recommended: delete.
4. **`apps/api/src/purge.ts` and `apps/api/src/ops/` in `ISOLATION_PATHS`.** Recommended: add
   them in the path-keys step. It makes the isolation suites run on more changes.
