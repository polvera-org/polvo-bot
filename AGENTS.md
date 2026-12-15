# Polvo: brief for coding agents

This file is for a coding agent (Claude Code, Cursor or another) working in this repository on
someone's behalf. People should start with [README.md](README.md) and
[CONTRIBUTING.md](CONTRIBUTING.md).

Polvo is a self-hosted chat app. The owner talks to one main agent (named Ori on a new install),
which leads a small team of agents. Agents run on harnesses the owner already has (Claude Code, Codex, Antigravity or
Cursor). The app never runs the agent loop itself, with one named exception: a voice call's
talker, a fast model in the Voice calls plugin that speaks for the agent and hands real work to its
harness ([docs/architecture.md](docs/architecture.md#voice-calls)).

## Read first

1. [docs/architecture.md](docs/architecture.md): the map of apps and packages, and how a message
   becomes a run.
2. [docs/coding-standards.md](docs/coding-standards.md): the rules the code follows.
3. [docs/patterns.md](docs/patterns.md): recipes for the common jobs, with files to copy from.
4. The README of the package you are about to change.
5. [docs/conversation-context.md](docs/conversation-context.md), before you change memory, `system.md`
   or what a run's prompt carries: it affects every agent conversation.

`docs/plans/`, `docs/research/`, `docs/design/` and `docs/reviews/` are build history. Read them
for background; do not treat them as current instructions, and do not edit them.

## Rules

- Work on a feature branch, never on `main` or a version branch (`v0.5.0`). Make small commits,
  one logical change each, in Conventional Commit style (`feat(web): ...`, `fix(api): ...`,
  `docs: ...`). Push your own branch, never `main`, a version branch or a tag (the push guard
  refuses `main`, tags, the folder's base branch and the remote's default branch) and open the
  pull request into the current version branch once the local checks pass. Never merge: the owner
  merges.
- Cut branches from the current version branch, the repository's default, which
  `node scripts/default-branch.mjs` prints. Open every pull request into it, never `main`:
  `gh pr create --base "$(node scripts/default-branch.mjs)"`. The owner releases a version branch
  to `main` by pull request ([docs/releasing.md](docs/releasing.md#version-branches)). There is no
  `dev` branch any more.
- A change someone using or running Polvo would notice gets a changelog entry: add one file,
  `changes/<issue>-<short-slug>.md` (the pull request's number when there is no issue), in the
  format and with a section from [changes/README.md](changes/README.md). Never add lines to
  `CHANGELOG.md`: it holds released versions, and `pnpm lint:root` refuses a pull request that adds
  to it outside a release (`node scripts/changelog.mjs check`; `preview` shows the next notes).
- Check visual and interactive work in a real browser with `agent-browser` (not Playwright).
  For `apps/web`, `pnpm web:screenshot <route ...>` starts it in mock mode on a port in
  `$POLVO_PORT_BASE..+99`, saves PNGs of every route in light and dark at 1280x800 and 360x800
  (`--widths 1280,390` for 390x844) under `apps/web/test/screenshots/`, reports console and page
  errors, and stops Vite and the browser when done (`--help` for the options). For interactive
  checks drive `agent-browser` yourself (`snapshot`, `click`, `fill`, `console`, `errors`) and end
  with `agent-browser close`. `apps/web` keeps its theme in `localStorage` (`polvo.theme`), so
  `agent-browser set media dark` alone leaves it light. Where `agent-browser` is missing, run
  `bash deploy/agent/install-browser.sh` without asking: it is this repository's own install, once
  and without root, so here it overrides a skill's "do not install it without asking". Read every
  PNG you take, then report `I looked at: …` with the routes, widths, themes and the errors checked.
  A person still has the final say on design: hand over the URL, and never describe something as
  checked by a person unless a person looked at it.
- Checks are batched: compute is the bottleneck, so run them once per phase, not once per edit.
  - **While you implement**, run only the narrowest test for what you are changing, as the
    red/green loop: one test file, or that package's tests (`pnpm --filter <pkg> test`). Do not
    run the repo-wide typecheck, lint, the whole test suite or a step check after each slice, fix,
    commit or merge.
  - **At the end of the implementation**, when every slice is on one integrated branch, run one
    check: build, lint, typecheck and the tests for what changed. `pnpm check:changed` runs what
    CI would for what your branch changed since the default branch (committed or not), and says
    what it skipped and why (`--base <ref>` for another base). Without `TEST_DATABASE_URL` the
    database suites skip there unless you set `POLVO_TEST_DB=sqlite`, which runs them on SQLite
    with no server; CI runs them on both backends.
  - **Then fix in a batch**: collect every failure, group them by area, fix them all (in parallel
    where the areas do not overlap), and run the check once more. Review findings go the same
    way: fix all of them, then one rerun.
  - **A reviewer** takes that last run as the test evidence, read from the run's own output, not
    from the builder's summary, and confirms it ran on the commit under review. It runs the checks
    again only on a mismatch, when it suspects a weakened gate, or to prove a specific finding.
  - **A release** gets one full check of its version branch before the release pull request is
    opened, because merge groups check only what each group changed: CI by hand with
    "Check everything" (`gh workflow run ci.yml --ref v<version> -f full=true`), or
    `node scripts/checks-remote.mjs --all --ref origin/v<version>` on a check host. The release
    pull request opens only when it is green
    ([docs/releasing.md](docs/releasing.md#steps)).
- The whole check in one go is `pnpm checks` (`scripts/checks.mjs`), on Linux with Docker. Where
  you have a check host, run the checks there, not on a laptop: `node scripts/checks-remote.mjs
  --scope step --ref HEAD --base origin/<branch>` for the one check at the end of the
  implementation and its rerun (build, lint, typecheck, and the changed packages' tests on SQLite
  only: not a full pass), `--scope full` once on the merged branch, and
  `node scripts/checks-remote.mjs result <run-id> --wait` for the verdict. A host runs a few
  checks at once (its slots). [docs/dev.md](docs/dev.md#checks-on-a-check-host) has the rest. Host
  names and addresses live in `~/.config/polvo-checks/hosts.json` and the gitignored
  `docs/private/`, never in a committed file.
- A test that reads another package's files (a path into `apps/<x>` or `packages/<x>`, or an
  `@polvo/*` import) needs that package as a dependency in its `package.json`. Where that is wrong,
  list it in `EXTRA_DEPENDENTS` in `scripts/cross-reads.mjs` and add the path to the test task's
  `inputs` in `turbo.json`; otherwise Turborepo can serve a stale cached test result when that
  package changes. `node scripts/cross-reads.mjs` (CI's static job) fails on a read that is neither.
- Never use a raw HTML control where `@polvo/ui` has a component: no bare `<select>`, unstyled
  inputs or default scrollbars. If a component is missing, add it to `@polvo/ui` and use it
  everywhere.
- `packages/ui/src/theme/tokens.css` is the only file with raw colour values. Everything else
  reads tokens through `var()`.
- Every UI works in light and dark. Check each `:hover` against its active or selected state for
  contrast.
- No nested cards, no mascot on approval or delete surfaces, Phosphor icons only.
- Secrets never enter model context, logs, fixtures or git. Do not read or print `.env` files.
- Every command, path, port and environment variable you write into a doc must exist in the code.
  Check it. Say what is uncertain or untested instead of guessing.

## Tracking work

Work is tracked in GitHub issues on this repository and on the organisation's project board
("Polvo", `gh project item-list 1 --owner polvera-org`). Files under `docs/plans/` and
`docs/reviews/` record how one piece of work was built; they are not the backlog. Keep the two
in step as part of the work, not afterwards.

- **Before you start**, look for the issue (`gh issue list --search "<words>"`). Work on it if
  there is one. If the work is more than a small fix and has none, open one first.
- **When you start**, set the issue's Status on the board to "In progress".
- **In the pull request**, write `Closes #<n>` for each issue it finishes, so merging closes it.
  Add work that had no issue to the board as the merged pull request, with Status "Done".
- **What you find and do not fix** becomes an issue before you hand the branch over: a bug outside
  your scope, a known limit, a flaky test, something you could not verify. Give it a label
  (`bug` or `enhancement`), add it to the board with Status "Backlog", and set Priority and Area.
  A list of follow-ups that lives only in a pull request description or a plan file is lost.
- **A correction to an issue's scope** is a comment on that issue, not a new issue.
- **Issues, pull requests and the board are public.** Write only the task in this repository's
  terms: no secrets, no host names or addresses, nothing about a person or another company.
- Write an issue so someone without your context can do it: the problem, where the code is (paths
  that exist), what is wanted, and "Done when" as things that can be checked.

Opening and updating issues is part of the job and needs no extra permission. Pushing, merging
and closing an issue by hand as "not planned" stay with the person you work for.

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
- **A process** starts only through the `Launcher` (`@polvo/kernel/harness`): `execCapture`,
  `launcher.exec`, `launcher.spawn`. Nothing else imports `node:child_process`. Tests and scripts
  are exempt. [ESLint `polvo/no-spawn`]
- **A new package needs a second consumer**, or a dependency rule a folder cannot enforce. Try a
  folder with a check first.
- **Who may import whom** is written in three places and nowhere else: each `package.json`'s
  `dependencies` (four fixed rules checked by `scripts/package-edges.mjs`), the module test above,
  and the `polvo/engine-areas` rule for the engine's areas (`ENGINE_AREAS` in `eslint.config.js`).
  A new edge is a change to one of them, named in the commit message.
- **An exception** is an entry with a one-line reason in the list beside the check (`ALLOWED` in
  the module test, `except` in `ENGINE_AREAS`, `EXTRA_DEPENDENTS` in `scripts/cross-reads.mjs`).
  There are no exceptions in prose.
- **When you move or rename a file**, fix the scripts, lint blocks and deploy files that name its
  path in the same commit. `node scripts/path-keys.mjs` (part of `pnpm lint:root`) fails on a
  path that matches nothing.

## Look and voice

The look is direction A; [packages/ui/DESIGN-A.md](packages/ui/DESIGN-A.md) is the authority.

- Four colours, one job each: paper is the page, ink is words and consent, sky is Polvo and work
  in motion, lime means something waits on the owner, flame means it failed or cannot be undone.
- Flat: no shadows, no gradients. If something can be printed on the page without a border or a
  card, it is.
- Polvo is the lagoon octopus silhouette (seed `polvo`). Every agent is a flat silhouette in one
  muted colour with an ink face, drawn from its `avatarSeed` by the `silhouette` style through
  `AgentAvatar` / `AgentCharacter` ([packages/character/README.md](packages/character/README.md)).
  Do not draw a new one by hand.
- Voice: direct, plain, specific. Short sentences. No hype, no unsupported claims, no exclamation
  marks to sound friendly.

## Development ports

| What | Port |
| --- | --- |
| `apps/www` (landing page) | 4400 |
| `apps/web` (the app) | 4410 |
| `apps/api` | 4420 |
| MCP tool proxy, loopback only | 4421 |
| Voice listener for ElevenLabs, only when `POLVO_VOICE_URL` is set | 4440 |

The development stack's Postgres runs in Docker on `127.0.0.1:5440`. [docs/dev.md](docs/dev.md)
has the commands.

## The database

No SQL, driver or database handle outside `packages/db`: call its repositories and usecases
with a `SpaceRef`, and use `@polvo/db/testing` in tests only. ESLint, `scripts/db-boundary.mjs
--strict` and `packages/db/test/boundary.test.ts` fail otherwise. A schema change is a
hand-written migration for both backends (Postgres and SQLite); the
[db README](packages/db/README.md) says how.
