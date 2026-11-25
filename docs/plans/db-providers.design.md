---
title: db-providers — design
created: 2026-11-23
tags: [plan, db, architecture, sqlite, postgres]
---

# DB providers — design

Inputs: [[db-providers.inventory]], owner reqs (PG + SQLite only, file per space on SQLite, repo layer, raw SQL only, lean).

## Approach

```
api / engine / automations / pages / plugins
        │  calls repo fns with a SpaceRef (or nothing, for landlord) — no handle, no SQL
        ▼
packages/db  ── public: repo fns + usecases + lifecycle (openDatabase/close, provision/destroy space)
   repos/*      table-level access, raw SQL via own sql`` tag
   usecases/*   multi-statement / transactional operations, one file per consuming package
   Db port (internal) ─┬─ pg adapter      pool + search_path, space = schema
                       └─ sqlite adapter  node:sqlite, polvo.db + spaces/<schema_name>.db (WAL)
```

**Hard boundary (owner):** no SQL and no DB access outside `packages/db`. Services never see a handle, a table object, a `sql` tag, or a driver. `packages/db` is the only package that depends on `drizzle-orm`, `pg`, `sqlite-vec` or imports `node:sqlite`.

## Components

### Public API of `@polvo/db` (the boundary)

- Space repos: `getRun(space: SpaceRef, id)`, `appendMessages(space, …)`, … First arg is `SpaceRef` (`{ id, schemaName }`); the fn acquires/releases its own connection.
- Landlord repos: no space arg (`getSpaceBySlug(slug)`, `listPushSubscriptions(userId)`).
- **Usecases** (`packages/db/src/usecases/<consumer>.ts`): every place that today holds a handle across several statements or a transaction becomes one named fn, e.g. `claimNextAutomationRun(space, now)`, `rotateSecret(space, …)`, `startThreadSegment(space, …)`, `commitPageDeployment(space, …)` (with `db.lock`), `research.upsertCollectBatch(space, …)`. One file per consuming package (`api`, `engine`, `automations`, `pages`, `github`, `research`) → parallel steps never collide; they're grouped by caller because that's where the transaction boundary was defined.
- Lifecycle: `openDatabase(cfg)` → `{ kind, close() }` (opaque, no query methods), `migrateAll()`, `provisionSpace`, `destroySpace`, `authDatabase()` (BetterAuth input, see below), `createTestDatabases(…)` (moved from `engine/src/testdb`, it owns `pg`).
- **Not exported:** `Db`, `sql`, codecs, `withSpaceDb/withSpaceTx/withLandlordDb/withTenant*`, `q`, `getPool`, schema/table objects, `TenantDb/LandlordDb`. `engine/src/core/context.ts inSpace` is deleted.
- Space context: explicit `SpaceRef` argument; the `runWithTenant` ALS stays internal (used only by adapters).

### `packages/db/src/sql.ts` (internal) — the only query builder

- `sql\`…${v}…\`` → `Sql { strings, values }`; values are bound params, never spliced.
- `sql.join(parts, sep)`, `sql.in(list)` → `(?, ?, …)` / `($1, $2, …)` (replaces `ANY($1)`; empty list → `(NULL)`), `sql.id(name)` (validated `^[a-z_][a-z0-9_]*$`, quoted). No public `raw`.
- `render(q, dialect)` → `{ text, params }` (`$n` pg, `?` sqlite).
- **Deviation from default:** own ~60-line tag instead of Drizzle's `sql`. Drizzle's tag exists to interpolate table/column objects (the ORM being removed); ours has no schema coupling. Drizzle stays a runtime dep only for the existing PG migrator.

### `packages/db/src/db.ts` (internal) — the port

