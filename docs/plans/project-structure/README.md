# Project structure refactor: the specs

Status: three specs, cross-checked against `origin/dev` at `91c0a4be`, awaiting owner sign-off on
the decisions below. No code has moved. No build, lint or test was run for the specs or for the
cross-check; every claim marked verified was verified by reading the code.

| Spec | Covers | Sub-steps |
| --- | --- | --- |
| [`01-launcher.spec.md`](01-launcher.spec.md) | Steps 1 and 2 of [`../project-structure.design.md`](../project-structure.design.md): the two service keys, the `Launcher`, capabilities | S1, 2a to 2f |
| [`02-engine-boundaries.spec.md`](02-engine-boundaries.spec.md) | Step 3: the seven back-edges, the engine-area lint rule, the package table | 3A to 3D |
| [`03-api-modules-and-ground-rules.spec.md`](03-api-modules-and-ground-rules.spec.md) | Step 4: `apps/api` modules, the ground-rule text, the path-keys guard | P0, 4.0 to 4.3 |

The three were written independently. This file ties them together: one order, one enforcement
design, one decision list, one verification plan. Where a spec and this file disagree, this file
is newer. Edits made to the specs by the cross-check are marked "Revised after cross-check" in
place.

---

## Order of all sub-steps

Each sub-step is a branch off `dev`, checked on the check box, merged locally. Step 4 is one
branch with four commits. An arrow means "must be merged before the next starts".

```text
Lane A (kernel, engine)   S1 → 2a → 2b → 2c → 2d → 2e → 2f → 3A → 3C → 3D
Lane B (apps/api)         4.0 → 4.1 → 4.2 → 4.3        one branch, one merge
Lane C (scripts)          P0, then 3B

Before anything           I0: run `node scripts/test-isolation.mjs` once on the check box, on dev
```

What may run at the same time:

| Group | Sub-steps | Condition |
| --- | --- | --- |
| 1 | I0, P0, S1, 4.0 | None share a file. P0 merges before 2a (both edit `ISOLATION_PATHS`) |
| 2 | Lane A from 2a on, lane B (4.1 to 4.3), 3B | Lane B merges `dev` before its full check. 3B starts after P0 (same `lint:root` line in `package.json`) |
| 3 | 3D against lane B | Never open together: 3D edits `apps/api/src/routes/proposals.ts` and `review.ts`, which 4.2 renames and 4.1 edits. Merge lane B before 3D starts, or start 4.1 after 3D merged |

Inside lane A nothing runs in parallel. 01 first had 2b beside 2c; they share
`packages/workspaces/src/proc.ts` and the legacy lint list, and the isolation suite runs one at a
time on a host.

Why this order:

| Edge | Reason |
| --- | --- |
| P0 → 2a, P0 → 3B | P0 turns `ISOLATION_PATHS` into an array and appends to `lint:root`; 2a adds five entries, 3B appends to the same line |
| S1 → 2a | Both edit `packages/kernel/src/harness/index.ts`; S1 deletes two files in the folder 2a reorganises |
| 2a → 2b … → 2f | 2a keeps legacy exports that 2b to 2e stop using and 2f removes. 2c to 2e share `core/context.ts`, `packages/engine/src/index.ts`, `apps/api/src/compose.ts` |
| 2f → 3A | 2a and 3A each add a rule to `eslint-rules/index.js` and a block to `eslint.config.js`; 2b to 2f delete lines there. 3A lists the engine's edges after step 2 changed them |
| 2e → 3C, 3D | 2c and 3C both edit `checks/index.ts`; 2c, 2e and 3D edit `compose/index.ts` and the engine README |
| 3A → 3C → 3D | 02: the rule first with today's exceptions, each inversion removes its lines |
| 4.0 → 4.1 → 4.2 → 4.3 | 03: pin the route table, pull shared helpers out, move, then docs |

2a is the largest sub-step (about 14 kernel files, the lint rule, two moves out of the engine).
Make it two commits on its branch: the additions (interface, local launcher, fake, conformance
suite, rule), then the switch of `run.ts`, `duplex.ts`, `execCapture` and `compose.ts`. The
second diff is then the one that changes behaviour, and it is small.

