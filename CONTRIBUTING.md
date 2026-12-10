# Contributing to Polvo

Thank you for wanting to help. This page covers setup, how we name branches and commits, how to
run the tests, and what a pull request needs. It is short on purpose; the detail lives in the docs
it links to.

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Before you write code

- **A bug:** open an issue with the bug template. Say what you did, what you expected and what
  happened.
- **A small fix** (a typo, a broken link, an obvious bug): just open a pull request.
- **Anything larger**, or anything that changes what the product does: open an issue first and
  wait for a maintainer's answer. It saves you from building something we cannot merge.
- **A security problem:** do not open an issue. Follow [SECURITY.md](SECURITY.md).

## Set up

You need:

- Node 26 or newer (`.nvmrc` says 26; the install refuses an older Node).
- pnpm 10. The repository pins `pnpm@10.30.3` in `package.json`. Node 26 ships no corepack:
  install that version yourself (`npm install -g pnpm@10.30.3`, or pnpm's standalone installer).
- Docker, for the development stack (`pnpm dev:stack` runs its Postgres) and for the Postgres
  test runs. The database tests also run on SQLite with no Docker at all (below).
- Optional: Claude Code (`claude`) or the Cursor CLI (`cursor-agent`), installed and signed in.
  You only need one to talk to a real agent. The tests never call a model.

Then:

```sh
pnpm install
pnpm build
pnpm dev:stack
```

[docs/dev.md](docs/dev.md) has what `dev:stack` needs and does, the ports, the logs, and how to
stop and reset. Read "What a run user can read" and "Without the container (unsafe)" there before
you point an agent at your own folders.

To work on the app's screens without a server, run only the web app. In development it talks to
an in-browser mock by default:

```sh
pnpm --filter @polvo/web dev      # http://localhost:4410, mock data
```

## Find your way around

- [docs/architecture.md](docs/architecture.md): the apps and packages, and how they fit.
- [docs/coding-standards.md](docs/coding-standards.md): the rules the code follows.
- [docs/patterns.md](docs/patterns.md): recipes for adding a route, a screen, a plugin, an
  automation step, a bundled agent or skill, or a tool.
- Each package has its own `README.md`.

If you work with a coding agent, [AGENTS.md](AGENTS.md) is its brief.

## Branches

- Name the branch `feat/<short-topic>`, for example `feat/page-preview` or `feat/plugin-slack`.
  That is the pattern the history uses, for fixes and docs too.
- Never commit to `main` or a version branch directly. Work for the next release collects on its
  version branch, named for that release (`v0.5.0`), which is the repository's default branch:
  feature branches are cut from it and merged back into it by pull request.
  `node scripts/default-branch.mjs` prints its name. A version branch goes to `main` by one
  release pull request, and the release is tagged on `main`
  ([docs/releasing.md](docs/releasing.md#version-branches)). There is no `dev` branch any more.
- As an outside contributor: fork, branch from the default branch, and open a pull request into
  it.

## Commits

We use [Conventional Commits](https://www.conventionalcommits.org), with the package or area as
the scope:

```
feat(ui): StatusPill, one look for a state in words
fix(pages): page_deploy never hands the preview link to the model
test(api): a delegated page's preview token never reaches any model
docs: guides for onboarding, web tools, memory, pages, market, deleting data
```

- Types in use: `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `style`, `chore`.
- Scopes are package or area names: `web`, `api`, `ui`, `engine`, `kernel`, `db`, `pages`,
  `automations`, `bundles`, `www`, `plugin-claude`, and so on. Leave the scope out when a change
  spans the repository.
- The subject says what is true after the change, in plain words. No full stop at the end.
- One logical change per commit. Keep each commit building and passing, so history can be
  bisected.

## Tests

Run these before you open a pull request.

```sh
# Everything builds (packages build in dependency order)
pnpm turbo run build

# Lint and types
pnpm lint
pnpm typecheck

# While you work: the tests of the packages you changed (vs origin/<default branch>, committed or
# not) and of the packages that depend on them. Another ref: TURBO_SCM_BASE=main pnpm test:affected
TEST_DATABASE_URL=postgres://polvo:polvo@127.0.0.1:5440/polvo_api pnpm test:affected

# The same with the database suites on SQLite: no server needed
POLVO_TEST_DB=sqlite pnpm test:affected

# One package
pnpm --filter @polvo/web test

# The API: unit, contract and end-to-end tests in one run, on Postgres, then on SQLite
TEST_DATABASE_URL=postgres://polvo:polvo@127.0.0.1:5440/polvo_api pnpm --filter @polvo/api test
POLVO_TEST_DB=sqlite pnpm --filter @polvo/api test

# Every package's tests (before a pull request). Packages whose inputs did not change are
# replayed from turbo's cache.
pnpm test
```

How the test runs are set up, so they stay fast:

- Tests read the workspace packages (`@polvo/*`) from their TypeScript source (`vitest.shared.ts`),
  so a test run needs no build of its dependencies. Only `@polvo/pages`, `@polvo/site-kit` and
  `@polvo/api` build first (turbo does it), because part of their tests runs Node outside vitest.
- Run one package, or `test:affected`, while you iterate. Run the full `pnpm test` once at the
  end, and never two full runs at the same time on one machine: they share the CPU and the one
  Postgres, and each makes the other several times slower.
- Database test files each get their own database or their own spaces, so they run in parallel.
  Keep it that way: a new database suite makes its own throwaway database or spaces, never
  shares rows with another file.
- No real sleeps. A test that waits for time to pass takes a fake clock (`vi.useFakeTimers` or
  an injected `now`/clock); a test that polls uses a short interval.
- The end-to-end suite (`apps/api/test/e2e`) is a few smoke paths over the composed server.
  Detailed cases belong one level down, in the contract suites (`apps/api/test/contract`) or in
  the package that owns the behaviour.

About the database tests:

- They run on one of two backends, chosen by `POLVO_TEST_DB` (`vitest.shared.ts`). `sqlite`: each
  test file gets a fresh SQLite directory under the temp dir, removed afterwards; nothing to set
  up. Unset or `pg`: Postgres, below. Suites that test Postgres itself (its migrations, pool,
  pgvector, the test-database server) skip on SQLite; everything else must pass on both, and CI
  runs both. Any other value is an error.
- On Postgres they need a Postgres with pgvector (the development stack's on 5440, or `polvo-pg`),
  and the database named in `TEST_DATABASE_URL` must exist. Create it once:

  ```sh
  docker exec polvo-pg createdb -U polvo polvo_api
  ```

- They never touch your real data. Each test file creates its own throwaway database next to the
  one you named and drops it afterwards. A `TEST_DATABASE_URL` that points at the database
  `polvo` is refused.
- On Postgres without `TEST_DATABASE_URL`, or with a database that does not answer, the database
  suites are skipped and say so. A skipped suite is not a passing one: say so in your pull request if you
  could not run them. Set `POLVO_REQUIRE_TEST_DB=1` (`true` and `yes` work too) to make a missing
  database a failure instead; CI does. Any other value is an error, so a typo cannot bring the
  skips back.
- One end-to-end file starts the built `apps/api/dist/main.js`. `pnpm test` and
  `pnpm test:affected` build it first; with `pnpm --filter @polvo/api test` run `pnpm build` first.

To run one package: `pnpm --filter @polvo/<name> test`. `pnpm check` runs build, lint, typecheck
and test in one go.

### The whole check on one machine: `pnpm checks`

`pnpm checks` ([`scripts/checks.mjs`](scripts/checks.mjs)) runs everything CI runs, in one go,
on Linux with Docker: install (skipped when the lockfile did not change), the builds the tests
and the typecheck need, typecheck, lint, the script tests, and every test suite. A package whose
tests use the database (`@polvo/db` and every package that depends on it) runs twice, on Postgres
and on SQLite. When a job of the run needs Postgres, it starts its own throwaway one (pgvector,
fsync off, a random port) and removes it, and its temp files, when it ends, fails or is
interrupted. A run with no database suite on Postgres in its scope starts none.

```sh
pnpm checks                          # what you changed (vs the default branch) and its dependents
pnpm checks --base origin/main       # the same against another base
pnpm checks --scope step             # a flow step: changed packages' tests on SQLite, narrowed
pnpm checks --all                    # everything (by hand only)
pnpm checks --only engine --only db  # these packages (name, folder, or the name's last part)
pnpm checks --backends sqlite        # the database suites on SQLite only
pnpm checks --detach                 # in the background: prints where the summary will be
pnpm checks --dry-run                # the plan, run nothing
```

On a check host, start it through the launcher, as root (below):
`polvo-checks --ref origin/<branch> --detach`. From a laptop, `node scripts/checks-remote.mjs`
sends a commit to a check host and starts it there ([docs/dev.md](docs/dev.md#checks-on-a-check-host)).

`--scope full` (the default) is what is described below. `--scope step` is the one check at the
end of an implementation, and its rerun after the batch of fixes: the same build, lint and
typecheck, but only the changed packages' tests on SQLite, and in `@polvo/engine`, `@polvo/api`
and `@polvo/web` only the test files related to what changed since the merge base
(`vitest --changed`). Its summary says `STEP CHECK, NOT A FULL PASS`; run
`--scope full` once on the merged branch. Neither runs after each commit or fix
([AGENTS.md](AGENTS.md#rules) says when to check).

By default it checks what changed since the merge base with `origin/<default branch>`, the
current version branch (committed or not), exactly as CI scopes it (`scripts/ci-scope.mjs`). **Only the changed packages are tested**: a
package is changed when a file under it changed. They are built and linted too, and every package
that depends on them is typechecked (a cheap guard against a broken API) but not tested. A change
outside the packages (`scripts/`, root configs, the lockfile, `vitest.shared.ts`) runs the script
tests and the root lint, and no package's tests; a root config (the lockfile, `package.json`,
`turbo.json`, a `tsconfig`, `eslint.config.js`, `vitest.shared.ts`) also typechecks every package. `pnpm checks --all` checks everything, by hand
only: nothing runs it by default, here or in CI.

**It takes up to 90% of the machine** by default. A shared check host also runs the app, which
keeps the rest; a dedicated host sets its own default (`--limit` of setup.sh, and `--reserve-mb`
for the memory it never takes).
The whole run (the script, every process it starts and its Postgres container) runs in the
systemd slice `polvo_checks.slice`, capped at 90% of the CPUs (`CPUQuota`) and 90% of the memory
but never more than all but 1 GB, or the host's reserve (`MemoryMax`, no swap), at nice 19 and idle IO priority. CPU
yields to the app: under contention the app's processes win. Memory does not: the run holds what
it allocates up to its ceiling, so the app is sure of the 1 GB left and of nothing more, and with
no swap a host that runs out kills a process; the run's processes are the likelier pick
(`oom_score_adj` 500). The number of jobs at once, vitest's workers and the shards of the big
suites follow from the share of the machine's CPUs and the memory (`sizing()`; `--cap`,
`--workers`, `--shards engine=6,api=4` override them); the runs of a host's slots share that many
jobs at once. `--limit 50%` changes the share (or `POLVO_CHECKS_LIMIT`), `--memory MB` the
memory ceiling. `--limit priority` sets no CPU quota but the lowest CPU and IO weight: the run
only gets the CPU the app leaves idle (memory: half by default). `--limit none` runs without a
slice (a laptop, CI). The summary prints the limit in force, the run's peak memory and any
out-of-memory kill. Under a CPU quota the test jobs get `POLVO_TEST_SLOW_CPU=1`, and the UI
suites (`apps/web`, `packages/ui`) give Testing Library's waits 15 s instead of 1 s and each test
90 s; the assertions are the same. Lint of `apps/web` or `packages/ui` needs about 1.5 GB on its
own: with a small `--limit` (20% of a 7.7 GB host is 1.59 GB), give that run `--memory 2048`.

**The launcher.** The slice and the Postgres container need root, and `pnpm checks` runs a
branch's code, so `scripts/checks.mjs` never runs as root (it refuses), and without the launcher
it refuses any limit but `none`. The launcher,
[`deploy/checks/polvo-checks`](deploy/checks/polvo-checks), installed root-owned as
`/usr/local/sbin/polvo-checks`, is the only part root runs: it sets the slice, takes a slot,
and runs `node scripts/checks.mjs` as `polvo-checks`, a system user in neither the `docker` nor
the `sudo` group, with no new privileges and an empty environment. It starts Postgres, with fixed
arguments, only when checks.mjs asks for it: one byte into a FIFO under `/opt/polvo/checks/run/`
that only the checks user's group may write, answered with the URL in a root-owned file there.
Root reads that one byte and nothing else the checks user wrote. A ref whose checks.mjs predates
this gets Postgres up front, as before. That user's clones are `/opt/polvo/checks/repo` (and
`repo-<n>` for slot n); they fetch from a bare mirror that the owner's account refreshes from
GitHub at each start (`--fetch-user`), or, on a host that must hold no credential
(`--push-user`), that a laptop pushes commits into over ssh (`refs/polvo-checks/<sha>`), so
`polvo-checks` holds no credential. It takes checks.mjs's options except `--dir` and `--lock`
(fixed). Set it up once with [`deploy/checks/setup.sh`](deploy/checks/setup.sh) (as root, from a
checkout you trust: read both files first). With `--ref`, the launcher checks the ref out in the
slot's clone (as the checks user, git hooks off) and runs that ref's own checks.mjs, so its scope
rules and serial lane apply.

It takes a lock (`/opt/polvo/checks.lock`, or `--lock`), so two runs in one checkout queue
instead of slowing each other down, and it refuses to start with less than 5 GB free. Through the
launcher the lock is a slot's: a host with `--slots 3` runs three checks at once, each in its own
clone with its own temp folder and Postgres, and a fourth waits for a free slot. Logs, vitest's JSON
reports and the summary go to `~/.cache/polvo-checks/runs/<id>/` (`--dir`; temp files under
`/var/tmp/polvo-checks-<user>/`, outside any home folder); through the launcher, to
`/opt/polvo/checks/out/runs/<id>/` (temp files in `/opt/polvo/checks/tmp/<slot>/`, a tmpfs with
setup.sh's `--tmpfs-mb`, which also puts each run's Postgres data in memory). `latest` points at
the newest run. `summary.txt` has the time of each stage and job, the tests passed, failed and skipped
per package and backend, the peak load and the verdict; `exit-code` appears when the run is over
(0 green, 1 a failure). A test file that failed is run again alone at the end: "passes alone"
means it failed from load, which is still red, and a sign it belongs in the serial lane.

How it orders the work: the build, typecheck, lint and every test job (package × backend; with
more than one job at once the engine and the API split into shards, and the web app too on a
large host) share one concurrency cap (`--cap`, from the limit), longest job first, timed from the
last run. With a cap of 4 or more, typecheck and lint check several packages at once (up to 4). Tests that need no build
start while the build runs. Most packages' tests run with vitest's `isolate: false` (each config says
why; not the API's composed-server suites, the Cursor plugin or the jsdom ones): a worker keeps its modules between files, which cut
the engine's collect time tenfold.

**The serial lane.** A few test files measure time (the sandbox's bounds) or test the machine's
walls; under a loaded CPU they fail without being broken. They are listed in
[`scripts/test-lanes.mjs`](scripts/test-lanes.mjs) and run at the end, one job at a time, with
nothing else running (once per package, on the first backend: none of them reads the database), and
not beside another slot's parallel stage either (a shared lock, `serial.lock` in the runs' folder,
that the serial stage takes alone, waiting at most 10 minutes). CI does the same: each test job runs them as a separate step after the rest, except a lane
that holds only `test/isolation/` (the API's and the Cursor plugin's): those files skip outside the
workspace container, so CI runs them only in the `isolation` job.
To move a test there, add its folder (`"test/x/"`) or its file (`"test/x.test.ts"`) under its
package in that file, with a comment saying why. Fix the test first when you can: the lane is for
tests whose subject is time or load, not for hiding a race.

### The isolation suite

Every test above stubs the privilege drop. The isolation suites (`test/isolation/` in
`packages/engine`, `packages/plugins/cursor` and `apps/api`) test the real walls inside the
workspace container: a run user's child holds no capability, one space's run user cannot read
another's folders, the firewall lets a run user reach the proxies and the test Postgres on
loopback and nothing else, the boot self-test and `polvo verify`, and removing what a run user
left behind. Run them with Docker (Docker Desktop on a Mac):

```sh
pnpm test:isolation                                   # build, start, test, tear down
node scripts/test-isolation.mjs --keep --no-build     # leave the stack up to look around
node scripts/test-isolation.mjs --down                # remove it
```

It builds the API on your machine, builds the image's `base` target (`polvo-isolation:base`,
about 860 MB; the first build takes a minute or two and some GB of build cache, which
`docker builder prune` clears), and runs the Compose project `polvo-isolation` on host ports 4820
and 4830 with volumes of its own, which it deletes afterwards. Your own stack and data are not
touched. Inside the container the suites run from your `node_modules`, which is why
`pnpm-workspace.yaml` installs Linux builds of esbuild and rollup too. In `pnpm test` the same
files skip; `POLVO_REQUIRE_ISOLATION=1` makes them fail instead, as `pnpm test:isolation` does.
A test named `KNOWN DEFECT` is expected to fail until the defect it describes is fixed; when it
starts passing, it turns red: remove the mark.

Run them when your change touches a path in `ISOLATION_PATHS` (`scripts/ci-scope.mjs`). Where you
have a check host, run them there instead of on your machine, one run at a time:
`node scripts/checks-remote.mjs isolation --ref HEAD --wait`. A step or full check
(`checks-remote.mjs --scope …`) does not include them. On a host where the suites' default subnet
is taken, set `POLVO_ISOLATION_SUBNET` (through `isolationSubnet` in the hosts file);
[docs/dev.md](docs/dev.md#checks-on-a-check-host) has the details.

There is no browser automation in this repository, and we do not want any added. Screens are
reviewed by a person. If you change something visual, look at it yourself in light and in dark, at
phone width and wide, and say in the pull request what you looked at.

## Continuous integration

GitHub Actions runs [`.github/workflows/ci.yml`](.github/workflows/ci.yml): install, build, lint,
typecheck and test, with the database suites on Postgres 17 with pgvector and again on SQLite. One
job, `isolation`, runs [the isolation suite](#the-isolation-suite) when a PR or a push to a version
branch or `main` changes a path in `ISOLATION_PATHS` (`scripts/ci-scope.mjs`: the walls' code, the code that starts processes as
another user, and the suites themselves), and on every run that checks everything. It is not
required yet: its time is still being measured. Another, `image (prod)`, builds the app image's
`prod` stage (`deploy/workspace/Dockerfile`, linux/amd64) when a path in `IMAGE_PATHS`
(`scripts/ci-scope.mjs`: the Dockerfile's folder, `.dockerignore`, the install's root files, the
page kit and its workspace dependencies, and `ci.yml`) changed, and on every run that
checks everything; [docs/dev.md](docs/dev.md#ci-on-github) lists the paths. Deploys are not part
of it; they stay manual ([deploy/workspace/README.md](deploy/workspace/README.md#upgrade)).

**When it runs**

| Event | What runs |
| --- | --- |
| Pull request into the default version branch (`v0.5.0`), drafts included | Light: the packages the PR changed, tests on SQLite only (Postgres too when `@polvo/db` changed), no `image (prod)`, no `audit`. Otherwise as below |
| Merge group (the merge queue of the default version branch) | Everything the group changed since its base, on Postgres and SQLite, with isolation, image, scripts and audit; macOS when a `MACOS_PATHS` file changed. Docs only: skipped. This is the run that gates the merge; there is no run after it |
| Pull request into `main` or another version branch | Only the packages the PR changed (a file under the package changed; `docs/design/` counts as `@polvo/ui`): their tests, build and lint; their dependents are typechecked, not tested. A change outside `apps/` and `packages/` (root configs, lockfile, `.github/`, `scripts/`, `vitest.shared.ts`) runs the script tests and the root lint, no package's tests. The job summary says which scope ran and why |
| Nightly (03:17 UTC, default version branch) | Everything, with audit, no macOS. It warms the caches merge groups cannot save |
| Push to `main` | The same as a PR, against the commit before the push. No run checks everything unless a person asks for it (Actions, "Run workflow", "Check everything" on), or the base cannot be found |
| Docs only | Nothing. Markdown at the repository root and everything under `docs/` except `docs/design/` skip CI. Markdown under `apps/` and `packages/` (skills, agents, `USAGE.md`, `AGENT_GUIDE.md`) still runs: it ships and has tests |

The default version branch is merge-queued (ruleset `Merge queue on default branch`, merge
commit, one group built at a time, up to 5 PRs per group): "Merge when ready" puts a green PR in
the queue, and the merge group runs the full checks on the exact commit that lands. Also skipped:
the release PR from a version branch into `main` (its head commit already passed the merge
queue), and PRs into any other branch (except polvo's fix PRs). A new commit on a PR cancels that
PR's earlier run; merge groups, the nightly run and pushes to `main` are never cancelled. There are no retries: a failing test fails the run. Lint, typecheck and test all run
even when one of them fails, so one round shows every failure. A test job whose packages have a
[serial lane](#the-whole-check-on-one-machine-pnpm-checks) runs those files in a step of their
own, `Test (serial lane)`, after the rest of its tests (in the group's first shard). A lane of
`test/isolation/` alone (the API's and the Cursor plugin's) is not run there: those files skip
outside the container, and the `isolation` job runs them.

**Postgres and SQLite.** A test group with database suites (`@polvo/db` and every package that
depends on it) runs twice, as two jobs: `test (<group>)` on Postgres and `test (<group> sqlite)`
with `POLVO_TEST_DB=sqlite`. The Postgres leg starts a `pgvector/pgvector:0.8.0-pg17` container
(pinned by digest) on `127.0.0.1:5440`, with the same server flags as the stack's test database (`test-db`);
the SQLite leg starts nothing. Both set `TEST_DATABASE_URL` and `POLVO_REQUIRE_TEST_DB=1`. With
that variable a database suite whose Postgres does not answer (it retries for 15 seconds) fails
instead of skipping, so a slow database cannot turn into a green run with half the suites gone.
Locally, without `TEST_DATABASE_URL` and without `POLVO_TEST_DB=sqlite`, those suites skip.

**Lint memory.** `pnpm lint` reads `LINT_HEAP_MB` (default 8192, so nothing changes on your
machine). CI sets 6144 because the runner has 8 GB shared with Postgres, and writes lint's peak
memory to the job summary.

**Files a person should look at.** On a PR, the first step lists the files the PR changes that
decide how checks run: `.github/`, `deploy/`, `scripts/`, every `package.json`, `turbo.json` and
`tsconfig*.json`, the lockfile and workspace files, `.nvmrc`, vitest and eslint configs, test
setup and support files. It writes them to the job summary under "This PR changes how checks run"
and adds a warning. It runs before any of the PR's code and never fails the run. A PR can make
CI pass by weakening a check, so read those files before you merge.

**Reproduce CI locally**

```sh
docker run -d --name polvo-ci-pg -p 127.0.0.1:5441:5432 \
  -e POSTGRES_USER=polvo -e POSTGRES_PASSWORD=polvo -e POSTGRES_DB=polvo_ci \
  pgvector/pgvector:0.8.0-pg17
docker exec polvo-ci-pg psql -U polvo -d polvo_ci -c 'CREATE EXTENSION IF NOT EXISTS vector'

export TEST_DATABASE_URL=postgres://polvo:polvo@127.0.0.1:5441/polvo_ci
export POLVO_REQUIRE_TEST_DB=1
pnpm install --frozen-lockfile
pnpm turbo run build --concurrency=2         # add --affected for a PR's scope
LINT_HEAP_MB=6144 pnpm lint
pnpm turbo run typecheck --concurrency=2
pnpm turbo run test --continue --concurrency=1
POLVO_TEST_DB=sqlite pnpm turbo run test --continue --concurrency=1   # the SQLite leg
```

(Port 5441 here so it does not collide with `polvo-pg` on 5440; CI uses 5440 on its own machine.)

**Times and minutes.** The Linux jobs run on GitHub-hosted `ubuntu-24.04` runners, which are free
on a public repository. Only the macOS leg of `scripts` runs on `blacksmith-6vcpu-macos-15`; it is
billed by Blacksmith, so it runs only on the way to `main` (`macosAllowed` in
`scripts/ci-scope.mjs`). The numbers below were measured on 2026-11-12 on `ubuntu-24.04` (2 vCPU
at the time). Then, the first run, with a cold cache, took
about 15 minutes. A warm push to `dev` (the integration branch then) took 8 minutes: lint 2.5,
tests 3.7. Treat these numbers as a snapshot: they move with the suite and the runner.

**Rulesets.** The repository is public, and GitHub rulesets (Settings, Rules) guard its branches
and tags (as read on 2026-12-08):

- **`ci ok` is required** on `main` and on the integration branch: a pull request into them cannot
  merge until `ci ok` passed on its head. On the release pull request into `main`, `scope` returns
  mode "full" (`isReleasePr` in `scripts/ci-scope.mjs`): no push run checked the version branch's
  head, and a merge group checks only what it changed, so `ci ok` there means the whole branch
  passed at that commit.
- **`main` changes only by pull request** (no approval required).
- **`main` and the integration branch cannot be deleted or force-pushed.**
- **`v*` tags** cannot be created, moved or deleted except by the maintainers.
- Organisation admins, the maintainers' roles and some named accounts can bypass every rule.

Until the version-branch migration (docs/plans/prerelease-channel.design.md, section 8.6) the
integration branch in these rulesets is `dev`; after it, `v*.*.*`. Polvo's own PR review sits
beside the checks: it posts a comment review, CI posts a status on the same commit, and you read
both.

## Pull request checklist

- [ ] It does one thing, and the description says what and why.
- [ ] `pnpm turbo run build`, `pnpm lint`, `pnpm typecheck` and the tests for what you touched
      pass. If you could not run the database tests, the description says so.
- [ ] New behaviour has a test. A bug fix has a test that failed before the fix.
- [ ] It follows [docs/coding-standards.md](docs/coding-standards.md).
- [ ] A changed API shape is changed in `packages/shared`, the route, the web mock and the tests
      together.
- [ ] UI changes use kit components and tokens only, and were looked at in light and dark. The
      description says what was looked at and what was not.
- [ ] No secret, key, token or personal path is in the code, the tests, the fixtures or the logs
      you paste.
- [ ] Docs are updated where behaviour changed, and a user-visible change has its own entry in
      [changes/](changes/README.md) (not a line in CHANGELOG.md).
- [ ] You have agreed to the CLA (below).

## The contributor licence agreement

Polvo is licensed under the AGPL-3.0 ([docs/licensing.md](docs/licensing.md) explains it in plain
words). Before we can merge your first contribution, you need to agree to the
[contributor licence agreement](CLA.md). It lets the project use and relicense your contribution,
and has you confirm the work is yours to give. You keep your copyright.

The CLA is still a draft and there is no signing tool yet. For now, agree by adding the statement
from the end of [CLA.md](CLA.md) to the description of your first pull request. Once is enough.

## Proposing a plugin, a bundle entry or a skill

These change what every install can do, so start with an issue (the feature template), not with
code.

**A plugin** (a new harness, a channel, a set of tools). Say in the issue:

- what it connects to, and what an owner could do with it that they cannot do now;
- which extension points it uses: harness, tool, channel, automation step, bundle;
- what leaves the app, and so what would need the owner's approval;
- which secrets it needs, and what it sends to which outside service;
- how it can be tested without the real service.

Then build it as its own package under `packages/plugins/<name>`, following "Add a plugin" in
[docs/patterns.md](docs/patterns.md#add-a-plugin). It must pass the kernel's conformance suites,
and its README must say what was run against the real service and what was not.

**A bundled agent, skill or automation** (an entry in the Market). Say in the issue what it is
for, who would use it, and which tools and skills it needs. Then follow "Add a bundled agent or
skill" in [docs/patterns.md](docs/patterns.md#add-a-bundled-agent-or-skill). Keep instructions
short and plain, with no real company or person names. A change to an existing entry raises its
version, because installs are offered it as an update.

**A skill for your own install** needs no pull request. Write it in the app under Skills. Only
propose it for the catalog if it would help most people.

## Questions

Open an issue and say it is a question. There is no chat channel or forum yet; when there is one,
this page will name it.

Please do not email maintainers about bugs or features. Issues keep the answer where the next
person can find it.