```ts
interface Db {
  readonly dialect: "pg" | "sqlite";
  all<R>(q: Sql): Promise<R[]>;
  one<R>(q: Sql): Promise<R | undefined>;
  run(q: Sql): Promise<{ changes: number }>;
  /** Tx-scoped exclusion. pg: pg_advisory_xact_lock(hashtext(key)); sqlite: no-op (tx is BEGIN IMMEDIATE on a single-writer file). */
  lock(key: string): Promise<void>;
}
// internal helpers used by repos/usecases only:
onSpace(space, fn: (db: Db) => Promise<T>); inSpaceTx(space, fn); onLandlord(fn); inLandlordTx(fn)
```
- Repo fns are written as `(db: Db, …)` internals + thin public `(space, …)` wrappers (`export const getRun = spaceFn(runs.getRun)`), so usecases compose internals inside one tx. Only wrappers are re-exported from `index.ts`.
- `dialect` is the only branch point for overrides, kept inside repos.
- Codecs (`codec.ts`): `ts` (sqlite: fixed-width ISO-8601 UTC with ms → lexical order = time order; read back `Date`), `bool`, `json`, `arr` (pg native `text[]`; sqlite JSON). Explicit row types per repo — no `$inferSelect`.

### Postgres adapter (`packages/db/src/pg/`) — today's `pool.ts` behavior, moved

Pool, `withCleanClient`, `search_path` pinning, `SCHEMA_NAME_RE`, idle-in-tx timeout: unchanged semantics. Migrations: **existing drizzle folders + drizzle migrator stay as-is** (live installs have `__drizzle_migrations` bookkeeping; rewriting it buys nothing). New PG migrations: hand-written SQL + hand-added `_journal.json` entry; `drizzle-kit generate`, `drizzle-*.config.ts`, `strip-public-schema.mjs` and `src/schema/*.ts` are retired.

### SQLite adapter (`packages/db/src/sqlite/`)

- Driver: **`node:sqlite` (`DatabaseSync`)** — repo requires Node ≥ 26, built in, no native build/prebuilds, supports `loadExtension` (`allowExtension: true`) for sqlite-vec. better-sqlite3 rejected: native addon, adds install/arch friction for "single user on a Mac".
- Layout under `POLVO_DB=sqlite:<dir>`: `<dir>/polvo.db` (landlord) + `<dir>/spaces/<schema_name>.db`. File name reuses the already-validated `schema_name` (`space_<32hex>`) → one identifier, same regex guard, no path injection.
- Per file: one connection, opened lazily, cached; `PRAGMA journal_mode=WAL, foreign_keys=ON, busy_timeout=5000, synchronous=NORMAL`.
- Async safety: `DatabaseSync` is sync but our tx bodies `await`. Each file gets an in-process FIFO mutex; a tx holds it from `BEGIN IMMEDIATE` to `COMMIT/ROLLBACK`; single statements take it briefly. → no interleaving of two async callers inside one tx.
- `destroySpace`: close conn, unlink `.db`, `-wal`, `-shm`.
- Migrations: `packages/db/migrations/sqlite/{landlord,space}/NNNN_name.sql`, tiny runner (`sqlite/migrate.ts`) using `PRAGMA user_version`, each file in one tx. Fresh **baseline `0000`** = current schema at PG landlord 0001 / tenant 0021 translated: `TEXT` ids (no default; app supplies `randomUUID()`), `TEXT` json/arrays, `INTEGER` bool/bigint, `TEXT` timestamps, same CHECKs/uniques/FKs, `audit_log` append-only via `BEFORE UPDATE/DELETE … RAISE(ABORT)` triggers.
- Vectors: sqlite-vec (`sqlite-vec` npm, loadable ext) — `rs_embeddings_vec`/`rs_clusters_vec` `vec0` virtual tables keyed by rowid ↔ id; KNN via `MATCH … ORDER BY distance`. Only the research repo touches them. If the extension fails to load, research's vector stages report "vectors unavailable" and the rest of the app runs.
- Single process: SQLite ⇒ one polvo process; locks/events already in-process (no LISTEN/NOTIFY in code). Boot takes an exclusive `polvo.db.lock` (pid file, O_EXCL, stale-pid check) → second process fails fast with a clear message.

### Portable-SQL rules (Ada must follow)

