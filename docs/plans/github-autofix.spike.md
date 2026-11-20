# GitHub autofix spike: do this repository's checks fit the sandbox?

Flow step `spike` of `docs/plans/github-autofix.flow.yaml`. Question from the design (section 2.1
"Checks", section 6 risk "Sandbox fit"): can the host run this repository's own build, lint,
typecheck and tests inside `Sandbox.exec`, with no network, the sandbox's env and its limits?

**Short answer: not with today's limits and not with the root scripts as they are.** Build and
typecheck fit easily. Install crashes before it starts. Lint cannot fit a 4 GiB per-process data
limit at all. `pnpm test` runs out of processes. With three changes in S2 (below), build,
typecheck, test and lint all fit, inside 10 minutes per command and about 15 minutes per batch.

Measured 2026-11-20 on the homelab (12 CPUs, 46 GiB, kernel 7.0, Node 26.13.1, pnpm 10.30.3, the
same `/usr/bin/node` and `/usr/bin/pnpm` the sandbox finds on its PATH), on the tree of branch
`gaf/spike` (= `dev` plus plan docs).

## 1. The real sandbox, from the code

| What | Value | Where |
| --- | --- | --- |
| Per-process limits | `prlimit --nproc=512 --data=4294967296 --fsize=1073741824 --nofile=4096`; no `--as`, no cgroup | `packages/engine/src/sandbox/slot.ts:35-40`, applied at `:187` |
| Node heap | `NODE_OPTIONS=--max-old-space-size=3072` | `slot.ts:42`, `:161` |
| Env | built from nothing: PATH `/usr/local/bin:/usr/bin:/bin` + node's dir + shim dir, HOME and TMPDIR in the slot, `LANG=C.UTF-8`, `CI=1`, `npm_config_ignore_scripts=true`, `npm_config_manage_package_manager_versions=false`, `NODE_DISABLE_COMPILE_CACHE=1` | `slot.ts:147-165` |
| Tree | `git archive HEAD` of the checkout, extracted as the slot: no `.git`, no `node_modules`, no `dist`, no `.turbo` | `slot.ts:14-16`, `packages/engine/src/sandbox/index.ts:217` |
| Network | per step: `off`, or `registry` through the egress proxy allowing `POLVO_SANDBOX_REGISTRY` (default `registry.npmjs.org`) | `sandbox/index.ts:146`, `:177-187`; `packages/engine/src/core/context.ts:164` |
| Wipe | every slot process killed and its folders (work, HOME with the pnpm store) emptied before and after each batch | `sandbox/index.ts:3-9`, `:231-240` |
| Steps the GitHub fix runs | `INSTALL_COMMAND` (`if [ -f pnpm-lock.yaml ]; then pnpm install --frozen-lockfile --ignore-scripts; fi`, network `registry`), then each check (network `off`), each 10 min | `packages/plugins/github/src/fix.ts:57-60`, `:503-506` |

Consequence of the wipe: **every batch is cold.** No pnpm store, no turbo cache, no `dist` survive
from one batch to the next. The "warm" figures below only show what a warm cache would buy.

## 2. How it was measured

Each step ran as:

```
systemd-run --user --scope  (cgroup, only to read memory.peak and pids.peak; no limit set)
  /usr/bin/time -v
  bwrap --dev-bind / / --unshare-net --tmpfs /srv --bind <work> /srv/work --bind <home> /srv/home
  prlimit <exactly SLOT_LIMITS>
  env -i <exactly sandboxEnv, HOME=/srv/home>
  sh -c '<command>'
```

- `--unshare-net` gives a network namespace with only a down loopback: no DNS, no egress
  (verified: `curl` to the registry fails with "Could not resolve host"). The install step ran
  with the host network instead of the registry-only proxy.
- The tree is an rsync of the clean worktree without `.git`, `node_modules`, `dist`, `.turbo`,
  which is what `git archive` gives.
- Moved under `/srv` because the cursor plugin's tests walk up from the work folder and refused
  `~/.cursor` and `~/.claude` in my home (118 spurious failures on the first run). The real slot
  lives under `DATA/untrusted/slot-<uid>/`, which has neither.
- Columns: **max RSS** is the largest single process (what `--data` caps); **cgroup peak** is the
  whole step, page cache included; **tasks** is `pids.peak`, threads included (what `--nproc`
  caps: the EAGAIN failures below came at about 512, so the count is per user namespace, as for a
  slot uid that runs nothing else).

## 3. Results

