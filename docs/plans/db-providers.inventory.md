---
title: db-providers — inventory
created: 2026-11-23
tags: [plan, db, inventory]
---

# DB providers — inventory

Snapshot of `plan/github-loop` @ 437bfd3. Counts by grep (tracked `*.ts|*.tsx|*.mjs`, `dist/` excluded); good to ±10%.

## 1. Query sites

| Kind | Count | Where |
| --- | --- | --- |
| Drizzle builder calls (`select/insert/update/delete`, `db.query.*`, `onConflictDo*`, `.returning`) | ~820 (regex; engine/api hits are partly `Map.delete` noise) | ~650 in `packages/db/src/repos/*` |
| `sql\`\`` fragments | 286 | 125 in `packages/db/src/schema/*` (defaults/checks), ~110 in repos, rest api routes + tests |
| Raw `client.query(text, params)` | ~60 | `packages/plugins/research/src/store/*` + `stages/*` (via `h.sql`), `packages/pages/src/repo.ts`, `pool.ts q()` |
| `ON CONFLICT` / `onConflictDo` | 54 | repos |
| `RETURNING` / `.returning()` | 109 | repos |

### Repos (`packages/db/src/repos`, 6.5k LOC) — builder sites per file

research 62 · github 49 · landlord 48 · automations 40 · threads 36 · agents 35 · runs 25 · pages 21 · sessions 19 · orchestration 16 · push 15 · messages 14 · approvals 14 · workspaces 13 · credentials 13 · proposals 12 · plugin-state 9 · channels 9 · skills 8 · review 8 · permission-rules 8 · work 6 · spend 6 · egress 6 · settings 5 · audit 3 · util (helpers).

### SQL outside `packages/db` (must move behind repos)

- **Import `drizzle-orm` directly** (11 src): `apps/api/src/{auth.ts, dto/load.ts, market/service.ts, ops/cli.ts, pages-makers.ts, routes/agentProfile.ts, routes/agents.ts, routes/instance.ts, routes/office.ts, routes/settings.ts, routes/team.ts}`; tests `apps/api/test/{office,space}.test.ts`.
- **Raw SQL on pinned client**: `packages/plugins/research/src/store/{db,runs}.ts` + `stages/{collect,score,cluster,corroborate,enrich,dossier}.ts`, `src/plugin.ts`, `text/vec.ts`; `packages/pages/src/repo.ts` (incl. `pg_advisory_xact_lock`).
- **`TenantDb`/`withSpaceDb`/`withSpaceTx` consumers**: 67 files outside db (engine, automations, kernel jobs, workspaces locks, plugins, api). Most only pass the handle to repos → signature-compatible if the handle type changes once.
- **Table objects re-exported** from `@polvo/db` (`export * from "./schema/*"`) → used by callers above for builder queries.
- **Tests using builder for setup**: `packages/engine/test/proposals/proposals.test.ts`, `packages/automations/test/{service.test.ts, support/world.ts, scheduler.test.ts}`, `packages/plugins/research/test/routine.test.ts`, `packages/engine/test/secrets/store.test.ts`, `apps/api/test/{routine-editors.test.ts, contract/support/web.ts}`, `packages/db/test/helpers.ts` (`inArray`).
- **`pg` imported** (not via db): `apps/api/src/{auth.ts, deps.ts}` (pool shared with BetterAuth), `packages/engine/src/testdb/index.ts` (product feature: per-run test PG for user repos — out of scope), api test support.

## 2. Postgres-only features

| Feature | Hits | Where / note |
| --- | --- | --- |
| `jsonb` | 59 (33 in migrations) | schema tenant/research/github; repos use `->>`, `@>` in a few `sql\`\`` |
| `text[]` / `ANY()` / `array_agg` / `unnest` | 25 (7 array cols in migrations) | repos + research stages |
| `gen_random_uuid()` defaults | 24 | all in migrations/schema; repos mostly rely on the default |
| `search_path` tenancy / `schemaName` | ~220 hits, 33 src files | `pool.ts` pins `SET search_path "space_<hex>", public`; `tenant.ts` `SCHEMA_NAME_RE`; `migrate.ts` per schema |
| Advisory locks | 4 | `migrate.ts` (landlord + per-schema), `pages/src/repo.ts` (xact), `research/store/runs.ts` (xact), `engine/testdb` (out of scope) |
| pgvector | `rs_embeddings vector(768)` hnsw, `rs_clusters` hnsw; `<=>` in `research/stages/{collect,score}.ts`, `text/vec.ts` | extension created in landlord baseline |
| LISTEN/NOTIFY | **0** (the ~2 earlier hits were `/proc/net` "LISTEN" in `engine/isolation/probes.ts`) | `EventHub` is already in-process |
| `timestamptz` / `now()` | ~600 | everywhere; `research/store/db.ts dbNow()` reads DB clock |
| `interval` / `date_trunc` | 9 src files | `repos/{approvals,orchestration,spend}.ts`, `apps/api/src/routes/settings.ts`, research stages |
| `::` casts / `DISTINCT ON` | 15 src files | repos egress/github/orchestration/proposals/review/runs/threads, api agents/settings, research stages |
| Triggers / plpgsql | 2 triggers | `tenant/0001_audit_append_only.sql` (append-only `audit_log`, no TRUNCATE) |
| RLS / roles / GRANT | **0 in app** | per-space roles exist only in `engine/testdb` (out of scope); isolation = schema boundary |
| `FOR UPDATE` / `SKIP LOCKED` / `ILIKE` / FTS | 0 | — |

