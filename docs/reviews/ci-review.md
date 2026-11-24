# CI review (feat/ci)

Reviewer: Nebula. Date: 2026-11-12. Scope: `git diff main...feat/ci` minus `docs/plans`:
`.github/workflows/ci.yml`, `.github/dependabot.yml`, `turbo.json`, `vitest.shared.ts`, the eight
test helpers and `packages/pages/test/service.test.ts`. Design: `docs/plans/ci.design.md` §4, §8.
Deploy automation (§5–7, §9) is out of scope by the owner's decision; checked only for leakage.

**Verdict: no blockers. Four majors to fix before the first push of `dev`** (M1 and M2 let a
change go green without its tests running; M3 is a review aid an agent PR can silence; M4 may
make the first run fail for memory). All fixes are small.

## What was checked and how

- YAML parses (Ruby `YAML.load_file`) for both files. `actionlint` is not installed; not run.
- Action pins re-resolved with `git ls-remote` today: checkout v7.0.1 `3d3c42e…`, setup-node
  v7.1.0 `949feb2…`, cache v6.1.0 `55cc834…`, pnpm/action-setup v6.1.1 `73e4699…` (the peeled
  commit of an annotated tag; correct). All match. Inputs used (`persist-credentials`,
  `fetch-depth`, `node-version-file`, `cache: pnpm`, cache `restore`/`save` inputs) exist in each
  pinned `action.yml`.
- Postgres image digest re-resolved with `docker buildx imagetools inspect`: `sha256:40b40496…`
  is the multi-arch index of `pgvector/pgvector:0.8.0-pg17`. Same tag as the homelab `test-db`.
- `turbo run test --affected --dry=json` (turbo 2.11.10, the lockfile's version) on a scratch
  clone, one probe commit per file (results in M2).
- `vitest.shared.ts` helpers run directly under Node 22.19 with and without the variable (results
  in the POLVO_REQUIRE_TEST_DB section).
- Runner size: GitHub's docs page "GitHub-hosted runners", read today.
- No vitest run: the worktree has no `node_modules`.

## Security: passes

- `permissions: contents: read` at workflow and job level. No `secrets.*`, no `id-token`, no
  `pull_request_target` / `workflow_run` / `issue_comment` / `workflow_call`.
- No `${{ github.event.* }}`, `head_ref` or PR title in any `run:`. `base_ref` goes through `env:`
  (ci.yml:131-134) and is limited to `dev`/`main` by the trigger filter anyway. `head_ref` is only
  in the job `if:` (ci.yml:37), which is an expression, not a shell.
- `persist-credentials: false` (ci.yml:54). No step gets `GITHUB_TOKEN` in its environment; only
  the actions receive their default `token` input.
- **Cache poisoning: not possible across refs.** Every cache a PR run saves (turbo and the pnpm
  store) is scoped to `refs/pull/<n>/merge`. A push to `dev` restores only from `dev` and the
  default branch (`main`, checked with `gh repo view`), and `main` never runs this workflow, so it
  holds no caches. This holds even if PR code lifts the runner's cache token (it can, with the
  runner's passwordless sudo): the cache service enforces the scope, not the workflow. The
  `restore-keys` prefix (ci.yml:78) only widens within the scopes a run may read.
- Residual risk, not new and not fixable in this file: a same-repo `pull_request` run uses the
  PR's own copy of `ci.yml`, including any `permissions:` it asks for. The only thing stopping an
  agent PR from rewriting CI is that Polvo's GitHub token has no Workflows permission (design
  §4.4). Keep it that way; a human-authored PR can still change it.
- Nothing deploy-related leaked in: no Tailscale, ssh, `DEPLOY_*`, `workflow_call` or `deploy/`
  changes in the diff. The design's "Deploy scripts" shellcheck step was dropped as intended.

## Major

### M1. The `.md` path filter skips CI for shipped content that has tests
`ci.yml:17` and `ci.yml:20` (`"!**/*.md"`).

