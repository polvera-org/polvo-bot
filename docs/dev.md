# Running polvo for development

This is the setup that has been run and checked, on macOS with Docker Desktop (arm64). Colima and
Linux Docker go through the same commands; they have not been run with it yet.

One command starts the whole product for development; one stops it. The API runs in the
**workspace container** with `POLVO_ISOLATION=users`: every space's runs as its own Linux user
behind the per-user firewall, the walls a deployed polvo runs on. `users` here is the internal
test and development value (the API logs a warning that says so): a server install adds a
Sandcrab sandbox per harness run (`sandcrab`), which this stack has no server for. The web app and the landing page run on
your machine with Vite, as before.

```
your machine                                   workspace container (project polvo-dev)
  tsc builds apps/api/dist, packages/*/dist ──▶ /opt/polvo/current: this checkout, read-only
  Vite on 4410, proxies /api to 4420       ──▶ node --watch apps/api/dist/main.js   :4420 :4430
  browser: http://localhost:4410                runs as pool users 61001-61008, firewall loaded
                                                volumes polvo-dev_data, _harness, _pgdata
```

## Before the first start

- A container runtime with Compose v2: Docker Desktop, Colima or Docker Engine (Engine 25 or
  newer, Compose 2.17 or newer). The script uses whichever your current Docker context names and
  never changes it; to pick another, `DOCKER_CONTEXT=colima pnpm dev:stack` (`docker context ls`).
- Node 26 and pnpm 10.30.3 on the host.

```sh
pnpm install
pnpm build            # the container runs apps/api/dist from this checkout
```

The first start builds the image's `base` target (`polvo-dev:base`, about 920 MB; a few minutes).
Later starts reuse it. After a change to `deploy/workspace/Dockerfile` or `entrypoint.sh`:
`node scripts/dev-stack.mjs start --build`.

## Start

```sh
pnpm dev:stack
```

It does, in order:

1. Checks the runtime and Compose, and that `apps/api/dist` is built.
2. Writes the stack's settings and secrets the first time only, into `~/.polvo-dev-stack/`
   (`POLVO_DEV_STACK_DIR` to move it), outside the checkout: `polvo.env`, `postgres.env`,
   `test-postgres.env`, each readable only by you, never printed. If `apps/api/.env` exists, its
   `BETTER_AUTH_SECRET`, `CREDENTIALS_MASTER_KEY` and optional service keys
   (`POLVO_OPENROUTER_API_KEY`, `POLVO_TAVILY_API_KEY`, the router models) are carried over.
