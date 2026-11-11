# Test speed review (step `test-speed`)

Branch `feat/test-speed` off `dev` 18b5571. Machine: the 8-core Mac, Postgres in Docker
(`polvo-pg`). Measured 2026-11-11.

## Summary

- **The tests were never the hour.** A full forced `pnpm test` (turbo, no cache) took **4.6 min**
  before this work. Build 29 s, lint 68 s and typecheck 61 s make a forced `pnpm check` about
  **7.5 min**. The hour-plus runs came from several agents running full suites at once on the
  same machine and the same Postgres container. Under that load each package runs 3 to 6 times
  slower than it does alone. During this work another agent's `tsc` and `vitest` runs pushed the
  load average to 20.
- **Running the full suite twice on one machine hurts more than any single test does.** The
  changes that matter most are about not running it: `pnpm test:affected` and turbo's cache.
  When nothing changed, `pnpm test` now replays from cache in 0.3 s. Before, every run waited on
  `^build`.
- Test-level fixes with clean numbers (each package alone, 3 workers): kernel 10.1 s → 3.9 s,
  www 17.1 s → 10.5 s, API in-process suites 27.3 s → 14.7 s, API contract + e2e 66 s → 33 s.
- One test failed on every turbo run on macOS (`engine/untrusted-home`) and is fixed.
- The full forced turbo run, measured once at the end: **4.9 min, all green, 3,050 tests**.
  Before it was 4.6 min with one failure. The load average was 4 at the start of the "after"
  run and 17 to 20 by its end. The two wall times can't be compared fairly, and this work
  doesn't claim a full-run speedup.

## Before (dev 18b5571)

| Run | Wall |
| --- | --- |
| `turbo run build --force` | 29 s |
| `pnpm lint` | 68 s (0 errors, 255 warnings) |
| `turbo run typecheck --force` | 61 s |
| `turbo run test --continue --force` | 273 s, **1 failure** (`engine` untrusted-home) |
| Every package alone, one after another, 3 workers | 298 s total |

Per package, alone, 3 workers (wall, slowest files):

| Package | Wall | Slowest files |
| --- | --- | --- |
| apps/api (contract + e2e, serial) | 65.9 s | contract/chat 11.0, e2e/product 4.0, contract/automations 3.7 |
| apps/web | 51.1 s | agent-editor 10.4, automation-editor 7.9, automations-screens 7.0 |
| packages/engine | 29.2 s | threads 9.4, delegation/lifecycle 6.7, runs/lifecycle 5.4 |
| apps/api (in-process) | 27.3 s | setup-race 12.6, auth 7.6, chat 3.7 |
| apps/www | 17.1 s | App 14.8 (one file) |
| packages/ui | 15.8 s | 57 small files, mostly jsdom start-up |
| packages/automations | 13.4 s | recovery 10.4 (one test: every kill point) |
| packages/kernel | 10.3 s | fakes 9.1 (one test waited 6 s for a planted leak) |
| plugins/github | 8.6 s | fix 4.5 |
| packages/workspaces | 7.0 s | actions 5.8, attacks 4.7 |
| packages/db | 6.2 s | threads 2.7, migrate 2.1 |
| everything else | < 6 s each | |

Under `turbo run test` (4 packages at a time, 2 workers each) the same packages took 2 to 5 times
longer. engine went from 29 s to 136 s, web from 51 s to 132 s, ui from 16 s to 68 s. Running
packages side by side gained nothing over running them one by one (273 s against 298 s). The
suite saturates the CPU and the Docker VM, so total CPU is what limits it, not scheduling.

## What changed

| Commit | Change | Effect |
| --- | --- | --- |
| `test(engine): untrusted-home keeps its setgid bit…` | Turbo doesn't pass `TMPDIR`, so `os.tmpdir()` became `/tmp`, whose group is `wheel`. macOS then drops setgid on chmod. The test now gives its temp dir our own group. | Fixes a failure on every turbo run on macOS |
| `test: resolve @polvo/* to source in tests…` | `vitest.shared.ts` maps every package export `./dist/x.js` to `./src/x.ts`, and every vitest config uses it. Turbo `test` depends on a transit node (`^transit`) instead of `^build`, so caches still break when a dependency changes. `TMPDIR` now passes through turbo. | Tests need no build of their dependencies. Checked by running every package with all `dist/` folders removed. Only pages, site-kit and api still build first, because they run Node outside vitest. |
| `test(api): a cheap password hasher…` | `createAuth` takes an optional hasher, passed in code only. There's no env or config key for it, and it's refused when `production` is set. `world.ts` uses a salted SHA-256. | API in-process suites 27.3 s → 14.7 s (setup-race alone hashed about 120 times at about 65 ms each) |
| `test(api): contract and e2e files run in parallel` | `fileParallelism: false` is dropped. Each file already had its own database, data dir, ports and worker process. | 66 s → 33 s |
| `test(api): e2e product suite down to smoke paths…` | See below | Lighter e2e. Speed gain is small, since the file shared one server |
| `test(kernel): the expected-leak conformance case waits 300 ms…` | `pluginConformance` takes `leakSettleMs` (default stays 6000 ms). Only the test that plants a leak, and so always waits the whole time, shortens it. | kernel 10.1 s → 3.9 s |
| `test(api): unit and e2e suites in one vitest run…` | The two api configs become two projects of one run with one worker pool | Removes the serial gap between them |
| `chore: pnpm test:affected…` | `turbo run test --affected`, with `TURBO_SCM_BASE` defaulting to `dev`. Uncommitted changes count. | Changing `plugin-slack` runs only slack and api tests. Changing `web-tools` runs web-tools, research and api. |
| `test(www): split the landing page test…` | App.test.tsx is split into page, demo and diagrams files, with shared clock helpers | www 17.1 s → 10.5 s |
| `docs: test:affected…` | CONTRIBUTING and docs/dev.md: commands and the rules that keep runs fast | |
| `chore(lint): vitest.shared.ts is tooling…` | Linted without type information, like the `*.config.ts` files | Lint stays at 0 errors |

