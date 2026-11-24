---
title: db-providers review
reviewer: Nebula
branch: feat/db-providers
commit: 46c7b75 (round 1), 3ca2465 (round 2)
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

---

# Round 2: re-review at 3ca2465

## Verdict: FAIL (changes required)

Most round-1 findings are fixed, with regression tests. M2, m1, m2, m3, m4 and m6 are closed,
and m5 is accepted as a warning. Suites pass on both backends.

The M1 fix brings in a new **critical** defect. Two concurrent BetterAuth operations on SQLite,
one transaction and one lone statement, deadlock the landlord for good. From then on every auth
request and every polvo landlord operation hangs until the process restarts. The fix is one
line, and I verified it with a probe (below).

Counts: **1 critical, 0 major, 2 minor, 5 notes.**

## Round-1 findings: status

| Finding | Status | Evidence |
|---------|--------|----------|
| M1 BetterAuth/polvo shared conn | **fixed, but the fix regresses (C1)** | Probes at 3ca2465 (with C1 patched out to get past it): an auth write during a polvo tx that rolls back persists (`auth-1@x`). A polvo tx during an auth tx serializes and both commit. Polvo code inside an auth tx joins it, and both roll back. A fire-and-forget polvo write started inside an auth tx and finishing after it ends runs in its own tx (`name=late` persisted), so there is no ALS leakage. 40 auth lone + 40 auth tx + 40 polvo tx (half throwing) produce 0 rejections and 40/40 rows. The bootstrap before-hook shape (`isBootstrapClaimOpenFor` inside a BetterAuth tx) joins without deadlock. The PG path is unchanged: `authDatabase()` still hands BetterAuth the pool. |
| M2 lockfile pid reuse | **fixed** | `sqlite/lockfile.ts` is a SQLite DB held with `BEGIN IMMEDIATE`. Probes: a second open in the same process gives `DatabaseLockedError`, and that failed in-process attempt does **not** drop the holder's POSIX lock (a child process still gets BUSY afterwards). A child holding the lock blocks the parent, and after `SIGKILL` of the child the parent opens. All files are `600` and `spaces/` is `700`. No `-journal` is left behind. The CLI message handles an unknown pid (`ops/cli.ts:238`). The CLI test now uses a real holder. |
| m1 sibling savepoints | **fixed** | `sp_<n>` is unique per process, and siblings serialize on `Hold.nested`. Probe: B commits and A rolls back in both orders. Three grandchild siblings run ok. See m7 for the remaining parent-vs-child case. |
| m2 lint escapes | **fixed** | Probe: `import("pg")`, `createRequire(...)("node:sqlite")`, `process.getBuiltinModule("node:sqlite")`, and SQL held in a `const` (string or template) are all errors. `db-boundary.mjs --strict` also reports them. See n6 for residual gaps and m8 for new false positives. |
| m3 `@polvo/db/testing` | **fixed** | `no-restricted-imports` bans it in `apps/*/src/**` and `packages/**/src/**`, and allows it in tests. |
| m4 resurrected space file | **fixed** | Probe: after `purgeSpace`, `onSpace` and `inSpaceTx` throw `SpaceNotFoundError`, and no file is recreated. |
| m5 silent SQLite default | **accepted (warn, not refuse)** | The boot log prints `describeDb` without credentials (`u.host` drops the userinfo). `implicitSqliteWarning` warns when a PG env var is set or the data dir holds data without `polvo.db`. Round 1 recommended refusing to start. A loud warning is a reasonable lighter choice (n7). |
| m6 parity test | **fixed** | `test/parity.test.ts` runs in the PG leg (pass) and skips in the SQLite leg. That is correct, because it needs the PG schema. |

## Findings

### Critical

**C1. On SQLite, a BetterAuth transaction and a concurrent BetterAuth statement deadlock the landlord permanently**

- Location: `packages/db/src/sqlite/auth.ts:93` (`createAdapter: () => new SqliteAdapter()`),
  with `:72` (`acquireConnection`) and `:106` (`transaction()` wraps `inTx`).
- Problem: Kysely's `SqliteAdapter` reports `supportsMultipleConnections = false`. Kysely's
  `RuntimeDriver` (`kysely/dist/driver/runtime-driver.js:22,49-51`) therefore wraps every
  `acquireConnection` in its **own** `ConnectionMutex`. This is the same two-mutex bug as M1,
  moved into Kysely, and now the two locks are taken in opposite orders:
  - A lone auth statement takes Kysely's mutex, then polvo's landlord mutex (`access.lock()`).
  - An auth transaction takes polvo's landlord mutex (`inTx`, BEGIN IMMEDIATE), then Kysely's
    mutex (when `execute` acquires its connection).

  Two concurrent operations, one of each kind, end in a lock-order inversion. They wait on each
  other forever, while holding polvo's landlord mutex.
