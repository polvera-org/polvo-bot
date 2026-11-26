# Polvo: brief for coding agents

This file is for a coding agent (Claude Code, Cursor or another) working in this repository on
someone's behalf. People should start with [README.md](README.md) and
[CONTRIBUTING.md](CONTRIBUTING.md).

Polvo is a self-hosted chat app. The owner talks to one main agent, Polvo, which leads a small
team of agents. Agents run on harnesses the owner already has (Claude Code, Cursor). The app never
runs the agent loop itself.

## Read first

1. [docs/architecture.md](docs/architecture.md): the map of apps and packages, and how a message
   becomes a run.
2. [docs/coding-standards.md](docs/coding-standards.md): the rules the code follows.
3. [docs/patterns.md](docs/patterns.md): recipes for the common jobs, with files to copy from.
4. The README of the package you are about to change.

`docs/plans/`, `docs/research/` and `docs/design/` are build history. Read them for background;
do not treat them as current instructions, and do not edit them.

## Rules

- Work on a feature branch, never on `main` or `dev`. Make small commits, one logical change each,
  in Conventional Commit style (`feat(web): ...`, `fix(api): ...`, `docs: ...`). Do not push unless
  the person you work for asks you to.
- Check visual and interactive work in a real browser with `agent-browser` (not Playwright):
  open the page, use it, and look at it in light and dark. A person still has the final look:
  hand over the URL and say what you checked and what you did not. Never describe something as
  checked by a person unless a person looked at it.
- Tests and builds that run without a browser are expected: `pnpm --filter <pkg> test`,
  `pnpm --filter <pkg> build`, `pnpm --filter <pkg> typecheck`. Before each commit run
  `pnpm check:changed`: the build, lint, typecheck and tests CI would run for what your branch
  changed since `origin/dev` (committed or not), and it says what it skipped and why (`--base <ref>`
  for another base). Without `TEST_DATABASE_URL` the database suites skip there unless you set
  `POLVO_TEST_DB=sqlite`, which runs them on SQLite with no server; CI runs them on both backends.
  The full check, before you hand a branch over or when unsure:
  `pnpm turbo run build`, `pnpm lint`, `pnpm typecheck`, `pnpm test`.
- The whole check in one go is `pnpm checks` (`scripts/checks.mjs`), on Linux with Docker. Where
  you have a check host, run it there, not on a laptop: `node scripts/checks-remote.mjs --scope
  step --ref HEAD --base origin/<branch>` for each step of a flow (build, lint, typecheck, and the
  changed packages' tests on SQLite only: not a full pass), then `--scope full` once on the merged
  branch, and `node scripts/checks-remote.mjs result <run-id> --wait` for the verdict. A host runs
  a few checks at once (its slots). [docs/dev.md](docs/dev.md#checks-on-a-check-host) has the
  rest. Host names and addresses live in `~/.config/polvo-checks/hosts.json` and the gitignored
  `docs/private/`, never in a committed file.
- A test that reads another package's files (a path into `apps/<x>` or `packages/<x>`, or an
  `@polvo/*` import) needs that package as a dependency in its `package.json`. Where that is wrong,
  list it in `EXTRA_DEPENDENTS` in `scripts/ci-scope.mjs` and add the path to the test task's
  `inputs` in `turbo.json`; otherwise CI does not run the test when that package changes.
  `node scripts/cross-reads.mjs` (CI's static job) fails on a read that is neither.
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

## Look and voice

The look is direction A; [packages/ui/DESIGN-A.md](packages/ui/DESIGN-A.md) is the authority.

- Four colours, one job each: paper is the page, ink is words and consent, sky is Polvo and work
  in motion, lime means something waits on the owner, flame means it failed or cannot be undone.
- Flat: no shadows, no gradients. If something can be printed on the page without a border or a
  card, it is.
- Polvo is a plain, minimal octopus: a sky body, dot eyes, a line mouth. Every agent is drawn by
  the same engine (`PolvoCharacter`, `AgentAvatar`). Do not draw a new one by hand.
- Voice: direct, plain, specific. Short sentences. No hype, no unsupported claims, no exclamation
  marks to sound friendly.

## Development ports

| What | Port |
| --- | --- |
| `apps/www` (landing page) | 4400 |
| `apps/web` (the app) | 4410 |
| `apps/api` | 4420 |
| MCP tool proxy, loopback only | 4421 |
| Published pages and previews | 4430 |

The development stack's Postgres runs in Docker on `127.0.0.1:5440`. [docs/dev.md](docs/dev.md)
has the commands.

## The database

No SQL, driver or database handle outside `packages/db`: call its repositories and usecases
with a `SpaceRef`, and use `@polvo/db/testing` in tests only. ESLint, `scripts/db-boundary.mjs
--strict` and `packages/db/test/boundary.test.ts` fail otherwise. A schema change is a
hand-written migration for both backends (Postgres and SQLite); the
[db README](packages/db/README.md) says how.