| Command (as the owner would declare it) | Wall cold | Wall warm | Max RSS | cgroup peak | Tasks | Network? | DB? | Fits today? |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `INSTALL_COMMAND` as shipped | crash in 1 s (exit 132) | n/a | - | - | 27 | registry | no | **no** |
| same, `PNPM_MAX_WORKERS=4` | 9 s (705 packages downloaded) | n/a (store wiped per batch) | 788 MiB | 1.4 GiB | 20 | registry | no | yes |
| same, as shipped, `--data` 8 GiB | 10 s | n/a | 1.1 GiB | 1.7 GiB | 27 | registry | no | yes |
| `pnpm turbo run build` | 93 s | 1 s | 1.8 GiB | 3.6 GiB | 164 | no (see 3.3) | no | yes |
| `pnpm typecheck` (after build) | 75 s | 1 s | 809 MiB | 2.1 GiB | 130 | no | no | yes |
| `pnpm lint` (after build) | crash after 218 s (`std::bad_alloc`, exit 134) | not cached | 3.5 GiB at crash | 3.6 GiB | 28 | no | no | **no** |
| `LINT_HEAP_MB=3072 pnpm lint` | JS heap out of memory after 247 s | - | 3.4 GiB | 3.5 GiB | 28 | no | no | **no** |
| `pnpm lint`, no limits | 310 s | - | **6.4 GiB** | 6.6 GiB | 28 | no | no | needs > 4 GiB |
| `LINT_HEAP_MB=6144 pnpm lint`, `--data` 8 GiB | 361 s | - | 6.0 GiB | 6.2 GiB | 28 | no | no | yes (at 8 GiB) |
| `pnpm test` (turbo concurrency 4) | 290 s, spurious failures | 95 s (35 of 38 cached) | 589 MiB | 4.3 GiB | **515** | no | skips | **no** |
| `pnpm turbo run test --concurrency=1` (`--force`) | **745 s** and stopped at the first failure (33 of 37 tasks) | - | 608 MiB | 2.0 GiB | 467 | no | skips | **no** (> 10 min) |
| `pnpm turbo run test --continue --concurrency=2 -- --maxWorkers=4` (`--force`) | 376 s, all 38 tasks ran | - | 607 MiB | 2.7 GiB | 479 | no | skips | yes, thin task margin |

Rough wall times; another agent's checks ran on the homelab during part of the test runs.

### 3.1 Why each "no"

