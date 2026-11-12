# @polvo/db

Drizzle schemas, the Postgres pool and tenant context, migrations, and typed repositories
for polvo-bot. Layout follows dex: a landlord in `public` and one Postgres schema per space,
`space_<32 hex of the space id>`. Architecture section 11 is the spec; the direction file
adds threads.

```ts
import { createPool, migrateAll, withSpaceDb, getOrCreateAgentThread } from "@polvo/db";
import { upsertItem } from "@polvo/db/research"; // research tables, for plugin-research
```

Dependencies: `drizzle-orm`, `pg`, node builtins. Nothing else of ours.

## Schema map

**Landlord (`public`)**, `src/schema/landlord.ts`

| Table                                        | What                                                                                                          |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `user`, `session`, `account`, `verification` | BetterAuth's tables, unchanged from dex                                                                       |
| `bootstrap`                                  | Singleton claimed by the first sign-up (AUTH-1). `user_email` at claim, `owner_user_id` once created          |
| `spaces`                                     | `id`, `name`, `slug`, `schema_name`, `owner_user_id`, `timezone`, `harness_uid`, `harness_gid`, `archived_at` |
| `space_members`, `invitations`               | Kept, unused by v1 (AUTH-4)                                                                                   |
| `push_subscriptions`, `push_prefs`           | Web Push, per user (migration `0001_web_push`): one row per browser endpoint, and the per-kind switches. `src/repos/push.ts` |

The landlord baseline also creates the `vector` (pgvector) and `pgcrypto` extensions in
`public`, which is on every tenant `search_path`.

**Per space (`space_<hex>`)**, `src/schema/tenant.ts` and `src/schema/research.ts`

| Group            | Tables                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settings         | `space_settings` (singleton, caps in micro-USD)                                                                                                                                                                                                                                                                                                                             |
| Workspaces       | `workspaces`                                                                                                                                                                                                                                                                                                                                                                |
| Agents           | `agents` (soft delete), `skills`, `agent_skills` (ordered), `agent_credentials` (AGT-5), `agent_workspaces` (extra folders), `delegation_edges`                                                                                                                                                                                                                                                                 |
| Secrets, plugins | `credentials` (ciphertext only; plugin slots via `plugin_id` + `slot`), `plugin_state`                                                                                                                                                                                                                                                                                      |
| Conversation     | `threads`, `sessions`, `session_workspaces`, `messages`, `runs`, `run_events`                                                                                                                                                                                                                                                                                                                   |
| Safety           | `approvals`, `audit_log` (append-only by trigger), `spend`, `permission_rules`                                                                                                                                                                                                                                                                                              |
| Automations      | `automations` (soft delete), `automation_runs`, `automation_node_runs`                                                                                                                                                                                                                                                                                                      |
| Channels         | `channel_bindings`, `channel_inbound`                                                                                                                                                                                                                                                                                                                                       |
| Pages            | `pages`, `page_deployments`                                                                                                                                                                                                                                                                                                                                                 |
| Research         | `rs_runs`, `rs_sources`, `rs_run_sources`, `rs_items`, `rs_item_metrics`, `rs_item_texts`, `rs_embeddings` (`vector(768)`, hnsw), `rs_clusters` (hnsw), `rs_signals`, `rs_stories`, `rs_story_items`, `rs_story_sources`, `rs_source_stats`, `rs_dossiers`, `rs_dossier_days`, `rs_mkt_watchlist`, `rs_mkt_quotes`, `rs_mkt_series`, `rs_mkt_headlines`, `rs_story_tickers` |

Closed value sets (run states, end reasons, segment reasons, ...) are exported as const
arrays from `src/schema/tenant.ts` (`RUN_STATES`, `SEGMENT_REASONS`, ...). One list feeds
both the check constraint and the TypeScript type. Money is `bigint` micro-USD, read as a
JS number.

### Threads

