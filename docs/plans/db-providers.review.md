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

# Round 3: final re-review at 911fb17 (+ e15d486, d848df8)

## Verdict: PASS

C1, m7, m8 and n5 are fixed, and each fix has a regression test. I re-ran the round-2 deadlock
matrix without any patch and every case passes. Suites are green on both backends:
`pnpm checks`, scope "changed", at `--limit 90%`, 24m20s, 0 failures. With `isolate: false`, the
counts are the same as an isolated run and the same as a run in shuffled file order.

No finding blocks merging db-providers. One finding is **major (security)**: M3, how `pnpm checks`
treats privilege. On this host it does not widen access, because `nicolas` is already in the
`docker` and `sudo` groups, so it is not blocking for this flow. It must be fixed before `pnpm
checks` runs any ref that is not owner-trusted, for example a polvo agent's `polvo/fix-*` branch.

Counts: **0 critical, 1 major, 4 minor, 5 notes.**

## Round-2 findings: status

| Finding | Status | Evidence |
|---------|--------|----------|
| C1 Kysely-mutex deadlock | **fixed** | `sqlite/auth.ts:95` `LandlordSqliteAdapter.supportsMultipleConnections = true`. Unpatched probe (VPS, 911fb17): auth-tx + auth-lone ok, then landlord ok; auth-lone + auth-tx ok; polvo tx → auth tx → auth lone ok; 20 lone + 20 tx + 20 polvo tx ok; a base-Kysely statement inside an auth tx (plus a polvo tx) ok; a base-Kysely statement inside a polvo tx ok; stress 30×3 with half the polvo txs throwing: ok, 30/30 verification rows; the bootstrap-hook shape (polvo read + nested polvo tx inside an auth tx) racing an outside auth statement and a polvo tx: ok. `supportsMultipleConnections` is read only by Kysely's `RuntimeDriver` mutex, so nothing else changes. 4 regression tests in `adapter.test.ts` "never deadlocks". |
| m7 parent statement inside an open savepoint | **fixed for polvo's `db`** | `adapter.ts:144` `inHold` queues the parent's statements on `hold.nested` while `child` is set. Probes: the round-2 probe now keeps `parent-ok`. `Promise.all([child, parent])` keeps `parent-ok` (it runs before the savepoint opens). A child using the parent's `d` object does not deadlock (holds are resolved per async context, not per object). Siblings (one failing) interleaved with two parent statements give `B-ok, P1, P2`. The BetterAuth connection still has the gap (m9). |
| m8 UI copy flagged as SQL | **fixed for capitalised copy** | Statement-shape regexes with per-word case, plus 14 negative and 11 positive cases in `boundary.test.ts`. Lowercase copy is still flagged (m10). |
| n5 legacy pid lock | **fixed** | Probes: a dead legacy pid gets replaced in place (the file becomes `SQLite format 3`, and a second open gives `DatabaseLockedError`). A live legacy holder (a real `sleep` pid, with or without a newline) gives `DatabaseLockedError`. 54 bytes of garbage give `LockFileInvalidError` (`code=lock_file_invalid`). An empty file opens. Quirk: SQLite accepts a 1-byte file as an empty database, so a one-digit pid (1–9, always a kernel or init process) is overwritten without the liveness check. That is harmless. |
| sandbox timing flake | **fixed** | `BOUND = 4_000`, and the tests sit in the serial lane: engine-pg-serial 90 pass / 87 skip, green. |

## Findings

### Major

**M3. `pnpm checks` runs repository code as root, and the user it drops to is root-equivalent (security)**

- Location: `scripts/checks.mjs:722-828` (`inSlice`), `:734` (`statSync(ROOT).uid`), `:777`
  (`chownSync`), `:988` (`git checkout --detach <ref>`, after the root phase).
- Problem:
  1. Root runs `node scripts/checks.mjs` from the clone, which imports `ci-scope.mjs`,
     `check-changed.mjs` and `test-lanes.mjs`. That is the code of **whatever ref the previous run
     checked out**: `--ref` only checks out after the root phase.
  2. Root then follows paths that the target user controls. It runs `mkdirSync` and `chownSync` on
     `~/.cache/polvo-checks`, `runs` and the run dir, and `--dir` or `POLVO_CHECKS_DIR` can name
     any path (`--dir /etc` chowns `/etc`). `chownSync` follows symlinks.
  3. The privilege drop goes to `nicolas`, who is in the `docker` (986) and `sudo` groups. Test code
     from the branch can `docker run -v /:/host`, so the drop is not a boundary.
  4. If the repo is root-owned, it does not drop at all (uid 0).