Scenario: a Polvo agent edits `packages/bundles/content/skills/review-a-change/SKILL.md` (or an
agent in `packages/bundles/content/agents/*.md`) without bumping its version. That is exactly the
kind of PR agents will open. Every changed file matches `!**/*.md`, so the workflow does not run
at all, and `packages/bundles/test/versions.test.ts` (content may change only with a version
bump) never sees it. The same applies to `packages/ui/src/components/*/USAGE.md` (read by
`packages/ui/test/blocks/usage.test.ts`) and `packages/site-kit/AGENT_GUIDE.md` (shipped in
site-kit's `files`, read by `packages/bundles/test/content.test.ts:107`).

Fix: only skip Markdown outside the packages. Either `"!*.md"` (root only) in place of
`"!**/*.md"`, or keep it and add `"packages/**"`, `"apps/**"` after it. Same for `*.mdx` (none in
packages today).

### M2. `--affected` runs nothing when a PR changes only root files
`ci.yml:48-49`, used at ci.yml:108, 114, 118.

Measured with turbo 2.11.10 on a scratch clone (packages affected for `test`, 20 in total):

| Change | Affected |
| --- | --- |
| `vitest.shared.ts`, `tsconfig.base.json` (globalDependencies) | all 20 |
| `packages/kernel/package.json` | 12 (kernel and dependents) |
| root `package.json` (e.g. bumping `typescript`, `turbo`, `@types/node`) | **root only** |
| `.nvmrc` (Node version) | **root only** |
| `docs/design/moodboard-a/polvo-engine.js` (read by a ui test) | **root only** |
| `eslint.config.js` | root only (lint runs on everything anyway, so fine) |

Scenario: a PR bumps `typescript` in the root `package.json` and the lockfile, or `.nvmrc` to a
new Node major. Build, typecheck and test run on zero packages, lint passes, the PR shows
`check (affected)` green. The `dev` push run afterwards catches it (no `--affected`, and the
root's external dependencies are in turbo's global hash), but only after the merge. Not tested:
`pnpm-workspace.yaml`, `.npmrc` and lockfile-only changes; assume the same.

Fix: decide `AFFECTED` in a step instead of an expression: on a PR, run full when
`git diff --name-only origin/$BASE_REF...HEAD` contains any path outside `apps/` and `packages/`
other than Markdown and `docs/` (which covers root `package.json`, lockfile, `.nvmrc`,
`.npmrc`, `pnpm-workspace.yaml`, `turbo.json`, `.github/`, `docs/design/`). Write the result to
`$GITHUB_ENV`. Cheap, and the turbo cache still makes the full run fast for unchanged packages.

### M3. "Files a person should look at" runs after PR code, and misses files
`ci.yml:128-143`.

Scenario: the step runs after Install, Build and Test, all of which execute the PR's code
(workspace lifecycle scripts, build scripts, every test). That code can append to
`$GITHUB_PATH` / `$GITHUB_ENV` and put a fake `git` first on the PATH, or write a reassuring
`$GITHUB_STEP_SUMMARY`. The warning meant to catch an agent PR that weakens the checks can be
silenced by that same PR.

The list also misses (checked with `git diff --name-only main...feat/ci` and the pathspecs as
written):
- `apps/api/test/e2e/support/stack.ts`: changed in this very branch, not listed
  (`**/test/support/**` needs `test/support`, this is `test/e2e/support`).
- `deploy/`: dropped from the design's list. Deploys are manual, which makes it more important:
  the owner runs `deploy/homelab/deploy.sh` from `main` as his admin user with sudo. A PR that
  touches it deserves the warning.
- `.nvmrc`; vitest `setupFiles` (`apps/web/test/setup.ts`, `apps/www/test/setup.ts`,
  `packages/ui/test/setup.ts`); package `tsconfig*.json`.

Fix: move the step to right after `actions/checkout`, before Install (it needs only git and the
full clone it already has). Add `deploy/`, `.nvmrc`, `'**/test/**/support/**'`,
`'**/test/setup.ts'`, `'**/tsconfig*.json'`.

### M4. `pnpm lint` asks for an 8 GB heap on an 8 GB runner
`ci.yml:111`, via `package.json` `"lint": "NODE_OPTIONS=--max-old-space-size=8192 eslint ."`.

GitHub's runner docs, read today, list **2 vCPU / 8 GB RAM / 14 GB SSD** for `ubuntu-24.04` in
private repositories (the 4 vCPU / 16 GB size is for public repos). Uncertain: the page is
generic and the org could see a different size; the "Runner" step (ci.yml:64-71) will print the
truth on the first run. Lint already outgrew Node's default heap once (commit `47a300d`), so it
needs more than ~2–4 GB; how much more is unmeasured. The Postgres container and its tmpfs share
the same 8 GB (its tmpfs is mostly empty at lint time, since lint runs before tests).

Scenario: lint grows past ~6–7 GB, the kernel OOM-kills the step or the runner swaps, and
Typecheck/Test still run but the job is red with an unhelpful exit 137.

Fix: on the first run, record peak memory (`/usr/bin/time -v pnpm lint` once). If over ~5 GB,
split lint into a per-package turbo task (also cached, which saves minutes; design §4.6 already
lists this). Until measured, `NODE_OPTIONS=--max-old-space-size=6144` for CI leaves room for the
OS and Postgres.

## Minor

### m1. The turbo cache only grows
`ci.yml:73-78`, `ci.yml:120-126`. Each run restores the latest cache, adds this run's entries and
saves the lot under a new per-sha key; nothing ever deletes old entries in `.turbo/cache`. Every
PR commit saves a full copy too. Over weeks each save gets bigger and slower, and the 10 GB repo
limit starts evicting `dev`'s entry, which turns PR runs cold. Fix: before saving, delete cache
files this run did not read or write (touch a marker before Build, then
`find .turbo/cache -type f ! -anewer marker -delete`; relies on `relatime`, which Ubuntu runners
use), or roll the key monthly. Watch the cache size in the Actions cache page after a week.

### m2. `main` never gets a status of its own
`ci.yml:18-19` and the job `if:` (ci.yml:35-37). The builder's choice (no push-to-main run, skip
the dev → main PR) is sound while `main` is only ever fast-forwarded from `dev`. But merging the
dev → main PR with GitHub's button ("Create a merge commit" or "Rebase and merge") makes new
commits on `main` that no run ever checked, and the owner then deploys that sha by hand. Same
tree as a green `dev` commit, so the risk is low. Fix: either fast-forward from the CLI
(`git push origin dev:main`) and say so in the README, or add `push: branches: [main]`. If you
add it, note it starts cold: `dev`'s caches are not readable from `main` (the default branch).
The same applies to any PR into `main` from a branch other than `dev`: cold cache.