3. Writes what the container may see of the checkout, an allowlist (see "What a run user can
   read"). It stops when something the API needs is missing (a package's `dist`, `node_modules`).
4. Starts the Compose project `polvo-dev`: `workspace`, `db` and `test-db`
   (`deploy/workspace/compose.yaml` with `compose.postgres.yaml` and `compose.dev.yaml`). It waits
   until all three are healthy; the workspace runs the migrations, then the API. The development
   stack stays on Postgres (an installed polvo defaults to SQLite): its `db` is also where the
   Postgres test runs below create their scratch databases.
5. Checks the walls, as run user 61001: the mount holds the allowlist and nothing else, four probe
   files it plants in the checkout first are not there, no other user's environment is readable,
   and `node`, `pnpm` and `git` run. Then `polvo verify`, the API's boot
   self-test of the firewall and the privilege drop. Any failure stops here with the reason.
6. Starts the web app (against the real API, `VITE_MOCK=0`) and the landing page on the host.
   When port 4400 is taken by something else, the landing page is skipped with a note.

Running it again is safe: anything already running is left alone.

Then open **http://localhost:4410**. The first visit runs setup: the owner account, your main
agent and its team, the first space ([onboarding.md](onboarding.md)). Setup asks for a code, as on
a deployed polvo: it is `POLVO_SETUP_TOKEN` in `~/.polvo-dev-stack/polvo.env`.

| Port | What | Open it? |
| --- | --- | --- |
| 4400 | landing page (host) | http://localhost:4400 |
| 4410 | the app (Vite on the host; proxies `/api` to 4420) | **yes**, this is the product |
| 4420 | API (container, published on `127.0.0.1`) | no, the app talks to it |
| 4421 | tool proxy for agents (MCP), inside the container only | no |
| 4430 | published pages (container, published on `127.0.0.1`) | links from the app |
| 4440 | the voice listener, ElevenLabs only (container, published on `127.0.0.1` only while `POLVO_VOICE_URL` is set) | no, a Tailscale Funnel forwards to it ("A first real call") |
| 5440 | the stack's Postgres (`db`), user and password `polvo` | for tools and tests |

Use `localhost`, not `127.0.0.1`, in the browser: the sign-in cookie belongs to a host name, and
`localhost` is what lets the same cookie reach the pages on 4430.

An installed polvo (`deploy/workspace`, project `polvo`) uses 4420 and 4430 too (and 4440 with
voice on): the two cannot run at the same time.

## The loop

The container runs what you build on the host, under `node --watch`: when a built file of the API
or of any package it imports changes, the API restarts (about 1.5 s). So rebuild what you changed:

```sh
pnpm turbo run build --filter=@polvo/api...                  # once, after a change
pnpm --filter @polvo/engine exec tsc -p tsconfig.build.json --watch   # or keep one package building
```

- Do not run `pnpm dev` beside the stack: the API's `dev` script starts a second API on the host
  (`tsx watch`, port 4420).
- A tool that saves by writing a new file and renaming it over the old one defeats `--watch`
  (spike S2; `tsc` writes in place). When a rebuild did not restart the API, or after a new
  migration (migrations run at container start): `node scripts/dev-stack.mjs restart`.
- The web app reloads as before (Vite).

Status: `pnpm dev:stack:status` (host processes, the three containers, the database's port).
The wall check again, at any time: `node scripts/dev-stack.mjs check`.

After `pnpm install` or a new migration, stop and start the stack: the container's copy of each
`package.json`, its dependency links and the migrations is written at start. Built output (`dist`)
is mounted live.

## Stop

```sh
pnpm dev:stack:stop
```

It stops the web app and the landing page (by the pid files in `.dev/`), then removes the three
containers and the stack's network. The volumes (your data) and the image stay. It does not touch
anything else, `polvo-pg` included.

## Logs

```sh
docker compose -p polvo-dev logs -f workspace     # the API, one JSON line per event
```

`.dev/web.log` and `.dev/www.log` for Vite (git-ignored). Secrets are redacted before the API
writes anything.

## Reset to a fresh install

```sh
pnpm dev:stack:reset --yes
pnpm dev:stack
```

It stops the stack and deletes its three volumes: `polvo-dev_data` (spaces, agent homes, pages),
`polvo-dev_harness` (installed harness CLIs) and `polvo-dev_pgdata` (the database). Without `--yes`
it only says what it would delete. The secrets in `~/.polvo-dev-stack/` and the image are kept; to
also get new secrets, delete that folder before `pnpm dev:stack`.

This deletes the owner account, every agent, chat, page and file the agents made.

## What a run user can read

From macOS a bind mount keeps no owners: inside the container every user can read every file of
a mounted folder, whatever its mode on your Mac (spike S1). An agent runs as a pool user, so the
checkout is never mounted. The container sees an allowlist of it:

- **The stack's secrets are not in the checkout.** They live in `~/.polvo-dev-stack/` and reach
  the API as environment variables (Compose `env_file`). A run user cannot read another user's
  environment.
- **Only what the API runs is mounted, read-only.** At every start `scripts/dev-stack-mounts.mjs`
  follows `@polvo/api`'s workspace dependencies and writes a tree into
  `~/.polvo-dev-stack/mounts/`: each package's `package.json`, the git-tracked files its `files`
  and `bin` fields name (migrations, bundled content, the site kit's template), and its
  `node_modules` rebuilt as dependency links only (no `.bin`, `.vite` or other cache folder). That
  tree is `/opt/polvo/current`. Over it, each package's `dist`, the web app's `dist` and
  `node_modules/.pnpm` are mounted live from the checkout. Nothing else: a file you create
  anywhere else in the checkout, at any time and under any name, is not in the container.
- **Everything that is written lives in named volumes**, never on the mount: data and agent homes
  (`/var/lib/polvo`), installed harness CLIs (`/opt/polvo-harness`), the database. A volume is a
  Linux filesystem, so the owners and modes the isolation relies on hold.
- **The check proves it.** `node scripts/dev-stack.mjs check` (also run at every start) plants four
  probe files in the checkout (one at the root made after the start, one saved by rename, one in
  `apps/api/src`, a hardlink of the first), then walks `/opt/polvo/current` as run user 61001. It
  fails on anything beyond the allowlist, on a probe it can see, on a hardlink in a `dist`, on a
  file in a `dist` whose name a build does not write (a dotfile, or an ending other than the
  scripts, maps, types, styles, pages, images and fonts in `BUILD_FILE`), and on a non-store entry
  in `node_modules/.pnpm` two levels deep. The probes are removed afterwards. From the host it
  then reads the workspace container's mounts (`docker inspect`) and fails on any bind that is not
  one of the allowlist's, read-only, wherever its source is.

What stays visible is build output and installed dependencies, live: a file saved into a bound
folder after the start is readable by every run user at once. The check runs at start and when
you run it; it does not watch. What it cannot see:

- a file in a `dist` named like build output (`secret.json`, `notes.md`);
- anything inside an installed package in `node_modules/.pnpm` (it reads two levels, not the
  tens of thousands of files below, to keep the start fast).

Do not write secrets into a `dist` folder or into `node_modules`.

## Moving from polvo-pg

Before this stack, development used a `polvo-pg` container on port 5440 and data in
`~/.polvo-dev`. The script detects `polvo-pg`, says so, and never starts, stops or deletes it or
its volume `polvo-pg-data`. While it holds 5440, this stack's database is published on a free
port instead (`pnpm dev:stack:status` shows it).

Starting fresh is the simple way: stop `polvo-pg` yourself when you no longer need it
(`docker stop polvo-pg`), then `pnpm dev:stack:stop && pnpm dev:stack` to publish the stack's
database on 5440.

To carry the database across instead (not yet run end to end):

```sh
pnpm dev:stack                                               # once: the stack and its empty database
docker exec polvo-pg pg_dump -U polvo -Fc polvo > /tmp/polvo-dev.dump
docker compose -p polvo-dev exec -T db dropdb -U polvo --force polvo
docker compose -p polvo-dev exec -T db createdb -U polvo polvo
docker compose -p polvo-dev exec -T db pg_restore -U polvo -d polvo --no-owner < /tmp/polvo-dev.dump
node scripts/dev-stack.mjs restart                           # runs the migrations again
rm /tmp/polvo-dev.dump
```

Sessions and saved logins stay readable only with the same `BETTER_AUTH_SECRET` and
`CREDENTIALS_MASTER_KEY`, which the first start carries over from `apps/api/.env`. Files under
`~/.polvo-dev` (repositories, checkouts, agent homes, pages) do not move: the container keeps them
under `/var/lib/polvo` in its own volume, and chats keyed by the old paths do not continue.

## Trying an agent run

No harness CLI is in the image. Install one from its plugin's page in the app
(http://localhost:4410/plugins/claude, **Install Claude Code** under "Is it working?"); it lands in
the stack's `polvo-dev_harness` volume and survives `stop` (`reset --yes` deletes it). The API
downloads the pinned version from the vendor, checks it, and switches to it; the details are in
[deploy/workspace/README.md](../deploy/workspace/README.md#harness-clis-install-then-sign-in).
To have it installed at start instead, add `POLVO_HARNESS_AUTO_INSTALL=claude` to
`~/.polvo-dev-stack/polvo.env` and start again.

A run then needs a login, per space: a token from `claude setup-token` (run on your Mac, where you
use Claude Code) pasted into **Claude Code token**, or a Cursor API key pasted into **Cursor API
key**, on the plugin's page. Your Claude Code login on the Mac is not used. **Check again** on that
page should then say it is installed and signed in, and **Send a test prompt** sends one prompt.

Checked on the development stack (Docker Desktop, arm64, 2026-11-19): both CLIs installed from
their pages, run as pool uid 61001 and could not be changed by it. No login and no agent run were
tried.

## A first real call

The owner's guide, with the settings, limits and troubleshooting, is [voice.md](voice.md). This
section is the development stack's part.

A call needs ElevenLabs to reach the voice listener over public https. On the development stack
that is a Tailscale Funnel to port 4440, which the stack publishes on `127.0.0.1` only while
`POLVO_VOICE_URL` is set (`deploy/workspace/compose.voice.yaml`; unset, 4440 is left alone).

1. Open the Funnel on the Mac (Funnel must be allowed for this machine in your tailnet's policy;
   the command says how when it is not). It prints the public address,
   `https://<machine>.<tailnet>.ts.net`; `tailscale funnel status` shows it again later.
   `tailscale funnel --https=443 off` closes this one only (the command below serves on 443, the
   default); `tailscale funnel reset` clears every serve and funnel entry of the machine:

   ```sh
   tailscale funnel --bg 4440
   ```

2. Add one line to `~/.polvo-dev-stack/polvo.env`, with that address:

   ```sh
   POLVO_VOICE_URL=https://<machine>.<tailnet>.ts.net
   ```

   It must be `https://`: the API refuses `http://` there, except for `localhost` and `127.0.0.1`.
3. Restart the stack, so the container is made again with the new setting and the port:

   ```sh
   pnpm dev:stack:stop && pnpm dev:stack
   ```

   The start prints a `voice` line, and `pnpm dev:stack:status` shows `127.0.0.1:4440->4440/tcp`.
4. In the app, on the Voice calls plugin's page (http://localhost:4410/plugins/elevenlabs): switch
   it on, save the **ElevenLabs API key**, press **Set up**, then **Check**, then switch on
   **Calls on**. The talker's fast model needs an OpenRouter key (Keys & logins, or
   `POLVO_OPENROUTER_API_KEY` in `polvo.env`).
5. Open a chat with an agent and press the Call button in its header.

The voice listener checks no Host header (it has no cookies, CORS or host routing), so
`POLVO_ALLOWED_HOSTS` needs no entry for the Funnel name. The steps are written from the code. The
owner has made real calls since (2026-11-27 and 28); what they proved, and what is still untested,
is in [voice.md](voice.md#proven-on-a-real-call).

## Without the container (unsafe)

`POLVO_ISOLATION=none` still works by hand, on the host. It is the explicit unsafe option, so
the API refuses it unless `POLVO_UNSAFE_NO_ISOLATION=1` is set as well (and refuses it inside the
workspace container whatever the flag says). Left unset, `POLVO_ISOLATION` is `sandcrab`, which
needs a Sandcrab server. With
`none`:

- **Agents run as you.** They use your user account and your own Claude Code login.
- **There is no separate user and no network filter.** What still protects you: Claude Code's
  own sandbox around every shell command, edits limited to the agent's folder, and polvo asking you
  before anything that needs permission.

Only with the container stack stopped (both want 4420). The database is SQLite under
`POLVO_DATA_DIR/db` unless you set `POLVO_DB` to a Postgres the host reaches, such as `polvo-pg`
(the stack's `db` is removed by `pnpm dev:stack:stop`):

```sh
cp apps/api/.env.example apps/api/.env && chmod 600 apps/api/.env
#   fill in POLVO_DATA_DIR (an absolute folder that exists), POLVO_DB if not SQLite, POLVO_PUBLIC_URL=
#   http://localhost:4410, BETTER_AUTH_SECRET and CREDENTIALS_MASTER_KEY (openssl rand -hex 32);
#   uncomment POLVO_ISOLATION=none and POLVO_UNSAFE_NO_ISOLATION=1 (you accept the above)
node --env-file=apps/api/.env apps/api/bin/polvo.mjs migrate
pnpm dev:api                            # the API, in the foreground
VITE_MOCK=0 VITE_DEV_API_TARGET=http://127.0.0.1:4420 pnpm --filter @polvo/web dev
```

The container stack reads `apps/api/.env` once, at its first start, to carry the keys listed in
"Start" over into `~/.polvo-dev-stack/polvo.env`; after that it never reads it. The container never
sees it: it is not on the mount allowlist.

## Tests

```sh
pnpm test:affected                # what you changed (vs the default branch) and its dependents
pnpm --filter @polvo/api test     # unit, contract and end-to-end tests, in one run
pnpm test                         # every package (turbo; unchanged packages come from cache)
```

The database and end-to-end tests run on SQLite with `POLVO_TEST_DB=sqlite` (a fresh directory
per test file, no server), or on Postgres with `TEST_DATABASE_URL` pointing at a scratch database
(never `polvo`), for example `postgres://polvo:polvo@127.0.0.1:5440/polvo_api`. Port 5440 is the stack's `db` (create
the scratch database with `docker compose -p polvo-dev exec db createdb -U polvo polvo_api`), or
`polvo-pg` while it still holds the port. Each test file makes
its own throwaway database there and drops it afterwards. They use a fake agent harness and a
stand-in `claude` binary: they never call a model and cost nothing. Through turbo, the API's
tests build what they need first: one file starts the built `apps/api/dist/main.js`.

Every test command, and how to create the scratch database, is in "Tests" in
[CONTRIBUTING.md](../CONTRIBUTING.md).

## Checks on a check host

The whole check (`pnpm checks`, [`scripts/checks.mjs`](../scripts/checks.mjs)) runs on a Linux
check host, not on your laptop. A host is set up once with
[`deploy/checks/setup.sh`](../deploy/checks/setup.sh); the launcher it installs,
`/usr/local/sbin/polvo-checks`, runs each check as an unprivileged user in a systemd slice. The
owner's hosts, their addresses and settings are in `docs/private/hosts.md` (not in git).

From the laptop, one command sends a commit and starts its check there:

```sh
node scripts/checks-remote.mjs --scope step --ref HEAD --base origin/feat/x   # end of implementation
node scripts/checks-remote.mjs --scope full --ref feat/x                      # the merged flow branch
node scripts/checks-remote.mjs result <run-id> --wait                         # its summary and exit code
node scripts/checks-remote.mjs status                                         # the host's slots
```

Without `--base` the base is `origin/<default branch>`, the current version branch
(`scripts/default-branch.mjs`; after a release moves the default, `git remote set-head origin -a`
updates a clone's `origin/HEAD`, which it reads when offline).

It pushes the commit and its base over ssh into the host's mirror (`refs/polvo-checks/<sha>`;
the commit need not be on GitHub, and the host holds no GitHub credential), starts the launcher
detached, and prints the run id. `--wait` waits for the end and exits with the run's exit code.
Results stay on the host in `/opt/polvo/checks/out/runs/<id>/`: `exit-code` (written last: 0
green, 1 a failure), `summary.txt`, `output.txt` and a log per job. The hosts come from
`~/.config/polvo-checks/hosts.json` (the top of `checks-remote.mjs` shows its shape).

**Two scopes.** Read the first lines of `summary.txt`: they say which one ran.

- `step`, once at the end of an implementation and once after the batch of fixes, never after
  each commit or fix ([AGENTS.md](../AGENTS.md#rules)): build, lint and typecheck as CI scopes
  them (the changed packages, and their dependents' typecheck), and the tests of the changed
  packages only, on SQLite only. In `@polvo/engine`, `@polvo/api` and `@polvo/web` only the test files related to
  the files changed since the base run (`vitest --changed <merge base>`). The summary says
  `STEP CHECK, NOT A FULL PASS` and the verdict line `scope step: not a full check`.
- `full`, once on the merged flow branch: the changed packages' whole suites on Postgres and on
  SQLite, their dependents typechecked. `--all` checks everything. A `full` run is the one that
  counts before a merge.

**Slots.** A host runs `SLOTS` checks at once (its `/etc/polvo-checks.conf`), each with its own
clone, lock, temp folder and Postgres; a run waits for a free slot. Jobs at once, vitest workers
per job and shards of the big suites follow the CPUs and memory of the limit (`sizing()` in
`checks.mjs`; `--cap`, `--workers` and `--shards` override it), and the runs of all slots share
that many jobs at once (token files in `out/tokens/`): three runs load the host like one, each
going slower. The serial lane waits for the other slots' parallel stages, so its timing tests
still run alone. Every run goes to the hosts file's default host; `--host <name>` sends one to
another listed host by hand (a fallback while the default is kept idle), with that host's
`limit`.

**The isolation suites.** Neither scope runs them: they need Docker with privileged containers
and the firewall, which the checks user never has. When your branch changes a path listed in
`ISOLATION_PATHS` ([`scripts/ci-scope.mjs`](../scripts/ci-scope.mjs)), run them on the check host
as well:

```sh
node scripts/checks-remote.mjs isolation --ref HEAD --wait    # scripts/test-isolation.mjs for a commit
```

It pushes the commit to the mirror like a check, then starts `scripts/test-isolation.mjs` as the
ssh login (in the `docker` group) in a systemd unit `polvo-isolation-<id>`, from its own clone in
`/opt/polvo/isolation/repo`. One isolation run at a time per host: the Compose project and its
host ports are fixed, so a second run waits for the first one's lock. `status` shows whether the
lock is held, and `result <run-id>` reads the run like a check. The suites' network takes the
script's default `/24`; on a host where that subnet is already routed the run stops and says so.
Give that host a free one in the hosts file (`"isolationSubnet": "a.b.c.0/24"`), which reaches
the script as `POLVO_ISOLATION_SUBNET`.

## CI on GitHub

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs install, build, lint, typecheck
and test on GitHub's `ubuntu-24.04` runner, with the database suites on Postgres 17 with pgvector and again on
SQLite. The full guide is
"Continuous integration" in [CONTRIBUTING.md](../CONTRIBUTING.md#continuous-integration); in short:

- **PRs into a version branch (`v0.5.0`) or `main`, drafts included, and pushes to `main`:** only
  the changed packages are tested (a file under the package changed); their dependents are
  typechecked, not tested. A change outside the packages runs the script tests. PRs into the
  default version branch get the light tier (SQLite only unless `@polvo/db` changed, no image, no
  audit); the branch is merge-queued, and the merge group runs the full suite with image and audit
  before anything lands. A nightly run checks everything on the default branch. Otherwise the full
  suite only when someone runs the workflow by hand with "Check everything". **Docs only** (root
  Markdown, `docs/` except `docs/design/`): CI does not run. The release PR from a version branch
  into `main`, and PRs into any other branch (except polvo's fix PRs) are skipped.
- **The app image:** the `image (prod)` job builds `deploy/workspace/Dockerfile` to its `prod`
  stage for linux/amd64 (the build, the production install, and the page kit with its smoke step),
  no layer cache, when a PR or push changes a path in `IMAGE_PATHS` (`scripts/ci-scope.mjs`):
  `deploy/workspace/`, `.dockerignore`, the root `package.json`, `pnpm-lock.yaml`,
  `pnpm-workspace.yaml`, `packages/site-kit/`, `packages/ui/`, `packages/character/` and
  `packages/base/` (the kit's workspace dependencies: the smoke step builds a page from their
  production output, which no other job does), and `ci.yml` itself; and on every run that checks everything. Otherwise it shows as skipped. The same build by
  hand: `docker build --target prod -f deploy/workspace/Dockerfile .` from the repository root.
- **Postgres in CI** is a `pgvector/pgvector:0.8.0-pg17` container on `127.0.0.1:5440`, with
  `TEST_DATABASE_URL` and `POLVO_REQUIRE_TEST_DB=1`. The SQLite leg sets `POLVO_TEST_DB=sqlite`
  and starts no container. Locally the database suites skip when
  `TEST_DATABASE_URL` is unset or Postgres does not answer; with `POLVO_REQUIRE_TEST_DB`
  (`1`, `true` or `yes`) they fail instead. That is the one difference you want when you
  reproduce CI.
- **`LINT_HEAP_MB`** sets lint's heap in MiB: 8192 by default, 6144 in CI (chosen for the old 8 GB
  GitHub-hosted runner shared with Postgres).
- **Reproduce it:** start a scratch Postgres with pgvector, export the two variables, then
  `pnpm install --frozen-lockfile`, `pnpm turbo run build --concurrency=2`,
  `LINT_HEAP_MB=6144 pnpm lint`, `pnpm turbo run typecheck --concurrency=2`,
  `pnpm turbo run test --continue --concurrency=1`. The exact lines are in CONTRIBUTING.md.
- **Files a person should look at:** on a PR, a first step lists changed build, test, deploy and CI
  files (`.github/`, `deploy/`, `scripts/`, `package.json`, `turbo.json`, vitest and eslint
  configs, lockfile, test support files) in the job summary with a warning. It never fails the
  run. Read those files before merging.
- **Time and cost** (measured 2026-11-12 on GitHub-hosted `ubuntu-24.04`, 2 vCPU at the time):
  first run, cold cache, about 15 minutes; warm push to `dev` (the integration branch then),
  8 minutes (lint 2.5, tests 3.7). The Linux jobs are free on a public repository. Only
  `scripts (macos-15)` runs on `blacksmith-6vcpu-macos-15` and is billed by Blacksmith, which is
  why `macosAllowed` in `scripts/ci-scope.mjs` holds it to the way to `main`.
- **Rulesets:** `ci ok` is required on `main` and the integration branch, `main` changes only by
  pull request, neither branch can be deleted or force-pushed, and `v*` tags are locked
  ([CONTRIBUTING.md](../CONTRIBUTING.md#continuous-integration) has the details). Polvo's PR
  review and the CI status both show on the PR.

Deploys are not automated. See [deploy/workspace/README.md](../deploy/workspace/README.md#upgrade).

## Where to go next

- [architecture.md](architecture.md): how the parts fit.
- [coding-standards.md](coding-standards.md) and [patterns.md](patterns.md): the rules and the
  recipes.
- [README.md](README.md): every doc, in one list.
