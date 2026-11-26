# @polvo/shared

The wire contract between `@polvo/api` and `@polvo/web`: Zod schemas, closed value sets and
inferred DTO types. Browser-safe only. Depends on `@polvo/base` and `zod`, and nothing else.

## Exports

| Import | What is in it |
| --- | --- |
| `@polvo/shared` | All domain schemas, DTO types, error codes, run-event mirrors and closed value sets (`src/index.ts`) |
| `@polvo/shared/automation-graph` | Shared automation graph validation rules (`src/automation-graph/`) |

## Layout

One file per domain under `src/`, re-exported from `src/index.ts`:

- Core wire primitives: `common.ts`, `errors.ts` (API error codes and HTTP statuses)
- Product domains: `auth.ts`, `spaces.ts`, `agents.ts`, `agentProfile.ts`, `agentStyle.ts`,
  `skills.ts`, `team.ts`, `workspaces.ts`, `credentials.ts`, `sessions.ts`, `threads.ts`,
  `run-events.ts`, `plugins.ts`, `market.ts`, `automations.ts`, `pages.ts`, `settings.ts`,
  `github.ts` (and `src/github/`), `push.ts`, `orchestration.ts`, `review.ts`, `proposals.ts`,
  `work.ts`, `office.ts`

## Conventions

- **Naming:** `<thing>Schema` for responses, `<thing>InputSchema` and `<thing>PatchSchema` for
  inputs, and `<Thing>Dto`, `<Thing>Input`, `<Thing>Patch` for inferred types.
- **Units:** Dates are ISO-8601 strings, money is integer micro-USD, durations are milliseconds,
  row ids are UUIDs, and Market entries use their `<plugin>/<slug>` bundle key.
- **Mirrors:** `run-events.ts` mirrors `@polvo/kernel`'s run-event vocabulary and `NOTICE_CODES`
  for the browser; `orchestration.ts` mirrors `@polvo/db`'s orchestration enums. Tests in
  `@polvo/api` and `@polvo/db` compare these mirrors so they do not drift.
- **Changing a shape:** Update the schema here, the route and DTO mapper in `apps/api/src/dto/`,
  the web client and mock in `apps/web/src/api/` and `apps/web/src/mock/`, and the tests in the
  same pull request.

## Commands

```sh
pnpm --filter @polvo/shared build
pnpm --filter @polvo/shared typecheck
pnpm --filter @polvo/shared lint
pnpm --filter @polvo/shared test
```