### m3. Cancelled `dev` runs leave shas without a status
`ci.yml:28`. Two quick pushes to `dev` cancel the first run, so that sha shows "cancelled". Fine
unless `main` is fast-forwarded to it. Acceptable; mention it with m2.

### m4. 35 minutes may not cover the first, cold run
`ci.yml:39`. The design guesses 20–30 minutes cold, from 4.9 minutes of tests on 8 cores; the
runner has 2. Build, a full-repo lint and `--concurrency=1` tests could pass 35. Raise to 50 for
the first push, then set it from the measured number.

### m5. `POLVO_REQUIRE_TEST_DB` accepts only `1`
`vitest.shared.ts` `testDbRequired()`. `POLVO_REQUIRE_TEST_DB=true` silently means "skip". CI sets
`"1"`, so CI is fine; a person or an agent setting `true` gets the old behaviour with no warning.
Accept `1`/`true`, or throw on any other non-empty value.

### m6. The ui test that reads `docs/design/` is not in turbo's hash
`turbo.json`. `packages/ui/test/polvoEngine.test.ts` reads
`docs/design/moodboard-a/polvo-engine.js`, outside the package. A change to that file keeps the
cached `@polvo/ui#test` result valid (laptop and CI), and `--affected` does not pick it up (M2).
Fix: a `@polvo/ui#test` entry with `"inputs": ["$TURBO_DEFAULT$", "$TURBO_ROOT$/docs/design/moodboard-a/**"]`.

