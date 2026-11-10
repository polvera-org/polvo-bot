# Polvo

Polvo is a self-hosted chat app where you talk to one main agent, Polvo, and it leads a small team
of agents for you. You ask Polvo; it answers simple things itself and hands the rest to its team
(a page builder, a planner, a researcher, a writer and others you pick). Each agent has its own
chat, its own memory and its own spending limit. Anything that publishes, sends or needs a
permission waits for your OK.

Polvo does not run the agent loop itself. It wraps a coding agent you already have, **Claude Code**
or **Cursor**, signed in with your own login, so what agents spend comes out of your own plan.

It runs on your machine. The domain polvo.work belongs to the project, but nothing is hosted there:
there is no hosted service and no account with us.

## Requirements

- Node 22 or newer, and pnpm 10 (the repo pins `pnpm@10.30.3`).
- Docker, for Postgres 17 with pgvector in a container named `polvo-pg` on port 5440.
  [docs/dev.md](docs/dev.md) has the one-time `docker run` line.
- Claude Code (`claude`) installed and signed in, or the Cursor CLI (`cursor-agent`). Cursor support
  was checked against an older CLI build and is less tested than Claude Code.
- Optional keys: Tavily for `search_web`, OpenRouter for `ask_web`, the model router and the writing
  helpers. Without them those features are off and everything else works. See
  [docs/web-tools.md](docs/web-tools.md).

## Quick start

```sh
pnpm install
pnpm build            # the API runs from apps/api/dist
pnpm dev:stack        # start Postgres if stopped, write apps/api/.env once, migrate, start everything
```

Then open **http://localhost:4410**. The first visit runs setup: your account, your main agent and
its team, your first space. Use `localhost`, not `127.0.0.1`, so the sign-in cookie reaches the
pages on 4430.

| Port | What |
| --- | --- |
| 4400 | landing page |
| 4410 | the app (open this one) |
| 4420 | API |
| 4421 | tool proxy for agents (MCP), loopback only |
| 4430 | published pages and previews |

| Command | What it does |
| --- | --- |
| `pnpm dev:stack` | Start everything. Safe to run again. |
| `pnpm dev:stack:status` | Show what is running. |
| `pnpm dev:stack:stop` | Stop what `dev:stack` started, and the agents those processes ran. Leaves the Postgres container up. |
| `pnpm dev:stack:reset --yes` | Stop, empty the database and remove the data folder (`~/.polvo-dev`). Without `--yes` it only says what it would delete. |
| `pnpm polvo reset-password --email <email>` | Set a new owner password (read from stdin). |

On a developer machine agents run as you, with your own Claude Code login, inside Claude Code's
sandbox. Read "What development mode means" in [docs/dev.md](docs/dev.md) before pointing agents at
your own folders.

## Repo map

| Path | What is in it |
| --- | --- |
| `apps/web` | The app: React and Vite |
| `apps/api` | The HTTP API (Fastify), setup, auth, the composition root ([README](apps/api/README.md)) |
| `apps/www` | The landing page |
| `packages/ui` | The design kit, direction A, and the Polvo character engine ([DESIGN-A.md](packages/ui/DESIGN-A.md)) |
| `packages/engine` | Runs, sessions, approvals, the tool proxy, budgets, delegation |
| `packages/kernel` | The plugin runtime and its contracts |
| `packages/db` | Postgres schemas, migrations, repositories |
| `packages/workspaces` | Git checkouts, agent memory, attachments |
| `packages/plugins/claude`, `plugins/cursor` | The two harnesses |
| `packages/plugins/slack`, `plugins/research` | Optional plugins |
| `packages/bundles` | The catalog: ready-made agents, skills and automations |
| `packages/automations` | Automation graphs and their runner |
| `packages/pages`, `site-kit` | Pages agents build, preview and publish |
| `packages/web-tools` | `search_web` and `ask_web` |
| `packages/router` | First-prompt router and drafting helpers over OpenRouter |
| `packages/shared` | Schemas shared by the app and the API |
| `deploy/homelab` | A Linux home-server setup. Written, never run |
| `docs/` | Guides, design notes and plans |

## Docs

- [Running it locally](docs/dev.md)
- [First run: your main agent and its team](docs/onboarding.md)
- [Web tools: search_web and ask_web](docs/web-tools.md)
- [Agent memory and the sandbox](docs/memory-and-sandbox.md)
- [Pages: build, preview, publish](docs/pages.md)
- [The Market and bundle updates](docs/market.md)
- [Deleting a space or the account](docs/deleting-data.md)
- [Design system: direction A](docs/design-system.md)
- [What changed](CHANGELOG.md)

Every package has its own README with the detail.

## Checks

```sh
pnpm check            # build, lint, typecheck, test
```

The API's end-to-end tests need a scratch database; see "Tests" in [docs/dev.md](docs/dev.md). They
use a fake harness and never call a model.