- Probe evidence (VPS, 3ca2465):
  - `auth-tx + auth-lone`: DEADLOCK, followed by `onLandlord(SELECT 1)`: DEADLOCK. Polvo is wedged
    too.
  - `auth-lone + auth-tx` (reverse order): DEADLOCK.
  - polvo tx, then auth tx, then auth lone: DEADLOCK.
  - 20 lone + 20 tx interleaved: DEADLOCK.
  - A base-Kysely statement inside a Kysely `transaction()` callback: DEADLOCK, even alone. Kysely's
    mutex is held by the transaction's own connection.
- Failure scenario: BetterAuth 1.7.14 opens a transaction (`runWithTransaction`) for sign-up,
  change-password (`update-user.mjs:173`), password reset (`utils/password.mjs:32`),
  verification-token consume (`internal-adapter.mjs:831`) and OAuth user creation. `getSession`,
  a lone statement, runs on every authenticated API request. The owner changes their password
  while another tab or the PWA is polling, and the whole instance hangs: every auth request and
  every landlord operation (space create/purge, guard lookups) never completes, until restart.
  SQLite is the default backend.
- Why the tests miss it: `test/sqlite/adapter.test.ts:365-448` never runs an auth transaction
  concurrently with an auth lone statement. The "polvo tx during auth tx" case uses polvo's
  `inLandlordTx`, which does not take Kysely's mutex. The api suites are sequential.
- Fix: polvo's landlord mutex is the only serializer, so turn Kysely's off. In
  `sqlite/auth.ts`, use an adapter that reports multiple connections:

  ```ts
  class LandlordSqliteAdapter extends SqliteAdapter {
    override get supportsMultipleConnections(): boolean {
      return true; // polvo's landlord mutex serializes, not Kysely's
    }
  }
  // createAdapter: () => new LandlordSqliteAdapter(),
  ```

  **Verified by probe:** with `supportsMultipleConnections` forced to `true`,
  every scenario above passes: tx+lone, lone+tx, polvo-tx-front, 20+20, base-Kysely inside an
  auth tx and inside a polvo tx, and a 30×3 stress with half the polvo txs throwing (30/30 auth
  rows kept).
- Regression tests to add in `adapter.test.ts`, "BetterAuth on the landlord":
  - `Promise.all([auth().transaction().execute(trx => …), auth().selectFrom(…).execute()])` in
    both orders, with a timeout.
  - a base `auth()` statement inside `auth().transaction().execute(...)`.
  - an interleaved burst of lone statements, transactions and polvo transactions.

### Minor

**m7. A parent-transaction statement issued while a nested savepoint is open is rolled back with that savepoint (SQLite only)**

- Location: `packages/db/src/sqlite/adapter.ts:140` (`run`), `:167` (`savepoint`), `:233`
  (`txDb` runs at once).
- Problem: `Hold.nested` serializes sibling savepoints, but the parent's own statements are not
  serialized against an open child. They run immediately, inside the child's savepoint.
- Probe: `inSpaceTx(outer, async d => { const c = inSpaceTx(ref, insert 'child'; await; throw);
  await d.run(insert 'parent-ok'); await c })`. The outer commits, yet the table is **empty**:
  `parent-ok` was lost. On PG, a nested `inSpaceTx` is a separate connection, so `parent-ok`
  commits. No current caller does this (not found), but it is the same silent-loss class as
  round-1 m1.
- Fix (either):
  - While a hold has an open child savepoint, make the parent context's statements (`run` and
    `txDb` on that hold) wait on `hold.nested`.
  - Or fail fast: throw "statement on a transaction while its nested transaction is open" when
    the parent hold has an active child. Add the probe as a test.

**m8. The variable-SQL lint rule flags ordinary UI copy**

- Location: `eslint.config.js:99` (`SQL_START`), now also applied at `:148-155`
  (`VariableDeclarator > Literal/TemplateLiteral`). The rule covers `apps/**/*.tsx`.
- Problem: probe consts in `packages/engine/src` were all errors: `"Select one, or both"`,
  `"Select name, then press enter"`, `"Delete from your library?"`, `"Insert into the doc"`,
  `"Update profile set up"` and `"Begin;"`. The regex matched only call arguments before. It now
  matches every string constant, which is where UI copy lives. Nothing in the tree trips it
  today (lint passes), but the first confirm-dialog constant will.
- Fix: require statement structure, not leading words:
  - `delete\s+from\s+[\w"]+\s*(where|returning|;|$)`
  - `insert\s+into\s+[\w".]+\s*(\(|values|select)`
  - `update\s+[\w".]+\s+set\s+[\w"]+\s*=`
  - `select\b.*\sfrom\s+[\w".]+`
  - `begin` only as an exact `BEGIN` / `BEGIN IMMEDIATE`

  Add these strings as negative cases in `test/boundary.test.ts`.