### Files more than one sub-step edits

| File | Edited by, in order | Note |
| --- | --- | --- |
| `eslint.config.js` | 2a (add `polvo/no-spawn` and its legacy list), 2b to 2e (each deletes its legacy lines), 2f (deletes the list), 3A (add `ENGINE_AREAS`), 3C, 3D (delete `except` lines) | P0 reads it and edits nothing in it |
| `eslint-rules/index.js`, `index.test.mjs` | 2a, 3A | |
| `scripts/ci-scope.mjs` (`ISOLATION_PATHS`) | P0 (array; `apps/api/src/purge.ts` and `ops/` if M4), 2a (five entries) | Without P0, 2a edits the regex and M4 rides with it |
| `package.json` (`lint:root`) | P0, 3B | |
| `turbo.json` | P0 only (`"cache": false` on `//#lint:root`) | |
| `scripts/checks.mjs`, `scripts/test-lanes.mjs` | Nobody | The isolation suites stay outside `checks.mjs` |
| `scripts/test-isolation.mjs` | P0 (exports `SUITES`) | In `ISOLATION_PATHS`: run the suite once after P0 |
| `AGENTS.md` | 4.3 (section "Where code goes", line 19), 2f (the process line), 3A and 3B (their words in "Who may import whom") | Whoever comes after 4.3 edits the section; before it, 2f puts its line under "Rules" and 4.3 moves it |
| `docs/coding-standards.md` | 2f (rule, row in the `polvo/*` table), 3A (module layout, row), 4.3 (naming, routes, tests, module layout) | Different sections |
| `docs/architecture.md` | 2a ("The harness contract"), 3B and 4.3 (both the last paragraph of "Who may import whom"), 3D ("Orchestration"), 4.3 ("A request") | 3B and 4.3: the later one keeps both sentences |
| `docs/security.md` | 2a, 2c, 2e | |
| `packages/engine/README.md` | 2c, 2e, 3A, 3D, 4.3 (line 1084) | |
| `packages/kernel/README.md` | S1, 2a | |
| `packages/workspaces/README.md` | 2b, 2c, 4.3 (line 137) | |
| `apps/api/src/compose.ts` | 2a, 2e (launcher), 4.1 (line 79) | Different lines |
| `apps/api/src/purge.ts` | 4.1 (line 44); 2c only if its signature changes | |
| `apps/api/src/routes/proposals.ts`, `review.ts` | 4.1, 4.2, 3D | See group 3 above |
| `packages/engine/src/checks/index.ts` | 2c (lines 219-280), 3C (lines 70, 321) | |
| `packages/engine/src/compose/index.ts` | S1, 2c, 3D | |
| `packages/engine/test/support/engine.ts` | 2c or 2e (a launcher whose proof comes from the test config) | 3D leaves it alone |
| `packages/kernel/src/testing/` | 2a only (fake launcher, launcher conformance, one check in `conformance/harness.ts`) | |

---

## One enforcement design

The three specs proposed three mechanisms for the same job. They reduce to this:

| What is enforced | Mechanism | Where | Exceptions live in |
| --- | --- | --- | --- |
| Nothing starts a process outside the local launcher | Local rule `polvo/no-spawn` | `eslint-rules/index.js`, one block in `eslint.config.js` | A second block that turns the rule off per file, during 2a to 2e only |
| Engine areas import one way | Local rule `polvo/engine-areas` | Same plugin; options `ENGINE_AREAS` in `eslint.config.js` | `except` in `ENGINE_AREAS`, with a test that fails on a stale entry |
| An API module imports no other module | A vitest file that resolves imports | `apps/api/test/module-layout.test.ts` | `ALLOWED` in that file |
| Package edges | `scripts/package-edges.mjs` in `lint:root` (decision L3) | `scripts/` | The table in the script |
| A path in the tooling matches a file | `scripts/path-keys.mjs` in `lint:root` (decision M2) | `scripts/` | None |
| The database boundary | Unchanged: `dbBoundary` | `eslint.config.js:223-262` | Unchanged |

