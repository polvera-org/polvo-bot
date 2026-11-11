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

- Node 22 or newer (`.nvmrc` says 22; the install refuses an older Node).
- pnpm 10. The repository pins `pnpm@10.30.3` in `package.json`.
- Docker, for Postgres.
- Optional: Claude Code (`claude`) or the Cursor CLI (`cursor-agent`), installed and signed in.
  You only need one to talk to a real agent. The tests never call a model.

Then:

```sh
pnpm install
pnpm build
pnpm dev:stack
```

[docs/dev.md](docs/dev.md) has the one-time `docker run` line for Postgres, what `dev:stack` does,
the ports, the logs, and how to stop and reset. Read "What development mode means" there before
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
- Never commit to `main` or `dev` directly. The maintainers cut feature branches from `dev` and
  merge them back there (`merge: feat/<topic>` in the history).
- As an outside contributor: fork, branch from the default branch, and open a pull request into
  it. Which branch outside pull requests should target is not settled yet; a maintainer will
  retarget yours if needed.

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

# While you work: the tests of the packages you changed (vs dev, committed or not) and of the
# packages that depend on them. Compare with another ref: TURBO_SCM_BASE=main pnpm test:affected
TEST_DATABASE_URL=postgres://polvo:polvo@127.0.0.1:5440/polvo_api pnpm test:affected

# One package
pnpm --filter @polvo/web test

# The API: unit, contract and end-to-end tests in one run, against a real Postgres
TEST_DATABASE_URL=postgres://polvo:polvo@127.0.0.1:5440/polvo_api pnpm --filter @polvo/api test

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

- They need the `polvo-pg` container running, and the database named in `TEST_DATABASE_URL` must
  exist. Create it once:

  ```sh
  docker exec polvo-pg createdb -U polvo polvo_api
  ```

- They never touch your real data. Each test file creates its own throwaway database next to the
  one you named and drops it afterwards. A `TEST_DATABASE_URL` that points at the database
  `polvo` is refused.
- Without a reachable database, the database suites are skipped and say so. A skipped suite is not
  a passing one: say so in your pull request if you could not run them.
- One end-to-end file starts the built `apps/api/dist/main.js`. `pnpm test` and
  `pnpm test:affected` build it first; with `pnpm --filter @polvo/api test` run `pnpm build` first.

To run one package: `pnpm --filter @polvo/<name> test`. `pnpm check` runs build, lint, typecheck
and test in one go.

There is no browser automation in this repository, and we do not want any added. Screens are
reviewed by a person. If you change something visual, look at it yourself in light and in dark, at
phone width and wide, and say in the pull request what you looked at.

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
- [ ] Docs are updated where behaviour changed, and [CHANGELOG.md](CHANGELOG.md) has a line under
      "Unreleased".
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
