# CI speed: check only what changed, cache the rest

Status: design, not built. Author: Turing (architect). Branch at time of writing: `dev` @ 3578321.
Every number below comes from GitHub run logs (`gh run view --json jobs`, `gh run view --log`) or
from `docs/plans/github-autofix.spike.md` (homelab, 2026-11-20). Nothing was built or run on a
laptop for this design.

Owner's request: tests are the bottleneck. Detect what changed, run checks and lints only on the
changed packages and services, and cache what can be cached, on GitHub and locally.

---

## 1. Baseline (measured)

### 1.1 What CI is today

One workflow, `.github/workflows/ci.yml`, three jobs:

- `check` (ubuntu-24.04, private repo: 2 vCPU, 8 GB): checkout, scope (PRs: `--affected` when only
  `apps/` and `packages/` changed, else full; pushes: always full), install, Postgres container,
  `turbo run build`, `pnpm lint` (one `eslint .` over the whole repo, not a turbo task, never
  cached), `turbo run typecheck`, `turbo run test --concurrency=1`, turbo cache save.
- `scripts (ubuntu-24.04)` and `scripts (macos-15)`: `node --test scripts/*.test.mjs` and
  shellcheck, on every run.
- `isolation`: the walls inside the workspace container. PRs only when the walls' paths changed;
  every push to dev and main.

The workflow-level `paths` filter skips `*.md` at the root and `docs/**` only. `*.md` in a path
filter does not match `deploy/workspace/README.md`, so a docs commit there ran the whole workflow
(run 44851019919).

### 1.2 Step times from the last runs on `dev`

| Run | Kind | check | build | lint | typecheck | test | isolation | scripts mac |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 44805145435 | merge, big | 1220 s | 94 s | 151 s (red) | 79 s | **854 s** | 179 s | 99 s |
| 44846637551 | merge | 827 s | 59 s | 109 s | 54 s | **558 s** | 163 s | 80 s |
| 44714085355 | push | 808 s | 59 s | 126 s | 45 s | **525 s** | 208 s | 69 s |
| 44814494064 | 2-file fix | 656 s | 17 s | 144 s | 18 s | **434 s** | 157 s | 83 s |
| 44851314097 | web-only fix | 346 s | 30 s | 119 s | 12 s | 119 s | 170 s | 75 s |
| 44851019919 | docs only | 155 s | 0 s | **101 s** | 0 s | 1 s | 161 s | 80 s |
| 44758505891 | PR, affected | 359 s (red) | 32 s | 126 s (red) | 14 s | 136 s | skipped | 78 s |

Install 4-7 s, Postgres 13-23 s, turbo cache restore/save 1-3 s each, turbo cache 28-37 MiB per
entry. Isolation suites 82-129 s plus 30-47 s image build.

Read off the table:

1. **Lint is the floor.** 100-150 s on every run, including the docs-only one where every other
   turbo task was a cache hit. It is the only step outside turbo.
2. **Tests are the ceiling.** 434-854 s whenever a low package (kernel, db, engine) changes,
   serial (`--concurrency=1`), on 2 CPUs.
3. **PR lint is red for the wrong reason.** Both PR runs failed lint: `build --affected` builds
   three packages, then whole-repo typed lint sees `any` for every unbuilt `dist/*.d.ts` (spike
   section 4: 528 errors unbuilt, 2 built).
4. **Minutes.** Private repo on GitHub Free: 2,000 min/month, each job rounded up, macOS billed
   at 10x. `scripts (macos-15)` is about 2 min, so **about 20 billed minutes per run**, on every
   run, docs included. A docs-only push today bills about 3 (check) + 3 (isolation) + 1 + 20 = 27
   minutes.

### 1.3 Test time per package (run 44846637551, full scope, vitest "Duration")