1. App supplies ids (`randomUUID()`) and time (`new Date()` → param) — no `now()`, `gen_random_uuid()`, `interval` in queries. Windows = app-computed cutoffs. (`research dbNow()` → app clock.)
2. Lists: `sql.in(xs)`, never `ANY($1)` / `unnest`.
3. Upserts: `INSERT … ON CONFLICT (cols) DO UPDATE SET x = excluded.x` (both dialects). `RETURNING` OK (SQLite ≥ 3.35).
4. No `::` casts, `DISTINCT ON`, `ILIKE`, `jsonb` operators, `array_agg` in portable SQL. Need one → dialect override in the repo, ≤ 1 per fn, with a test on both backends.
5. Values cross the boundary through codecs; booleans/json/arrays/timestamps never compared as raw literals.
6. Identifiers only via `sql.id`; no string concatenation into SQL anywhere (lint: ban template literals passed to `.query`/`render`).

### Boundary enforcement (lint + dependency rule)

1. **Dependency rule** — new `scripts/db-boundary.mjs` (+ `.test.mjs`, run by `lint:root` and CI): fails if any `package.json` other than `packages/db` lists `drizzle-orm`, `drizzle-kit`, `pg`, `@types/pg`, `sqlite-vec`, `better-sqlite3`.
2. **ESLint** (`eslint.config.js`), for every file outside `packages/db/**`:
   - `no-restricted-imports`: `drizzle-orm*`, `pg`, `node:sqlite`, `sqlite-vec`, and deep imports `@polvo/db/src/*`, `@polvo/db/dist/*`.
   - `no-restricted-syntax`: tagged template `sql\`…\``; string literals matching `/^\s*(select|insert|update|delete|with|begin)\b/i` passed as a call arg.
3. Inside `packages/db`: `drizzle-orm*` only in `src/pg/migrate.ts`; `pg` only in `src/pg/**` + `src/testdb/**`; `node:sqlite`/`sqlite-vec` only in `src/sqlite/**`; `.query(` / `.prepare(` only in adapters.
4. **Type rule:** `index.ts` exports nothing whose type mentions `Db`, `Sql`, `PoolClient`, `DatabaseSync` (checked by a `packages/db/test/boundary.test.ts` that walks the export list's `.d.ts`).
- Lint level `warn` from s1, `error` in s5 (merge blocker).

### Config

- `POLVO_DB`: `postgres://…` | `sqlite:/abs/dir`. Back-compat: `DATABASE_URL` alone ⇒ postgres (live VPS stack keeps working untouched). Neither ⇒ `sqlite:$POLVO_DATA_DIR/db`. Both ⇒ boot error.
- `packages/db` still never reads env; `apps/api/src/config.ts` parses → `openDatabase(cfg)` in `packages/db/src/index.ts`.

### BetterAuth

Currently `apps/api/src/auth.ts` builds `drizzleAdapter(drizzle(pool), { provider: "pg" })` and `deps.ts` shares the `pg.Pool`. New: `@polvo/db` exports `authDatabase()` returning the value for BetterAuth's `database` option (pg → the pool; sqlite → the landlord `DatabaseSync`, both via BetterAuth's built-in Kysely path; if the pinned version lacks node:sqlite, a `createAdapter` over the Db port inside `packages/db/src/auth.ts` — fallback). `apps/api` never sees the pool; its custom auth queries (`and/eq/isNull` in `auth.ts`) become landlord repo fns. Auth tables stay in landlord (both baselines).

### Tests

