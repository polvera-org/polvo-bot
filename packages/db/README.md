# @polvo/db

The only package that touches the database. It opens it (Postgres or SQLite), migrates it,
and exposes repositories and usecases; no handle, query, table object or driver leaves it.
Postgres layout follows ref-a: a landlord in `public` and one schema per space,
`space_<32 hex of the space id>`. SQLite: `<dir>/polvo.db` is the landlord and
`<dir>/spaces/<schema_name>.db` one file per space. SQLite is the default; Postgres is opt-in.

```ts
import { dbConfigFrom, migrateAll, openDatabase, getOrCreateDefaultThread } from "@polvo/db";
import { upsertItem } from "@polvo/db/research"; // research tables, for plugin-research
import { listGhRepos } from "@polvo/db/github"; // GitHub tables, for plugin-github
import { openTestDatabase, selectRows } from "@polvo/db/testing"; // other packages' tests only

const cfg = dbConfigFrom(process.env); // the host reads the env, never this package
if (cfg.kind === "postgres") await migrateAll(cfg.url); // SQLite migrates as it opens
openDatabase(cfg);
const thread = await getOrCreateDefaultThread(space, agentId); // space: { id, schemaName }
```

Dependencies: `@polvo/base`, `pg`, `drizzle-orm` (only its Postgres migrator, `src/pg/migrate.ts`: no Drizzle
query, schema or builder anywhere), `sqlite-vec`, `kysely` (only to hand BetterAuth the SQLite
landlord, `src/sqlite/auth.ts`), node builtins (`node:sqlite`). Nothing else of ours.

## The boundary

No SQL, driver or database handle outside this package. Other packages call its repositories and
usecases with a `SpaceRef` (`{ id, schemaName }`, from the API's guard or the engine's context);
they never see a connection. Three checks hold it, all in CI:

- **ESLint** (`eslint.config.js`, `dbBoundary`), at `error`: outside `packages/db` no import of
  `pg`, `node:sqlite`, `sqlite-vec`, `drizzle-orm` or `kysely` (static, dynamic or through
  `require`), no `sql` tag, and no string or template that starts like a SQL statement, also when
  it is kept in a variable first. In production sources (`src/` of every package) no import of
  `@polvo/db/testing` either. Inside the package each driver stays in its adapter folder
  (`src/pg`, `src/sqlite`).
- **`node scripts/db-boundary.mjs --strict`** (run by `pnpm lint:root`): only `@polvo/db` may list
  a driver or Drizzle in its `package.json`, and no source file outside it may name a driver in a
  form the import rule cannot see (`import("pg")`, `require(…)`, `createRequire(…)("node:sqlite")`).
- **`test/boundary.test.ts`**: no export of `@polvo/db`, `/github` or `/research` is, takes or
  returns a connection, query or driver object (read from the TypeScript program), and the lint
  rules catch a set of probe files.

## Configuration

This package never reads the environment; the host does, with `dbConfigFrom(env)`
(`src/config.ts`):

| Env | `DbConfig` |
| --- | --- |
| `POLVO_DB=postgres://…` (or `postgresql://`) | `{ kind: "postgres", url }` |
| `POLVO_DB=sqlite:/absolute/dir` | `{ kind: "sqlite", dir }` (a relative dir throws) |
| `DATABASE_URL` alone | Postgres (installs from before SQLite was the default) |
| neither | `{ kind: "sqlite", dir: "$POLVO_DATA_DIR/db" }`; without `POLVO_DATA_DIR`, a throw |
| both | a throw: they could name different databases |

`describeDb(cfg)` gives `sqlite <dir>` or `postgres <host>/<db>` (never credentials): the
`database` field of the API's `database opened` boot line. `implicitSqliteWarning(env, cfg)`
returns a warning when SQLite was chosen only by default but the host looks like it meant
Postgres: a `PG*` or `POSTGRES_*` variable is set, or the data folder holds files but no
`polvo.db` yet. `apps/api` logs both before it opens the
database.

## Schema map

The tables are defined by the migrations: `drizzle/landlord` and `drizzle/tenant` (Postgres),
`migrations/sqlite` (SQLite).

**Landlord (`public`)**