The rule that makes it coherent: **no new block sets `no-restricted-imports`,
`@typescript-eslint/no-restricted-imports` or `no-restricted-syntax`.** In flat config a later
block replaces a rule's options for the files it matches. Both core rules are set by `dbBoundary`
for every source file, and the typescript-eslint one by the package-internals ban
(`eslint.config.js:323-333`). A local rule has its own name and replaces nothing, so its block
can sit anywhere and be turned off per file.

The cross-check found that 01 broke this: its block after `dbBoundary` would have removed the
driver ban and the SQL ban from `apps/api/src` and every `packages/**/src`, with no test going
red. 01 now uses the local rule. 02 already did. 03 warned of the trap and uses a test.

Rule tests are `RuleTester` cases in `eslint-rules/index.test.mjs`, plus
`eslint-rules/engine-areas.test.mjs` against the real tree. `pnpm lint:root` runs them, and a
step check always runs `lint:root` (`scripts/ci-scope.mjs:231`). `pnpm lint` through turbo may
serve a cached `lint:root`, because its inputs are root files only (`turbo.json:86-89`); P0 turns
that cache off.

---

## Owner decisions (2026-11-26)

The owner answered M1 to M4 and D1 to D4 directly and told the orchestrator to take the best default
for the rest, favouring a simple workflow over a stricter security posture. The whole flow runs
unattended; the owner reviews after and may ask for any of these to be reverted.

| Id | Decision | Source |
| --- | --- | --- |
| L1 | Local rules in `eslint-rules/` | default (recommendation) |
| L2 | Engine README "Step" column replaced by the group | default (recommendation) |
| L3 | Three fixed package rules only, no full table | default (recommendation) |
| D1 | `runAs` and `chown` stay visible to plugins until Sandcrab | owner |
| D2 | The pid in `RunHandle` and its two columns stay until Sandcrab | owner |
| D3 | The health probe keeps running as the app's user | owner |
| D4 | No deploy per sub-step: one deploy at the end of the flow | owner (overrides the recommendation) |
| M1 | `market/`, `push/` and `plugins/registry.ts` stay outside `modules/`; importing a `*.routes.ts` file is forbidden outright | owner |
| M2 | The path-keys guard is its own step before step 1 | owner |
| M3 | `apps/web/src/lib/signals.ts` is deleted in its own commit | owner |
| M4 | `purge.ts` and `ops/` join `ISOLATION_PATHS` in P0 | owner |
| X1 | Step 2 covers every process, with its three behaviour changes | default (recommendation) |
| X2 | Isolation suites run by hand on the check box, baseline first | default (recommendation) |
| X3 | The two mappers in the review route file move to `src/dto/` in 4.1 | default (recommendation) |

Because of D4, every "deploy and check live" line in the specs' sub-steps is done once, after the
last sub-step, on the one deploy. Rollback is the image that was live before the flow.

## Decisions for the owner

Each has the options, the recommendation, and what changes in the specs if the other option is
picked.