| Package | Duration | Files | Notes |
| --- | --- | --- | --- |
| engine | 218 s | 82 | collect 69 s, tests 347 s over 2 workers; 51 files create spaces (85 `provisionSpace` calls) |
| api (+ api-e2e) | 122 s | 51 | **collect 130 s**; one new database + `migrateAll` per file; e2e/contract boot servers |
| web | 107 s | 54 | collect 39 s, environment 18 s, setup 6 s |
| ui | 56 s | 57 | environment 33 s, collect 28 s, setup 12 s (jsdom per file) |
| www | 34 s | 7 | `App.demo` 31 s alone |
| automations | 21 s | 13 | DB |
| db, plugin-github, workspaces, plugin-cursor | 11-14 s each | | DB / git |
| the other 10 | 0.4-7 s each | | |

Sum of executed suites about 560 s; turbo reported 9m17s for the step (22 of 38 tasks cached).

### 1.4 Slowest 20 files (same run)

| s | Package | File | Why (from reading the file) |
| --- | --- | --- | --- |
| 48.1 | engine | `test/orchestration/merge.test.ts` | real git repos per crew, merges, polling `until` |
| 37.6 | engine | `test/proposals/proposals.test.ts` | git + DB, many spaces |
| 37.1 | engine | `test/orchestration/review.test.ts` | git + DB |
| 31.0 | www | `test/App.demo.test.tsx` | the demo's timed sequence under jsdom |
| 23.7 | engine | `test/proposals/watch.test.ts` | polling watch loop |
| 21.5 | api-e2e | `test/contract/chat.test.ts` | composed server per file |
| 18.6 | api | `test/proposals.test.ts` | world + git |
| 17.7 | web | `test/plugins.test.tsx` | 38 tests, big screen tree |
| 17.1 | api | `test/setup-race.test.ts` | concurrent setup against the DB |
| 15.9 | www | `test/App.diagrams.test.tsx` | |
| 14.6 | api | `test/review.test.ts` | |
| 12.6 | web | `test/agent-editor.test.tsx` | |
| 12.3 | engine | `test/orchestration/reports.test.ts` | |
| 12.1 | api-e2e | `test/e2e/orchestration.test.ts` | |
| 11.5 | engine | `test/orchestration/scratch.test.ts` | |
| 11.2 | engine | `test/queue/queue.test.ts` | |
| 10.3 | engine | `test/threads/handover.test.ts` | |
| 9.7 | api-e2e | `test/e2e/process.test.ts` | spawns the built API |
| 9.7 | api-e2e | `test/contract/pages.test.ts` | |
| 9.3 | engine | `test/orchestration/spawn.test.ts` | |

The heavy files are real work (git, Postgres, servers), not slow setup. The cheap wins are in
not running them, running them side by side, and the per-file setup (`collect`, `environment`,
database creation), not in the tests themselves.

### 1.5 Known flakes, and their cause

- **`EADDRINUSE` in api contract/e2e tests.** `freePort()` (`apps/api/test/e2e/support/stack.ts:71`)
  binds port 0, reads the port, closes it, and the server binds it later. Another fork can take
  it in between. Used for the pages port (`stack.ts:183`, `test/contract/support/manage.ts:65`,
  `test/e2e/process.test.ts:75-77`, `test/isolation.test.ts:430`): the pages URL must be known
  before `compose()` starts, so the API and MCP already use port 0 but pages cannot.
- **`children routes > lists a lead chat's children…` 30 s timeout** (`apps/api/test/children.test.ts:38`):
  load. It runs while three api forks and the database are shared with everything else in the
  same 2-CPU job.

---

## 2. Decisions

Ordered by expected time saved per unit of effort.