| Table                                        | What                                                                                                                         |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `user`, `session`, `account`, `verification` | BetterAuth's tables, unchanged from ref-a                                                                                    |
| `bootstrap`                                  | Singleton claimed by the first sign-up (AUTH-1). `user_email` at claim, `owner_user_id` once created                         |
| `spaces`                                     | `id`, `name`, `slug`, `schema_name`, `owner_user_id`, `timezone`, `harness_uid`, `harness_gid`, `archived_at`                |
| `space_members`, `invitations`               | Kept, unused by v1 (AUTH-4)                                                                                                  |
| `push_subscriptions`, `push_prefs`           | Web Push, per user (migration `0001_web_push`): one row per browser endpoint, and the per-kind switches. `src/repos/push.ts` |
| `nav_prefs`                                  | Sidebar order per user and space (migration `0002_nav_prefs`): section order, agent order and dropdown state as JSON lists; FKs to `user` and `spaces`, cascade. `src/repos/nav-prefs.ts` |
| `tab_layouts`                                | Open tabs and panes per user and space (migration `0003_tab_layouts`): one JSON document, replaced whole on every save (last write wins), with `rev` counting the saves; FKs to `user` and `spaces`, cascade. `src/repos/tab-layouts.ts` (the API validates with `tabLayoutSchema`, sets a route `bodyLimit` of about `MAX_TAB_LAYOUT_BYTES` and maps the repository's `RangeError` to 400) |

On Postgres the landlord baseline also creates the `vector` (pgvector) and `pgcrypto` extensions
in `public`, which is on every tenant `search_path`. On SQLite, `sqlite-vec` is loaded into every
connection when it opens (`src/sqlite/vec.ts`); a platform without a build of it fails there.

**Per space (`space_<hex>`)**

| Group            | Tables                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settings         | `space_settings` (singleton, caps in micro-USD)                                                                                                                                                                                                                                                                                                                             |
| Workspaces       | `workspaces`                                                                                                                                                                                                                                                                                                                                                                |
| Agents           | `agents` (soft delete), `skills`, `agent_skills` (ordered), `agent_credentials` (AGT-5), `agent_workspaces` (extra folders), `delegation_edges`                                                                                                                                                                                                                             |
| Secrets, plugins | `credentials` (ciphertext only; plugin slots via `plugin_id` + `slot`), `plugin_state`                                                                                                                                                                                                                                                                                      |
| Conversation     | `threads`, `sessions` (`base_branch`, `folders_picked_at`: the chat's own pick), `session_workspaces` (`base_branch`: the base a checkout was cut from), `session_folders` (the extra folders a chat picked, in order; tenant 0036 / space 0012), `session_work` (`tried_at`: the work watcher's last try, `seen_at`: its last read that worked; tenant 0037 / space 0013, and rows left on an ended segment moved to the folder's segment in tenant 0038 / space 0014), `messages`, `runs`, `run_events`, `run_egress` |
| Orchestration    | `children`, `review_items` |
| Review           | `review_decisions`: the Review page's decision log (#754; tenant 0054 / space 0030). One row per decision, never pruned or updated (training data for decision models): when, the entry's kind and id, the button pressed, the wait, a JSON snapshot of the entry, the owner's free-text `note` (optional), the option picked in a GitHub answer (`choice`, `answer` only) and who decided. `source` `review` rows carry the client's id (a retry lands once); `import` rows (a browser's old local log) have no entry id, action, snapshot, note or choice, and a unique index on (`decided_at`, `entry_kind`, `waited_ms`) among them makes the import idempotent. `src/repos/review-decisions.ts`: `recordReviewDecisions` (all or none, `{ created, kept }`), `listReviewDecisions` (a window, without the snapshot, the note and the choice) |
| Safety           | `approvals`, `audit_log` (append-only by trigger), `spend`, `permission_rules` |
| Automations      | `automations` (soft delete), `automation_runs`, `automation_node_runs` |
| Channels         | `channel_bindings`, `channel_inbound` |
| GitHub           | `gh_repos`, `gh_prs`, `gh_runs`, `gh_daily`, `gh_identity`, `gh_checks`, `gh_questions` |
| Research         | `rs_runs`, `rs_sources`, `rs_run_sources`, `rs_items`, `rs_item_metrics`, `rs_item_texts`, `rs_embeddings` (`vector(768)`, hnsw), `rs_clusters` (hnsw), `rs_signals`, `rs_stories`, `rs_story_items`, `rs_story_sources`, `rs_source_stats`, `rs_dossiers`, `rs_dossier_days`, `rs_mkt_watchlist`, `rs_mkt_quotes`, `rs_mkt_series`, `rs_mkt_headlines`, `rs_story_tickers` |

Closed value sets (run states, end reasons, segment reasons, ...) are exported as const
arrays from `src/types.ts` (`RUN_STATES`, `SEGMENT_REASONS`, ...; GitHub's `GH_*` from
`src/github-types.ts`) and enforced by check constraints in the migrations: a new value
changes both. Money is `bigint` micro-USD, read as a JS number.

### Threads

The product's unit (direction 2): a chat. An agent has one default chat (`is_default`, unique
per agent through `threads_default_uq`) and any number of others; `origin` says how a chat
began: `owner`, `channel` (with a unique `origin_key`, `<channelId>:<conversationKey>`) or
`child` (with `parent_thread_id`, the lead's chat). `protected_by` says who keeps a chat from
being deleted: `default` (every default chat), a plugin id (a chat the plugin made, Slack's
direct message), or null. A routine has one thread
(`threads.automation_id` is unique). A thread is an ordered list
of segments; a segment is one session (`sessions.thread_id`, `segment_index`,
`started_reason` = `first | new | clear | compact | workspace_changed`, optional
`summary`). Delegated children are sessions without a thread.

Everything in a transcript (messages and runs) carries a `seq` from the space's
`transcript_seq` sequence and a copy of its session's `thread_id`. A thread's transcript
is paged by `(thread_id, seq)` across all segments with one indexed query, newest first,
so an "infinite" thread opens fast. `/clear` moves `threads.cleared_before` to a fresh
seq, hiding everything older without deleting it.

| Function                                                                                                                | Does                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `getOrCreateDefaultThread(db, agentId)` (alias `getOrCreateAgentThread`) / `getOrCreateRoutineThread(db, automationId)` | The default chat / the routine's thread, race-safe                                                                                |
| `createThread(db, { agentId, origin, title?, originKey?, parentThreadId? })`                                            | Another chat of the agent                                                                                                         |
| `getDefaultThread` (= `getThreadByAgent`), `getThreadByOriginKey`                                                       | The default chat; the chat a channel conversation made                                                                            |
| `listAgentThreads(db, agentId, { archived, children, before, limit })`                                                  | One agent's chats, newest activity first, keyset paged                                                                            |
| `countOtherThreads`, `archiveAgentThreads`, `latestChannelBindingOfThread`                                              | Sidebar count, archive on agent delete, where to answer                                                                           |
| `listThreads(db, { limit, after, all })`                                                                                | Sidebar: per agent the default chat and the 5 newest others (not archived, not children), plus routines; `all` lists every thread |
| `pageThread(db, threadId, { before, limit })`                                                                           | `{ items, nextBefore, segments }`, items oldest first                                                                             |
| `ensureCurrentSegment(db, threadId)`                                                                                    | The open segment, or a `first` one; concurrent callers get one                                                                    |
| `startSegment(db, threadId, { reason, summary?, workspaceId? })`                                                        | Ends the open segment, opens the next, in one statement                                                                           |
| `newSegment`, `clearThread`                                                                                             | A new segment (reason `new`, internal), `/clear`                                                                                  |
| `markThreadRead`, `setThreadState`, `recordThreadActivity`                                                              | Unread, presence, preview                                                                                                         |
| `deleteChatThread(space, threadId, guard)` (usecase)                                                                    | Deletes a chat, the closed child chats under it and their helper sessions in one transaction, after `guard` saw the facts; the runs' cost moves to `spend` (`deleted_chat`) |

`appendMessage` updates the thread's preview, activity time and unread count by itself.

### Orchestration

`children` holds the chats a lead started with `spawn` (kind, task, state, grants, `pr_number`: the pull request it was started for, the latest
`report` and whether it was delivered); `review_items` is the owner's review queue (at most
one `open` or `approved` item per child and kind). Repositories: `src/repos/orchestration.ts`
(`createChild`, `setChildState` with a `from` guard, `storeChildReport`,
`markChildrenDelivered`, which marks a row only while its `reported_at` is the one read,
`countLiveChildren`, ...) and `src/repos/review.ts` (`createReviewItem`, `setReviewState`
with a `from` guard, ...). The closed sets (`THREAD_ORIGINS`, `CHILD_STATES`, ...) are mirrored
in `@polvo/shared` (`orchestration.ts`); a test compares them.

When a segment starts (`startSegment`, `newSegment`, `clearThread`, and `ensureCurrentSegment`
after a segment ended), messages still `queued` in the previous segment move to the new one with
a fresh `seq`, in their order: they show after the divider and survive `/clear`. Call the segment
change inside the same transaction (`inSpaceTx`) to make the move atomic with it. `moveQueuedMessages(db, from, to)`
does the same for sessions outside a thread.

`ensureCurrentSegment` is race-safe across connections: the insert happens only while the thread
has no current segment, under the thread row's lock, so callers at once all get the same segment.

### Additions for the engine (step `engine-gaps`, migration `0002_engine_gaps`)

| Where                                        | What                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `permission_rules`                           | Allow rules of the `permission` tool: `scope` (`agent` / `workspace`), `agent_id` or `workspace_id`, `tool_name`, `pattern`, `created_by`, `created_at`. Unique per (scope, agent, workspace, tool, pattern). `listPermissionRules`, `addPermissionRule` (idempotent, `{ rule, created }`), `removePermissionRule` |
| `runs.origin`, `approvals.origin`            | Nullable origin kind (`ORIGIN_KINDS`). `createRun({ origin })`, `createApproval({ origin })`                                                                                                                                                                                                                       |
| `runs.harness_command`                       | The binary of the harness process whose pid is `runs.pid`. `setRunProcess(db, id, { pid, command })`, only while the run is active                                                                                                                                                                                 |
| `setRunHarness(db, id, { harness, model? })` | Sets the harness after insert, only while the run is `queued`                                                                                                                                                                                                                                                      |
| `checkpointRunUsage`                         | Writes only to an active (`queued` / `running`) run                                                                                                                                                                                                                                                                |
| `channel_bindings.place_id`                  | Where replies go. `bindChannel({ placeId? })` (a re-bind without one keeps it), `setChannelPlace(db, channelId, conversationKey, placeId)`                                                                                                                                                                         |
| `spend.agent_id`                             | `recordSpend({ agentId? })`; `agentSpendSince(db, agentId, since, { includeSpend: true })` adds the agent's spend rows to its run costs                                                                                                                                                                            |
| `decideApproval`                             | Also returns `expiredNow`: true only for the call that expired the row                                                                                                                                                                                                                                             |
| `AUTHOR_KINDS`                               | Adds `agent` (a message an agent posts outside a run, such as a digest)                                                                                                                                                                                                                                            |

### Voice calls (tenant `0030_voice`, SQLite space `0006_voice`)

| Where | What |
| --- | --- |
| `agents.character_style`, `character_look`, `voice_id` | The agent's character style id, its stored look (`jsonb` / `TEXT`, the style's own JSON) and its ElevenLabs voice id. Null: the `silhouette` style, the look from the seed, the Voice calls plugin's default voice. The app no longer writes a style; rows saved as `polvo`, `dither` or a style the build does not have keep the stored id and look, unread, and are drawn as `silhouette` |
| `sessions.kind` | Adds `call` (`SESSION_KINDS`): a voice call's session, outside any thread, harness label `polvo-voice`. Its lines are its messages; work handed off from it are child sessions (`parent_session_id`, `root_session_id`) |
| `spend.kind` | Adds `voice` (`SPEND_KINDS`): a call's fast-model turns and lookups |
| `listCallSessions(db, { agentId?, before?, beforeId?, limit? })` | The Calls list, newest first, each row with its first line and task count, paged by `(created_at, id)` |
| `readCallSession(space, id)`, `deleteCallSession(space, id, guard)` (usecases) | One call with its lines and the sessions under it; deletes a call and its sessions, runs and approvals in one transaction after `guard` saw the facts |
| `listSessionTree`, `endSession`, `endOpenCallSessions`, `listCallSessionsWithout` | A session and every session under it; end one; at start-up end every open call and find calls never written up (an indexed key probe over the last week's calls) |
| `getMessageByKey`, `listUncarriedCallMessages` | A message by its idempotency key; a chat's `call` cards with `carried: false`, oldest first |

Both migrations change a check constraint. On SQLite that rebuilds `spend` and `sessions` under
their own names, with their rows and indexes kept (see the migrator below).

## Connections

Repositories are written once against the `Db` port (`src/db.ts`: `all`, `one`, `run`, `lock`)
and our own `sql` tag (`src/sql.ts`): every value is a bound parameter, `sql.id(name)` is the only
way to put in an identifier (validated and quoted), and there is no raw escape. It renders `$1`
for Postgres and `?` for SQLite. Values cross through codecs (`src/codec.ts`): Postgres keeps its
native types; SQLite stores timestamps as ISO-8601 UTC text with milliseconds, booleans as 0/1,
JSON and arrays as JSON text. Where the dialects differ, a repository branches on `db.kind`
(`"pg"` or `"sqlite"`). `src/scope.ts` gives repositories a connection on the open backend:

- `onSpace(space, fn)` / `inSpaceTx(space, fn)`: one connection (one transaction) on a space.
- `onLandlord(fn)` / `inLandlordTx(fn)`: the same on the landlord.

The index exports each repository in its public form, `(space, …)` for space tables and `(…)`
for the landlord (`spaceFns`, `spaceTxFns`, `landlordFns` in `src/scope.ts`); usecases
(`src/usecases/`) run several repository calls in one transaction. Inside this package code
calls the `(db, …)` forms directly.

Inside a transaction callback, use only the `db` it hands you (and `(db, …)` functions). A
public `(space, …)` function called there behaves differently per backend: SQLite joins the
transaction, Postgres takes a second connection outside it, which can wait on the outer
transaction's row locks until `idle_in_transaction_session_timeout` ends it.

Postgres (`src/pg/`): the space's schema name is validated against `^space_[0-9a-f]{32}$`
before any connection is taken, then pinned with `SET search_path` (in a transaction,
`set_config(…, true)`). Every client is released with `ROLLBACK; RESET search_path`; a pg
error or a broken connection destroys it instead. SQLite (`src/sqlite/`): one connection per
file, a FIFO mutex per file for transactions, files created `0600`; sqlite-vec is required.
A nested transaction is a savepoint with a unique name, and sibling nested transactions run one
after the other. A space file is created only by `migrateSpace` (provisioning): any other use of a
space without a file (purged, or never provisioned) throws `SpaceNotFoundError`
(`code: "space_not_found"`), as Postgres fails on the missing schema. BetterAuth gets a Kysely
instance over the landlord connection whose statements queue on the landlord's mutex and whose
transactions are landlord transactions (`src/sqlite/auth.ts`), so an auth write never lands in,
or rolls back with, an unrelated polvo transaction.

One polvo process per SQLite directory: `polvo.db.lock` is a small SQLite database in which the
process holds a write lock for its lifetime. The kernel drops it when the process dies (crash,
`kill -9`, OOM), so a restart never finds a stale lock; a second process gets
`DatabaseLockedError` (`code: "database_locked"`, with the holder's pid when readable). The file
stays in the directory and is never deleted. Any other file there (a plain-text pid file of an
unreleased earlier build included) fails with `LockFileInvalidError`
(`code: "lock_file_invalid"`): delete it once no polvo process runs.

## Running migrations

At boot `apps/api` migrates before it listens (`polvo migrate` does the same by hand). Re-running
changes nothing.

- **Postgres**: from an empty database to current, the landlord, then every space in `spaces`
  (archived ones too), each under an advisory lock, so concurrent boots serialize. A failing space
  stops the boot with `SpaceMigrationError` naming it. Drizzle's migrator applies
  `drizzle/{landlord,tenant}` and its journals; that is all of Drizzle this package uses. Without
  the API: `pnpm --filter @polvo/db db:migrate`, which reads `POLVO_DB` or `DATABASE_URL` like
  the API (`dbConfigFrom`). Unexpected server notices go to the `logger` passed in
  `migrateAll(url, { logger })`.
- **SQLite**: `polvo.db` at open; each space file when it is next opened, or when it is created
  (`migrateSpace`). Each file's version is its `user_version`. Pending files run with foreign
  keys off (`PRAGMA foreign_keys`, restored after), each in its own transaction, so a file may
  rebuild a table that others reference (`src/sqlite/migrate.ts`):
  - before the first pending file, `PRAGMA foreign_key_check` must find nothing. A database that
    already holds a row breaking a foreign key is refused: no file runs, the version and pragmas
    stay as they were, and the error names the file, the count and the first row;
  - after each file, the same check runs inside its transaction; a file that leaves a broken row is
    rolled back and the open fails with `sqlite migration <file> failed`.

  **When the open is refused** with `sqlite database already has N row(s) that break a foreign
  key (first: <table> rowid <n> → <parent>), so no migration was run`: take a backup first
  (`polvo backup` on an install), stop polvo, list the rows with
  `sqlite3 <file> 'PRAGMA foreign_key_check'` on the file the message names, fix or delete them,
  and start again. The refusal itself changed nothing. A space file is migrated when the space is
  next opened, so the refusal can come at boot (for `polvo.db`) or when that space opens.

`provisionSpace(input)` creates a space: the row and owner membership in one transaction,
then the schema (or file) migrated, with `space_settings`. If that step fails the row is
removed.

## Settings export and import

`exportSettings()` reads the settings of the open database into a bundle (`polvo-settings`,
version 1, plain JSON); `importSettings(bundle)` writes one into an empty instance. Either
backend on either side: Postgres to SQLite and back. The host commands are `polvo
export-settings <file>` and `polvo import-settings <file>` (apps/api, `src/ops/cli.ts`).

- What moves: users, their BetterAuth `account` rows (password hashes: sign-in keeps working),
  spaces and members, the first-run claim, push preferences and subscriptions; per space its
  settings, agents, skills, credentials, workspaces, automations (not their runs), plugin state,
  permission rules, watched GitHub repositories (poll cache reset) and the market watchlist.
  `SETTINGS_TABLES` lists every table, with the reason for each one left out: chats, runs,
  transcripts, approvals, spend, GitHub loop state, research data, sessions, invitations and the
  audit log.
- Values: timestamps as ISO-8601 UTC with milliseconds, JSON and arrays as JSON text, booleans as
  0/1, bytes as `{ "$base64": "…" }`. Each side converts from and to its own column types, read
  from the database (Postgres `information_schema`, SQLite `pragma_table_info`).
- Ids are kept, so every reference holds. Credential ciphertext is kept as it is: the importing
  instance needs the same `CREDENTIALS_MASTER_KEY`. `verifyCredential` (the host passes one) opens
  one credential before anything is written and fails with `credentials_key_mismatch`.
- The target must have no user and no space (`target_not_empty`). The landlord is written in one
  transaction, then each space (storage, then its rows in one transaction); any failure purges
  what was written (`purgeInstance`), so the instance is empty again.
- Errors are `SettingsTransferError` with a `code` (`unclassified_table`, `unsupported_column`,
  `bundle_invalid`, `bundle_incompatible`, `target_not_empty`, `credentials_key_mismatch`,
  `import_failed`) and the driver's error as `cause`.
- The file holds password hashes and encrypted secrets: the CLI writes it 0600 and never
  overwrites one.

## SQLite backup and restore

`backupSqlite(dir, dest)` (`src/sqlite/backup.ts`) copies a SQLite directory into the new folder
`dest`: `polvo.db`, every `spaces/<schema>.db` and `manifest.json` (`polvo-sqlite-backup/1`, each
file's schema version and size). Each file is an online copy (`VACUUM INTO` through a read-only
connection: no lockfile, the server keeps writing), checked with `PRAGMA integrity_check` and put
in rollback-journal mode, so it is one file. Consistent per file, not across files. Folders 0700,
files 0600.

`restoreSqlite(src, dir)` takes the directory's lockfile (`DatabaseLockedError` while a server
holds it), reads the manifest as untrusted input (known names only, each once, plain files),
refuses a schema newer than this code's (`latestSqliteVersion`), copies and checks every file into
`<dir>.restore-<time>`, then renames `dir` to `<dir>.before-restore-<time>` and the new folder into
its place. A failure before the swap removes the staging folder and leaves `dir` as it was.
`sqliteUserCount(dir)` reads the account count without the lock.

Errors are `SqliteBackupError` with a `code` (`source_missing`, `target_exists`, `copy_failed`,
`integrity_failed`, `manifest_invalid`, `schema_newer`) and the driver's error as `cause`. The
host commands are `polvo db-backup <dir>`, `polvo db-restore <dir>` and `polvo db-user-count`
(apps/api, `src/ops/cli.ts`); `polvo backup` and `polvo restore` of the workspace install run them
(deploy/workspace/README.md, "Backup and restore").

## Adding a table or column

1. Postgres: write the SQL by hand in a new `drizzle/tenant/<nnnn>_<name>.sql` (or
   `drizzle/landlord/`) and add its entry to that folder's `meta/_journal.json`. Objects are
   created unqualified, so they land in the space schema through `search_path`.
2. SQLite: the same change in a new `migrations/sqlite/{landlord,space}/<nnnn>_<name>.sql`.
3. A new closed value set goes in `src/types.ts` and in the check constraint of both.
4. Add the repository functions and a test (`POLVO_TEST_DB=sqlite` runs them on SQLite).
   Never edit a migration that has shipped.
5. Classify a new table in `SETTINGS_TABLES` (`src/usecases/settings-tables.ts`): exported (settings
   that move with `polvo export-settings`, in insert order) or excluded, with the reason.
   `test/settings.test.ts` and the export itself fail on a table that is neither.

Plugins do not own migrations in v1: every bundled plugin's tables are in the tenant
folder (architecture 11.4).

## Repository conventions

- Plain functions in `src/repos/`, first argument a `Db`. The caller (the index's public
  form, or a usecase) chooses the scope and the transaction; a repo never opens its own.
- Single statements where possible. Functions that need several statements to be atomic
  are called from a usecase inside `inSpaceTx` (for example `setAgentSkills`).
- Row mapping (`src/repos/rows.ts`): a table spec per row type, the app clock `now()` for
  every timestamp a repository writes (monotonic, so rows written back to back keep their
  order), `newId()` for every key.
- Expected conflicts do not throw: `createRun` returns `busy` or `duplicate`,
  `appendMessage` with an idempotency key returns the first message, `fireAutomation`
  returns the first run, `claimInbound` returns false. They use `ON CONFLICT DO NOTHING`,
  so they are safe inside a transaction.
- State changes that race are compare-and-set in the `WHERE` clause and return `null` (or
  `changed: false`) when they lost: `decideApproval`, `consumeApproval`, `finishRun`,
  `finishAutomationRun`, `settleQueuedMessage`, `updateNodeRun(..., expect)`.
- Queries on one handle run one after another, never with `Promise.all` over one client (pg
  warns, and a later pg refuses). Parallel work takes a handle each.
- Patches ignore `undefined` keys; pass `null` to clear a field.
- Rows come back as the repositories' own types (`Agent`, `Session`, `Run`, ...). Mapping to
  DTOs belongs to `apps/api`.
- Credentials: read paths return `CredentialMeta` without ciphertext;
  `getCredentialSecret` is for the engine's secrets module only.
- Unexpected unique violations surface as driver errors; `isUniqueViolation(err, name)`
  tells them apart on both backends (`src/errors.ts`).

## Tests

One switch for every database suite in the repository, `POLVO_TEST_DB` (`vitest.shared.ts`):

```sh
# SQLite: a fresh directory under the temp dir per test file; no server, nothing to set up
POLVO_TEST_DB=sqlite pnpm --filter @polvo/db test

# Postgres (unset or pg): the scratch database TEST_DATABASE_URL names
docker exec polvo-pg createdb -U polvo polvo_db   # once
TEST_DATABASE_URL=postgres://polvo:polvo@127.0.0.1:5440/polvo_db pnpm --filter @polvo/db test
```

On Postgres only `TEST_DATABASE_URL` (else `POLVO_TEST_DATABASE_URL`) is read, never
`DATABASE_URL`, and the `polvo` database is refused. Without it the suites skip and say so
(`POLVO_REQUIRE_TEST_DB=1` makes that a failure). Each file creates spaces with random ids and
drops them afterwards; the migration suite creates and drops a throwaway `<db>_mig_<hex>` database
to start from empty. Files are safe to run in parallel with each other and with other steps using
other databases. Suites that test Postgres itself (its migrations, pool, pgvector, the
test-database server) skip on SQLite with `describe.skipIf(pgOnly)`; everything else runs on both,
and CI runs both.

Two tests guard the schema:

- `test/parity.test.ts` (on the Postgres leg) migrates a throwaway Postgres and a fresh SQLite
  directory and compares tables, columns, nullability, keys, foreign keys with their `ON DELETE`,
  unique constraints, indexes and check names. A change to one backend's migrations without the
  other fails it.
- `test/settings.test.ts` fails when a table is in neither list of `SETTINGS_TABLES`, or the list
  names a table that is gone; it also runs an export and import round trip, Postgres to SQLite and
  back.

Other packages' tests use `@polvo/db/testing` (tests only: the lint refuses it in `src/`):
`openTestDatabase(cfg)` (throwaway spaces and users, dropped by `close()`), fixture rows by table
and column (`insertRow`, `updateRows`, `deleteRows`, `selectRows`, `countRows`), `hideTable`,
`listSpaceStorage`, `dumpRows`, and whole test databases (`createDatabase`, `dropDatabase`, …).
They never open a connection.
