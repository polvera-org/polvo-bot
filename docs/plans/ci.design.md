# CI on GitHub and deploy on merge to main: design

Status: design, approved to build ("go-ahead" from the owner). Written 2026-11-12 on `feat/ci`
(from `f952ed0`). Nothing in here has run yet. Every YAML and shell block is a sketch for the
builders: the shape and the rules are decided, the exact text is theirs to finish and test.

The owner's request: "I'll try to do the next feature e2e from polvo itself, so also setup some CI
on github and a deploy action when we merge to main, there's a community ssh-action for github that
you can probably use to deploy, there's also a tailscale github action that's official. Figure it
out, set up on polvo-bot."

> **Owner's decision after the design (2026-11-12): CI only, no deploy automation.** "No I don't
> want to add github to tailscale. We can leave the automation disabled for now. For the first test
> let's stop at a merge to main and I'll manually deploy in the homelab. Full e2e CI would be too
> risky here, this tailnet is also used for other shared machines with my team." Sections 4 and 8
> (CI, first push) are built. Sections 5–7 and 9 (Tailscale, deploy user, wrapper, sudoers, deploy
> workflow) are **not built**; they stay here as the record of what a deploy would need. Deploys
> stay manual: `deploy/homelab/deploy.sh release main` on the homelab.