| # | Decision | Rejected | Why |
| --- | --- | --- | --- |
| D1 | **Lint becomes a turbo task per package**: each workspace package gets `"lint": "eslint ."`; turbo `lint` has `dependsOn: ["^build"]`, inputs `$TURBO_DEFAULT$` + `$TURBO_ROOT$/eslint.config.js` + `$TURBO_ROOT$/tsconfig.base.json`, no outputs. Root files (`eslint.config.js`, `vitest.shared.ts`, `scripts/*.mjs`) get a root task `//#lint:root`. Root `lint` = `turbo run lint lint:root`. | `eslint --cache` (keyed on file content only; type-aware rules depend on other files, so a cache hit can hide a new error). One whole-repo process with more heap (6.4 GiB peak, never cached, red on affected PRs). | Removes the 100-150 s floor on every run where nothing changed, fixes the false PR errors (each package's deps are built first), and each process sees one package: memory drops from 6.4 GiB to (unmeasured) about one package's program, so lint fits the autofix sandbox's 4 GiB too. The root config is unchanged: ESLint 9 finds `eslint.config.js` upward from the package and evaluates its globs relative to the config file. |
| D2 | **Scope in one place**: `scripts/ci-scope.mjs` (pure function + thin CLI, tested with `node --test` like the other `scripts/*.test.mjs`) decides `skip`, `affected` or `full`, the affected package list, the test groups to start, and whether isolation, ubuntu scripts and macOS scripts run. CI's first job calls it; `pnpm check:changed` calls it locally. | Workflow-level `paths` filters (cannot see nested Markdown well, give no status at all when skipped, cannot drive a matrix). `dorny/paths-filter` (a new third-party action for what 80 lines of tested Node do). | One rule set for CI, humans and agents; testable; fail-safe (anything unknown = full). |
| D3 | **Bases.** PR: merge base with `origin/<base_ref>`. Push to `dev`: `github.event.before`, if it is an ancestor of `HEAD`; otherwise (new branch, force push, all-zero sha) full. Push to `main`, `schedule`, `workflow_dispatch`: full. | Push to dev compares with "last green dev commit" (needs an API call and `actions: read`; more moving parts). Push to dev always full (today: the reason pushes cost 7-14 min). | A dev push is checked for exactly what it added. Superseded dev pushes are never cancelled (unchanged), so no diff falls between two runs. The nightly full run (D9) catches anything this misses. |
| D4 | **Full run triggers** (in `ci-scope.mjs`): `pnpm-lock.yaml`, `pnpm-workspace.yaml`, root `package.json`, `turbo.json`, `tsconfig.base.json`, `vitest.shared.ts`, `eslint.config.js`, `.nvmrc`, `.npmrc`, `.github/workflows/ci.yml`, `scripts/ci-scope.mjs`, `docs/design/**` (a ui test reads it), and **any path the script does not know**. | Trusting turbo's own handling of root files (it does not treat `.nvmrc`, `docs/design/` or the workflow as affecting packages). | Fail-safe default; the list is the one the current Scope step already uses, made explicit. |
| D5 | **Skip code checks** when every changed file is Markdown/MDX outside `apps/` and `packages/`, under `docs/` (not `docs/design/`), `LICENSE`, `.github/ISSUE_TEMPLATE/**` or `.github/PULL_REQUEST_TEMPLATE.md`. Markdown under `apps/` and `packages/` still counts as code (skills, `USAGE.md`, `AGENT_GUIDE.md` ship and have tests). `scripts/**` and `deploy/**` changes run lint:root + scripts/isolation, not the package matrix. | | A docs commit costs two 1-minute jobs. |
| D6 | **Job layout**: `changes` → (`static`, `test` matrix, `isolation`, `scripts`, `scripts-macos`) in parallel → `ci ok`. Details in 3.2. | One sequential job (today: 14 min wall on a big change). A separate `build` job before the fan-out (adds a job and a serial minute; only api, pages and site-kit tests need builds, and turbo builds them from cache in their own job). | Wall time becomes the longest test group, not the sum. |
| D7 | **Test groups**, from 1.3: `engine` (2 shards, `vitest --shard`), `api`, `frontend` (web, ui, www; no Postgres), `rest` (the other 15 packages; Postgres). A group starts only when one of its packages is affected. | One job per package (20 jobs, each billed a rounded minute plus ~40 s setup). Sharding everything (shards of tiny packages are mostly setup). | Critical path drops from the sum (434-854 s) to the slowest group (engine shard: about 110-130 s of vitest, unmeasured as a shard). A web-only change starts only `frontend`. Separate runners also take load off the timing-sensitive api tests (1.5). |
| D8 | **Turbo cache stays on `actions/cache`**, one key family per job: `turbo-v2-<job>-<group>-<os>-<sha>`, restore-keys `turbo-v2-<job>-<group>-<os>-`. Keep the 7-day prune. | Vercel remote cache (a `TURBO_TOKEN` secret in PR runs, which the CI design forbids; build artifacts of a private repo at a third party). A self-hosted cache on the homelab (CI is not on the tailnet; would expose the homelab). One shared key family (restore picks the newest entry of any job, so the engine job would restore the frontend job's cache and miss). | No secrets, 1-3 s restore, entries ~30 MiB. Known limit: GitHub scopes caches by ref; a PR reads `dev`'s and `main`'s caches, `dev` reads `dev`'s and `main`'s, `main` reads only `main`'s, and nobody reads a PR's. D3 makes that cheap anyway. |
| D9 | **Guardrail runs**: `schedule` nightly on `dev` at full scope with the cache (cheap when nothing changed: hits); weekly (Sunday) full scope with `TURBO_FORCE=1`. Pushes to `main` stay full. | Nightly `--force` every night (about 25 billed minutes a night = 750 a month, over a third of the plan). | Affected runs can only be wrong where turbo's inputs are wrong (a test reading a file outside its package). Full scope with the cache catches scope bugs; the weekly forced run catches undeclared inputs. |
| D10 | **`ci ok` summary job**: `needs` every job, `if: always()`, fails when any needed job is `failure` or `cancelled`, or when `changes` did not succeed; `skipped` passes. The workflow loses its `paths` filters so every PR and push gets a `ci ok` status. | Per-job required checks (skipped matrix legs never report; a required check that never reports blocks merges forever). | The one name to require when branch protection arrives (ci.design 4.5), and the one status Polvo's PR-check reading should look at. |
| D11 | **Gate the expensive side jobs**: `isolation` on pushes too only when its existing path regex matches the push's diff (D3 base) or on schedule/main; `scripts (macos-15)` only when `deploy/workspace/{install.sh,polvo,release-assets.sh}`, `scripts/workspace-install.test.mjs` or `ci.yml` changed, plus nightly/main; `scripts (ubuntu)` when `scripts/**` or `deploy/**` changed, plus nightly/main. | Dropping macOS entirely (install.sh must keep working with bash 3.2 and BSD tools). | Saves about 20 billed minutes on almost every run, and about 3 on every push that does not touch the walls. No wall-time effect (they already ran in parallel). |
| D12 | **Ephemeral-port flake**: the harness starts the stack, and on `EADDRINUSE` from the pages listener picks a new `freePort()` and starts again (up to 5 tries), in one helper in `apps/api/test/e2e/support/stack.ts` used by every caller in 1.5. | Pages on port 0 with its URL learned after listen (touches `compose.ts` and config for a test-only need). | Test-only change; removes the race without changing the product. |
| D13 | **Template database for api tests**: a vitest `globalSetup` in `apps/api` creates `polvo_tpl_<runid>`, runs `migrateAll` once, closes every connection; `throwawayDb()` (`apps/api/test/support/world.ts:87-105` and `apps/api/test/e2e/support/stack.ts:50`) becomes `CREATE DATABASE x TEMPLATE polvo_tpl_<runid>`; teardown drops the template. Engine/db spaces: **measure first** (time `provisionSpace` in `packages/db/test/helpers.ts` and `packages/engine/test/support/safety-db.ts` over a run); act only if it is over 20 s of the engine's 347 s test time. | A template per worker (one per run is enough: copying is per `CREATE DATABASE`). Cloning tenant schemas (Postgres has no schema copy; replaying a DDL dump duplicates drizzle's migration bookkeeping). | Today every api file migrates a fresh database from scratch (about 40 files). `CREATE DATABASE … TEMPLATE` on tmpfs is a file copy. |
| D14 | **Vitest settings, by experiment only** (each kept only if 3 consecutive green CI runs and a measured drop): engine `isolate: false` (0 `vi.mock`, 0 stubbed globals in its tests) and `--maxWorkers=3` (I/O-bound on git and Postgres); ui and web `isolate: false` in a vitest project that excludes the files using `vi.mock` / `vi.stubGlobal` (ui: 2 + 1 files, web: 7 files); api: `deps.optimizer.ssr` to cut the 130 s `collect`. | Switching jsdom suites to `pool: threads` (`jsdomStorage` passes `--no-experimental-webstorage` through `execArgv`, which workers refuse; `vitest.shared.ts:66-74`). | Biggest per-file costs are collect (engine 69 s, api 130 s, web 39 s) and jsdom environment (ui 33 s, web 18 s). `isolate: false` reuses both across files in a worker. Risky (module state leaks), so it is an experiment with a measured exit. |
| D15 | **Not cached / not changed**: pnpm store (already `setup-node cache: pnpm`, install 4-7 s), `tsc` incremental (turbo caches per package already; build is 17-94 s), vitest's own cache (ordering only), Playwright (not used; `agent-browser` is local), `image.yml` layer cache (a release builds from scratch on purpose, `image.yml:201-215`), the isolation job's buildx cache (already cached, 1-6 s restore). | | Each is under 10 s of the baseline or deliberate. |

### 2.1 Measurement built in

- Every turbo step runs with `--summarize`; a step turns `.turbo/runs/*.json` into a table in the
  job summary: task, cache hit/miss, seconds.
- Test jobs pass `-- --reporter=default --reporter=json --outputFile.json=.vitest/report.json`
  (turbo `test` outputs gain `.vitest/**`), and a step lists the 20 slowest files of the job.
- `changes` writes its decision (base, mode, packages, groups, why) to the job summary.

---

## 3. Exact changes

### 3.1 Files

| File | Change | Step |
| --- | --- | --- |
| `apps/*/package.json`, `packages/*/package.json`, `packages/plugins/*/package.json` (20) | add `"lint": "eslint ."` | S1 |
| `package.json` (root) | `lint` → `turbo run lint lint:root`; add `lint:root` (`eslint eslint.config.js vitest.shared.ts scripts`), keep `LINT_HEAP_MB` out (no longer needed); `check` → `turbo run build && pnpm lint && pnpm typecheck && pnpm test` unchanged in shape | S1 |
| `turbo.json` | `lint`: `dependsOn ["^build"]`, `inputs ["$TURBO_DEFAULT$", "$TURBO_ROOT$/eslint.config.js", "$TURBO_ROOT$/tsconfig.base.json"]`, `outputs []`; `//#lint:root`: inputs the root files; `test` (all variants): `outputs [".vitest/**"]` | S1 (lint), S4 (outputs) |
| `scripts/ci-scope.mjs`, `scripts/ci-scope.test.mjs` | new: classification (D4, D5, D11), base (D3), affected list via `turbo ls --affected --output=json` with `TURBO_SCM_BASE`/`TURBO_SCM_HEAD`, groups (D7); CLI writes `GITHUB_OUTPUT` + summary, or prints JSON | S2 |
| `scripts/check-changed.mjs`, root `package.json` `check:changed` | new: base = merge base with `dev` (override `--base`); runs `turbo run lint typecheck test --filter=<affected>` plus `lint:root` / `test:scripts` when the scope says; full when D4 says | S5 |
| `.github/workflows/ci.yml` | rewrite per 3.2 | S4 |
| `apps/api/test/e2e/support/stack.ts`, `apps/api/test/contract/support/manage.ts`, `apps/api/test/e2e/process.test.ts`, `apps/api/test/isolation.test.ts` | D12 retry helper | S3 |
| `apps/api/vitest.config.ts`, `apps/api/test/e2e/vitest.config.ts`, new `apps/api/test/support/global-db.ts`, `world.ts`, `stack.ts` | D13 template database | S3 |
| `packages/engine/vitest.config.ts`, `packages/ui/vitest.config.ts`, `apps/web/vite.config.ts`, `apps/api/vitest.config.ts` | D14 experiments, only the winners stay | S6 |
| `AGENTS.md` (Rules: "Before you call a change done") | `pnpm check:changed` while working; the four full commands before handing over | S5 |

### 3.2 `ci.yml` shape

```
on: pull_request [dev, main] (no paths filter) | push [dev, main] (no paths filter)
    | schedule (nightly 03:17 UTC; Sunday also forced) | workflow_dispatch
concurrency: unchanged (PRs cancel superseded runs; pushes never cancelled)

changes      ~40 s   checkout fetch-depth 0; "Files a person should look at" (unchanged, before
                     install); install; node scripts/ci-scope.mjs → outputs mode, packages,
                     groups (JSON), isolation, scripts, macos, lint_root
static       needs changes, if mode != skip
                     restore turbo-v2-static; turbo run lint typecheck [lint:root]
                     --filter=<packages> (or all) --concurrency=2 --summarize; save
test         needs changes, if groups != []; matrix from groups:
                     {name: engine 1/2, filter: @polvo/engine, shard: 1/2, db: true}
                     {name: engine 2/2, ...} {name: api, db: true}
                     {name: frontend, filter: web,ui,www, db: false} {name: rest, db: true}
                     Postgres only when db; turbo run test --filter=<group ∩ packages>
                     --continue --concurrency=1 -- [--shard=i/2] [reporters]; slowest-20 summary
isolation    needs changes, if isolation == true   (body unchanged)
scripts      needs changes, if scripts == true     (ubuntu: node --test + shellcheck)
scripts-mac  needs changes, if macos == true
audit        push only, report only (moved out of check, unchanged)
ci ok        needs all, if always(); fail on failure/cancelled or changes != success
```

`TURBO_SCM_BASE` is set by `ci-scope.mjs`, not by the workflow. Every action stays pinned by
SHA; no new action is introduced. `permissions: contents: read` everywhere, no secrets.

---

## 4. Expected effect

Estimates from section 1 numbers; the measured row is filled in by S7.

| Change kind | Wall today | Wall after (est.) | Billed min today | Billed min after (est.) |
| --- | --- | --- | --- | --- |
| Docs only (incl. nested `.md`) | 2.5-3 min, or 0 at root | < 1 min | ~27 | 2 |
| Web only | ~6 min | ~3.5 min (static ~1.5, frontend ~2.5) | ~30 | ~8 |
| One mid package (e.g. workspaces) | 7-11 min | ~5 min | ~32-36 | ~14 |
| Engine / db / kernel (everything above affected) | 11-20 min | ~6-7 min (engine shard + api in parallel) | ~37-45 | ~26-30 |
| Nothing changed (re-run) | ~2.5 min (lint) | ~1.5 min (all hits) | ~27 | ~8 |

Top wins, in order:

1. **Per-package cached lint (D1)**: -100 to -150 s on every run; fixes red PR lint.
2. **Parallel test groups (D6, D7)**: big changes go from 434-854 s of tests to the slowest group,
   about 3-4 min of wall saved on half the dev runs.
3. **Skip/gate (D5, D11)**: docs runs from ~27 to 2 billed minutes; macOS gating saves ~20
   billed minutes on nearly every run (the largest minutes item on the plan).
4. **Push scope against `event.before` (D3)**: dev pushes stop re-running unrelated packages that
   missed the cache (cache cannot cross from the PR's ref).
5. **Test setup (D13, D14) and flake fixes (D12)**: unmeasured; target 20-30% off api and engine,
   and no reruns for `EADDRINUSE`.

---

## 5. Build steps

Max 2 implementers at once. **[WF]** = touches `.github/workflows/` (needs credentials with the
`workflow` scope to push).

| Step | Who | Depends on | Files | Acceptance (measurable) |
| --- | --- | --- | --- | --- |
| **S1** lint per package | Ada | - | 20 package.json, root package.json, turbo.json | On the homelab, with everything built: the set of (file, line, rule, severity) from `pnpm lint` equals the old `eslint .` output on the same commit (diff empty). On a clean clone with nothing built, `pnpm turbo run lint --filter=@polvo/web` builds web's deps first and reports 0 errors. A second `pnpm lint` on the unchanged tree is 100 % cache hits in under 10 s. Peak RSS of the largest per-package lint recorded; each under 3 GiB, or the package's script gets an explicit heap and the doc says so. |
| **S2** scope script | Ada | - | `scripts/ci-scope.mjs`, `scripts/ci-scope.test.mjs` | `node --test scripts/ci-scope.test.mjs` green, with cases: docs-only (root, `docs/`, `deploy/workspace/README.md`) → skip; `apps/web/**` only → packages [web], groups [frontend], no isolation/macOS; `packages/db/**` → engine, api and rest groups present; each D4 file → full; unknown root file → full; push with all-zero or non-ancestor `before` → full; `deploy/workspace/install.sh` → scripts + macOS + isolation, no test groups; `scripts/ci-scope.mjs` itself → full. Runs without network. |
| **S3** api test harness | Ada | - | api test support files (3.1) | `pnpm --filter @polvo/api test` green 3 times in a row on the homelab with `--maxWorkers=4`. The contract + e2e project run 10 times at turbo concurrency 4 with no `EADDRINUSE`. api vitest `Duration` (forced) recorded before and after; the template database is created once per run (log line) and dropped at teardown (no `polvo_tpl_%` database left after the run). |
| **S4** workflow **[WF]** | Ada | S1, S2 | `.github/workflows/ci.yml`, `turbo.json` (test outputs) | `actionlint` clean. On GitHub, PRs from throwaway branches: a docs-only PR finishes (`ci ok` green) in under 1 min of wall; a web-only PR runs no engine, api or rest test job and no Postgres; a `turbo.json` touch runs every group; a second run of an unchanged commit shows all turbo tasks as cache hits in the summary; macOS runs only for the install paths; a failing test in one group turns `ci ok` red while other groups finish. |
| **S5** local and agents | Ada | S1, S2 | `scripts/check-changed.mjs`, root `package.json` (`check:changed`), `AGENTS.md` | `pnpm check:changed` on a branch that changed only `apps/web` runs lint, typecheck and test for web only (turbo summary), and the full set after touching `turbo.json`. AGENTS.md names it, and every command it names exists. |
| **S6** vitest experiments | Ada | S3 | engine/ui/web/api vitest configs | For each D14 item: forced `Duration` before/after on the homelab, and 3 consecutive green CI runs. Kept only if it saves 15 % or more of that package's duration; otherwise reverted and the number noted in the review. |
| **S7** measure | Nova (after the owner pushes) | S4, S5, S6 | `docs/plans/ci-speed.design.md` section 4 "measured" column | Before/after table from real runs for the five rows of section 4, from `gh run view --json jobs` (wall) and per-job rounded minutes. |
| **S8** review | Nebula | S7 | | Security: no secrets, no `pull_request_target`, every action pinned, `ci ok` cannot go green when `changes` failed or a needed job was cancelled. Scope rules match section 2. |

Edges: S1 ∥ S2 first; then S4 (needs S1, S2) ∥ S3; then S5 (needs S1, S2) ∥ S6 (needs S3); then
S7, S8. Shared files: root `package.json` is touched by S1 and S5 (serialized by S1 → S5);
`turbo.json` by S1 and S4 (serialized by S1 → S4); `apps/api/vitest.config.ts` by S3 and S6
(serialized by S3 → S6). Only S4 touches `.github/workflows/`.

### 5.1 Autofix "checks before a fix" for this repository, after this work

The sandbox has no `.git` and wipes caches per batch (spike section 1), so `--affected` and the
turbo cache do nothing there. Suggest the four root scripts unchanged in name, so
`suggestChecks` (`packages/plugins/github/src/lookup.ts` on `feat/github-autofix`) needs no code
change: `pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm test`. After S1, `pnpm lint` is one
process per package and should fit the 4 GiB data limit (to confirm in S1's RSS number); `pnpm test`
still needs the spike's `--nproc 1024` or `--concurrency=2`.

---

## 6. Risks

- **Undeclared inputs.** A test that reads a file outside its package (like `ui` reading
  `docs/design/moodboard-a/polvo-engine.js`) is invisible to both `--affected` and the cache. The
  weekly forced run finds them; when one is found, it goes into that task's `inputs` in turbo.json.
- **ESLint per-package parity.** projectService picks each file's nearest `tsconfig.json`, the same
  as today, but S1's diff is the proof; a non-empty diff stops S1.
- **Minutes on big changes.** Six parallel jobs each pay ~40 s of setup and a rounded minute; a
  run where everything is affected bills about the same as today minus macOS. If minutes run
  short, merge `frontend` and `rest`, or drop the engine shard first.
- **Cache scope.** `main` cannot read `dev`'s caches; release merges stay full and slower.
- **`ci ok` logic.** A wrong `if:` makes a skipped-by-error job look green. S4's acceptance and
  S8's review test that `changes` failing turns `ci ok` red.
- **`isolate: false`** can leak module state (the `@polvo/db` pool is module-global; tests close and
  reopen it per file today). Guarded by S6's 3-green-runs rule.
- **Push to dev compared with `event.before`.** A failed or cancelled dev run is not rechecked by
  the next push (it only checks its own diff). The nightly full run is the backstop; a red dev run
  still needs a person to look.
- **Undeclared cross-package reads (review M1).** A test reading another package it does not
  depend on is now listed in `EXTRA_DEPENDENTS` (scripts/ci-scope.mjs) with a matching turbo
  input, and `scripts/cross-reads.mjs` (static job) fails on a new one that is neither.
- **Retargeting a pull request does not re-run CI (review m3).** `edited` is not in the
  `pull_request` types. Running only when the base changed would need a job-level `if:` on
  `github.event.changes.base`; but an edit that is skipped still produces a `ci ok` check run
  with conclusion `skipped`, which GitHub counts as passing for a required check and which
  replaces a red `ci ok` on the same commit. It would also need its own concurrency group, or a
  title edit cancels the running CI. Not worth that: after a retarget, push a commit or close and
  reopen the pull request (`reopened` runs CI) so the scope is computed against the new base.
- **Workflow credentials.** S4 cannot be pushed by a token without `workflow` scope; the owner
  pushes it.

## 7. Not measured

- Per-package lint time and memory (S1 measures); total lint CPU may rise when every package
  builds its own type program from `.d.ts`.
- `provisionSpace` and `migrateAll` cost per call (S3 for api; engine decision deferred to the
  measurement in D13).
- Engine shard balance: vitest shards by file count, and the three slowest engine files (123 s
  together) may land in one shard.
- The runner's CPU count: the `Runner` step writes it to the job summary, which the API does not
  return; 2 vCPU / 8 GB is from the GitHub plan and the comment in `ci.yml`.
- `turbo ls --affected` output format on turbo 2.11.10 (S2 confirms; fallback: `turbo run
  test --affected --dry=json`).
- Whether `isolate: false`, `maxWorkers=3` or `deps.optimizer.ssr` help (S6).
- Billed minutes: estimated from wall times and rounding, not read from the billing page.