- **Install.** Under `--data=4 GiB`, Node 26 cannot start more than about 6 V8 isolates in one
  process: each reserves its code range against `RLIMIT_DATA` ("Fatal process out of memory:
  Failed to reserve virtual memory for CodeRange"). Measured with a bare `new Worker()` script:
  6 workers fine, 7 crash at 4 GiB; 11 fine and 16 crash at 8 GiB. pnpm sizes its worker pool from
  the CPU count, so on this 12-CPU host the shipped install dies at once. **Every fix's checks fail
  on this host today, whatever the commands.** `slot.ts:28-34` assumes `--data` only caps memory
  actually used; for worker threads it does not.
- **Lint.** The root script sets `NODE_OPTIONS=--max-old-space-size=${LINT_HEAP_MB:-8192}`, which
  replaces the sandbox's 3072, so V8 grows past the data limit and malloc fails (bad_alloc). With a
  3 GiB heap it is a clean heap OOM instead. Typed lint of the whole repository needs about 6 GiB
  in one process. No 4 GiB setting makes it fit.
- **Tests.** turbo runs 4 packages at once and each vitest forks up to CPUs - 1 workers. The task
  count reached the 512 cap and spawns failed: `git config failed (exit -1): spawn failed: EAGAIN`
  (`packages/workspaces/test/mirror-checkout.test.ts`), a vitest fork lost (`ERR_IPC_CHANNEL_CLOSED`),
  `git clone failed` in `test/pinned.test.ts`. These are flaky by load, not by code. Concurrency 1
  avoids it but takes over 12 minutes. Even at concurrency 1 the peak was 467 tasks on 12 CPUs; a
  host with more CPUs would cross 512 again.

### 3.2 Failures that are the environment, not the code

- `packages/engine/test/isolation/boot-self-test.test.ts:865` ("api-bounding-set") fails in every
  sandboxed run: it expects the bounding set of an ordinary process and the sandbox has none. The
  real slot drops it the same way (`setpriv --bounding-set=-all`, `packages/kernel/src/harness/proc.ts:51`),
  so it will fail there too. Red on baseline and on the fix, so section 2.1's baseline reads it as
  "already failing", but it is noise on every pull request.
- The tree itself has 2 real lint errors with everything built (`packages/engine/src/proposals/service.ts:1638`
  `no-unnecessary-type-assertion`, `packages/engine/test/proposals/watch.test.ts:286`
  `unbound-method`). Lint is red on the baseline of every pull request until they are fixed.

### 3.3 Network

- With the network namespace off, `pnpm turbo run build`, `typecheck` and `test` succeed; turbo
  prints "Remote caching disabled" and carries on. Turbo needs no `.git` (it hashed the archive-like
  tree without one).
- Turbo does try the network: under `strace -e connect` it opened TCP 443 to `telemetry.vercel.com`
  during a build. With no network that fails silently. The sandbox env does not set
  `TURBO_TELEMETRY_DISABLED` (CI does).
- pnpm needs the network only for install. The lockfile resolves every package by integrity from
  the registry (no git or tarball URLs), so registry-only egress is enough. `--ignore-scripts`
  costs nothing here: build and tests pass without esbuild's postinstall.
- `pnpm install --offline` from a store filled by an earlier install failed in my run
  (`ERR_PNPM_NO_OFFLINE_TARBALL`): my store sat under a different HOME path than the second
  install looked in. Not a sandbox result; I did not retry it (the sandbox wipes HOME anyway).

### 3.4 Database

With no `TEST_DATABASE_URL` and no `POLVO_REQUIRE_TEST_DB` (the sandbox sets neither), the database
suites skip, by design (`vitest.shared.ts:78-115`). Skipped in the sandbox run: engine 436, api
282, db 95, automations 43, plugin-github 41, plugin-research 13, pages 8, plugin-cursor 7: about
925 tests. Nothing tried to reach Postgres. Declaring a check with `POLVO_REQUIRE_TEST_DB=1` would
fail every run.

## 4. The 284 lint errors on PR CI: cause confirmed

Same tree, same lint, clean copy, no limits:

| State | Problems | Errors | Warnings |
| --- | --- | --- | --- |
| nothing built (fresh install) | 51072 | 528 | 50544 |
| everything built (`pnpm turbo run build`) | 390 | 2 | 388 |
| PR CI run 44758505891 (affected build: 3 tasks), from the design | 32561 | 284 | 32277 |

Unbuilt, the errors are the same rules as on CI: `no-redundant-type-constituents` 372 (342 of them
"acts as 'any'"), `no-unnecessary-type-assertion` 138, `require-await` 14,
`prefer-promise-reject-errors` 3. Package `exports` point their `types` at `dist/*.d.ts`
(`packages/kernel/package.json:7-17`), so without `dist` every import is an error type. CI's
figure sits between the two because it built 3 tasks. The design's inference holds: PR CI runs
`build --affected` and then lints the whole repository against missing types. I did not rerun
CI's exact commit, so the exact 284 is not reproduced, only the mechanism.

## 5. Recommendation for S2

1. **Limits** (`slot.ts`):
   - `--data` 8 GiB (8589934592). Fits lint (6.0-6.4 GiB) and install with pnpm's default workers
     on up to about 11 workers.
   - Add `PNPM_MAX_WORKERS=4` to `sandboxEnv`, so install does not depend on the host's CPU count.
   - `--nproc` 1024. 512 is hit by this repository's tests at turbo's default concurrency.
   - Add `TURBO_TELEMETRY_DISABLED=1` to `sandboxEnv`.
   - Keep `NODE_OPTIONS` at 3072 as the default; a check that needs more says so in its command.
   - Keep 10 min per command and 30 min per batch. A cold batch with the commands below takes
     about 9 s + 93 s + 75 s + 360 s + 376 s, about 15 minutes. Two batches (baseline and fix) per
     attempt, so about 30 minutes of checks per attempt for this repository.
   Without the `--data` change, lint cannot be a check here and the install needs the workers cap.
2. **Commands to suggest for this repository**, in this order (build first: lint, typecheck and
   tests read `dist`):
   1. `pnpm turbo run build`
   2. `pnpm typecheck`
   3. `pnpm turbo run test --continue --concurrency=2 -- --maxWorkers=4`
   4. `LINT_HEAP_MB=6144 pnpm lint` (only with `--data` 8 GiB)

   The root scripts `pnpm test` and `pnpm lint` as written do not fit (process cap, heap). So S2's
   suggestion from root `package.json` scripts must not be taken as "fits": the screen should say
   the suggestions are a starting point and the first run shows whether they fit. turbo filters
   the env (strict mode), so `VITEST_MAX_FORKS=...` in front of `turbo run test` does not reach
   vitest; pass `-- --maxWorkers=N` instead.
3. **Dependencies without network**: keep today's design, the install step with `registry`
   network; it is fast (9-12 s cold). The batch wipe means a full download every batch; that is
   fine at this size. A host-kept read-only store would save it; not tried.
4. **DB tests**: accept that they skip (about 925 tests). The pull request body should say the
   sandbox ran without a database. Never set `POLVO_REQUIRE_TEST_DB` in a sandbox check.
5. **Baseline noise**: the engine bounding-set test and the 2 lint errors are red on every
   baseline; worth fixing (or making the test environment-aware) before turning the feature on for
   this repository, so "already failing" lines are rare.
6. **CI lint on PRs** (outside S2): run lint after a full build, or lint `--affected` packages
   only after building their dependencies.

## 6. Not measured

- The real slot: a pool uid, `setpriv`, the egress proxy, `git archive` into `DATA/untrusted`. I
  used my uid in a user namespace with the same `prlimit` and env; the install used the open
  network, not the registry-only proxy.
- Peak memory of the whole batch as the slot would see it: there is no cgroup on the slot, so only
  the per-process cap matters; the cgroup peaks above are for reference.
- A full `pnpm test` cold run at concurrency 1 with `--continue` (stopped at 12.4 min, 33 of 37).
- `pnpm test` timings without CPU contention (another agent ran checks on the homelab at the same
  time).
- Lint with `--data` 8 GiB and the root default heap of 8192 (I set 6144).
- Whether `--nproc` is counted the same for a pool uid as in my user namespace (the failures at
  about 512 suggest it is).
- The CI commit of PR #3 itself, for the exact 284.
