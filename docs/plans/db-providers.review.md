---
title: db-providers review
reviewer: Nebula
branch: feat/db-providers
commit: 46c7b75
base: origin/dev (2b01238)
date: 2026-11-24
---

# db-providers: QA and security review

## Verdict: FAIL (changes required)

The Postgres path is sound. Tenancy holds, there is no SQL injection, PG migrations are
byte-identical to `origin/dev`, and every suite passes on both backends. Two **major** defects
on the SQLite path block it. SQLite is now the default backend, so they hit every new install:

1. **M1:** BetterAuth and polvo's own transactions share the landlord `DatabaseSync`
   connection, and each guards it with its own mutex. Auth writes get swallowed by polvo's
   rollbacks, and the two `BEGIN`s collide.
2. **M2:** after an unclean exit in a container, the lockfile refuses to start (a crash loop).
   It reports the new process's own pid as "another polvo process".

The minor findings below should land in the same fix round. None of them blocks on its own.

## Acceptance-criteria check

| # | Criterion | Result | Evidence |
|---|-----------|--------|----------|
| 1 | Tenancy isolation | **met** | PG `onSpace`/`inSpaceTx` validate `SCHEMA_NAME_RE` before acquiring and pin `search_path` per call (`pg/adapter.ts:15-45`). The pool resets the client on release (`pg/pool.ts:107-113`). SQLite `spacePath` validates the same regex before any path join (`sqlite/adapter.ts:228-232`). The guard resolves `SpaceRef` from membership with `archived_at IS NULL` (`usecases/api.ts:495-501`). `sql.id` never receives request input: every dynamic column comes from a fixed column map or a table spec that drops unknown keys (`repos/rows.ts:142-146`). See m4 for one SQLite gap. |
| 2 | SQL injection | **met** | `sql` tag binds every value, `sql.id` is regex-validated and quoted, and there is no raw escape (`sql.ts`). Each driver-level interpolation is regex-validated or a constant: `pg/adapter.ts:33,41`, `pg/migrate.ts:77-78,106`, `pg/admin.ts` (`checked()`), `sqlite/adapter.ts:133-141` (`sp_<int>`), `sqlite/migrate.ts:53` (int), `vec.ts:34` (const). |
| 3 | Boundary | **met, with escapes** | Lint is at `error`. `db-boundary.mjs --strict` runs in `lint:root` and passes. `boundary.test.ts` passes. No driver import, SQL or handle exists outside `packages/db` today. A probe showed the lint misses dynamic `import()`, `createRequire`, and SQL held in a variable (m2). `@polvo/db/testing` is an unrestricted generic-CRUD surface (m3). |
| 4 | Tx atomicity | **partly met** | Every former `withSpaceTx` block maps to one `inSpaceTx`/`inLandlordTx` with `(db, …)` internals (engine, automations, pages, github, research, api usecases). Errors roll back on both backends. Nested sequential tx is a savepoint. Sibling nested txs corrupt each other (m1). The BetterAuth shared connection breaks landlord atomicity (M1). |
| 5 | SQLite files, lockfile, sqlite-vec | **partly met** | Probe: `polvo.db`, `-wal`, `-shm`, `.lock` and space `.db/-wal/-shm` are all `600`, and `spaces/` is `700`. sqlite-vec is probed at open and fails fast with a clear message (`vec.ts:18-29`). The lockfile has an availability defect (M2). |
| 6 | Error handling | **met** | Driver errors pass through unwrapped. `pgErrorCode` maps SQLite 2067/1555/787/275/1299 to 23505/23503/23514/23502. `isUniqueViolation` resolves SQLite column lists to constraint names from the migrations (`sqlite/constraints.ts`). The remaining catches are all intentional cleanup: `landlord.ts:274-276` (best-effort undo, rethrows), `api.ts:424` (timezone probe), `pool.ts:109` (marks the client destroyed). |
| 7 | Migrations | **met** | `git diff origin/dev...HEAD -- packages/db/drizzle` is empty, so the live PG stack upgrades as a migrator no-op. The live stack still selects PG through `DATABASE_URL` in `polvo.env` (compose `env_file`), and `dbConfigFrom` keeps that meaning. An ad-hoc parity diff of PG snapshot 0024 against the SQLite baselines found every table and column present, with FK actions (39 cascade, 27 set null, 5 restrict), uniques and checks matching. The only SQLite-only table is `transcript_seq`, which replaces the PG sequence. No test enforces this parity (m6). |
| 8 | Spec compliance, api regressions | **met** | s5 items 1-8 are present: shim gone, Drizzle only in `pg/migrate.ts`, `@polvo/db/testing`, one row module and clock, boundary at error, 0600 files, sqlite-vec required, lock error in the CLI (`ops/cli.ts:236`), README updated. The api auth, bootstrap and setup suites pass on PG and SQLite. |