### Notes

- **n5.** A pid file from the round-1 build (plain text) now fails with "not a polvo lock …
  delete it" (`lockfile.ts:58`) on every start. That is a manual step, but it only affects
  installs of this unmerged branch, so it is acceptable. No production SQLite install exists
  (the live stack is PG).
- **n6.** Residual lint gaps (by design, lint cannot be total): SQL assigned later (`q = "SELECT
  …"`), SQL as an object property (`{ text: "SELECT …" }`, the pg idiom), SQL in an array literal,
  and `import(variable)`. `db-boundary.mjs`'s dependency check still blocks `pg`/`sqlite-vec`
  installs outside `@polvo/db`, so only `node:sqlite` via a computed specifier remains open.
  Accept.
- **n7.** m5 warns instead of refusing to start. Accepted. Monitoring or an owner reading logs
  is the only signal.
- **n8.** A plain Kysely derived from BetterAuth's (`withoutPlugins()`, `withSchema()`) loses
  the `transaction()` override. Its transactions fail loudly with "a BetterAuth transaction must
  run through the landlord's inTx" (probe), and they don't corrupt anything. BetterAuth 1.7.14
  only calls `withoutPlugins()` on PG/MSSQL paths. Good as is.
- **n9.** BetterAuth statements issued from inside a polvo landlord tx join it on SQLite
  (`adapter.test.ts:435` codifies this). On PG they run on a separate pool connection,
  independent of the tx. No caller does this today. The README's "use only the `db` you are
  handed inside a callback" covers it. Round-1 n2 is now documented in the README and in
  `sqlite/adapter.ts`. n3 (research lock keys) is still open and predates this branch.

## What I verified (round 2)

The VPS check clone `/opt/polvo/work/db` was synced via git to `origin/feat/db-providers@3ca2465`.
Checks ran as `nicolas` under `flock /opt/polvo/checks.lock`, against a throwaway
`pgvector/pgvector:pg17` (`pg-rv3`, removed afterwards), with `TMPDIR` on the main disk. Probe
files and temp dirs were removed, and the clone is clean.

| Check | Result |
|-------|--------|
| `pnpm install --frozen-lockfile`, `turbo build` (20) | pass |
| `turbo typecheck` (37) | pass |
| `pnpm lint` incl. `db-boundary.mjs --strict` | pass, 0 errors |
| packages/db PG / SQLite | 24 files, 212 pass / 17 files, 167 pass, 45 PG-only skip |
| apps/api PG / SQLite | 419 pass, 12 skip / 419 pass, 12 skip |
| engine PG / SQLite | 945 pass, 88 skip, **2 fail** / 940 pass, 93 skip, **2 fail**. Both legs fail the same 2 tests in `test/sandbox/sandbox.test.ts` (load flake, see below). The file passes alone: 29/29 on PG and 29/29 on SQLite. |

### Parallel-legs experiment (owner request)

The PG leg and the SQLite leg ran concurrently under one flock, with separate TMPDIRs and log
files. Each leg ran db, then apps/api, then engine.

| | db | apps/api | engine | leg total |
|---|---|---|---|---|
| PG leg | 68 s | 358 s | 478 s | 904 s |
| SQLite leg | 42 s | 298 s | 466 s | 806 s |
| **Combined wall time** | | | | **904 s** |

- Sequential equivalent (sum of both legs) is about 1710 s, so running in parallel saved about
  47% of wall time.
- Load average was about 8.6 on 2 vCPU. One ssh session to the VPS was reset mid-run, but the
  run itself survived. Disk stayed at 47 GB free.
- Load or timing flakes: `packages/engine/test/sandbox/sandbox.test.ts` > "Sandbox.exec queued
  for a slot (soak1 re-run…)":
  - "holds the caller's clock while it waits, and starts the bound only once it has the slot"
  - "a batch past its bound stops and says so"

  Both failed in **both** legs. Both pass when the file is re-run alone on each backend (29/29).
  This is the same slot-timing flake as round 1, and it gets more likely under parallel load.
  No db or api test flaked.

Probes (VPS, deleted afterwards): the lock (old pid file, in-process second open, child
process hold/SIGKILL, perms), BetterAuth/polvo interleavings (lone, tx, nested, late
fire-and-forget, plain Kysely, stress), the Kysely-mutex deadlock matrix with and without the
proposed fix, sibling/parent/grandchild savepoints, purged-space access, and a lint probe (6
escapes, 6 residual gaps, 8 false-positive candidates).

## Path back to green

1. Ada fixes C1 (the one-line adapter override plus the three regression tests).
2. Ada fixes m7 and m8 in the same round.
3. Re-review: `sqlite/auth.ts` and its tests, plus the db and api suites on both backends.