### m7. Dependabot reads its config from the default branch only
`.github/dependabot.yml` is valid (version 2, `github-actions`, `directory: /`, monthly, one
group, `target-branch: dev`, prefix `ci`). Dependabot reads it from `main` (the default branch),
so it does nothing until `main` is fast-forwarded (§8 step 3). Its PRs into `dev` run CI with a
read-only token and no secrets. Each will trigger the M3 warning (it changes `.github/`), which
is right.

### m8. `packages/pages/test/helpers.ts` `openDb` has no connect timeout
Pre-existing, now on the "required" path: `createPool(DB_URL, { max: 6 })` without
`connectionTimeoutMillis`. Against a host that drops packets (not one that refuses), the first
query waits for vitest's hook timeout instead of failing fast with the helper's message. Not a CI
risk (Postgres is proven up before tests); a laptop risk.

### m9. GitHub's path filter looks at the first 300 changed files
`ci.yml:17,20`. Documented GitHub behaviour: if a push or PR changes more than 300 files and the
first 300 are all docs, the workflow may not run. Unlikely with this repo's PR sizes; worth one
line in the design.

## POLVO_REQUIRE_TEST_DB: passes

- All eight helpers named in design §4.3 use the shared `skipOrFail` / `reachableOrFail`.
- Every `describe.skipIf` on a database condition in `apps/` and `packages/` takes its value from
  one of those helpers (test files: 34 via `dbReachable()`, 51 via `postgresReachable()`, 16 via
  `databaseAvailable()`); no file computes reachability on its own. `pages/service.test.ts` now
  uses `DB_SKIPPED`, which is false when the variable is set, and `openDb` throws in `beforeAll`,
  so the Postgres describe fails instead of passing empty.
- The remaining skips are not database ones and are expected in CI: the ui prototype parity test
  (file is tracked, so it runs), the fake-GitHub git test (git is on the runner), and the
  real-Claude model proxy test.
- Behaviour, run under Node 22.19 against `vitest.shared.ts`:
  - unset: `skipOrFail` returns `false`; a failing probe returns `false` after one try, 0 ms.
    Same as before the change.
  - `=1`: `skipOrFail` throws "…polvo_api). POLVO_REQUIRE_TEST_DB=1 is set, so this fails
    instead of skipping."; a failing probe retries and throws after 15.0 s with "Last error:
    ECONNREFUSED"; a probe that succeeds on the third try returns `true` after 2 s.
- Turbo strict env: `POLVO_REQUIRE_TEST_DB` and `TEST_DATABASE_URL` are in all four `test` task
  definitions; there is no package-level `turbo.json` that could override them.
- `globalDependencies` for `tsconfig.base.json` and `vitest.shared.ts`: confirmed, a change to
  either marks all 20 packages affected.

## Correctness items that pass

- Triggers: PRs into `dev`/`main` with `ready_for_review`; drafts skipped; dev → main PR skipped;
  push to `dev` only. Concurrency group per PR number / ref.
- `fetch-depth: 0` fetches all branches, so `origin/dev` and `origin/main` exist for
  `TURBO_SCM_BASE` and for the `git diff` in the review step. On a PR, `HEAD` is the merge commit,
  whose merge base with the base branch is the base tip: correct.
- `${AFFECTED:+"$AFFECTED"}` expands to nothing on pushes.
- Postgres readiness over TCP inside the container is the right test (the init server is socket
  only); the step fails loudly with logs, then proves `vector` is installed.
- Turbo's local cache is `.turbo/cache` in turbo 2.x. Saving after a failed check is safe: turbo
  only caches tasks that passed. `CI`-only env vars are not needed by any test (no
  `process.env.CI` in `apps/` or `packages/`).
- `pnpm audit` runs on pushes only, `continue-on-error`.

## Fixes

Builder: Ada, 2026-11-12, on `feat/ci`. Decisions by Nova. Not yet re-reviewed or run on GitHub.