## Findings

### Major

**M1. BetterAuth shares the SQLite landlord connection with polvo's transactions, and the two use different mutexes**

- Location: `packages/db/src/lifecycle.ts:52` (`useAuthDatabase(() => db.landlordConnection())`),
  `packages/db/src/sqlite/adapter.ts:279`, `apps/api/src/auth.ts:48`.
- Problem: BetterAuth 1.7.14 sees a `DatabaseSync` and builds its own `NodeSqliteDialect`
  with `transaction = true` (`@better-auth/kysely-adapter/dist/index.mjs:85-101`). That driver
  serializes through its **own** `ConnectionMutex`. polvo serializes the same connection through
  the per-file `Mutex` in `sqlite/adapter.ts`. Neither knows about the other. Any landlord
  statement BetterAuth runs while a polvo landlord transaction is open (`provisionSpace`,
  `purgeSpace`, `purgeInstance`, `resetPasswordHash`, `replacePushSubscription`, …) joins that
  transaction. When the transaction rolls back, BetterAuth's write goes with it.
- Probe evidence (VPS, `node:sqlite`, this commit):
  - `auth-begin-during-polvo-tx`: `cannot start a transaction within a transaction`. BetterAuth
    sign-up, or any BetterAuth transaction, fails while polvo holds a landlord transaction.
  - An auth `UPDATE "user"` issued during a polvo tx that later threw was rolled back with it.
    `auth-write-survived` returned the old email: a silent loss of the auth write.
  - `polvo-tx-during-auth-tx`: `cannot start a transaction within a transaction`. While BetterAuth
    holds a transaction, polvo's `inLandlordTx` fails.
- Failure scenario: an owner signs in, which writes the session row, while a space is being
  created or purged. The session row disappears if that transaction fails, or the sign-in
  returns 500. The reverse order fails space creation, a password reset or a push-subscription
  replace.
- Fix (pick one, with a regression test in `test/sqlite/adapter.test.ts`):
  - (a) Preferred: give BetterAuth its **own** `DatabaseSync` on `polvo.db`, with the same
    pragmas (`journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout`). The connection is opened
    and closed with the landlord, its file mode is checked, and `landlordConnection()` returns
    it. SQLite's file lock and busy timeout then serialize the two writers.
  - (b) Hand BetterAuth a Kysely dialect whose `acquireConnection` takes the landlord file's
    `Mutex`, or joins the async context's hold, and whose `beginTransaction` issues
    `BEGIN IMMEDIATE`.
  - Either way, add a test: a BetterAuth write during an open `inLandlordTx` that rolls back must
    persist, and `inLandlordTx` during a BetterAuth transaction must succeed.

**M2. The lockfile treats its own pid as a live foreign process, so a container crash-loops after an unclean exit**

- Location: `packages/db/src/sqlite/lockfile.ts:36-40`, `pidAlive` at `:46-53`.
- Problem: liveness is checked with `process.kill(pid, 0)` only. In the polvo container, node is
  a deterministic pid. Live stack: `docker-init` is pid 1 and node is pid 8. After an OOM kill,
  host crash or `docker kill`, the stale lock holds `8`. On restart the new node is pid 8 again,
  `kill(8, 0)` succeeds on itself, and the process throws `DatabaseLockedError` naming its own
  pid on every start.
- Probe evidence: with a lockfile holding `process.pid`, `openDatabase({kind:"sqlite"})`
  throws `DatabaseLockedError: another polvo process (pid <own pid>) is using this SQLite database`.
- Second defect: stale takeover is racy. Two starters can both read the stale pid, both
  `unlinkSync`, and one deletes the other's fresh lock (`:40`). Both then run on one directory.
- Fix:
  - Minimum: treat `pid === process.pid` as stale.
  - Proper: replace the pid file with a kernel lock that dies with the process. For example,
    open `polvo.db.lock` as a SQLite DB with `PRAGMA locking_mode=EXCLUSIVE` and take a write
    (`BEGIN IMMEDIATE`) that is held for the process lifetime. A second opener gets
    `SQLITE_BUSY`, which maps to `DatabaseLockedError`. Nothing goes stale.
  - Keep the pid in the file only for the error message.
  - Tests: own-pid stale lock opens; a concurrent second opener fails; the lock is released
    after the holder exits without `close()`.