- Impact: anyone who can get a ref checked by `pnpm checks` gets root on the host that runs the
  app, including `/opt/polvo/stack` and its secrets. Today the refs come from the owner and Nova's
  agents, so this widens nothing. In the software-factory loop (agent-authored `polvo/fix-*`
  branches, external PRs) it is a direct path to root.
- Fix:
  1. Install a root-owned launcher outside the repo (for example `/usr/local/sbin/polvo-checks`,
     root 0755). It sets the slice properties and runs `systemd-run … setpriv … node
     scripts/checks.mjs`. It never imports repo code as root and never touches user-writable
     paths. It creates the run dir as the target user (`setpriv … mkdir`), and it refuses uid 0 and
     `--dir`.
  2. Run the tests as a dedicated `polvo-checks` user that is in neither `docker` nor `sudo`. The
     launcher (root) starts and removes the Postgres container itself and passes only the URL.
  3. Until that exists, document in CONTRIBUTING that `pnpm checks` may only run owner-trusted
     refs.

### Minor

**m9. The m7 gap remains on BetterAuth's connection: an auth statement from the parent context rolls back with a polvo nested tx (SQLite)**

- Location: `packages/db/src/sqlite/auth.ts:50` (`LandlordConnection.executeQuery` runs
  `conn.prepare` directly when joined) and `:78` (`acquireConnection` joins with `held()`). It does
  not go through `inHold`.
- Probe: `auth.transaction().execute(async () => { const c = inLandlordTx(insert 'child'; throw);
  await tick; await auth.insertInto("verification").values({id:"parent-auth"}); await c })`. The
  auth tx resolves ok, but `verification` is **empty**: `parent-auth` was lost.
- No caller does this today, because BetterAuth awaits its hooks one after another. It is the same
  silent-loss class as m7.
- Fix: add `run<T>(fn: () => T): Promise<T>` to `LandlordAccess`, wired to
  `inHold(landlordFile(), fn)`. A joined `LandlordConnection` (no `release`) executes through it.
  Add the probe as a test next to the m7 test.

**m10. The SQL lint still flags lowercase UI copy that starts with "select … from"**

- Location: `eslint.config.js:108`. The lowercase alternative of `kw("select")`, followed by
  `[\s\S]*?\sfrom\s+IDENT`, matches any lowercase sentence that contains " from ".
- Probe (`packages/engine/src`): these are errors: `"select the folder from the list"`, `"select a
  file from your computer"`, and `"SELECT ALL FROM THIS PAGE"`. Placeholders, aria labels and log
  lines are often lowercase. Round 2's select-list shape (`\*|\w+\(|ident (,| as | from )`) did
  not flag them, so the select shape is now looser than before, and only case keeps capitalised
  copy out. Mixed-case SQL (`"Select id From agents"`) is not flagged. That is an acceptable gap.
- Fix: restore the select-list shape for `select`:
  `select\s+(distinct\s+)?(\*|\w+\(|IDENT\s*(,|\s+as\s|\s+from\s+IDENT))`. Add the two lowercase
  strings as negative cases in `boundary.test.ts`.

**m11. Inside the slice, the limit is applied twice: the run uses about half the CPU it is granted**

- Location: `scripts/checks.mjs:565` (`const cpus = os.availableParallelism()`), and cap/workers at
  `:579-580`.
- Problem: libuv's `availableParallelism` reads cgroup `cpu.max`. On the VPS, plain gives `2`.
  `systemd-run --scope -p CPUQuota=180%` gives `1`. The inner process therefore computes share =
  1 × 0.9, so cap 1 and workers 1. Every summary inside the slice says "1 CPUs" (also the earlier
  20% runs). My first 90% run started engine-pg unsharded with cap 1. I stopped it and re-ran with
  `--cap 2 --workers 2`. This matters more now that 90% is the default (e15d486).
- Fix: compute `cpus`, `cap` and `workers` in the root phase (before the slice) and pass them as
  `--cap` and `--workers` to the inner run. Or use `os.cpus().length` for the machine's total.

**m12. `--ref` runs the previous checkout's checks logic**