| Id | Question | Options | Recommendation | If the other option is picked |
| --- | --- | --- | --- | --- |
| L1 | Lint mechanism for steps 2 and 3. The design said `no-restricted-imports` blocks | (a) local rules in `eslint-rules/`. (b) `no-restricted-imports` | (a) | 02: the "Engine areas" section is rewritten as lists merged into `dbBoundary`'s options through `banDrivers(keys, extraPaths)`; "no other area" becomes a hand-kept list of folder names; the unclassified-folder check and the stale-exception test go. 01: its module list and selectors go into `dbBoundary` too (01 says how). 03's tooling row on `eslint.config.js:223-262` then applies as written |
| L2 | "Step" column of the engine README's layout table | (a) replace with the group. (b) keep and add a group column | (a) | 3A edits one more column |
| L3 | Package table (`scripts/package-edges.mjs`). Not in the design; 02 had decided it | (a) exact table. (b) only the three fixed rules. (c) nothing | (b): no second copy of 24 `package.json` files to keep | (a): 02 as written. (c): 3B is dropped, with its lines in `docs/architecture.md`, `AGENTS.md` and `lint:root` |
| D1 | `RunRequest.runAs` and `chown` stay visible to plugins | (a) leave; Sandcrab deletes them. (b) a kernel helper now | (a) | 2a gains a helper and three plugin files |
| D2 | Crash recovery keeps a pid in `RunHandle` and two columns | (a) keep. (b) one opaque column now | (a) | A migration for both backends; `orphan` and `reap` change shape |
| D3 | Health probe runs each harness CLI as the app's user (01, finding F1) | (a) leave. (b) run as the reserved check uid now | (a) | 2a changes row 3 of the spawn table; needs a live test of `claude auth status` and `cursor-agent status` with no network and an empty HOME, which nobody has done |
| D4 | Deploys during step 2 | (a) after every sub-step. (b) after 2a, 2c, 2e | (a) | Live checks of two sub-steps are done together; a fault is two reverts away |
| M1 | Host services (`market/`, `push/`, `plugins/registry.ts`) | (A) stay outside `modules/`. (B) move in, as the design's tree | (A) | 36 moves, about 23 test imports and 36 doc lines; the module test can only check "do not import a `*.routes.ts`"; lane B waits for step 2 again (`compose/harness.ts`) |
| M2 | Path-keys guard as its own step before step 1 | Yes or no | Yes | P0 is dropped; 03's tooling checklist is read by hand at each sub-step; 2a edits the `ISOLATION_PATHS` regex directly |
| M3 | `apps/web/src/lib/signals.ts` has no importer (verified) | Delete in its own commit, or leave | Delete | Nothing else changes |
| M4 | `apps/api/src/purge.ts` and `apps/api/src/ops/` in `ISOLATION_PATHS` | Add in P0, or leave | Add | The isolation suites do not run when those change, as today |
| X1 | Step 2 is wider than the design: every process goes through the `Launcher`, not only those of a run user, and three behaviours change on purpose (`execCapture` output capped at 8 MiB, workspaces kills the process group, more run-user holds). The design said "unchanged in behaviour" | (a) accept 01. (b) hold to the design | (a): one rule to lint ("no `child_process`") and the three changes are stricter | 01 keeps `packages/workspaces/src/proc.ts` spawning for host-user commands, the lint rule needs a way to tell the two apart, and `exec` gains flags to keep the old kill and cap behaviour |
| X2 | The isolation suites are not part of `checks-remote.mjs`, and nobody has run them on the check box | (a) by hand over ssh, after a baseline run on `dev`. (b) teach `checks.mjs` a lane for them | (a) for this refactor | A new sub-step before 2a that edits `scripts/checks.mjs` and `checks-remote.mjs` |
| X3 | `routes/review.ts` exports two mappers; 03's rule says a module holds none | (a) move them to `src/dto/` in 4.1. (b) word the rule as "a mapper a second file needs" | (a), after checking which tests import them from the route file | (b): one sentence changes in 03's rule and in the `AGENTS.md` text |

Decided in the specs and not reopened here: the bound launcher and the `host` and `run`
identities (01); the port on `EngineExtension`, proposals built by `createOrchestration`,
`Engine.proposals` removed, nine recorded exceptions (02); explicit registration, tests stay in
`apps/api/test/`, one move commit, the route-table snapshot (03).

Unresolved between the specs, for the owner to settle with the decisions above: none beyond L1,
L3, X1 and X3.

---

## Verification plan

Checks run on the check box, never on a laptop. "Step" is
`node scripts/checks-remote.mjs --scope step --ref HEAD --base origin/dev`, then
`node scripts/checks-remote.mjs result <run-id> --wait`. "Isolation" is
`node scripts/test-isolation.mjs` on the check box, one run at a time, started with
`node scripts/checks-remote.mjs isolation` (see "Isolation suites on the box" below). A sub-step
that touches `packages/kernel` tests every package.