> **CI runners moved to Blacksmith (2026-12-07, PR #334).** The CI workflow no longer runs on
> GitHub-hosted runners. Linux jobs use `blacksmith-4vcpu-ubuntu-2404`, the macOS leg of `scripts`
> uses `blacksmith-6vcpu-macos-15`, and checkout, the Docker builder and the image build use the
> pinned `useblacksmith/*` actions. The release workflow (`image.yml`) stays on GitHub-hosted
> runners: it holds the package-write and signing permissions, so it runs on GitHub's own
> machines and actions only. The sketches below still show `runs-on: ubuntu-24.04` and
> `actions/checkout` as they were designed; `.github/workflows/` is the source of truth. Times,
> minutes and memory figures in this file were measured on or derived from GitHub's 2 vCPU, 8 GB
> `ubuntu-24.04` runner.

## 1. What we are building

```
polvo/<slug> ──PR──▶ dev ──PR or push──▶ main ──▶ homelab
     │                │                    │
     │ CI: affected   │ CI: full           │ Deploy workflow:
     │ checks on the  │ (turbo cache)      │   gate   is there a green full check for this sha?
     │ PR             │                    │   ci     run it if not (same job as on dev)
     │                │                    │   deploy join the tailnet as tag:ci, ssh to the
     ▼                ▼                    │          homelab, one forced command
  Polvo's review   status on the           ▼
  comment + the    dev → main PR      polvo-ci-deploy <sha>   (root-owned wrapper, user polvo-deploy)
  CI status,                            fetch from GitHub with a read-only deploy key
  side by side                          sha must be on origin/main
                                        deploy.sh release <sha> --yes   (dump, switch, restart, health)
                                        health fails → switch the code back
```

Two workflows, one wrapper, one new OS user:

| File | What |
| --- | --- |
| `.github/workflows/ci.yml` | One job, `check`. PRs into `dev` and `main`, pushes to `dev`, and callable by the deploy workflow |
| `.github/workflows/deploy.yml` | `gate` → `ci` (only if needed) → `deploy`. Push to `main`, and a manual run for redeploy, rollback and dry run |
| `.github/dependabot.yml` | Monthly, grouped updates of the pinned actions |
| `deploy/homelab/ci/polvo-ci-deploy` | The wrapper: the only thing the CI key can run on the homelab |
| `deploy/homelab/ci/polvo-deploy.sudoers` | The five root commands `deploy.sh release` needs, with no password, for `polvo-deploy` only |
| `deploy/homelab/ci/sshd-polvo-deploy.conf` | sshd `Match User polvo-deploy`: forced command, root-owned key file, no tty, no forwarding |
| `deploy/homelab/ci/setup.sh` | Root, idempotent: makes the user, installs the three files above, the clone and the deploy key |
| `deploy/homelab/ci/test.sh` | Tests of the wrapper's rules against fake repos and a fake `deploy.sh` (Linux; runs in CI) |

## 2. What the brief got wrong (checked today)

These change the design, so they come first.

1. **No environments on this plan.** `polvera-org` is on GitHub Free and the repo is private.
   GitHub's docs: "If you are using GitHub Free, environment secrets are only available in public
   repositories", and the same for deployment branches, environment variables and required
   reviewers. So there is no `environment: production` with scoped secrets. A repository secret is
   readable by any workflow file on any branch. Section 5 replaces the environment with something
   stronger on this plan.
2. **The Tailscale scope is `auth_keys`, not `devices:core`.** In the console: Keys › Auth Keys ›
   Write. And the action now prefers no secret at all: a federated identity (GitHub's OIDC token),
   input `audience` beside `oauth-client-id`.
3. **`deploy.sh` does not roll back when the health check fails.** It warns, says how to roll
   back, and exits 1, with `/opt/polvo/current` left on the new release (`deploy.sh:692-696`).
   Fine with a person at the terminal; not fine unattended. The wrapper adds a code rollback.
4. **`--yes` also answers "restart anyway?"** when agents are working (`deploy.sh:673-679`). An
   unattended deploy would end active runs without asking. The wrapper waits instead.
5. **The homelab cannot fetch the repo.** Today's code arrives as a git bundle
   (`POLVO_NO_FETCH=1`). A deploy that takes its code from whoever calls it is only as safe as
   the caller. The homelab gets a read-only deploy key and fetches from GitHub itself.
6. **The repo uses GitHub's immutable OIDC subject** (created after 2026-07-15). The subject is
   `repo:polvera-org@244342030/polvo-bot@1453259058:ref:refs/heads/main`, not
   `repo:polvera-org/polvo-bot:...` (`gh api repos/polvera-org/polvo-bot/actions/oidc/customization/sub`).
7. Local `main` and `dev` are both at `30ffd52`, 161 commits ahead of `origin`. Both fast-forward.

Also checked: Actions is on, `allowed_actions: all`, `sha_pinning_required: false`, the default
`GITHUB_TOKEN` is read-only, no secrets, no variables, no deploy keys, one open PR (#1, from
`agent/polvo-c6f703` into `dev`). Collaborators: `nicolasleao` (admin), `polvera-bot` (write).
Nova's `gh` token has the `workflow` scope, which pushing workflow files needs.

## 3. Decisions

| # | Question | Decision | Why, and what it costs |
| --- | --- | --- | --- |
| 1 | CI shape | One workflow, one job (`check`): install, build, lint, typecheck, test, with Postgres 17 + pgvector | Minutes are billed per job, rounded up. One job pays for one install. Lint, typecheck and test all run even when one fails, so an agent sees every failure in one round |
| 2 | Cheap runs | Turbo's local cache saved with `actions/cache`; `--affected` on PRs; path filter for docs-only changes; cancel superseded runs; skip drafts; skip the dev → main PR (dev's push run already covers that sha) | The full suite was 4.9 min on 8 cores (`docs/reviews/test-speed.md`); a GitHub runner has fewer (the builder reads `nproc` on the first run). Cold runs will be long, warm runs short. Numbers are in section 4.6, to be measured |
| 3 | DB tests | `POLVO_REQUIRE_TEST_DB=1` turns "Postgres not reachable: skipped" into a failure in every test helper; a preflight step proves Postgres answers and has `vector` | Today a 2-second connect timeout under load skips a whole file silently. Small change in 8 helper files |
| 4 | Flaky tests | No retries, in vitest or in the workflow. A failing test fails the run. Retries only on infrastructure: Tailscale join (built in), the ssh connect | A retry hides the bug the gates were written to fix. CI runs tests one package at a time (`--concurrency=1`) so timing tests see less load than on a busy Mac |
| 5 | "Don't merge red" without branch protection | The deploy refuses: it needs a green full `check` for the exact sha. A red `main` never reaches the homelab. The PR shows the status; Polvo should read it too (proposal, section 4.5) | Nothing stops the merge button itself on this plan. Real protection needs GitHub Team or a public repo (open question 3) |
| 6 | Runner | GitHub-hosted, joined to the tailnet by the official action. Not a self-hosted runner on the homelab | A runner on the homelab runs whatever a workflow says, as a local user, on the machine that holds everything. It would also fight the agents for CPU. Also considered: the homelab polling GitHub on a timer. No inbound access at all, but it needs a GitHub token on the homelab to read check results, shows nothing in Actions, and is not what was asked |
| 7 | Tailscale login | Workload identity federation (OIDC), bound to this repo, branch `main` and `deploy.yml`. No Tailscale secret in GitHub | Only a run of `deploy.yml` on `main` can join the tailnet. This is the branch scoping that environments would have given, enforced by Tailscale instead. Plan B: an OAuth client secret (works, not branch-bound) |
| 8 | SSH | Plain `ssh` from the runner with a pinned host key. Not `appleboy/ssh-action` | That action downloads a `drone-ssh` binary at run time with no checksum (`entrypoint.sh`), so pinning the action's SHA does not pin what touches the key. OpenSSH is already on the runner |
| 9 | Homelab identity | A new user `polvo-deploy`: no password, no `sudo` group, not in group `polvo`. It builds and switches releases. sshd forces one command for it | Building runs the repo's code. Today that is the owner's admin account. With deploys on every merge, it should be an account that owns nothing else |
| 10 | sudo | A sudoers drop-in: `NOPASSWD` for exactly the five commands `deploy.sh release` and `rollback` run, arguments matched by regular expression | No password travels anywhere, and `SUDO_ASKPASS` stays for the owner's manual path. Needs sudo 1.9.10 or newer (Ubuntu 24.04 and Debian 12 have it) |
| 11 | Where the code comes from | The homelab fetches `origin/main` from GitHub (read-only deploy key) and refuses a sha that is not on it | A stolen CI key can then only ask for something that is already on `main` |
| 12 | `deploy.sh` | Two small changes (section 6.5). Its promises stay | Everything unattended-specific lives in the wrapper |
| 13 | Agents working at deploy time | Wait up to 15 minutes for them to finish, then fail with "busy"; the manual run has a "restart anyway" box | Open question 1: the owner may prefer "restart anyway" |
| 14 | Health check fails | Switch the code back to the previous release and restart. Never touch the database | Open question 2. Polvo down while the owner is on his phone means he cannot use Polvo to fix Polvo |
| 15 | A release that changes system files | Stop before switching and say what to run (`sudo deploy.sh install`) | Units, firewall and compose changes need root and a person reading the diff. "Upgrading to the leads-and-children release" in the README is the precedent |
| 16 | First push | Workflows land with deploy off (`DEPLOY_ENABLED` unset). Push `dev`, get it green, then `main` | Three independent locks keep the first push from deploying: the variable, no Tailscale identity yet, no key on the homelab yet |
| 17 | Supply chain | Every action pinned by full commit SHA; only GitHub's own actions, `pnpm/action-setup` and `tailscale/github-action` allowed; Dependabot monthly for the pins | Dependabot PRs cost one CI run each, hence monthly and grouped |

## 4. CI

### 4.1 Triggers

| Event | Runs | Why |
| --- | --- | --- |
| PR into `dev` or `main` (opened, new commits, reopened, ready for review) | `check (affected)` | Polvo's `polvo/<slug>` PRs. Not drafts. Not the dev → main PR (head `dev`): its head sha already carries dev's push run |
| Push to `dev` | `check` (full, cached) | The truth for `dev`. This is the run the deploy gate can reuse when `main` is fast-forwarded to the same sha |
| Push to `main` | through `deploy.yml` only | So one push never starts two runs |
| Called by `deploy.yml` (`workflow_call`) | `ci / check` (full, cached) | Same job, same file |

Not triggered: pushes to `polvo/*` or `agent/*` (the PR covers them), PRs into other branches
(Polvo's stacked fix PRs go into the PR's own branch; when one is merged, the parent PR gets a
new commit and runs). No `pull_request_target`, no `workflow_run`, no `issue_comment`: none of
the events that run with `main`'s rights on someone else's input.

Path filter, on PRs and pushes: skip when only these changed: `docs/**` except `docs/design/**`
(one UI test reads `docs/design/moodboard-a/polvo-engine.js`), `**/*.md`, `**/*.mdx`, `LICENSE`.
244 of the last two weeks' commits were `docs:` commits.

### 4.2 `.github/workflows/ci.yml` (sketch)

```yaml
name: CI

on:
  pull_request:
    branches: [dev, main]
    types: [opened, synchronize, reopened, ready_for_review]
    paths: ["**", "!docs/**", "docs/design/**", "!**/*.md", "!**/*.mdx", "!LICENSE"]
  push:
    branches: [dev]
    paths: ["**", "!docs/**", "docs/design/**", "!**/*.md", "!**/*.mdx", "!LICENSE"]
  workflow_call: {}

permissions:
  contents: read

concurrency:
  # A new commit on a PR or on dev replaces the run before it. Runs for main (called by Deploy)
  # are never cancelled half-way.
  group: ci-${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}

jobs:
  check:
    # The deploy gate accepts only the exact names "check" and "ci / check". A PR's affected-only
    # run must not count as a full one.
    name: ${{ github.event_name == 'pull_request' && 'check (affected)' || 'check' }}
    if: >-
      github.event_name != 'pull_request' ||
      (github.event.pull_request.draft == false && github.head_ref != 'dev')
    runs-on: ubuntu-24.04
    timeout-minutes: 35
    env:
      CI: "true"
      TURBO_TELEMETRY_DISABLED: "1"
      TEST_DATABASE_URL: postgres://polvo:polvo@127.0.0.1:5440/polvo_ci
      POLVO_REQUIRE_TEST_DB: "1"
      AFFECTED: ${{ github.event_name == 'pull_request' && '--affected' || '' }}
      TURBO_SCM_BASE: ${{ github.event_name == 'pull_request' && format('origin/{0}', github.base_ref) || '' }}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0 # --affected needs the merge base
          persist-credentials: false # the token never sits in .git/config beside PR code
      - uses: pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115 # v6.1.1 (reads packageManager)
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version-file: .nvmrc
          cache: pnpm
      - run: pnpm install --frozen-lockfile

      - name: Turbo cache
        uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0
        with:
          path: .turbo/cache
          key: turbo-${{ runner.os }}-${{ github.sha }}
          restore-keys: turbo-${{ runner.os }}-

      - name: Postgres 17 with pgvector
        # Not a `services:` container: those cannot pass server flags, and the suites want the
        # same flags as the homelab's test database (deploy/homelab/compose.yaml, test-db).
        run: |
          docker run -d --name polvo-ci-pg -p 127.0.0.1:5440:5432 \
            -e POSTGRES_USER=polvo -e POSTGRES_PASSWORD=polvo -e POSTGRES_DB=polvo_ci \
            --tmpfs /var/lib/postgresql/data:size=2g --shm-size=1g \
            pgvector/pgvector:0.8.0-pg17@sha256:<digest, resolved by the builder> \
            postgres -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c max_connections=300
          # Over TCP: the image's first-start server listens on the socket only, so this is true
          # for the real server and not for the one that initialises the data directory.
          for _ in $(seq 1 30); do
            docker exec polvo-ci-pg pg_isready -h 127.0.0.1 -U polvo -d polvo_ci && break
            sleep 2
          done
          docker exec -e PGPASSWORD=polvo polvo-ci-pg psql -h 127.0.0.1 -U polvo -d polvo_ci \
            -v ON_ERROR_STOP=1 -c 'CREATE EXTENSION IF NOT EXISTS vector'

      - name: Build
        id: build
        run: pnpm turbo run build --concurrency=2 $AFFECTED
      - name: Lint
        if: ${{ !cancelled() && steps.build.outcome == 'success' }}
        run: pnpm lint
      - name: Typecheck
        if: ${{ !cancelled() && steps.build.outcome == 'success' }}
        run: pnpm turbo run typecheck --concurrency=2 $AFFECTED
      - name: Test
        if: ${{ !cancelled() && steps.build.outcome == 'success' }}
        run: pnpm turbo run test --continue --concurrency=1 $AFFECTED

      - name: Deploy scripts
        if: ${{ !cancelled() }}
        run: |
          shellcheck deploy/homelab/*.sh deploy/homelab/ci/polvo-ci-deploy deploy/homelab/ci/*.sh
          bash deploy/homelab/ci/test.sh

      - name: Files a person should look at
        if: ${{ github.event_name == 'pull_request' }}
        # A PR cannot change this workflow (section 5), but it can change what the workflow runs.
        run: |
          git diff --name-only "origin/${{ github.base_ref }}...HEAD" -- \
            package.json 'packages/*/package.json' 'packages/plugins/*/package.json' 'apps/*/package.json' \
            turbo.json 'vitest*.ts' '**/vitest.config.ts' eslint.config.js scripts/ deploy/ .github/ .npmrc pnpm-workspace.yaml \
            | sed 's/^/- /' > touched.txt
          if [ -s touched.txt ]; then
            { echo "### This PR changes how checks or deploys run"; cat touched.txt; } >> "$GITHUB_STEP_SUMMARY"
            echo "::warning::This PR changes build, test or deploy configuration. Read those files before merging."
          fi

      - name: Known vulnerabilities (does not fail the run)
        if: ${{ github.event_name == 'push' }}
        continue-on-error: true
        run: pnpm audit --prod --audit-level=high
```

Notes for the builder:

- `${{ github.base_ref }}` in a `run:` line is a branch name GitHub controls here (the base is
  `dev` or `main` by the trigger filter). Anything a PR author controls (title, head branch name)
  goes through `env:`, never straight into a script.
- Check `nproc` and `free -g` on the first run and write them into section 4.6. If `pnpm lint`
  (`--max-old-space-size=8192`) does not fit the runner's memory, split lint per package before
  touching anything else.
- `.turbo/cache` is where turbo 2 keeps its local cache; confirm with `turbo run build --dry=json`.
- The versions above are the newest tags on 2026-11-12 (`git ls-remote`). **Check each SHA again
  when you build**, and read the release notes of `actions/checkout` v7, `actions/setup-node` v7
  and `actions/cache` v6: these majors are new and only their `action.yml` inputs were read.

### 4.3 Two changes in the repo that CI needs to be honest

**`POLVO_REQUIRE_TEST_DB`.** Eight helpers decide "reachable or skipped":
`packages/db/test/helpers.ts`, `packages/engine/test/support/safety-db.ts`,
`packages/automations/test/support/db.ts`, `packages/plugins/github/test/support.ts`,
`packages/plugins/research/test/support.ts`, `packages/pages/test/helpers.ts`,
`apps/api/test/support/world.ts`, `apps/api/test/e2e/support/stack.ts`. Each tries once with a
2-second timeout and returns `false` on any error. With `POLVO_REQUIRE_TEST_DB=1` they try for up
to 15 seconds and then **throw**, with the same message they print today. One shared function,
used by all eight. Without the variable nothing changes, so a laptop with no Postgres still skips.
The `it.skipIf(!env)` lines in `packages/pages/test/service.test.ts` are covered by the variable
being set.

Expected skips that stay: `packages/engine/test/egress/model-proxy.test.ts` (needs a real Claude
token; never in CI).

**Turbo's global inputs.** `tsconfig.base.json` and `vitest.shared.ts` sit at the root, outside
every package, and `turbo.json` has no `globalDependencies`. A change to either leaves every
cached test result valid, on a laptop too. Add:

```json
"globalDependencies": ["tsconfig.base.json", "vitest.shared.ts"]
```

Check with `turbo run test --dry=json` before and after touching one of them: the hashes must move.

### 4.4 How Polvo's review and CI sit together

They do not know about each other, and that is fine for now:

- Polvo polls open PRs every 60 seconds, waits 3 minutes for pushes to settle, and posts one
  comment review as `polvera-bot`. CI posts a status on the PR's head commit. Both show on the PR,
  and in the GitHub mobile app.
- A fix PR from `agent/fix-<n>-<sha>` goes into the PR's own branch, so it does not trigger CI
  (the base is not `dev` or `main`). Polvo runs the repo's checks in its sandbox before opening
  it. Merging the fix puts a new commit on the parent PR, which runs CI.
- Polvo's token has no Workflows permission, and the engine refuses `.github/` in a fix. GitHub
  itself rejects a push that changes a workflow file from that token. So a PR written by an agent
  cannot change `ci.yml` or `deploy.yml`.

### 4.5 "Don't merge red" on a plan with no branch protection

What is real after this round:

1. **The homelab only ever gets a green sha.** `deploy` needs a successful full `check` for the
   exact commit. A red merge to `main` stops there; the homelab stays on the last green release.
2. **The status is on the PR.** `check (affected)` on a Polvo PR; `check` on the dev → main PR.

What is still a habit, not a rule: the merge button works on a red PR.

Proposals, not built this round (they go to the owner):

- **Polvo reads the status.** One read tool for agents (`github_pr_checks`: state, failed job,
  the last lines of its log), a line "CI: failing (test)" in the review comment, and the status
  in the review queue item. Then a lead can fix a red PR before the owner looks. Needs "Checks:
  read" and "Actions: read" added to the bot's token.
- **Real protection.** GitHub Team (4 USD per user a month, two users) gives rulesets, required
  checks, environments with branch rules and 3,000 minutes in a private repo. Making the repo
  public gives all of that for free, with unmetered runners. The workflows here are written to be
  safe for either (no secrets in PR runs, no `pull_request_target`).

### 4.6 Minutes

Free plan: 2,000 minutes a month for private repos, each job rounded up to a whole minute.
When they run out, runs do not start (unless a spending limit above 0 was set for the
organization; not checked, it needs an admin token), CI and deploys stop, and the manual deploy
path still works.

| Run | Guess | Measured |
| --- | --- | --- |
| Full, cold cache (first run, or after a lockfile or root config change) | 20 to 30 min | to fill in |
| Push to `dev`, warm cache, one or two packages changed | 5 to 9 min | to fill in |
| PR, affected, warm cache | 4 to 7 min | to fill in |
| Deploy: gate + deploy job, check reused | 1 + 5 to 8 min | to fill in |
| Docs-only change | 0 | |

These are guesses from one local number (4.9 min for the forced full suite on 8 cores). At 6
minutes a run, 2,000 minutes is about 330 runs a month, or 11 a day. The builder measures the
three rows on GitHub and writes them here. If the warm rows come out above 10 minutes, do these in
order: split lint into a cached turbo task; raise test concurrency to 2 and watch for flakes;
drop the push-to-dev run's lint (the PR ran it). If it still does not fit: open question 3.

## 5. Security: who can reach what

### 5.1 The chain, and what each link stops

| Link | Held by | Bound to | If it leaks |
| --- | --- | --- | --- |
| Tailscale federated identity (client ID + audience; not secret) | Tailscale | Issuer GitHub; subject `repo:polvera-org@244342030/polvo-bot@1453259058:ref:refs/heads/main`; claim `workflow_ref` = `polvera-org/polvo-bot/.github/workflows/deploy.yml@refs/heads/main`; claim `runner_environment` = `github-hosted` | Nothing: it is not a credential. Only GitHub can sign a token with those claims, and only for a run of that file on `main` |
| `tag:ci` node | Tailscale ACL | May open TCP 22 on `homelab`. Nothing else, on any device. Ephemeral: gone when the job ends | A node that can knock on one port |
| `DEPLOY_SSH_KEY` (repository secret) | GitHub | Accepted only for user `polvo-deploy`, only from tailnet addresses, only to run the wrapper | With tailnet access too: can ask for a deploy of a commit that is already on `main`. Cannot get a shell, a tunnel or a file |
| Wrapper `polvo-ci-deploy` | root-owned file on the homelab | Takes a verb and a 40-hex sha. Fetches `main` from GitHub itself and refuses anything not on it | Not a secret |
| GitHub deploy key (read-only) | `polvo-deploy`'s home on the homelab; made there, never leaves | Reads this one repo | Someone who is already `polvo-deploy` can read the private repo |
| sudoers drop-in | root-owned file | Five exact commands | Not a secret |

Because the plan has no environment secrets, `DEPLOY_SSH_KEY` is a repository secret: any
workflow file on any branch could name it. What stands between that and misuse:

- Pushing a workflow file needs the `workflow` scope or the Workflows permission. The bot's token
  has neither; the owner's does. So "any branch" means "a branch the owner pushed".
- The key alone reaches nothing: the homelab is only on the tailnet, and the tailnet only admits
  `deploy.yml` on `main`.
- The key with tailnet access still only starts the wrapper.

If the plan changes (Team, or public), move the secret into an environment `production` limited
to `main`, and add `environment: production` to the job. Then also change the federated identity's
subject to `...:environment:production`, because GitHub changes the subject when a job names an
environment.

### 5.2 Threat model: a hostile pull request

The attacker controls every file in a PR from a `polvo/*` branch (an agent that read hostile
text), or, if the repo goes public, from a fork.

| They try to | What happens |
| --- | --- |
| Read deploy secrets from the CI run | `ci.yml` names no secret. The job's token is read-only (`contents: read`) and is not left in `.git/config`. Even a process that reads the runner's memory finds only that read-only token for this one repo |
| Get an OIDC token and join the tailnet | `ci.yml` has no `id-token: write`. If it had, the token's subject would be `...:pull_request`, which Tailscale rejects |
| Change the workflow to do either | The bot's token cannot push workflow changes. A fork's PR runs with no secrets and a read-only token whatever its workflow says. There is no `pull_request_target` to run it with `main`'s rights |
| Poison a cache that `main` later restores | A PR's caches are scoped to its own merge ref. `dev` and `main` cannot restore them. The deploy job restores no cache at all (`use-cache: "false"` on the Tailscale step, no checkout, no install) |
| Reach the homelab from the CI run | The runner is not on the tailnet in `ci.yml` |
| Make CI pass without testing | **Possible.** The PR can change `package.json` scripts, `turbo.json`, a vitest config, or the test helpers. CI lists such files in the job summary with a warning (section 4.2). The review, Polvo's and the owner's, is the control. Open: have Polvo's reviewer mark these paths "needs a person" |
| Burn Actions minutes | Bounded: 35-minute timeout, one run per PR at a time, Polvo's own per-PR and per-day caps. Not prevented |
| Run code on the homelab | Only by being merged to `main`. Then it runs as `polvo-deploy` at build time and as `polvo` at run time, which is what merging to `main` has always meant here. It does not run as the owner's admin account any more (today's manual build does) |