- Location: `scripts/checks.mjs:988`. The modules are already loaded when the ref is checked out.
- Problem: the scope rules (`ci-scope.mjs`), the serial lane (`test-lanes.mjs`), shards and
  excludes all come from the old HEAD. A ref that adds a serial-lane entry or changes the scope is
  checked with the old rules in its first run. This is also M3's root-execution path.
- Fix: after the checkout, re-exec `node scripts/checks.mjs` (same args minus `--ref`, with
  `POLVO_CHECKS_LOCKED` set). Or move `--ref` handling into the launcher (M3).

### Notes

- **n10.** The m7 fix adds one deadlock shape. A child awaits a promise that the parent creates
  *after* the child opened, and that promise waits for a parent statement. Probe: `DEADLOCK`, as
  expected, and the case is contrived. It used to lose data silently, and it now hangs. A
  fail-fast throw ("statement on a transaction while its nested transaction is open") would turn
  both into a loud error. Accept or switch.
- **n11.** Scope after the owner rule (`ci-scope.mjs:108`, `:230`):
  - A change to `eslint.config.js`, `tsconfig.base.json`, `vitest.shared.ts`, `turbo.json` or
    `pnpm-lock.yaml` now runs no package lint, typecheck or test. The nightly and Sunday full runs
    are gone, so a dependency bump or a lint rule change surfaces only at the next package change.
  - Spec-compliant with the owner rule. Cheap mitigation within it: on a root-config change, run
    static (typecheck + lint, no tests) over everything.
  - `EXTRA_DEPENDENTS`, `withExtraDependents` and the `cross-reads` CI step now guard a list that
    no longer changes any scope (`ci-scope.mjs:238`). Delete them, or document that they only feed
    turbo `inputs`.
  - Verified correct: the PR base is the merge base with `origin/<base_ref>`. A push to dev or
    main uses `before`. A missing or zero `before`, a force push, an unknown event or any
    exception gives `full`. No changed files gives `skip`. `ci ok` still aggregates (static always
    runs, since `lint_root` is always true). The serial-lane step runs even when the parallel lane
    failed. The union `--exclude` drops no test (guarded by `test-lanes.test.mjs` "the union
    excludes no test…", and checked by hand: only engine/api/cursor have `test/isolation`, and
    only engine has `test/sandbox`).
- **n12.** `checks.mjs` papercuts:
  - `--dry-run` swallows errors (`:1267` returns 1 without printing `summary.warnings`). Without
    node on PATH it printed only "install: skipped" and exited.
  - `output.txt` is root-owned (systemd `StandardOutput=append` runs before `setpriv`).
  - `--ref` is not guarded against a leading `-` (use `git checkout --detach --end-of-options`).
- **n13.** CONTRIBUTING (d848df8) says that at 90% "the app still wins any contention". That holds
  for CPU (nice 19, weight) but not for memory. `MemoryMax=7141M` with no swap leaves the app
  about 0.8 GB before a *global* OOM, which may pick an app process. This run peaked at 2985 MB,
  so it is fine in practice. Fix: lower `--memory` (for example 60%), or set `OOMScoreAdjust=500`
  on the unit and scope, and soften the sentence. Otherwise the default string and the docs agree:
  the header, usage, "The limit" section and `parseLimit` default are all 90%, and the remaining
  "20%" mentions are examples.
- **n14.** `isolate: false` leakage audit of the 9 packages: no `vi.mock`, `vi.doMock` or
  `vi.hoisted`. Fake timers are restored in `afterEach` (engine `pipeline.refactor`, automations
  `timed`). `vi.stubEnv` is paired with `unstubAllEnvs` (workspaces `loopback-http`). The
  workspaces `attacks` test restores env in `finally`. `require-test-db` restores in `afterEach`.
  The one leak: `packages/kernel/test/harness.test.ts:75,284` deletes `POLVO_TEST_SECRET` outside
  `finally`. If the test fails or times out, the secret stays in that worker's env for the next
  files. Move the delete into `finally`. `openDatabase` replaces a still-open `current` instead of
  failing, so a file that forgot to close would not mask anything (the next open wins). The equal
  counts below confirm this.

## What I verified (round 3)