## 3. Migrations

- `packages/db/drizzle/landlord`: `0000_baseline`, `0001_web_push` (+ `meta/_journal.json`). Creates `vector`, `pgcrypto` in `public`.
- `packages/db/drizzle/tenant`: **22** files `0000_baseline` … `0021_higher_default_caps` (not 23). Bookkeeping per schema (`drizzle.__drizzle_migrations` in that schema); `scripts/strip-public-schema.mjs` post-processes generated SQL.
- Generated by `drizzle-kit` from `src/schema/{landlord,tenant,research,github}.ts` (`drizzle-{landlord,tenant}.config.ts`). Applied by `drizzle-orm/node-postgres/migrator` under advisory locks (`src/migrate.ts`).

## 4. Test setup

- `packages/db/test/helpers.ts`: real PG at `TEST_DATABASE_URL`; skipped unless reachable (`POLVO_REQUIRE_TEST_DB=1` → fail); shared DB per file, random space ids, `cleanup()`; refuses DB `polvo`.
- `apps/api/test/support/global-db.ts` + `test-db.ts`: vitest globalSetup migrates one template DB `polvo_tpl_<ts>_<hex>`; each file `CREATE DATABASE … TEMPLATE`.
- PG-only by nature: `packages/db/test/{pool,migrate,require-test-db}.test.ts`, `apps/api/test/e2e/leak.test.ts`, tenancy tests that assert schema boundaries (`tenant.test.ts`).
- `scripts/test-isolation.mjs` is sandbox (process/network) isolation, not DB.
- Runtime: `engines.node >= 26` → `node:sqlite` available (no native build).

## 5. Proposed repo groups (parallel conversion)

| Group | Repos | Outside-db files it owns |
| --- | --- | --- |
| G1 landlord | landlord, push | `apps/api/src/{auth.ts, deps.ts, ops/cli.ts, routes/instance.ts, push/*}` |
| G2 conversation | threads, sessions, messages, runs | `packages/engine/src/{threads,runs,events}/*` builder sites |
| G3 agents & safety | agents, skills, credentials, plugin-state, permission-rules, settings, workspaces, channels, approvals, audit, spend, egress, work | `packages/engine/test/secrets/store.test.ts` |
| G4 automations & pages | automations, orchestration, proposals, review, pages | `packages/pages/src/repo.ts`, `packages/automations/*`, engine proposals tests |
| G5 github | github | — |
| G6 research | research | `packages/plugins/research/src/**` |
| G7 api views | new repos for route-level SQL | `apps/api/src/{dto/load.ts, market/service.ts, pages-makers.ts, routes/{agentProfile,agents,office,settings,team}.ts}`, api tests |

## 6. DB-boundary leaks (owner hard req: no SQL / no db handle outside `packages/db`)

Handle-passing sites outside `packages/db` (src only; tests similar shape):

| Helper | Sites | Files | Heaviest |
| --- | --- | --- | --- |
| `inSpace(space, db => …)` (`engine/src/core/context.ts:274`, wraps `withSpaceDb`) | 356 | 54 | engine `runs/runner` 40, `threads/service` 36, `orchestration/merge` 25, `sessions/actions` 24, `orchestration/service` 21; api `routes/threads` 17, `routes/settings` 13 |
| `withSpaceDb` / `withSpaceTx` | 86 | 20 | `automations/src/automations.ts` 21, `engine/src/secrets/store.ts` 11, `api/src/market/service.ts` 10, `automations/src/runner/runner.ts` 9, `engine/src/budget/service.ts` 6 |
| `withLandlordDb` | 47 | 15 | api `routes/instance` 9, `routes/spaces` 8, `routes/push` 5, `push/store` 4, `ops/harness-user` 4 |
| Transactions held outside db (`withSpaceTx`) | — | 10 | `api/src/{http/context,market/service,routes/instance}.ts`, `automations/src/{runner/runner,triggers/manager}.ts`, `engine/src/{secrets/store,threads/service}.ts`, `pages/src/repo.ts`, `plugins/github/src/store.ts`, `plugins/research/src/store/db.ts` |
| Direct `drizzle-orm` | — | 11 api src | see §1 |
| Raw SQL strings | ~60 | research plugin, pages | see §1 |
| `pg` dependency | — | `apps/api` (`auth.ts`, `deps.ts` pool for BetterAuth), `packages/engine` (`testdb/`) | |
| Table objects via `@polvo/db` re-exports | — | most of the above | `export * from "./schema/*"` in `packages/db/src/index.ts` |

Packages depending on `@polvo/db`: `apps/api`, `packages/{automations,engine,pages}`, `packages/plugins/{github,research}`. Kernel/workspaces builder-regex hits (`kernel/runtime/jobs.ts`, `workspaces/src/locks.ts`) are `Map.delete` noise — no DB access.