- Backend chosen by `POLVO_TEST_DB=pg|sqlite` (default `sqlite` → zero-setup, no test Postgres needed).
- SQLite fixtures: migrate once to a template dir in globalSetup; each file copies `polvo.db` (file copy = today's `CREATE DATABASE … TEMPLATE`).
- PG-only (`describe.runIf(pg)`): `pool`, `migrate` (drizzle bookkeeping), `require-test-db`, schema-boundary tenancy tests, `apps/api/test/e2e/leak.test.ts`. SQLite-only: file-per-space isolation (space A handle cannot see B's file), destroy unlinks files, second-process lockfile.
- CI (GitHub Actions): matrix `{pg, sqlite}` for `packages/db` + `apps/api`; rest runs sqlite only.

### Sandbox interplay (sandbox-netns Q7)

Fix-loop checks for this repo default to `POLVO_TEST_DB=sqlite` → no test Postgres inside the netns → Q7 forwarder becomes unnecessary for polvo's own checks. PG leg stays in PR CI. `engine/testdb` (test PG for *user* repos' runs) is unaffected and out of scope.

## Decisions & trade-offs

| Decision | Rejected | Why |
| --- | --- | --- |
| Own `sql` tag | Drizzle `sql` + `sqlToQuery` | no ORM coupling, simpler lint, ~60 LOC |
| Keep PG drizzle migrations + migrator | re-baseline PG | live installs; zero-risk path |
| SQLite fresh baseline, own `user_version` runner | Drizzle sqlite migrator | no node:sqlite driver in drizzle 0.45; runner is ~40 LOC |
| `node:sqlite` | better-sqlite3 | no native build; Node ≥ 26 already required |
| Keep PG schema as-is (jsonb, text[], gen_random_uuid defaults) | make PG "portable" | no migration of live data; codecs absorb differences |
| Two waves (repos, then callers) with `.orm` shim | big-bang | parallel conversion without shared-file collisions |
| `usecases/<consumer>.ts` for compound ops | add to domain repo files | callers converted in parallel never edit the same db file; tx boundary is the caller's concept |
| `SpaceRef` arg | ALS-implicit tenant | explicit, greppable, no hidden context |
| File name = `schema_name` | `<space id>.db` | reuse existing validated identifier and landlord column |
| No PG↔SQLite data migration tool | — | owner default |

## Decomposition

Two waves. **Wave A** converts repo bodies (fence: `packages/db` files). **Wave B** removes every handle/SQL from consuming packages (fence: package dir + its own `usecases/<pkg>.ts`). Transitional shim makes this possible: from s1 to s5 repo fns accept `SpaceRef | Db` and the old helpers yield a `Db` carrying `orm` (Drizzle) so not-yet-converted callers compile. s5 deletes the shim; the boundary lint goes to `error`.

```
s1-port ─┬─ a-landlord ─────┐
         ├─ a-conversation  │
         ├─ a-agents        ├─► b-engine ─► b-api ─┐
         ├─ a-automations   ├─► b-automations ─────┤
         ├─ a-github ───────┼─► b-github ──────────┤
         ├─ a-research ─────┼─► b-research ────────├─► s5-cleanup ─► s4-matrix ─► review ─► live ─► docs
         └─ s3-sqlite ──────┴─► b-pages ───────────┘
```
(each `b-*` depends on all `a-*`: callers touch many domains; `b-api` after `b-engine` because api routes call engine fns whose signatures change.)

**s1-port** (serial): `sql.ts`, `codec.ts`, `db.ts`, pool → `src/pg/`, `onSpace/inSpaceTx/onLandlord`, shim (`SpaceRef | Db` arg resolver; `orm` on pg handle), `spaceFn` wrapper, `usecases/` dir with empty per-consumer files + index exports, `engine/src/testdb` → `packages/db/src/testdb` (re-export kept in engine until b-engine), lint + `db-boundary.mjs` at `warn`. Only step that edits `packages/db/src/index.ts` and `engine/src/core/context.ts` in the plan before s5.

**Wave A fences** (edit only these; tests may change setup, never assertions):
- **a-landlord**: `repos/{landlord,push}.ts`, new `repos/auth.ts`, `src/auth.ts` (authDatabase), `test/push.test.ts`.
- **a-conversation**: `repos/{threads,sessions,messages,runs}.ts`, `test/threads.test.ts`.
- **a-agents**: `repos/{agents,skills,credentials,plugin-state,permission-rules,settings,workspaces,channels,approvals,audit,spend,egress,work}.ts`, `test/{agent-folders,agent-computer,plugin-instances,gaps}.test.ts`.
- **a-automations**: `repos/{automations,orchestration,proposals,review,pages}.ts`, `test/{orchestration,proposals}.test.ts`.
- **a-github**: `repos/github.ts`, `test/{github,github-autofix}.test.ts`.
- **a-research**: `repos/research.ts` (split to `repos/research/*.ts` if useful), `test/research.test.ts`; PG vector path + sqlite-vec branch.
- **s3-sqlite**: `src/sqlite/**`, `migrations/sqlite/**`, `test/sqlite/**`, `apps/api/src/config.ts` (POLVO_DB parse only).

**Wave B fences** (package dir + `packages/db/src/usecases/<pkg>.ts` + new repo fns only in that usecases file):
- **b-engine**: `packages/engine/**` (54 `inSpace` files, `secrets/store`, `budget/service`, `threads/service` tx; delete `inSpace`, `testdb/` re-export), `usecases/engine.ts`.
- **b-api**: `apps/api/**` (routes, `dto/load`, `market/service` tx, `pages-makers`, `http/context` tx, `push/*`, `ops/*`, `purge`, `compose`, `web-keys`; `auth.ts` → `authDatabase()`; drop `pg` from `apps/api/package.json`), `usecases/api.ts`.
- **b-automations**: `packages/automations/**` (`automations.ts`, `runner/{runner,step,resume}`, `triggers/manager` tx), `usecases/automations.ts`.
- **b-pages**: `packages/pages/**` (`repo.ts` raw SQL + advisory lock → `usecases/pages.ts` using `db.lock`).
- **b-github**: `packages/plugins/github/**` (`store.ts` tx), `usecases/github.ts`.
- **b-research**: `packages/plugins/research/**` (`store/*`, `stages/*`, `text/vec.ts`, `plugin.ts`: all pipeline SQL → `usecases/research.ts` / `repos/research*`; `dbNow` → app clock), `usecases/research.ts`.

**s5-cleanup**: delete shim (`SpaceRef | Db` → `SpaceRef`, `orm`), `src/schema/*.ts`, schema re-exports, drizzle-kit configs + `strip-public-schema.mjs` + `drizzle-kit` devDep, non-exported internals; convert leftover shared tests (`db/test/{repos,helpers,purge,tenant}.ts`, `apps/api/test/support/*` setup); lint + dependency rule → `error`; `boundary.test.ts`.

**s4-matrix**: `POLVO_TEST_DB` switch, sqlite template copy in `apps/api/test/support/*`, PG-only tags, CI matrix in `.github/workflows/*`.

Shared-file collisions: `packages/db/src/index.ts` (s1, s5 only — wave files are re-exported via `export *` set up in s1), `eslint.config.js` (s1, s5), `engine/src/core/context.ts` (s1, b-engine), `apps/api/test/support/*` (s4 only), `repos/util.ts` (s1 only).

### VPS check runs (2 CPU / 7 GB)

Wave steps run **targeted** tests only (`vitest run <their test files>` + `tsc -p` of touched packages), and one check run at a time on the VPS (queue: FIFO by step finish). Full `pnpm test` / matrix only in s4 and in PR CI.

## Risks & test surface

- **Tx interleaving on SQLite** (async bodies on a sync conn) → mutex test: two concurrent `withSpaceTx` on one space serialize; a throw rolls back and frees the mutex.
- **Timestamp ordering/precision**: ISO text must be fixed-width UTC with ms; every `ORDER BY created_at` and cursor pagination (`threads`, `runs` events `seq`) tested on both.
- **Boundary leak regressions**: lint + `db-boundary.mjs` + `boundary.test.ts` in CI.
- **Lost atomicity in Wave B**: any former `withSpaceTx` block must become exactly one usecase fn; Nebula checks the 10 tx files listed in inventory §6.
- **Behavior drift in conversion** (~820 builder + ~490 handle sites): existing repo tests are the oracle; groups may not change test assertions, only setup.
- **BetterAuth on SQLite**: sign-up/sign-in e2e in s4 sqlite leg.
- **sqlite-vec load** on macOS arm64 + linux x64: smoke test; graceful degrade.
- **Live PG stack**: `live` step verifies VPS PG deploy unchanged (no new PG migration in this flow).
- Security: raw SQL only via bound params; `sql.id` regex; space file path from validated `schema_name`; lockfile not world-writable.

## Open questions

None blocking. Default chosen for the one product call: when neither env var is set, polvo boots on SQLite under `POLVO_DATA_DIR/db`.