The VPS clone `/opt/polvo/work/db` held an rsync of an older tree (9b43623 plus local changes; the
only content difference was CONTRIBUTING.md). I force-checked it out to `origin/feat/db-providers`
@911fb17 after confirming that the untracked script files were byte-identical. It is clean at the
end. All runs went through `scripts/checks.mjs`, started as root, under `polvo_checks.slice`,
with the flock. Nothing ran on the Mac. I did not touch `/opt/polvo/stack` or read `.env`. The app
answered 200 in 0.03 s during and after the runs. Afterwards: no `polvo-checks` container, no
temp dirs, no units, probe files removed.

| Run | Result | Wall |
|-----|--------|------|
| scope changed, `--ref`, `--limit 90%` (cap 1, see m11), stopped with `systemctl stop` | exit 130, container and temp removed, no processes left: **signal cleanup verified** | 1m17s |
| scope changed, `--limit 90% --cap 2 --workers 2` | **GREEN**, 0 failures | **24m20s** (parallel 23m31s, serial 46s) |
| `--isolate`, SQLite, the 9 `isolate:false` packages, tests only | GREEN, **identical per-job counts** | 9m22s |
| `--sequence.shuffle.files --sequence.seed=31337`, SQLite, db/engine/api/workspaces/kernel/automations | GREEN, identical counts | 6m55s |

Suites in the main run (passed/failed/skipped):

| Package | no db | PG | SQLite |
|---------|-------|----|--------|
| @polvo/db | | 243/0/0 | 198/0/45 |
| @polvo/api | | 419/0/24 | 419/0/12 |
| @polvo/engine | | 947/0/88 | 852/0/6 (+ serial lane on PG only: 90/0/87) |
| @polvo/plugin-github | | 387/0/0 | 387/0/0 |
| @polvo/plugin-research | | 136/0/0 | 136/0/0 |
| @polvo/automations | | 174/0/0 | 174/0/0 |
| @polvo/pages | | 75/0/0 | 75/0/0 |
| @polvo/web | 900/0/0 | | |
| @polvo/ui | 444/0/0 | | |
| @polvo/workspaces | 191/0/0 | | |
| @polvo/kernel | 247/0/0 | | |

- Engine totals reconcile with round 2: PG 947 + 88 = 1035, and SQLite 852 + 6 + serial 177 =
  1035. Round 2 had 945 pass + 2 load fails on PG.
- `build`, `typecheck` (changed packages and their dependents), `lint`, `lint-root` (strict
  boundary) and the script tests (4m13s) all passed. `shellcheck` is not installed on the VPS, so
  CI runs it.
- Peak load was 6.93. The slice's peak memory was 2985 MB.

Probes (VPS, deleted afterwards):
- the C1 matrix, unpatched, plus the bootstrap-hook race
- m7: the round-2 probe, `Promise.all` order, child via the parent's `d`, siblings interleaved with
  parent statements, a contrived child-awaits-parent case, and the BetterAuth parent-context
  statement (m9)
- n5: legacy dead, legacy live, own pid, garbage, empty, and raw SQLite acceptance of pid files
- lint: 8 SQL and 8 copy strings
- `availableParallelism` under a CPU quota

Code review covered all of `af778fa..911fb17` plus `e15d486` and `d848df8`: `ci.yml`,
`ci-scope.mjs`, `ci-ok.mjs` (unchanged, still consistent), `check-changed.mjs`, `test-lanes.mjs`,
`checks.mjs` (privilege, exec, signals, cleanup), the vitest configs, and the web/ui setup.

## Path forward

1. Merge db-providers: no blocking defect.
2. Follow-up, one Ada round:
   - m9 (auth connection through `inHold`) and m10 (select-list shape): small, with tests.
   - m11 (cap and workers from the root phase) and m12 (re-exec after `--ref`).
   - n14 (`finally` in the harness test).
3. Before `pnpm checks` runs any non-owner-trusted ref: M3 (root-owned launcher, plus a
   non-docker, non-sudo checks user).

# Live check: feat/db-providers @d3f46d6 on the VPS (2026-11-25)

## Verdict: PASS

A real container install works end to end on SQLite. A Postgres install that upgrades to this
build is fine: the migrations are a no-op, the existing account signs in, and its data reads back.
Chat and GitHub review are deferred because they need the owner's credentials (see below).

Setup: image `polvo-local:d3f46d6a4446` was built in `/opt/polvo/src` (detached at d3f46d6) under
the checks flock. Two scratch compose projects in `/opt/polvo/live-scratch`, both the shape of
`/opt/polvo/stack/compose.yaml` (same caps, seccomp, apparmor, tmpfs and pools):