| Sub-step | Check | Isolation by hand | Deploy, then live check |
| --- | --- | --- | --- |
| I0 | None | Yes, on `dev`: the baseline | No |
| P0 | Step (root lint, script tests) | Yes, once (`test-isolation.mjs` changed) | No |
| S1 | Step | Yes (`packages/kernel/src/harness/` changed) | With 2a |
| 2a | Step | Yes | Yes: `polvo verify`; one run per harness (Claude Code on `cli` and `acp`, Cursor, Codex, Antigravity); stop a run mid-turn and find no process of the space's uid; the plugins page shows each CLI's version |
| 2b | Step | Yes | Yes: a chat that commits; merge a child; "Open a pull request"; delete a workspace |
| 2c | Step | Yes | Yes: a check from a chat and one stopped mid-way; a GitHub fix check in a slot, with and without the registry; restart during a run and read the recovery line; delete a space |
| 2d | Step | Yes | Yes: sign in to Claude Code (token) and to Codex or Antigravity (file), cancel one mid-way; install one CLI |
| 2e | Step | Yes | Yes: `polvo verify`; "Work without asking" runs without prompts; a computer run gets its shell; `GET /api/instance/isolation` equals the body saved before |
| 2f | Step, then `--scope full` on merged `dev` | Yes | Yes: the 2a list again |
| 3A | Step (root lint) | No | No |
| 3B | Step (root lint, script tests) | No | No |
| 3C | Step | No | With 3D |
| 3D | Step, then `--scope full` on merged `dev` | No | Yes: the seven checks of 02, "On the live server" |
| 4.0, 4.1, 4.2 | Step, each commit | 4.1 only if M4 was taken | No |
| 4.3 | `--scope full` on the branch after merging `dev` in | No | Yes: `/health` and `/api/about`; the browser pass of 03 with `agent-browser`; `polvo` on the host still runs |

Deploy cadence, with D4 (a): seven deploys for step 2 (S1 rides with 2a), one for step 3, one
for step 4. P0, 3A and 3B change tooling only and are not deployed. Every hand-over says which
live checks were done and which were not.

Rollback is `git revert -m 1 <merge>` and a redeploy, or `polvo rollback`. No sub-step has a
migration or changes anything on disk. Revert in reverse order of merging: inside step 2 only
the newest merged sub-step is safe to revert alone; in step 3, D then C; step 4 reverts cleanly
only while no later commit edited a moved file, else fix forward.

Acceptance lines the cross-check changed because they could not be checked on the box: the two
"try it, do not commit it" lines of 02 (A and B) now point at the fixture and `RuleTester` cases.

### Isolation suites on the box

Written by I0 (2026-11-26). The isolation suites (`scripts/test-isolation.mjs`: the entrypoint's
refusals, then `test/isolation/` of `packages/engine`, `packages/plugins/cursor` and `apps/api`
inside the workspace container) run on the check box through `checks-remote.mjs`, from your
worktree:

```sh
node scripts/checks-remote.mjs isolation --ref HEAD --wait
# or start it, then read it like any check:
node scripts/checks-remote.mjs isolation --ref HEAD
node scripts/checks-remote.mjs result <run-id> --wait
node scripts/checks-remote.mjs status          # "isolation: busy" while one runs
```

It pushes the commit into the box's mirror, as a check does, and starts a systemd unit
`polvo-isolation-<id>` in the checks' slice. That unit runs as the ssh login, not as the checks
user: the suites need Docker, which the checks user must never have. It checks the commit out in
its own clone (`/opt/polvo/isolation/repo`), runs `pnpm install --frozen-lockfile`, then
`node scripts/test-isolation.mjs`. Results are in the same runs folder as the checks
(`summary.txt`, `output.txt`, `exit-code` last). The summary's first line reads
`ISOLATION <sha>: GREEN|RED (exit N) in S s`; then the entrypoint lines and each suite's totals.

- **One at a time.** The Compose project (`polvo-isolation`) and its host ports (4820, 4830) are
  fixed, so a host runs one isolation run at a time. A second one waits for the first's lock
  (`/opt/polvo/isolation/lock`); it does not fail. Do not start one while `status` says
  `isolation: busy` unless you mean to queue it. The three check slots keep running beside it.
- **How long.** About 2 minutes once the box has the image and a warm install (130 s measured).
  The first run on a box builds the image `polvo-isolation:base` and installs from scratch: about
  8 minutes (486 s measured). A change to `deploy/workspace/Dockerfile` rebuilds the image. The
  image stays on the box for the next run.