### Minor

**m1. Sibling nested transactions share a savepoint name, so one's rollback or release corrupts the other**

- Location: `packages/db/src/sqlite/adapter.ts:130-145` (``const name = `sp_${parent.depth + 1}` ``).
- Problem: two concurrent `inSpaceTx` calls inside one outer transaction both use `sp_1`.
  `RELEASE`/`ROLLBACK TO` act on the most recent savepoint of that name. One sibling's commit
  or rollback therefore lands on the other's savepoint.
- Probe evidence: in an outer tx, `Promise.allSettled([A: await; insert; throw, B: insert])`.
  Expected: B's row committed. Observed: **no rows**. The successful sibling's write was lost.
  The reverse interleaving keeps the failed sibling's write.
- No current caller does this (not found in review), but nothing prevents it, and PG behaves
  differently (separate connections).
- Fix: unique savepoint names (a module counter, `sp_<n>`), and serialize nested transactions
  within one hold (a per-hold mutex) so siblings nest properly. Add the probe as a test.

**m2. The boundary lint has escapes**

- Location: `eslint.config.js:95-167`.
- Problem: a probe file in `packages/engine/src` with `await import("pg")`,
  `createRequire(import.meta.url)("node:sqlite")` and `const q = "SELECT id FROM agents …";
  db.prepare(q)` produced **0 errors**. `node:sqlite` is a builtin, so the dependency check
  (`db-boundary.mjs`) cannot catch it either.
- Fix: in `NO_SQL_OUTSIDE_DB`, add:
  - `ImportExpression[source.value=/^(pg|node:sqlite|sqlite-vec|drizzle-orm)/]`
  - `CallExpression[callee.name='require'] > Literal[value=/^(pg|node:sqlite|sqlite-vec|drizzle-orm)/]`
  - a ban on `createRequire` outside an allow-list
  - `VariableDeclarator > Literal[value=${SQL_START}]` (and the TemplateLiteral form), so SQL
    stored in a variable is caught too.

**m3. `@polvo/db/testing` is a generic CRUD door open to production code**

- Location: `packages/db/package.json` exports `./testing`; `packages/db/src/testing.ts:197-265`
  (`insertRow`, `updateRows`, `deleteRows`, `selectRows`, `hideTable` on any table of any space).
- Problem: nothing restricts the importers. `boundary.test.ts` checks only
  `index`/`github`/`research`. Any service can bypass the repos through it.
- Fix: in `eslint.config.js`, ban `@polvo/db/testing` via `no-restricted-imports` for
  `apps/**/src/**` and `packages/**/src/**`, allowing only `**/test/**` and `**/*.test.ts`.

**m4. SQLite creates a space file for any well-formed schema name**

- Location: `packages/db/src/sqlite/adapter.ts:234-242`, `259-260`.
- Problem: `onSpace`/`inSpaceTx` call `spaceFile()`, which creates and migrates a fresh file
  when none exists. A stale `SpaceRef` after `purgeSpace`/`destroySpace`, such as in-flight
  background work, silently resurrects an empty space database. On PG the same call fails,
  because the schema is gone.
- Fix: only `migrateSpace` may create a file. `onSpace`/`inSpaceTx` should throw on a missing
  file (or one not in the landlord registry). Add a test: an op after `purgeSpace` throws and
  creates no file.

**m5. A missing DB env silently falls back to a fresh SQLite database**

- Location: `packages/db/src/config.ts:22-27`, `apps/api/src/compose.ts:404-411`.
- Problem: before this change, an unset `DATABASE_URL` failed boot. Now an existing PG install
  whose `DATABASE_URL` is lost (for example, an env file renamed while migrating to `POLVO_DB`)
  boots an empty instance and shows first-run setup. The setup token prevents a takeover on
  non-loopback hosts, but the owner sees "data gone", and nothing logs which backend was chosen.
- Fix:
  - Log the backend and location at boot (`database: sqlite /var/lib/polvo/db` or
    `database: postgres <host>`, without credentials).
  - Refuse the implicit SQLite default when `$POLVO_DATA_DIR` already holds data (e.g. repos or
    pages) but `db/polvo.db` does not exist; require an explicit `POLVO_DB=sqlite:` there.

**m6. No PG/SQLite schema parity test**