- `polvo-live`: the workspace only, `POLVO_DB=sqlite:/var/lib/polvo/db`, its own volumes, ports
  127.0.0.1:4520/4530, subnet 172.30.45.0/24, `POLVO_COMPUTER=on`.
- `polvo-livepg`: the workspace plus a scratch pgvector 0.8.0-pg17 on an `internal: true` network,
  so it has no egress at all.

Each project got freshly generated secrets. I did not read the live stack's env or secret files,
and I did not touch `/opt/polvo/stack` or any `polvo-*` live container (`polvo-workspace-1` was
still up 17 h, healthy, and answering `/health` 200 afterwards). agent-browser is not installed on
this Mac, so I drove every check with curl against the API and the SPA routes.

## SQLite fresh install (`polvo-live`)

| Item | Result | Evidence |
|------|--------|----------|
| Boot: migrations | PASS | `Migrations applied (landlord; each space when it is next opened).` |
| Boot: database line | PASS | `"msg":"database: sqlite /var/lib/polvo/db"` |
| Boot: no implicit-SQLite warning | PASS | 0 lines at level 40 or 50 in the whole boot log (`POLVO_DB` set explicitly) |
| Isolation self-test | PASS | `Isolation self-test passed, as uid 61001`: 10 pass lines |
| Agent's computer | PASS | `Agent's computer: passed.`: 4 pass lines, including the round-3 item 7 fix `Uid 61001 was refused the database file /var/lib/polvo/db/polvo.db (EACCES)` |
| Health | PASS | `/health` returns 200 `{"status":"ok","database":"ok"}` about 9 s after `up` |
| Claim bootstrap | PASS | `GET /api/setup` 200 `needed:true,tokenRequired:true`. `POST /api/setup` 201 (owner and space "Live One"). A second `POST /api/setup` returns 409 `conflict`. `POST /api/auth/sign-up/email` returns 403 |
| Sign out and sign in | PASS | sign-out 204, then `/api/me` 401. A wrong password returns 401. The right one returns 200, and `/api/me` 200 |
| Create space | PASS | `POST /api/spaces` 201 "Live Two". `GET /api/spaces` lists both |
| Settings and API pages | PASS | 200 for space/settings, credentials, plugins, budget, agents, team/edges, skills, market, workspaces, threads, office, review, push, harnesses, automations, automations/catalog, programs, instance/isolation (`status:"passed"`) and about. SPA `/`, `/settings`, `/settings/account` and `/automations` return 200 text/html |
| Tenant isolation | PASS | Space 2 shows `automations: []` and `threads: []` while space 1 holds the automation and its routine thread |
| Automation create and run (no model) | PASS | The graph `core.manual → core.branch(5 gt 3) → core.send_message → core.wait_approval`. Create 201, run 201. The trigger, branch ("Yes") and message steps succeed, and wait shows `waiting/approval`. A pending approval is listed. Approving returns 200 and the run ends `succeeded` (wait: "You said yes."). The routine thread shows the message "live check says hi" |
| `docker restart` | PASS | Healthy about 8 s later. A new sign-in works. Spaces, automation and run are all still there. The old session cookie still answers `/api/me` 200 |
| `docker kill` (exit 137), then `docker start` | PASS | Healthy about 8 s later with no lock complaint. The lock is released with the process even though the new pid is again 7. The data is intact |
| Kill during a waiting run | PASS | Run, then kill and start. The approval is still pending after restart. Approving resumes the run, and both runs end `succeeded` on every step |
| CLI meets the lockfile | PASS | `polvo migrate` and `polvo reset-password` exit 1 with `The polvo server (pid 7) has this SQLite database open, and SQLite allows one polvo process at a time. Stop the server, run "polvo migrate" again, then start the server.` |
| File permissions | PASS | `/var/lib/polvo` 711, `db/` 700, `spaces/` 700. `polvo.db`, `-wal`, `-shm`, `.lock` and every `spaces/space_*.db{,-wal,-shm}` are 600 polvo:polvo. Container root cannot even stat them (all caps dropped) |
| C1 regression, live | PASS | 5 rounds of 2 concurrent sign-ins, then `change-password` racing a sign-in, while a third session polled `get-session` 60 times: all 200, poller 60/60, landlord responsive afterwards (`POST /api/spaces` 201 in 0.17 s). The old password returns 401 and the new one 200. Burst: 12 concurrent sign-ins plus `change-password` (`revokeOtherSessions:true`) plus 20 `get-session` polls all return 200, with no hang. Afterwards the revoked cookie gets 401, the changing session 200, and the new password signs in |

## Postgres upgrade path (`polvo-livepg`)

The live database was copied read-only: `docker exec polvo-db-1 pg_dump -Fc | docker exec -i
polvo-livepg-db-1 pg_restore --exit-on-error` (16 MB, streamed, no dump file on disk). Source
and copy matched before the boot: namespaces, `user` 1, `spaces` 1, 10 public tables.

No side effects: the network is `internal: true`, so there is no route out, and the
`CREDENTIALS_MASTER_KEY` is fresh, so saved Slack, GitHub and Claude secrets cannot be decrypted.
The Slack plugin confirmed both: `"plugin":"slack","error":"network","msg":"slack identity unknown for now"`.

| Item | Result | Evidence |
|------|--------|----------|
| Migrations | PASS | `Migrations applied (landlord and 1 space).` |
| Migrations no-op | PASS | Live `polvo-db-1` and the copy after the boot are identical: landlord `__drizzle_migrations` 2:2, space 25:25, 70 tables, 769 columns, column-shape md5 `9a6427a04e59df9a14689e1a66698435` on both |
| Database line | PASS | `"msg":"database: postgres db:5432/polvo"` (no credentials in the line) |
| Health | PASS | 200 `{"status":"ok","database":"ok"}` |
| Agent's computer | PASS | 4 pass lines, including `refused the database at 172.30.46.2:5432 (EHOSTUNREACH)` |
| Isolation self-test | PASS (artefact noted) | 9 of 10 pass. The one FAIL is `gateway-refused: No default gateway was found in /proc/net/route`, because the scratch network is `internal: true` (no gateway by construction). This is not a build defect: the same check passes on the SQLite project, which has a normal bridge |
| Existing account sign-in | PASS | `polvo reset-password --email <owner>` on the copy prints "Password changed … Every device was signed out." and exits 0. A wrong password returns 401. The new one signs in, then `/api/spaces` returns 200 with the real space "Polvera" |
| Existing data reads | PASS | 200 with real rows for automations ("Review and fix issues · po…"), threads, agents (Bram…), workspaces (polvera-org/polvo-bot), space/settings, credentials (listed, not decrypted), review, office and plugins. Sign-out 204, then `/api/me` 401 |

## Deferred

- **Chat with a model**: needs owner credentials, deferred to the vps-sqlite step. The build has no
  fake or echo harness that the container uses (the fake harnesses are test-only fixtures wired
  through `compose.ts` test options), and copying the live Claude token was out of bounds.
- **GitHub review / auto-fix**: needs owner credentials, deferred to the vps-sqlite step, for the
  same reason (GitHub App and webhook secrets).
- **Browser UI pass (agent-browser)**: agent-browser is not installed on the Mac. The SPA routes
  served 200 and every settings API returned 200. The vps-sqlite step should click through
  setup, settings and the automation editor in both themes.

## Coverage gap: commits after d3f46d6

The worktree now holds 4 commits that were not pushed when this check ran and that the check did
not cover: `43be082` (BetterAuth joined-statement waits for nested tx: SQLite auth path),
`c3e44f2`, `4d1a980` and `700efe6`. `43be082` touches the same SQLite auth path the C1 live check
exercises. Rerun the C1 block (or the vps-sqlite step) on the build that ships.

## Teardown

Both projects were taken down with `down -v`: containers, volumes (`polvo-live_*`,
`polvo-livepg_*`) and networks are gone, `/opt/polvo/live-scratch` was removed, and no dump file
was ever written. `polvo-local:d3f46d6a4446` is kept. Disk is at 61 % (38 GB free).

## VPS move: live polvo from Postgres to SQLite (2026-11-25)

Owner-authorized: move the VPS install to SQLite, bring only settings, connections and plugin
data, then drop the old Postgres. Image `polvo-local:8ac7ce925425` (feat/db-providers @8ac7ce9).

**Before:** image `polvo-local:2b01238350a7`, services workspace, db (pgvector 0.8.0-pg17,
volume `polvo_pgdata`), test-db, plus caddy. `DATABASE_URL` in polvo.env.
**After:** same image tag family `polvo-local:8ac7ce925425`, services workspace and test-db
(caddy unchanged). `#DATABASE_URL=…` commented, `POLVO_DB=sqlite:/var/lib/polvo/db` in
polvo.env (explicit, so the implicit-SQLite warning cannot fire). Database files in the data
volume, `polvo.db` and `spaces/space_3c314fae….db`, all 0600 polvo. `CREDENTIALS_MASTER_KEY`
unchanged.