- **Baseline.** `origin/refactor/structure` at `92e76aa0` (the same code as `dev`) plus I0's
  script changes, run twice: GREEN both times. Entrypoint 5 of 5; engine 9 files, 147 passed and 1
  skipped; cursor 1 file, 7 passed; api 2 files, 12 passed. The one skip is expected and not a
  failure to fix: `harness-install.test.ts`, "a real Claude Code install, when there is one",
  skips because the throwaway harness volume has no real Claude Code. There are no known failures
  to ignore: any red is new.
- **The subnet.** The script's default network, `172.30.48.0/24`, overlaps a Sandcrab tap on the
  box (`172.30.48.0/30`). The box's entry in `~/.config/polvo-checks/hosts.json` therefore has
  `"isolationSubnet": "172.31.48.0/24"`, which reaches the script as `POLVO_ISOLATION_SUBNET`.
  The run refuses a subnet the host already routes, and a commit whose `test-isolation.mjs`
  does not read that variable (a branch from before I0: merge `origin/refactor/structure`).
- **Stop, leftovers.** Stop with `ssh <box> sudo systemctl stop polvo-isolation-<id>`: the script
  tears its project down. A project a killed run left up is removed before the next run starts.
  Nothing outside the `polvo-isolation` project is touched; the image `polvo-isolation:base` is
  the only thing that stays.

---

## What the cross-check verified, and what it corrected

Verified by reading the code at `91c0a4be`:

- 01: the step 1 importer table is complete; a service key is `{ id }` and neither id is in
  `SPACE_BOUND_SERVICES`; eleven keys in `services.ts` (446 lines); the spawn inventory covers
  every `node:child_process` import and every `process.kill(` in `packages/*/src`,
  `packages/plugins/*/src` and `apps/api/src` (`apps/api/src` has none; `sandbox/netns.ts` and
  `isolation/probes.ts` only name it inside script text); the callers of the sweep functions;
  the ten workspaces files that thread `setprivBin`; the two predicates, their lines and their
  two readers; `ISOLATION_PATHS` at `scripts/ci-scope.mjs:59` and finding F2; `scripts/checks.mjs`
  and `checks-remote.mjs` never run the isolation suites.
- 02: the seven back-edges, file and line; the nine imports from the run environment and
  harness operations into the core; the safety areas import no engine area; every folder and
  root file of `packages/engine/src` is in exactly one group; the package table equals the 24
  `package.json` files; `lint:root` picks up `eslint-rules/*.test.mjs`; the lines cited for the
  port (`sessions/actions.ts:108-145`, `orchestration/index.ts:99`, `merge.ts:489,723`,
  `proposals/tools.ts:201`, the two API routes, the eight test references).
- 03: 22 route files, 49 to 534 lines; `app.ts:158-179`; the 24-file move map against the tree;
  the five cross-imports and the three host files that import a route file; six test imports
  name a moved file; 11 doc lines in 8 files; the `eslint.config.js` line references;
  `--passWithNoTests` at `scripts/checks.mjs:224`; script tests run only for a change outside
  the packages (`ci-scope.mjs:233`); `lib/signals.ts` has no importer.

Wrong and corrected in the specs:

| Spec | Was | Is |
| --- | --- | --- |
| 01, "Enforcement" | A block after `dbBoundary` setting `no-restricted-imports` and `no-restricted-syntax` | Would have replaced both rules of `dbBoundary` for all production sources. Now the local rule `polvo/no-spawn`; the rule test moved from `packages/kernel/test/` to `eslint-rules/` |
| 01, sub-step order | 2b and 2c in parallel, "no shared file" | They share `packages/workspaces/src/proc.ts` and the legacy lint list. Serial |
| 01, rollback | "2b to 2e can be reverted alone" | Reverse order; 2e depends on 2c, and all on 2f not being merged |
| 01, 2e | "Every expected sentence stays as it is" | True only if `packages/engine/test/support/engine.ts` gives test engines a launcher that proves from the config (`autonomy-wiring.test.ts:27`). Added. The three sentences live in `isolation/`, not imported from `runs/` |
| 01, `sweep` | Silent on a `run` identity with `runAs: null` | Rejects it: that is the app's own user |
| 01, 2e acceptance grep | Would hit five comments | Says which |
| 02, exceptions table | Six of nine line numbers one too low; `orchestration/limits.ts:6` | Corrected (`:7`) |
| 02, the rule's bullets | "Same area, else `may`" | Another area of the same group is allowed unless the group is in `alone` |
| 02, acceptance of A and B | "Try it, do not commit it" | Not possible on the box; the test cases are the evidence |
| 02, package table | Decided in the spec | Owner decision L3 |
| 03, order | "Can run beside steps 1 to 3" | Not beside 3D |
| 03, ground-rule text | Step 2 line about "a run user"; "the `ignores` of the ESLint block" | 01's wording; `except` in `ENGINE_AREAS`; names `scripts/package-edges.mjs` |
| 03, `ISOLATION_PATHS` row | Left out `scripts/test-isolation.mjs` | Added; the array of P0 holds folders and single files |