- Location: `packages/db/migrations/sqlite/**` against `packages/db/drizzle/**`.
- Problem: parity is correct today (checked ad hoc in this review), but the next hand-written PG
  migration can drift silently. The README asks authors to mirror each change by hand.
- Fix: add a test that compares the latest drizzle snapshot (tables, columns, FK actions,
  unique and check names) with `sqlite_master`/`pragma_table_info` of a freshly migrated
  SQLite file, with an explicit allow-list (`transcript_seq`).

### Notes

- **n1.** `authDatabase()` (`auth.ts:20`) returns the raw pool or `DatabaseSync` behind an opaque
  type. It is a handle escape by cast. That is acceptable because BetterAuth needs it, but
  keep it the only one.
- **n2.** Backends diverge when a public `SpaceRef` function is called inside a transaction
  callback (`inAgentsTx`, `inAutomationTx`, `withLockedPage`, …). SQLite joins the transaction.
  PG takes a second pool connection outside it, and it can wait on the outer transaction's row
  locks until `idle_in_transaction_session_timeout` (30 s) kills the outer. No such call exists
  today. Document "inside a callback, use only the ops object" in the package README.
- **n3.** Research advisory-lock keys `rs_runs:<key>` are not namespaced by schema
  (`usecases/research.ts:57,88`), so spaces contend on PG. This predates the branch (it was in
  `store/runs.ts` on dev). Prefix them with `space.schemaName`, as `withLockedPage` does.
- **n4.** On SQLite, a `withLockedPage` deploy holds the space's single writer and its in-process
  mutex across `store.commit` (a filesystem move), which blocks all reads of that space
  meanwhile. That is acceptable at the current scale.

## What I verified

The VPS check clone `/opt/polvo/work/db` was reset to `origin/feat/db-providers@46c7b75`. Checks
ran as `nicolas` under `flock /opt/polvo/checks.lock` against a throwaway `pgvector/pgvector:pg17`
container (`pg-rv`, removed afterwards), with `TMPDIR` on the main disk.

| Check | Result |
|-------|--------|
| `pnpm install --frozen-lockfile`, `turbo build` (20 pkgs) | pass |
| `turbo typecheck` (37 tasks) | pass |
| `pnpm lint` (incl. `db-boundary.mjs --strict`) | pass, 0 errors |
| packages/db on PG | 23 files, 187 tests pass |
| packages/db on SQLite | 17 files / 144 tests pass, 6 files / 43 tests PG-only skip |
| engine on PG | 945 pass, 88 skip. 2 failures in `test/sandbox/sandbox.test.ts` (slot-timing) were a load flake: the file passes alone (29/29) and passes in the SQLite leg |
| engine on SQLite | 84 files, 942 tests pass, 93 skip |
| automations on PG / SQLite | 174 / 174 pass |
| pages on PG / SQLite | 75 / 75 pass |
| github on PG / SQLite | 387 / 387 pass |
| research on PG / SQLite | 136 / 136 pass |
| apps/api on PG / SQLite | 419 pass, 12 skip / 419 pass, 12 skip |

Probes, run on the VPS and then deleted:

- `test/rv-probe.ts` covered the lockfile with its own pid (M2), file modes (criterion 5),
  sibling savepoints (m1), and BetterAuth/polvo transaction interleaving (M1).
- `packages/engine/src/rv-lintprobe.ts` covered the lint escapes (m2).

Code read:

- all of `packages/db/src/{sql,db,codec,scope,tenant,config,lifecycle,errors,auth}.ts`, `pg/*`,
  `sqlite/*`, and the `usecases/*` transaction entry points
- the dynamic-identifier helpers in `repos/rows.ts`
- `repos/landlord.ts` provision and purge
- `apps/api` `auth.ts`, `config.ts`, `compose.ts`, `http/guard.ts`, `http/context.ts`,
  `ops/cli.ts`, and the transaction callbacks in `market/service.ts`
- the automations runner and trigger transactions, the pages locked deploy, and the research
  score transaction
- `eslint.config.js`, `scripts/db-boundary.mjs`, `.github/workflows/ci.yml`

Migrations: `git diff origin/dev...HEAD -- packages/db/drizzle` is empty. A parity script
compared PG snapshot 0024 and landlord 0001 with the SQLite baselines.

## Path back to green

Ada fixes M1 and M2, each with a regression test, plus m1-m4 (small and local). m5 and m6 are
recommended in the same round. Re-review covers the SQLite adapter, the lockfile, auth wiring
and the eslint config, then the db and api suites on both backends.