What a merge to `main` can do on the homelab, at worst: run code as `polvo-deploy` (owns the
release folders, its clone, the deploy key; reads the private repo; reaches loopback ports like
any local user; cannot read `/etc/polvo/*.env`), use its five sudo commands (take a dump, point
`current` at a release folder, restart `polvo-api`), and run as `polvo` inside the unit's sandbox.
None of the five commands runs a file `polvo-deploy` can write as root.

### 5.3 Not covered

- The owner's own GitHub account and token (and Nova's use of it): they can push workflows and
  merge to `main`. That is the trust root.
- A compromised pinned action at the pinned SHA, or a compromised runner image.
- `polvo-deploy` can reach loopback services (the API, Postgres with a password it does not
  have). A firewall rule for its uid, like the one for the agent pool, is a possible follow-up.
- No secret scanning: GitHub's needs a paid plan for private repos.

## 6. The homelab side

### 6.1 To check on the homelab before anything is written (Nova, read-only)

| Check | Command | Why |
| --- | --- | --- |
| Tailscale SSH is off | `tailscale debug prefs \| grep -i RunSSH` → `false` | If it is on, Tailscale takes port 22 on the tailnet address and never reads `authorized_keys` or `ForceCommand`. It also refuses a tagged source to a user-owned machine. Then use the fallback in 6.6 |
| sudo is new enough | `sudo -V \| head -1` → 1.9.10 or newer | Regular expressions in sudoers. Older: fallback in 6.6 |
| sshd reads drop-ins | `grep -i '^Include' /etc/ssh/sshd_config`; `sudo sshd -T \| grep -iE 'allowusers\|allowgroups\|authorizedkeysfile'` | `Match User` goes in `/etc/ssh/sshd_config.d/`. An `AllowUsers` line must gain `polvo-deploy` |
| Who owns the releases | `stat -c '%U:%G %a' /opt/polvo/releases`; `cat /opt/polvo/current/.polvo-release` | They move to `polvo-deploy` |
| Tools | `command -v flock setsid corepack git curl`; `df -h /opt /var/lib` | The wrapper uses them; each release is a full `node_modules` |
| GitHub over SSH | `ssh -T -o BatchMode=yes git@github.com` (expects "Permission denied (publickey)", not a timeout) | The deploy key fetches over port 22. If blocked, use `ssh.github.com:443` |
| The machine's host key and tailnet address | `cat /etc/ssh/ssh_host_ed25519_key.pub`; `tailscale ip -4` | Both public. They become `DEPLOY_KNOWN_HOSTS` and the ACL's `hosts` entry |

