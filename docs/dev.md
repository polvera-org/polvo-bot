# Running polvo on a Mac, for development

This is the setup that has been run and checked, on macOS.

One command starts the whole product for development; one stops it.

## Before the first start

```sh
pnpm install
pnpm build            # the API runs from apps/api/dist
```

Postgres runs in a Docker container named `polvo-pg` (port 5440). The script starts that
container if it is stopped. It never creates a container and never builds an image, so on a new
machine create it once (Postgres 17 with pgvector, user and password `polvo`, local only):

```sh
docker run -d --name polvo-pg -p 127.0.0.1:5440:5432 \
  -e POSTGRES_USER=polvo -e POSTGRES_PASSWORD=polvo -e POSTGRES_DB=polvo \
  pgvector/pgvector:0.8.0-pg17
```

## Start

```sh
pnpm dev:stack
```

It does, in order:

1. Checks `polvo-pg` is running (starts it if it is stopped) and creates the database `polvo` if it is missing.
2. Writes `apps/api/.env` from `apps/api/.env.example` the first time only, with fresh random
   secrets. The file is git-ignored, readable only by you, and never printed.
3. Runs the database migrations.
4. Starts the API, the web app (against the real API, `VITE_MOCK=0`) and the landing page.

Running it again is safe: anything already running is left alone.

Then open **http://localhost:4410**. The first visit runs setup: the owner account, your main
agent and its team, the first space ([onboarding.md](onboarding.md)).

| Port | What | Open it? |
| --- | --- | --- |
| 4400 | landing page | http://localhost:4400 |
| 4410 | the app (Vite; proxies `/api` to 4420) | **yes**, this is the product |
| 4420 | API | no, the app talks to it |
| 4421 | tool proxy for agents (MCP), loopback only | no |
| 4430 | published pages | links from the app |

Use `localhost`, not `127.0.0.1`, in the browser: the sign-in cookie belongs to a host name, and
`localhost` is what lets the same cookie reach the pages on 4430.

Status: `pnpm dev:stack:status`. The API alone, in the foreground: `pnpm dev:api`.

## Stop

```sh
pnpm dev:stack:stop
```

It stops exactly what `dev:stack` started (by the pid files in `.dev/`), and the agents those
processes were running. It does not stop the `polvo-pg` container.

## Logs

`.dev/api.log`, `.dev/web.log`, `.dev/www.log` (git-ignored). The API logs one JSON line per event;
secrets are redacted before anything is written.

## Reset to a fresh install

One command stops the stack, empties the database and removes the data folder; then start again:

```sh
pnpm dev:stack:reset --yes
pnpm dev:stack
```

Without `--yes` it only says what it would delete. By hand it is the same four steps (published
page versions are stored read-only, hence the `chmod`):

```sh
pnpm dev:stack:stop
docker exec polvo-pg dropdb -U polvo --force polvo
docker exec polvo-pg createdb -U polvo polvo
chmod -R u+w ~/.polvo-dev && rm -rf ~/.polvo-dev
```

This deletes the owner account, every agent, chat, page and file the agents made. Keep
`apps/api/.env` (its keys still work on an empty database). To also get new secrets, delete
`apps/api/.env` before `pnpm dev:stack`; anything stored with the old key is gone anyway after a
reset.

## What "development mode" means

The generated `.env` sets `POLVO_ISOLATION=none`. In plain words:

- **Agents run as you.** They use your Mac user account and your own Claude Code login, so what
  they spend comes out of your Claude plan.
- **There is no separate user and no network filter.** On a server, every agent gets its own
  restricted system user and its internet access goes through a filter. Here neither exists.
- **What still protects you:** Claude Code's own sandbox around every shell command an agent
  runs, edits limited to the agent's own folder, and polvo asking you before anything that
  needs permission (you approve in the app). Agents never see stored credentials.
- **Everything listens on this Mac only** (`127.0.0.1` / `localhost`). Nothing is reachable from
  the network.

So: fine for trying the product with your own projects; do not point agents at folders or
accounts you would not hand to a careful assistant working under your name.

## Tests

```sh
pnpm test:affected                # what you changed (vs dev) and what depends on it
pnpm --filter @polvo/api test     # unit, contract and end-to-end tests, in one run
pnpm test                         # every package (turbo; unchanged packages come from cache)
```

The end-to-end tests need `TEST_DATABASE_URL` pointing at a scratch database on `polvo-pg` (never
`polvo`), for example `postgres://polvo:polvo@127.0.0.1:5440/polvo_api`. Each test file makes
its own throwaway database there and drops it afterwards. They use a fake agent harness and a
stand-in `claude` binary: they never call a model and cost nothing. Through turbo, the API's
tests build what they need first: one file starts the built `apps/api/dist/main.js`.

Every test command, and how to create the scratch database, is in "Tests" in
[CONTRIBUTING.md](../CONTRIBUTING.md).

## Where to go next

- [architecture.md](architecture.md): how the parts fit.
- [coding-standards.md](coding-standards.md) and [patterns.md](patterns.md): the rules and the
  recipes.
- [README.md](README.md): every doc, in one list.