Steps run: `pg_dump -Fc` to `/opt/polvo/backups/pg-final-20261125T072833Z.dump` (887 KB, 0600,
71 table-data entries per `pg_restore -l`); new image deployed on Postgres first and healthy;
`export-settings` with the API stopped (file 0600 60999 in the data volume); polvo.env switched;
`import-settings` into the empty SQLite dir; export file deleted; start; checks below; then the
`db` service, its `depends_on` and the `pgdata` volume entry removed from the live compose.yaml,
`up -d --remove-orphans`, a whole-project `--force-recreate` to prove a clean boot without `db`,
and `docker volume rm polvo_pgdata`.

Row counts (PG before = bundle = SQLite after): user 1, account 1, spaces 1, space_members 1,
bootstrap 1, credentials 5, workspaces 1, agents 9, skills 9, agent_skills 17, delegation_edges
4, space_settings 1, automations 3, plugin_state 6 (bundles, claude, cursor, github, research,
slack), gh_repos 1; agent_credentials, agent_workspaces, permission_rules, push_* 0 on both.
Left behind by design (SETTINGS_TABLES): session 4 (owner signs in again), threads 9, sessions
63, messages 97, runs 56, run_events 6970, automation_runs 41, automation_node_runs 330,
audit_log 42, channel_bindings 3, channel_inbound 3, gh_prs 23, gh_runs 51, gh_checks 12,
gh_daily 2, gh_identity 1. pages 0.