| Finding | Fix | Commit |
| --- | --- | --- |
| M1 | Path filter is `["**", "!*.md", "!*.mdx", "!LICENSE", "!docs/**", "docs/design/**"]`: only root Markdown and `docs/` skip; Markdown under `apps/` and `packages/` runs. The only file outside a package that a test reads is `docs/design/moodboard-a/polvo-engine.js` (checked with grep over every test for paths leaving the package), so `docs/design/**` stays in | `2311fb0` |
| M2 | New "Scope" step right after checkout: on a PR, `git diff --name-only origin/$BASE_REF...HEAD` (base through `env:`); any path outside `apps/` and `packages/` other than root Markdown, `LICENSE` and non-design `docs/` runs everything. A failed diff also runs everything. Writes `AFFECTED` to `$GITHUB_ENV` and the reason to the summary. Job name stays `check (affected)` on PRs (the design names it); the summary says which scope ran | `2311fb0` |
| M3 | Step moved right after checkout, before install. Pathspecs (glob magic): `.github/**`, `deploy/**`, `scripts/**`, every `package.json`, `turbo.json` and `tsconfig*.json`, lockfile, `pnpm-workspace.yaml`, `.npmrc`, `.nvmrc`, `vitest.shared.ts`, vitest configs, `**/test/setup.ts`, `**/test/**/support/**`, `support.ts`, `helpers.ts`, `helpers/**`, `**/src/testing/**`, eslint config. Summary + warning only; never fails. Run locally against this branch: lists `apps/api/test/e2e/support/stack.ts` and `packages/kernel/src/testing/fake-harness.ts`, which the old list missed | `2311fb0` |
| M4 | `pnpm lint` reads `LINT_HEAP_MB` (default 8192, laptop unchanged); CI sets 6144. The Lint step wraps `/usr/bin/time -v` and writes peak RSS to the summary (falls back to a plain run if the binary is missing) | `395cb88`, `2311fb0` |
| m1 | Before save, delete `.turbo/cache` files whose mtime is over 7 days (the cache archive keeps the original write time). Chosen over the access-time marker: no reliance on `relatime`, and an `--affected` PR run does not drop entries for packages it did not touch. Cost: a task still hit after 7 days is rebuilt once a week | `2311fb0` |
| m2 | `push` to `main` added, full suite. Cold the first time; `main` is the default branch, so its caches are then readable by `dev` and PR runs | `2311fb0` |
| m3 | Concurrency group is per PR for PRs and per run (`run_id`) for pushes, so dev and main runs are never cancelled or dropped while pending; superseded PR runs still are | `2311fb0` |
| m4 | `timeout-minutes: 50` | `2311fb0` |
| m5 | `testDbRequired()` accepts `1`/`true`/`yes`, any case; `0`/`false`/`no`/empty mean off; anything else throws. Test: `packages/db/test/require-test-db.test.ts` (19 cases) | `ef24676` |
| m6 | `@polvo/ui#test` in `turbo.json` with `inputs: ["$TURBO_DEFAULT$", "$TURBO_ROOT$/docs/design/moodboard-a/polvo-engine.js"]`, same `dependsOn`/`env` as `test`. Checked with `--dry=json`: the file is in the task's inputs, and the package's own files still are | `c3c3112` |
| m7 | Not changed. Dependabot reads its config from `main` only; it starts working once `main` has `.github/dependabot.yml` | — |
| m8 | Not changed: the finding does not hold. `createPool` (`packages/db/src/pg/pool.ts`) defaults `connectionTimeoutMillis` to 5000, so `openDb` already fails fast | — |
| m9 | Not changed. The 300-file path-filter limit is noted in the header of `ci.yml` | — |

Also: every step now runs under `bash -e -o pipefail` (`defaults.run.shell: bash`).

Validated: both YAML files parse (`yaml` 2.9.1); every `uses:` is pinned to a 40-character SHA;
shellcheck (style level) is clean on all 11 `run:` blocks; the "Files a person should look at"
and "Scope" scripts run locally against this branch, and the scope classifier was tried on
docs-only, package-only and mixed file lists. Not run: the workflow on GitHub, `actionlint`
(not installed), `/usr/bin/time` availability on the runner.