The product's unit (direction 2): a chat. An agent has one default chat (`is_default`, unique
per agent through `threads_default_uq`) and any number of others; `origin` says how a chat
began: `owner`, `channel` (with a unique `origin_key`, `<channelId>:<conversationKey>`) or
`child` (with `parent_thread_id`, the lead's chat). A routine has one thread
(`threads.automation_id` is unique). A thread is an ordered list
of segments; a segment is one session (`sessions.thread_id`, `segment_index`,
`started_reason` = `first | new | clear | compact | workspace_changed`, optional
`summary`). Delegated children are sessions without a thread.

Everything in a transcript (messages and runs) carries a `seq` from the space's
`transcript_seq` sequence and a copy of its session's `thread_id`. A thread's transcript
is paged by `(thread_id, seq)` across all segments with one indexed query, newest first,
so an "infinite" thread opens fast. `/clear` moves `threads.cleared_before` to a fresh
seq, hiding everything older without deleting it.

| Function                                                                             | Does                                                               |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `getOrCreateDefaultThread(db, agentId)` (alias `getOrCreateAgentThread`) / `getOrCreateRoutineThread(db, automationId)` | The default chat / the routine's thread, race-safe |
| `createThread(db, { agentId, origin, title?, originKey?, parentThreadId? })`         | Another chat of the agent                                          |
| `getDefaultThread` (= `getThreadByAgent`), `getThreadByOriginKey`                    | The default chat; the chat a channel conversation made             |
| `listAgentThreads(db, agentId, { archived, children, before, limit })`               | One agent's chats, newest activity first, keyset paged             |
| `countOtherThreads`, `archiveAgentThreads`, `latestChannelBindingOfThread`          | Sidebar count, archive on agent delete, where to answer            |
| `listThreads(db, { limit, after, all })`                                             | Sidebar: per agent the default chat and the 5 newest others (not archived, not children), plus routines; `all` lists every thread |
| `pageThread(db, threadId, { before, limit })`                                        | `{ items, nextBefore, segments }`, items oldest first              |
| `ensureCurrentSegment(db, threadId)`                                                 | The open segment, or a `first` one; concurrent callers get one     |
| `startSegment(db, threadId, { reason, summary?, workspaceId? })`                     | Ends the open segment, opens the next, in one statement            |
| `newSegment`, `clearThread`                                                          | A new segment (reason `new`, internal), `/clear`                 |
| `markThreadRead`, `setThreadState`, `recordThreadActivity`                           | Unread, presence, preview                                          |

`appendMessage` updates the thread's preview, activity time and unread count by itself.

### Orchestration

`children` holds the chats a lead started with `spawn` (kind, task, state, grants, the latest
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
change inside `withTenantDbTx` to make the move atomic with it. `moveQueuedMessages(db, from, to)`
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

## Tenant context

All tenant SQL runs on a client whose `search_path` is pinned to one space. The active
space lives in AsyncLocalStorage (`src/tenant.ts`, ported from dex):

```ts
// Code that holds a space (engine, automations, background jobs):
await withSpaceDb(ctx, (db) => listAgents(db));
await withSpaceTx(ctx, async (db) => {
  /* several repos, one transaction */
});

// A request: enter an empty context before the first await, fill it once the space resolves.
const live = enterEmptyTenant(); // in the first hook
setTenant(tenantFor(spaceId)); // after auth
await withTenantDb((db) => listAgents(db));
```

- With no context, `withTenantDb`, `withTenantDbTx`, `q` throw `TenantContextError`.
- The schema name is validated against `^space_[0-9a-f]{32}$` before any connection is taken.
- Every client is released with `ROLLBACK; RESET search_path`; a pg error or a broken
  connection destroys it instead.
- Landlord code uses `withLandlordDb` / `withLandlordDbTx` / `landlordQ` and never touches
  the context.

## Running migrations

```sh
DATABASE_URL=postgres://... pnpm --filter @polvo/db db:migrate
```

From an empty database to current in one command: the landlord, then every space in
`spaces` (archived ones too). Each runs under a Postgres advisory lock, so concurrent boots
serialize. Re-running changes nothing. At boot, `apps/api` calls `migrateAll(url)` before it
listens; a failing space stops the boot with `SpaceMigrationError` naming it.

`provisionSpace(input, seed?)` creates a space: the row and owner membership in one
transaction, then the schema migrated, with `space_settings` and the optional seed. If the
schema step fails the row is removed.

## Adding a table or column

1. Edit `src/schema/tenant.ts` (per space), `src/schema/research.ts` (research) or
   `src/schema/landlord.ts`. Keep each file free of imports from the others (drizzle-kit
   loads them on their own; it also cannot follow `.js` imports between schema files).
2. `pnpm --filter @polvo/db db:generate`. Tenant SQL is post-processed to drop `"public".`
   qualifiers so references resolve through `search_path`.
3. For SQL drizzle cannot express (triggers, functions), add
   `pnpm exec drizzle-kit generate --config=drizzle-tenant.config.ts --custom --name=<name>`
   and write it by hand. Objects are created unqualified, so they land in the space schema.
4. Add the repository functions and a test. Never edit a migration that has shipped.

Plugins do not own migrations in v1: every bundled plugin's tables are in the tenant
folder (architecture 11.4).

## Repository conventions

- Plain functions in `src/repos/`, first argument a tenant handle (`TenantDb`) or a
  landlord handle (`LandlordDb`). The caller chooses the scope and the transaction; a repo
  never opens its own.
- Single statements where possible. Functions that need several statements to be atomic
  say "call inside `withTenantDbTx`" (for example `setAgentSkills`).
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
- Rows come back as Drizzle's inferred types (`Agent`, `Session`, `Run`, ...). Mapping to
  DTOs belongs to `apps/api`.
- Credentials: read paths return `CredentialMeta` without ciphertext;
  `getCredentialSecret` is for the engine's secrets module only.
- Unexpected unique violations surface as pg errors; `isUniqueViolation(err, name)` tells
  them apart.

## Tests

```sh
docker exec polvo-pg createdb -U polvo polvo_db   # once
TEST_DATABASE_URL=postgres://polvo:polvo@127.0.0.1:5440/polvo_db pnpm --filter @polvo/db test
```

Only `TEST_DATABASE_URL` is read, and the `polvo` database is refused. Without it the DB
suites are skipped and say so. Each file creates spaces with random ids and drops them
afterwards; the migration suite creates and drops a throwaway `<db>_mig_<hex>` database to
start from empty. Files are safe to run in parallel with each other and with other steps
using other databases.