## After

Final runs, one after another, on the shared machine:

| Run | Wall | Load average at start |
| --- | --- | --- |
| `turbo run test --continue --force` (includes the api build chain) | 295 s, 38/38 tasks green, 3,050 tests | 4.4, rising to about 17 during the run |
| `pnpm lint` | 87 s, 0 errors, 255 warnings (same as before) | 17.5 |
| `turbo run typecheck --force` | 68 s | 8 |
| `turbo run test` again, nothing changed | **0.3 s**, 38/38 cached | 11 |

Per package, alone, 3 workers: kernel 3.9 s, www 10.5 s, api in-process 14.7 s, api contract +
e2e 33 s. These were measured while the load was moderate. The api's combined run took 86 s with
the load average at 20.

## What left the e2e suite, and where its coverage lives

`apps/api/test/e2e/product.test.ts` keeps five smoke paths over the composed server: setup,
sign-out and sign-in, a chat that streams to the end, a permission approval, one automation run,
and a plugin switched on (Slack, a message both ways, a stranger ignored).

| Removed from e2e | Now covered by |
| --- | --- |
| /new with unsaved work | `contract/chat.test.ts` "/new with unsaved work: 409 asks…", which also checks the divider |
| a skill reaches the run | `contract/skills.test.ts` "journey: give the skill to an agent…", which also checks the SKILL.md the plugin writes |
| delegation over a line | `contract/chat.test.ts` "delegation: the parent's run links the helper's own session" |
| page built, published, served to the owner only | `contract/pages.test.ts` publish flow (anonymous 401, signed redirect, page body) plus the agent's own publish request and the polvo-site build |
| schedule on a fake clock | `contract/automations.test.ts` "a schedule fires at its slot…", which also checks missed slots |
| marketplace set `core/morning-summary` | **moved** into `contract/market.test.ts` (new test, same assertions, undone afterwards) |
| research plugin: routine off, Iris, no agent issue | **moved** into `contract/plugins.test.ts` "switching Research on…" |

Unchanged: `e2e/leak.test.ts` (secret leak guard) and `e2e/process.test.ts` (built process,
crash recovery, SIGTERM leaves no child). Nothing that tests a loop guard, push guard, sandbox or
the redactor was touched. Those tests live in engine, kernel and workspaces, which kept every
test.

## Levers tried and dropped

- **Template database** (`CREATE DATABASE … TEMPLATE`): a full `migrateAll` on an empty
  database takes 57 ms and creating the database 49 ms. There was nothing to save.
- **`synchronous_commit=off`** on test connections: no measurable change on engine across four
  alternating runs.
- **One root vitest process for every package** (`test.projects`): 271 s against turbo's 273 s,
  with about 10% less CPU. It also showed two tests that depend on the working directory
  (`web/test/team-rules.test.ts` reads `../packages/bundles/content/team.json` from the cwd;
  `api/test/push-webpush.test.ts` "vapid-keys" prints to stderr when run from the root). It isn't
  worth losing turbo's cache over. Those two tests pass from their own package, which is how
  they run.
- **`pool: threads`** for jsdom (web): 39 s became 87 s. Forks stay.
- **`userEvent.setup({ delay: null })`**: no change on agent-editor. The cost is React rendering,
  not keystroke timers.
- **`isolate: false`** for contract/e2e: collect time went from 28 s to 11 s, but the wall time
  stayed the same (chat.test is the long pole), and modules would share state across files.
  Not kept.

## Risks

- **Source-resolved tests vs the published `dist/`**: tests no longer check the built JS of
  dependencies. `tsc` builds still run in `pnpm build` and `typecheck`, and api's e2e
  `process.test.ts` runs the real built `dist/main.js` with built dependencies, so a broken
  build is still caught.
- **Turbo cache correctness** now rests on `^transit`, which hashes dependency packages' inputs
  without building them. A test that reads a file outside its package and its dependencies won't
  be invalidated by changes to that file. The web team-rules test reads `packages/bundles`, but
  web doesn't depend on bundles. That gap already existed before.
- **Parallel contract/e2e files**: isolation rests on per-file databases, data dirs, random ports
  and one process per worker. A new contract file that writes shared state (a fixed port, a
  shared directory, `process.env` read by another file's server) would make the suite flaky.
  This is documented in CONTRIBUTING.
- **The test-only password hasher** is reachable only through `createAuth`'s third argument,
  and it's refused when `production` is set. The contract and e2e suites, and the built process,
  still use scrypt.
- **No full-run speedup is proven on a quiet machine.** The machine was shared with other
  agents during every measurement. The isolated per-package numbers are the reliable ones.

## Recommendations (not done here)

- Agents should run `pnpm test:affected` or one package while iterating, and keep one full
  `pnpm test` per merge. They shouldn't run full suites in several worktrees at once (see the
  ministack memory note on parallel worktrees). That one habit matters more than everything
  above.
- If `pnpm check` time matters, `turbo run build typecheck test && pnpm lint` would overlap the
  tasks in one graph. Lint (type-aware ESLint over the whole repo, 68 to 87 s) could also be
  scoped to changed packages when iterating.
- `automations/recovery.test.ts` (one test, about 10 s, every kill point) and
  `contract/chat.test.ts` (about 11 s) are now the long poles of their packages. Each could be
  split across files if a package's wall time starts to matter.