Not wrong, but smaller than stated: 01 counts 18 import lines for step 1 (19), "five" call sites
of `holdRunUser` (seven calls in four files). Not changed.

---

## What nobody has verified

- Any build, lint, typecheck or test. The specs and this cross-check are reading only.
- Answered by I0: `node scripts/test-isolation.mjs` runs on the check box (Docker 29.10,
  Compose 5.8.0) and is green there; see "Isolation suites on the box".
- 01: the count of 124 call sites in `@polvo/workspaces`; that no git setting needs a child to
  outlive the group kill; that the sandbox timing tests survive the extra layer; that
  `currentLauncher()` as module state is one instance when vitest aliases `@polvo/kernel` to
  `src/` (the hold registry works this way today); D3's unknown; the interactive sign-in, which
  only a person can check live.
- 01: `launchSpecOf` declares folders and a network that the local launcher does not enforce.
  Nothing tests those values until a second launcher exists. They are in the approved design;
  they are also the part written furthest ahead of Sandcrab's TypeScript SDK.
- 01: sub-step 2c's size line names `apps/api/src/purge.ts`, `ops/harness-user.ts` and
  `compose/harness.ts`, while its change 3 says those callers keep their imports. One of the two
  is right; the implementer finds out.
- 02: the cells of the import matrix other than the back-edges and the nine exceptions; how long
  `engine-areas.test.mjs` takes over about 230 files; whether the assertions of
  `test/sessions/sessions.test.ts:247-275` and `writeup.test.ts:442-520` hold on the plain card.
- 03: that every existing `files` and `ignores` glob in `eslint.config.js` and every
  `$TURBO_ROOT$` input matches a tracked file today (a sample does), so P0 may find dead paths on
  its first run; that `fs.globSync` expands braces; that a missing `route-table.txt` fails the
  test instead of being written (vitest writes a new snapshot file outside CI mode).
- Whether the web app should be held to the API's rule (areas import each other in 12 places).
  Out of scope by the design; 03 notes it.

---

## Against the approved design

Covered by no spec: nothing. Every step, the deferred list and each ground rule of the design
has a home in one of the three.

Departures, each tied to a decision above. The design carries a short note pointing here.

| Design | Specs | Decision |
| --- | --- | --- |
| Step 2: processes "as a run user" go through the `Launcher`; behaviour unchanged | Every process; three intended changes; `reap` and an identity type on the interface | X1 |
| Step 3: six back-edges; `no-restricted-imports` blocks | Seven (one row held two lines); local rule; five groups with nine recorded exceptions; `Engine.proposals` removed | L1 |
| Step 3: nothing about package edges | A checked table | L3 |
| Step 4: `market/`, `push/`, `plugins/registry.ts` inside `modules/`; about 14 test imports; serialize after step 2 | They stay outside; 24 moves, 6 test imports; parallel to steps 1 and 2 | M1 |
| Step 4: no tooling change | A path-keys guard, a route-table snapshot, a module-layout test | M2 |
| Ground rules "after sign-off, when the steps have landed" | Each sub-step adds the lines it makes true | None needed |

Owner constraints, checked: no new package and no rename in any spec; no Sandcrab code, daemon
or remote launcher; the egress proxy does not move; checks on the check box, local merges, no
pull requests. Two places add guards beyond the design (L3, M2); both are surfaced as decisions
so that the owner can take the smaller option.