#### 6.1.1 Results (Nova, 2026-11-12)

- Tailscale SSH: `"RunSSH": false`. Plain sshd answers port 22; `ForceCommand` works.
- **sudo is `sudo-rs 0.2.13`** (Ubuntu's Rust sudo), not classic sudo. **The regex sudoers sketch in 6.2
  does not apply.** sudo-rs supports only a subset of sudoers: plain command paths, literal arguments,
  no regular expressions. Decision (Nova): one root-owned helper `/usr/local/sbin/polvo-ci-root` that
  takes `<verb> <sha12>` and validates its own arguments (verbs map to the exact privileged steps
  `deploy.sh release` needs), and a single sudoers line `polvo-deploy ALL=(root) NOPASSWD:
  /usr/local/sbin/polvo-ci-root`. `deploy.sh` calls that helper when `POLVO_SUDO_HELPER` is set,
  otherwise it keeps today's sudo calls. Verify with `sudo -l -U polvo-deploy` on the homelab during
  homelab-setup; check `visudo -c` (or sudo-rs's equivalent) before installing the drop-in.
- sshd: `Include /etc/ssh/sshd_config.d/*.conf` present (one drop-in, `50-cloud-init.conf`). No
  `AllowUsers`/`AllowGroups` in the main file (check the drop-in and `sshd -T` with sudo at setup).
- `/opt/polvo/releases`: `nicolas:nicolas 755`.
- Tools: `flock`, `setsid`, `corepack`, `git`, `node` present; `pnpm` not on PATH (deploy.sh uses
  corepack).
- GitHub over SSH from the homelab works (port 22). It currently authenticates as another
  account with the admin user's key; `polvo-deploy` gets its own read-only deploy key instead.
- Origin of `~/src/polvo-bot`: `https://github.com/polvera-org/polvo-bot.git`.
- Host key: `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIN4vpomO7Qo0zUjva+nQ0aNBQqYNdrlXgRF3qo4Bqebk`.
  Tailnet IPv4: `100.93.200.110`.

#### 6.1.2 Open questions, answered by Nova under the owner's "figure it out" (he may change them)

1. Busy agents: wait 15 minutes, then stop with "busy" (no restart over working agents). A manual
   run with `if_busy=restart` overrides.
2. Unhealthy after the switch: put the previous code back automatically, never the database. Yes.
3. Stay on Free + private for now.
4. Dependabot for actions: monthly, one grouped PR into `dev`. Yes.
5. `pnpm audit`: report only, never fails the run.

### 6.2 The user and its files (`setup.sh` does all of it, root, safe to rerun)

- User `polvo-deploy`: system user, own group only, home `/var/lib/polvo-deploy` (0750), shell
  `/bin/bash`, locked password. Not in `sudo`, not in `polvo`, not in `docker`.
- `/var/lib/polvo-deploy/polvo-bot.git`: a bare clone of `git@github.com:polvera-org/polvo-bot.git`.
  No working tree, so there is nothing to leave dirty.
- `/var/lib/polvo-deploy/.ssh/id_ed25519`: the deploy key, made by `ssh-keygen` as `polvo-deploy`
  on the homelab. Only the `.pub` is printed, for `gh repo deploy-key add` (read-only is the
  default). `known_hosts` holds GitHub's published host keys; verify the ed25519 fingerprint
  `SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU` against GitHub's docs.
- `/opt/polvo/releases`: `chown -R polvo-deploy:polvo-deploy`, once. Old releases stay readable by
  `polvo` (`a+rX`), and `polvo-deploy` can prune them.
- `/usr/local/sbin/polvo-ci-deploy` (0755 root), `/etc/sudoers.d/polvo-deploy` (0440 root, after
  `visudo -cf`), `/etc/ssh/sshd_config.d/60-polvo-deploy.conf` (0644 root, after `sshd -t`, then
  `systemctl reload ssh`), `/etc/ssh/authorized_keys.d/polvo-deploy` (0644 root).

**The sshd step is the risky one.** A bad sshd config can lock everyone out. `setup.sh` must:
save `sshd -T -C user=<admin>,host=x,addr=100.64.0.1` before, write the drop-in, run `sshd -t`,
compare the admin's effective config after (it must be identical), reload (not restart), and
remove the drop-in again if any of that fails. Nova keeps a second SSH session open while it runs.

`deploy/homelab/ci/sshd-polvo-deploy.conf`:

```
# Deploys from GitHub Actions (deploy/homelab/README.md, "Deploys from GitHub Actions").
# Root-owned on purpose: code built as polvo-deploy must not be able to widen its own SSH access.
Match User polvo-deploy
    AuthorizedKeysFile /etc/ssh/authorized_keys.d/polvo-deploy
    AuthenticationMethods publickey
    ForceCommand /usr/local/sbin/polvo-ci-deploy
    PermitTTY no
    DisableForwarding yes
    PermitUserRC no
    MaxSessions 2
```

`/etc/ssh/authorized_keys.d/polvo-deploy` (one line; the range is Tailscale's, IPv4 and IPv6):

```
restrict,from="100.64.0.0/10,fd7a:115c:a1e0::/48",command="/usr/local/sbin/polvo-ci-deploy" ssh-ed25519 AAAA... github-actions@polvo-bot
```

`deploy/homelab/ci/polvo-deploy.sudoers`:

```
# The root commands of `deploy.sh release` and `rollback`, and nothing else. Arguments that
# start with ^ are regular expressions (sudo 1.9.10+). "" means: no arguments at all.
Cmnd_Alias POLVO_RELEASE = \
    /usr/bin/true "", \
    /usr/local/sbin/polvo-backup ^--db-only --label pre-[0-9a-f]{12}$, \
    /usr/bin/ln ^-sfn /opt/polvo/releases/[0-9a-f]{12} /opt/polvo/current[.]new$, \
    /usr/bin/mv -T /opt/polvo/current.new /opt/polvo/current, \
    /usr/bin/systemctl restart polvo-api.service

polvo-deploy ALL=(root) NOPASSWD: POLVO_RELEASE
```

These are the calls behind `as_root` in `deploy.sh` (`check_sudo`, `switch_current`, the backup,
`restart_and_check`). `deploy.sh` calls `sudo ln`, not `sudo /usr/bin/ln`; sudo resolves the name
through its `secure_path`, where `/usr/bin` comes before `/bin`. Prove each rule after install
with `sudo -u polvo-deploy sudo -n -l <the exact command>` (prints the path when allowed, runs
nothing). sudo resets the environment, so `POLVO_COMPOSE_FILE` and the like cannot be passed to
`polvo-backup`.

### 6.3 The wrapper: `deploy/homelab/ci/polvo-ci-deploy`

What the caller may say (it arrives as `SSH_ORIGINAL_COMMAND`; nothing is ever evaluated):

```
status                              what runs, and how the last deploy ended
check    <sha>                      everything up to the build, changes nothing (the dry run)
deploy   <sha> [ack-system-files] [restart-busy]
rollback <sha> [ack-system-files] [restart-busy]
```

`<sha>` is exactly 40 hex characters. Any other word, or an extra one, ends with exit 64. Run by
hand (`sudo -u polvo-deploy -H polvo-ci-deploy check <sha>`), the same words are its arguments.

Rules, in order:

1. **One at a time.** `flock` on `/var/lib/polvo-deploy/deploy.lock`. Held by a deploy of the same
   sha: attach to its log and return its result (so a retried ssh is harmless). Held by another:
   exit 75.
2. **Survive the connection.** The work runs detached (`setsid`, output to
   `/var/lib/polvo-deploy/logs/<UTC time>-<sha12>.log`); the ssh session only follows the log. A
   cancelled job or a dropped tunnel cannot stop a deploy between the switch and the health check.
3. **Fetch.** `git fetch --prune origin +refs/heads/main:refs/remotes/origin/main`, with
   `BatchMode=yes` and the deploy key. Failure: exit 73, nothing changed.
4. **On main.** `git merge-base --is-ancestor <sha> origin/main`, or exit 65.
5. **Direction.** `deploy` needs the running commit (`/opt/polvo/current/.polvo-release`) to be an
   ancestor of `<sha>`, or equal. Going backwards needs the word `rollback`. A late job for an
   older push can therefore never undo a newer deploy.
6. **Already there.** Running commit equals `<sha>` and health answers 200: say so, exit 0, no
   restart.
7. **System files.** If the units, `backup.sh`, `restore.sh`, `compose.yaml`, this wrapper, the
   sudoers file or the sshd file in `<sha>` differ from the installed copies: exit 78 with the
   list and the command (`sudo deploy/homelab/deploy.sh install`, or `sudo deploy/homelab/ci/setup.sh`).
   If `polvo.nft`, `env.example` or `postgres.env.example` changed between the running commit and
   `<sha>` (they cannot be compared with an installed copy): exit 78 unless `ack-system-files` was
   passed. `polvo-deploy` cannot read `/etc/sudoers.d/`, so `setup.sh` writes the checksums of
   what it installed to a root-owned, world-readable file
   (`/usr/local/share/polvo-ci/installed.sha256`) and the wrapper compares against that.
8. **sudo works.** `sudo -n -l` for each of the five commands, before building anything.
9. `check` stops here and prints what a deploy would do.
10. **Release.** Export `deploy/homelab/` of `<sha>` to a temp folder and run *that* commit's
    script: `POLVO_SRC=<bare clone> POLVO_NO_FETCH=1 POLVO_IF_BUSY=fail deploy.sh release <sha> --yes`.
    The build happens first and is kept. Exit 75 from `deploy.sh` means agents are working: sleep
    30 seconds and run it again (it reuses the build), for up to 15 minutes, then exit 75. With
    `restart-busy`: `POLVO_IF_BUSY=restart`.
11. **Health failed after the switch** (`deploy.sh` exited non-zero and `current` now points at
    the new release): `deploy.sh rollback --yes`. Old code healthy again: exit 69. Not healthy
    either: exit 70 and print the restore steps from the README's "Rolling back". The database is
    never restored automatically (`polvo-restore` has no `--yes` on purpose).
12. **Last line**, always: `RESULT <code> <word> <sha12> previous=<sha12>`. The workflow reads it.

| Exit | Word | Meaning | App after it |
| --- | --- | --- | --- |
| 0 | `deployed` / `current` / `checked` | Done, or nothing to do | Running the asked commit (or unchanged for `check`) |
| 64 | `usage` | Not a command this wrapper knows | Unchanged |
| 65 | `not-on-main` | The commit is not on `origin/main`, or the direction is wrong | Unchanged |
| 69 | `rolled-back` | The new release was unhealthy; the previous one is running again | Previous release |
| 70 | `down` | Unhealthy, and the rollback did not help | **Down. Needs a person** |
| 73 | `fetch-failed` | Could not fetch from GitHub | Unchanged |
| 75 | `busy` | Agents were working for 15 minutes, or another deploy holds the lock | Unchanged; the build is kept |
| 78 | `needs-install` | This release changes system files | Unchanged |
| other | `failed` | Build or script error before the switch | Unchanged |

The wrapper never prints a secret and has none to print: `polvo-deploy` cannot read
`/etc/polvo/polvo.env` or `postgres.env`. What it streams is `deploy.sh`'s own output plus pnpm's
install and build output, into the Actions log of a private repo.

### 6.4 What stays true of `deploy.sh`

Idempotent, says what it will do first, never touches the Postgres volume, never prints a secret,
dump before the switch, health check after, old releases kept (newest three plus current and
previous). The wrapper adds: only commits on `main`, never backwards by accident, never over
working agents by default, code rollback when unhealthy.

### 6.5 Changes to `deploy.sh` (two, both small)

1. **`release`: `POLVO_IF_BUSY`.** Where it finds active runs (`deploy.sh:673-679`): `fail` exits
   75 before the dump and the switch, whatever `--yes` says; `restart` restarts without asking;
   unset keeps today's question. So `--yes` alone behaves as today.
2. **`install`: keep the release owner.** `install` sets the owner of `/opt/polvo/releases` to
   `POLVO_ADMIN` or `SUDO_USER` (`deploy.sh:197`, `:418`). After this round that folder belongs to
   `polvo-deploy`, and a later plain `sudo deploy.sh install` would hand it back to the admin and
   break the next deploy. When the folder exists and `POLVO_ADMIN` is not set, keep its current
   owner.

The owner's manual path after this round: `sudo -u polvo-deploy -H /usr/local/sbin/polvo-ci-deploy deploy <sha>`
for anything on `main` (his sudo password, as today), and the old bundle path with
`sudo -u polvo-deploy` for a ref that is not on GitHub.

### 6.6 Fallbacks, if a check in 6.1 fails

- **Tailscale SSH is on.** Either turn it off for this machine (`sudo tailscale set --ssh=false`;
  the owner then reaches it with OpenSSH and his key, which is what Nova does already), or give
  sshd a second port for `polvo-deploy` only and allow `tag:ci` to that port. The owner decides.
- **sudo older than 1.9.10.** Replace the two regular-expression rules with one root-owned helper,
  `/usr/local/sbin/polvo-activate <sha12>` (validates the argument, takes the dump, switches the
  link), and teach `deploy.sh` to call it when present. More change to `deploy.sh`; only if needed.
- **GitHub SSH blocked outbound.** `Host github.com` → `HostName ssh.github.com`, `Port 443` in
  `polvo-deploy`'s ssh config, with that host's keys pinned.
- **Workload identity does not work** (the console shows the claims of the last failed exchange
  under Trust credentials). Fix the subject or claims first. Plan B: an OAuth client with Auth
  Keys › Write on `tag:ci`, secret `TS_OAUTH_SECRET`, input `oauth-secret` instead of `audience`.
  The ACL and the wrapper still hold; the join is no longer tied to `main`.

## 7. Deploy

### 7.1 What a deploy waits for

- **A green full check for the exact sha.** The `gate` job looks for a completed, successful
  check run on the commit, made by GitHub Actions, named exactly `check` (dev's push run) or
  `ci / check` (an earlier deploy run). Found: reuse it. Not found: the `ci` job runs it now. So a
  merge commit on `main` is tested once on `main`; a fast-forward of `main` to a green `dev` sha
  is not tested twice; a rollback to a commit that was deployed before starts in a minute.
- **Main has not moved** (push only). Checked on the runner just before ssh. If it has, this run
  stops with "superseded": the newer push deploys itself. The wrapper's direction rule is the
  backstop.
- **No other deploy.** `concurrency: deploy-production` on the job, never cancelled in progress;
  the wrapper's lock behind it.
- **The switch is on.** Repository variable `DEPLOY_ENABLED` equals `true`. Anything else: the run
  ends green with "deploys are switched off". This is also the pause button:
  `gh variable set DEPLOY_ENABLED --body false`.

### 7.2 `.github/workflows/deploy.yml` (sketch)

```yaml
name: Deploy

on:
  push:
    branches: [main]
    paths: ["**", "!docs/**", "docs/design/**", "!**/*.md", "!**/*.mdx", "!LICENSE"]
  workflow_dispatch:
    inputs:
      mode:
        description: "deploy: go forward. rollback: go back to an older commit on main. check: dry run"
        type: choice
        options: [deploy, rollback, check]
        default: deploy
      ref:
        description: "A commit on main (full or short id). Empty: main's newest"
        required: false
      ack_system_files:
        description: "I applied this release's system changes on the homelab (install, env)"
        type: boolean
        default: false
      restart_busy:
        description: "Restart even if agents are working"
        type: boolean
        default: false

permissions: {} # each job asks for what it needs

jobs:
  gate:
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    permissions:
      contents: read
      checks: read
    outputs:
      sha: ${{ steps.sha.outputs.sha }}
      ci: ${{ steps.green.outputs.ci }} # reuse | run
    env:
      GH_TOKEN: ${{ github.token }}
      REPO: ${{ github.repository }}
      INPUT_REF: ${{ inputs.ref }}
    steps:
      - name: Only from main
        if: ${{ github.ref != 'refs/heads/main' }}
        run: echo "::error::Run this workflow from main." && exit 1
      - id: sha
        name: Which commit
        run: |
          ref=${INPUT_REF:-$GITHUB_SHA}
          [[ $ref =~ ^[0-9a-f]{7,40}$ ]] || { echo "::error::ref must be a commit id"; exit 1; }
          sha=$(gh api "repos/$REPO/commits/$ref" --jq .sha)
          # main must be ahead of, or equal to, the commit: it is on main.
          state=$(gh api "repos/$REPO/compare/$sha...main" --jq .status)
          [[ $state == ahead || $state == identical ]] || { echo "::error::$sha is not on main"; exit 1; }
          echo "sha=$sha" >> "$GITHUB_OUTPUT"
      - id: green
        name: Is there a green full check for it
        env:
          SHA: ${{ steps.sha.outputs.sha }}
        run: |
          n=$(gh api "repos/$REPO/commits/$SHA/check-runs?per_page=100" --jq '
            [.check_runs[] | select(.app.slug == "github-actions" and .status == "completed"
              and .conclusion == "success" and (.name == "check" or .name == "ci / check"))] | length')
          if [[ $n -gt 0 ]]; then echo "ci=reuse"; else echo "ci=run"; fi >> "$GITHUB_OUTPUT"

  ci:
    needs: gate
    if: ${{ needs.gate.outputs.ci == 'run' }}
    permissions:
      contents: read
    uses: ./.github/workflows/ci.yml

  deploy:
    needs: [gate, ci]
    # ci is skipped when the gate found a green check; it must not be failed or cancelled.
    if: >-
      ${{ !cancelled() && needs.gate.result == 'success' &&
          (needs.ci.result == 'success' || (needs.ci.result == 'skipped' && needs.gate.outputs.ci == 'reuse')) }}
    runs-on: ubuntu-24.04
    timeout-minutes: 50
    concurrency:
      group: deploy-production
      cancel-in-progress: false
    permissions:
      id-token: write # the Tailscale step asks GitHub for the OIDC token
      contents: read
    env:
      GH_TOKEN: ${{ github.token }}
      REPO: ${{ github.repository }}
      SHA: ${{ needs.gate.outputs.sha }}
      MODE: ${{ inputs.mode || 'deploy' }}
      ACK: ${{ inputs.ack_system_files && 'ack-system-files' || '' }}
      BUSY: ${{ inputs.restart_busy && 'restart-busy' || '' }}
      DEPLOY_HOST: ${{ vars.DEPLOY_HOST }}
    steps:
      - name: Switched on?
        id: on
        env:
          DEPLOY_ENABLED: ${{ vars.DEPLOY_ENABLED }}
        run: |
          if [[ $DEPLOY_ENABLED == "true" ]]; then echo "go=yes" >> "$GITHUB_OUTPUT"
          else echo "Deploys are switched off (repository variable DEPLOY_ENABLED)." >> "$GITHUB_STEP_SUMMARY"; fi
      - name: Main has not moved
        id: tip
        if: ${{ steps.on.outputs.go == 'yes' && github.event_name == 'push' }}
        run: |
          tip=$(gh api "repos/$REPO/git/ref/heads/main" --jq .object.sha)
          if [[ $tip != "$SHA" ]]; then
            echo "Superseded: main is at ${tip:0:12}. That push deploys itself." >> "$GITHUB_STEP_SUMMARY"
            echo "stop=yes" >> "$GITHUB_OUTPUT"
          fi
      - name: Join the tailnet
        if: ${{ steps.on.outputs.go == 'yes' && steps.tip.outputs.stop != 'yes' }}
        uses: tailscale/github-action@064b10558093f38325e838ddea35486bdc6b1d5c # v4.4.0
        with:
          oauth-client-id: ${{ vars.TS_OAUTH_CLIENT_ID }} # a federated identity's id: not a secret
          audience: ${{ vars.TS_AUDIENCE }}
          tags: tag:ci
          use-cache: "false" # nothing restored from a cache in this job
          ping: ${{ vars.DEPLOY_HOST }}
      - name: Deploy over SSH
        id: ssh
        if: ${{ steps.on.outputs.go == 'yes' && steps.tip.outputs.stop != 'yes' }}
        env:
          DEPLOY_SSH_KEY: ${{ secrets.DEPLOY_SSH_KEY }}
          DEPLOY_KNOWN_HOSTS: ${{ vars.DEPLOY_KNOWN_HOSTS }}
        run: |
          umask 077
          dir=$(mktemp -d "$RUNNER_TEMP/ssh.XXXXXX")
          printf '%s\n' "$DEPLOY_SSH_KEY" > "$dir/key"
          printf '%s\n' "$DEPLOY_KNOWN_HOSTS" > "$dir/known_hosts"
          set +e
          ssh -i "$dir/key" -o IdentitiesOnly=yes -o BatchMode=yes \
            -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$dir/known_hosts" \
            -o ConnectTimeout=20 -o ConnectionAttempts=5 -o ServerAliveInterval=30 -o ServerAliveCountMax=6 \
            "polvo-deploy@$DEPLOY_HOST" "$MODE $SHA $ACK $BUSY" | tee deploy.log
          code=${PIPESTATUS[0]}
          rm -rf "$dir"
          echo "code=$code" >> "$GITHUB_OUTPUT"
          exit "$code"
      - name: Say what happened
        if: ${{ always() && steps.ssh.outcome != 'skipped' }}
        run: |
          # One sentence per exit code (the table in docs/plans/ci.design.md, 6.3), the RESULT line,
          # and every "WARN:" line of deploy.sh, into the job summary.
          ...
```

Notes for the builder:

- Inputs reach scripts only through `env:` and are checked with a pattern before use. The wrapper
  checks them again.
- `DEPLOY_HOST` is the machine's MagicDNS name or its `100.x` address. `DEPLOY_KNOWN_HOSTS` is
  one line: that same name, then the homelab's `ssh_host_ed25519_key.pub`. Both are variables, not
  secrets: the first is useless off the tailnet, the second is a public key.
- `ping` waits until the homelab has heard of the new node (up to 3 minutes). With an ACL that
  only opens port 22 this should still work; if it does not, drop it and rely on
  `ConnectionAttempts`.
- Tailscale's action input is still called `oauth-client-id` for a federated identity. v4.4.0
  installs Tailscale 1.104.4; workload identity needs 1.90.1 or newer.
- The check run's name for a called workflow is `<caller job> / <job name>`, so `ci / check`.
  Confirm it on the first run and fix the gate's filter if GitHub shows something else.

### 7.3 Rollback, redeploy, dry run

All three are the manual run of `Deploy` on `main` (the GitHub mobile app can start it):

- **Rollback:** mode `rollback`, ref the older commit. The gate finds its old green check, so no
  tests run. The homelab reuses the old build if it is one of the kept releases, or rebuilds it.
  Migrations are not undone (README, "Rolling back").
- **Redeploy after `busy` or `needs-install`:** mode `deploy`, ref empty, tick the matching box.
- **Dry run:** mode `check`. Joins the tailnet, logs in, runs every rule up to the build.

### 7.4 Telling the owner

- The job summary: what was deployed, from which commit to which, or the one sentence for the
  failure and the next step.
- GitHub's own notifications: a failed run notifies whoever caused it (the merger), by email and
  in the mobile app. Nothing to build.
- Proposal, not built: Polvo says it itself. At start, `polvo-api` compares
  `/opt/polvo/current/.polvo-release` with the last one it saw and sends a notification
  ("Updated to abc123") through the existing notifications. That also covers manual releases.

## 8. The first push

Nothing deploys until step 7, and three separate things would each stop it earlier.

1. Review and fixes are done on `feat/ci`. Merge it into `dev` locally.
2. **Push `dev`.** One push event for all 161 commits, one CI run. This is the first time the
   suite runs on Linux in CI: expect to fix things. Fixes go through a branch and a PR into `dev`,
   which also exercises the PR path. Measure the minutes (section 4.6).
3. When `dev` is green: fast-forward `main` to it and **push `main`**. `Deploy` starts, the gate
   finds dev's green check for the same sha and reuses it, and the deploy job ends with "deploys
   are switched off".
4. Lock the Actions settings (Nova, section 9.2).
5. Homelab: run the checks of 6.1, then `setup.sh`, add the deploy key to GitHub, make the CI key
   pair, store the private half as `DEPLOY_SSH_KEY`, install the public half. Try the wrapper
   locally: `sudo -u polvo-deploy -H /usr/local/sbin/polvo-ci-deploy check <main's sha>`.
6. The owner does section 9.1 and gives Nova the client ID and the audience. Nova sets the four
   variables. Run `Deploy` with mode `check`: the whole path, nothing changed.
7. `gh variable set DEPLOY_ENABLED --body true`. Run `Deploy`, mode `deploy`, ref empty. `main`
   differs from the running release only by this round's files, so the first real deploy carries
   no app change. Then one rollback and one deploy forward, with the owner's OK: each restarts
   the app once.

## 9. Who does what

### 9.1 The owner (about ten minutes, all in the Tailscale admin console)

1. **Access controls** (`https://login.tailscale.com/admin/acls/file`). Add the tag, the host,
   the rule and the test. Nova gives you the homelab's `100.x` address (or read it on the
   Machines page).

   ```jsonc
   "tagOwners": {
     "tag:ci": ["autogroup:admin"],
   },
   "hosts": {
     "homelab": "100.x.y.z",
   },
   // If the file has "grants":
   "grants": [
     { "src": ["tag:ci"], "dst": ["homelab"], "ip": ["tcp:22"] },
   ],
   // If it has "acls" instead:
   //   { "action": "accept", "src": ["tag:ci"], "dst": ["homelab:22"] },
   "tests": [
     {
       "src": "tag:ci",
       "proto": "tcp",
       "accept": ["homelab:22"],
       "deny": ["homelab:443", "homelab:4420", "homelab:5432", "<any other machine's 100.x address>:22"],
     },
   ],
   ```

   **Look for a rule with `"src": ["*"]`** (the default policy has one). `*` includes tagged
   machines, so it would give the CI node the whole tailnet. The test above then fails and
   Tailscale refuses to save, which is the point. Change that `*` to `autogroup:member` (the
   devices of every person in the tailnet). If the other tagged machine on the tailnet needs to
   start connections, add its tag to that `src` too.

   Before saving, add a second test for yourself, so a slip in that edit is refused instead of
   cutting your phone off from Polvo:

   ```jsonc
   { "src": "<your Tailscale login>", "proto": "tcp", "accept": ["homelab:22", "homelab:443"] },
   ```

   Save.
2. **Trust credentials** (`https://login.tailscale.com/admin/settings/trust-credentials`) ›
   **Credential** › **OpenID Connect**.
   - Issuer: **GitHub**.
   - Subject: `repo:polvera-org@244342030/polvo-bot@1453259058:ref:refs/heads/main`
   - Custom claims: `workflow_ref` = `polvera-org/polvo-bot/.github/workflows/deploy.yml@refs/heads/main`
     and `runner_environment` = `github-hosted`
   - Scopes: **Keys › Auth Keys › Write**, tag `tag:ci`. Nothing else.
   - **Generate credential.** Copy the **Client ID** and the **Audience**. They are not secrets;
     send both to Nova.
3. On the first dry run, if the join is refused: open the credential on the same page. It shows
   why the last exchange failed. Tell Nova what it says.

Nothing to do in GitHub's settings: Nova can set variables, the secret and the deploy key with
your `gh` login. Optional, on your phone: in the GitHub app, Notifications › Actions › failed
workflows only.

### 9.2 Nova

| What | How |
| --- | --- |
| First push | Section 8 |
| Variables | `gh variable set` for `TS_OAUTH_CLIENT_ID`, `TS_AUDIENCE`, `DEPLOY_HOST`, `DEPLOY_KNOWN_HOSTS`; `DEPLOY_ENABLED` last |
| CI key | `ssh-keygen -t ed25519 -N '' -C github-actions@polvo-bot -f <temp>/key`; `gh secret set DEPLOY_SSH_KEY < <temp>/key`; the `.pub` goes into `/etc/ssh/authorized_keys.d/polvo-deploy` with the options of 6.2; delete the temp folder. Never print the private half |
| Deploy key | `setup.sh` prints the `.pub`; `gh repo deploy-key add <file> --title homelab-polvo-deploy` |
| Lock Actions | `gh api -X PUT repos/polvera-org/polvo-bot/actions/permissions` with `allowed_actions=selected` and `sha_pinning_required=true`; then `.../actions/permissions/selected-actions` with `github_owned_allowed=true`, `verified_allowed=false`, `patterns_allowed` = `pnpm/action-setup@*`, `tailscale/github-action@*`. If the plan refuses a field, leave it and note it |
| Homelab | The checks of 6.1, `setup.sh` with the sudo password piped as today, a second SSH session open during the sshd step |

## 10. Open questions for the owner

1. **Agents working when a deploy arrives.** Designed: wait 15 minutes, then stop with "busy".
   Alternative: restart anyway, as the manual deploy does today. Which?
2. **Unhealthy after the switch.** Designed: put the previous code back automatically, never the
   database. OK?
3. **The plan.** Free and private means no branch protection, no environment secrets and 2,000
   minutes. GitHub Team for two users is 8 USD a month; a public repo is free. Stay as is for now?
4. **Dependabot** for the pinned actions, monthly, one grouped PR into `dev`. Each costs one CI
   run. Keep it?
5. **`pnpm audit`** runs on pushes to `dev` and does not fail the run. Should a high-severity
   finding fail it?

## 11. Sources

Read on 2026-11-12.

- GitHub, "Deployments and environments": environment secrets, deployment branches and
  environment variables need Pro, Team or Enterprise in a private repo.
- GitHub, "OpenID Connect reference": subject formats, the immutable subject for repositories
  created after 2026-07-15, claims `workflow_ref`, `runner_environment`, `repository_id`.
- GitHub, "Dependency caching reference": cache scope by branch, PR caches scoped to the merge
  ref, 10 GB per repository, removed after 7 days unused.
- Tailscale, "Tailscale GitHub Action" and the action's README and `action.yml` at v4.4.0: inputs
  `oauth-client-id`, `audience`, `oauth-secret`, `tags`, `ping`, `use-cache`.
- Tailscale, "Workload identity federation": setup in the console, claim matching with `*`,
  available on all plans (GA post, 2026-02-19).
- Tailscale, "Trust credentials": scope `auth_keys`. "Tailscale SSH": takes port 22 on the
  tailnet address; tagged sources only reach tagged destinations. "Grants syntax", "Policy file
  syntax": `hosts`, `tests`, `*` as a source.
- sudo.ws, "Sudo 1.9.10: using regular expressions in the sudoers file".
- `appleboy/ssh-action` `entrypoint.sh` at v1.2.5: downloads `drone-ssh` at run time.
- Tags and SHAs: `git ls-remote` on each action's repository.