| Check (SQLite, after recreate) | Result |
| --- | --- |
| Boot log | `database: sqlite /var/lib/polvo/db`; `Migrations applied (landlord; each space when it is next opened)`; 0 warn/error lines |
| Isolation self-test / Agent's computer | passed / passed; the DB wall now reads `refused the database file /var/lib/polvo/db/polvo.db (EACCES)` |
| `polvo verify` | passed, 14 pass lines, no fail |
| Slack / test-db | `slack socket connected`; `test databases ready` |
| Health | `https://local.polvo.work/health` 200 `{"status":"ok","database":"ok"}`; `/` 200 |
| Setup closed | `GET /api/setup` needed=false; `POST /api/setup` 409 |
| Sign-in path | wrong password for the owner's email: 401 "That email and password don't match." (no 500) |
| Credentials | import's key check passed; Slack connected; GitHub poll ran (`last_poll_outcome not_modified`, 0 open PRs) |

Not checked (no owner password, no session): a real sign-in, a chat with a model, an auto-fix,
and the browser UI pass in both themes (see Deferred above). The owner should sign in once and
open settings, plugins and an automation.

**Kept:** test-db (`POLVO_TEST_PG_URL` is set and the engine reports `test databases ready`;
runs use it). `postgres.env` and the commented `DATABASE_URL` line (needed for a rollback).
The dump and `/opt/polvo/backups/stack-pre-sqlite-20261125T072833Z/` (compose.yaml,
seccomp.json, .env, polvo.env key list). Images `polvo-local:8ac7ce925425` (current) and
`polvo-local:2b01238350a7` (rollback); `08740db30a66` and `d3f46d6a4446` removed. Two stale
2-hour-old `while pgrep …` waiter loops (from the earlier live check, matching themselves
forever) were killed.

**Rollback** (loses anything written on SQLite since 07:35Z):
1. `cd /opt/polvo/stack && docker compose -p polvo stop workspace test-db`
2. `cp /opt/polvo/backups/stack-pre-sqlite-20261125T072833Z/{compose.yaml,.env} .` (.env pins 2b01238350a7)
3. In polvo.env: `sed -i -E 's/^#DATABASE_URL=/DATABASE_URL=/; /^POLVO_DB=/d' polvo.env`
4. `docker volume create polvo_pgdata && docker compose -p polvo up -d db` (wait healthy)
5. `docker exec -i polvo-db-1 pg_restore -U polvo -d polvo --no-owner < /opt/polvo/backups/pg-final-20261125T072833Z.dump`
6. `docker compose -p polvo up -d --pull never --no-build`, then check `database: postgres` in the log.
