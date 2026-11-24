import { randomUUID } from "node:crypto";

import { arr, bool, json, nullable, ts } from "../codec.js";
import type { Db } from "../db.js";
import type { AutomationRunState, NodeState, SkipReason } from "../schema/tenant.js";
import { spaceFn } from "../scope.js";
import { sql } from "../sql.js";
import { now, num, table, where } from "./table.js";
import { one } from "./util.js";

/**
 * Automations (section 9): the graph as JSON, its runs and per-node state. The runner keeps
 * nothing in memory it cannot rebuild from `automation_runs` and `automation_node_runs`.
 * Automations are soft-deleted (`deleted_at`).
 */

export interface Automation {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  graph: unknown;
  version: number;
  triggerType: string;
  requiresPlugins: string[];
  disabledReason: string | null;
  dailyCapMicrousd: number | null;
  sourcePlugin: string | null;
  sourceKey: string | null;
  sourceVersion: string | null;
  sourceHash: string | null;
  contentHash: string | null;
  sourceInstance: string | null;
  sourceParams: unknown;
  lastRunAt: Date | null;
  lastRunStatus: string | null;
  updatedBy: string | null;
  enabledBy: string | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AutomationRun {
  id: string;
  automationId: string;
  automationVersion: number;
  graph: unknown;
  status: string;
  skipReason: string | null;
  triggerType: string;
  triggerKey: string;
  triggerPayload: unknown;
  costMicrousd: number;
  retryOf: string | null;
  cardMessageId: string | null;
  firedBy: string | null;
  routineUpdatedBy: string | null;
  routineEnabledBy: string | null;
  routineHash: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AutomationNodeRun {
  automationRunId: string;
  nodeId: string;
  status: string;
  attempt: number;
  input: unknown;
  output: unknown;
  port: string | null;
  error: string | null;
  errorReason: string | null;
  waitKind: string | null;
  waitRef: string | null;
  nextAttemptAt: Date | null;
  sessionId: string | null;
  agentRunId: string | null;
  costMicrousd: number;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const A = table<Automation>("automations", {
  id: "id",
  name: "name",
  description: "description",
  enabled: ["enabled", bool],
  graph: ["graph", json<unknown>()],
  version: "version",
  triggerType: "trigger_type",
  requiresPlugins: ["requires_plugins", arr],
  disabledReason: "disabled_reason",
  dailyCapMicrousd: ["daily_cap_microusd", nullable(num)],
  sourcePlugin: "source_plugin",
  sourceKey: "source_key",
  sourceVersion: "source_version",
  sourceHash: "source_hash",
  contentHash: "content_hash",
  sourceInstance: "source_instance",
  sourceParams: ["source_params", nullable(json<unknown>())],
  lastRunAt: ["last_run_at", nullable(ts)],
  lastRunStatus: "last_run_status",
  updatedBy: "updated_by",
  enabledBy: "enabled_by",
  deletedAt: ["deleted_at", nullable(ts)],
  createdAt: ["created_at", ts],
  updatedAt: ["updated_at", ts],
});

const R = table<AutomationRun>("automation_runs", {
  id: "id",
  automationId: "automation_id",
  automationVersion: "automation_version",
  graph: ["graph", json<unknown>()],
  status: "status",
  skipReason: "skip_reason",
  triggerType: "trigger_type",
  triggerKey: "trigger_key",
  triggerPayload: ["trigger_payload", json<unknown>()],
  costMicrousd: ["cost_microusd", num],
  retryOf: "retry_of",
  cardMessageId: "card_message_id",
  firedBy: "fired_by",
  routineUpdatedBy: "routine_updated_by",
  routineEnabledBy: "routine_enabled_by",
  routineHash: "routine_hash",
  startedAt: ["started_at", nullable(ts)],
  finishedAt: ["finished_at", nullable(ts)],
  createdAt: ["created_at", ts],
  updatedAt: ["updated_at", ts],
});

const N = table<AutomationNodeRun>("automation_node_runs", {
  automationRunId: "automation_run_id",
  nodeId: "node_id",
  status: "status",
  attempt: "attempt",
  input: ["input", nullable(json<unknown>())],
  output: ["output", nullable(json<unknown>())],
  port: "port",
  error: "error",
  errorReason: "error_reason",
  waitKind: "wait_kind",
  waitRef: "wait_ref",
  nextAttemptAt: ["next_attempt_at", nullable(ts)],
  sessionId: "session_id",
  agentRunId: "agent_run_id",
  costMicrousd: ["cost_microusd", num],
  startedAt: ["started_at", nullable(ts)],
  finishedAt: ["finished_at", nullable(ts)],
  createdAt: ["created_at", ts],
  updatedAt: ["updated_at", ts],
});

const ACTIVE = ["queued", "running"] satisfies AutomationRunState[];

export interface AutomationCreate {
  name: string;
  description?: string;
  enabled?: boolean;
  graph?: unknown;
  triggerType?: string;
  requiresPlugins?: string[];
  dailyCapMicrousd?: number | null;
  sourcePlugin?: string | null;
  sourceKey?: string | null;
  sourceVersion?: string | null;
  sourceHash?: string | null;
  contentHash?: string | null;
  /** One copy per (sourcePlugin, sourceKey, sourceInstance); null is the single copy (G10). */
  sourceInstance?: string | null;
  /** The params the instance's `$param` slots were filled from. */
  sourceParams?: Record<string, unknown> | null;
  /** The user who saved it. Null: the system. */
  updatedBy?: string | null;
  /** The user who switched it on. Null: the system, or it is off. */
  enabledBy?: string | null;
}
export type AutomationPatch = Partial<Omit<AutomationCreate, "enabled">>;

export const createAutomation = spaceFn(
  async (db: Db, input: AutomationCreate): Promise<Automation> => {
    const at = now();
    const values = A.values({ ...input, id: randomUUID(), createdAt: at, updatedAt: at }, db.kind);
    return one(
      await A.all(db, sql`INSERT INTO ${A.ref} ${values} RETURNING *`),
      "insert automations",
    );
  },
);

const getAutomationImpl = (db: Db, id: string): Promise<Automation | null> =>
  A.one(db, sql`SELECT * FROM ${A.ref} WHERE id = ${id}`);
export const getAutomation = spaceFn(getAutomationImpl);

export const listAutomations = spaceFn(
  (
    db: Db,
    opts: { enabledOnly?: boolean; includeDeleted?: boolean } = {},
  ): Promise<Automation[]> =>
    A.all(
      db,
      sql`SELECT * FROM ${A.ref}
        ${where(
          opts.includeDeleted ? undefined : sql`deleted_at IS NULL`,
          opts.enabledOnly ? sql`enabled = ${bool.enc(true, db.kind)}` : undefined,
        )}
        ORDER BY name ASC, id ASC`,
    ),
);

/**
 * Installed instances of a bundled automation (contract G10): rows with a `source_instance`,
 * not deleted, of `pluginId` (and `key` when given). Ordered by instance.
 */
export const listAutomationInstances = spaceFn(
  (db: Db, pluginId: string, key?: string): Promise<Automation[]> =>
    A.all(
      db,
      sql`SELECT * FROM ${A.ref}
        ${where(
          sql`source_plugin = ${pluginId}`,
          key === undefined ? undefined : sql`source_key = ${key}`,
          sql`source_instance IS NOT NULL`,
          sql`deleted_at IS NULL`,
        )}
        ORDER BY source_key ASC, source_instance ASC`,
    ),
);

/**
 * The installed copy of a bundled automation, not deleted: the single copy when `instance` is
 * null, else that instance (contract G10). The unique index allows at most one.
 */
export const findBundledCopy = spaceFn(
  (db: Db, pluginId: string, key: string, instance: string | null): Promise<Automation | null> =>
    A.one(
      db,
      sql`SELECT * FROM ${A.ref}
        WHERE source_plugin = ${pluginId}
          AND source_key = ${key}
          AND ${instance === null ? sql`source_instance IS NULL` : sql`source_instance = ${instance}`}
          AND deleted_at IS NULL`,
    ),
);

/** Saving a new `graph` bumps `version` (9.6). */
export const updateAutomation = spaceFn(
  (db: Db, id: string, patch: AutomationPatch): Promise<Automation | null> => {
    const set = [
      ...A.set({ ...patch, updatedAt: now() }, db.kind),
      ...(patch.graph !== undefined ? [sql`version = version + 1`] : []),
    ];
    return A.one(
      db,
      sql`UPDATE ${A.ref} SET ${sql.join(set)}
        WHERE id = ${id} AND deleted_at IS NULL RETURNING *`,
    );
  },
);

/**
 * Switching on clears `disabled_reason` and records who did it (`enabledBy`, null: the system);
 * switching off may record a reason.
 */
export const setAutomationEnabled = spaceFn(
  (
    db: Db,
    id: string,
    enabled: boolean,
    disabledReason: string | null = null,
    enabledBy: string | null = null,
  ): Promise<Automation | null> => {
    const set = A.set(
      {
        enabled,
        disabledReason: enabled ? null : disabledReason,
        ...(enabled ? { enabledBy } : {}),
        updatedAt: now(),
      },
      db.kind,
    );
    return A.one(
      db,
      sql`UPDATE ${A.ref} SET ${sql.join(set)}
        WHERE id = ${id} AND deleted_at IS NULL RETURNING *`,
    );
  },
);

/** PLG-3: switches off every enabled automation that needs `pluginId`. Returns them. */
export const disableAutomationsRequiring = spaceFn(
  (db: Db, pluginId: string, reason: string): Promise<Automation[]> => {
    const set = A.set(
      { enabled: false, disabledReason: reason, updatedAt: now() },
      db.kind,
    );
    // The one array test: `text[]` containment on Postgres, the JSON array's items on SQLite.
    const requires =
      db.kind === "pg"
        ? sql`requires_plugins @> ARRAY[${pluginId}]::text[]`
        : sql`EXISTS (SELECT 1 FROM json_each(requires_plugins) WHERE value = ${pluginId})`;
    return A.all(
      db,
      sql`UPDATE ${A.ref} SET ${sql.join(set)}
        WHERE enabled = ${bool.enc(true, db.kind)} AND deleted_at IS NULL AND ${requires}
        RETURNING *`,
    );
  },
);

/** Soft delete; also switches it off. */
export const deleteAutomation = spaceFn(async (db: Db, id: string): Promise<boolean> => {
  const at = now();
  const set = A.set({ deletedAt: at, enabled: false, updatedAt: at }, db.kind);
  const { changes } = await db.run(
    sql`UPDATE ${A.ref} SET ${sql.join(set)} WHERE id = ${id} AND deleted_at IS NULL`,
  );
  return changes > 0;
});

// ── Runs ───────────────────────────────────────────────────────────────────

export interface FireInput {
  automationId: string;
  triggerType: string;
  /** Slot ISO time, a fresh uuid for manual, `<channelId>:<externalId>` for a message. */
  triggerKey: string;
  triggerPayload?: unknown;
  /** Record the firing as skipped (missed slot, overlap, over budget) instead of queued. */
  skip?: SkipReason;
  retryOf?: string | null;
  /** Who started it by hand (Run now, Retry). None: a trigger fired it. */
  firedBy?: string | null;
}

/**
 * A trigger fired (9.5). One insert with `on conflict (automation_id, trigger_key) do
 * nothing`, so a firing happens exactly once however often it is reported (AUTO-6). The
 * run snapshots the automation's graph and version, and who had last saved and switched it on
 * (review N1). `created: false` returns the first run.
 * Null when the automation does not exist.
 */
export const fireAutomation = spaceFn(
  async (
    db: Db,
    input: FireInput,
  ): Promise<{ run: AutomationRun; created: boolean } | null> => {
    const automation = await getAutomationImpl(db, input.automationId);
    if (!automation) return null;
    const skipped = input.skip !== undefined;
    const at = now();
    const values = R.values(
      {
        id: randomUUID(),
        automationId: automation.id,
        automationVersion: automation.version,
        graph: automation.graph,
        status: skipped ? "skipped" : "queued",
        skipReason: input.skip ?? null,
        triggerType: input.triggerType,
        triggerKey: input.triggerKey,
        triggerPayload: input.triggerPayload ?? {},
        retryOf: input.retryOf ?? null,
        firedBy: input.firedBy ?? null,
        // From the same read as `graph`, so they describe exactly that copy.
        routineUpdatedBy: automation.updatedBy,
        routineEnabledBy: automation.enabledBy,
        routineHash: automation.contentHash,
        ...(skipped ? { finishedAt: at } : {}),
        createdAt: at,
        updatedAt: at,
      },
      db.kind,
    );
    const run = await R.one(
      db,
      sql`INSERT INTO ${R.ref} ${values}
        ON CONFLICT (automation_id, trigger_key) DO NOTHING RETURNING *`,
    );
    if (run) {
      await recordLastRun(db, automation.id, run.createdAt, run.status);
      return { run, created: true };
    }
    const existing = one(
      await R.all(
        db,
        sql`SELECT * FROM ${R.ref}
          WHERE automation_id = ${automation.id} AND trigger_key = ${input.triggerKey}`,
      ),
      "automation run by trigger key",
    );
    return { run: existing, created: false };
  },
);

/** `last_run_at` / `last_run_status` on the automation. */
async function recordLastRun(db: Db, automationId: string, at: Date, status: string) {
  const set = A.set({ lastRunAt: at, lastRunStatus: status }, db.kind);
  await db.run(sql`UPDATE ${A.ref} SET ${sql.join(set)} WHERE id = ${automationId}`);
}

export const getAutomationRun = spaceFn(
  (db: Db, id: string): Promise<AutomationRun | null> =>
    R.one(db, sql`SELECT * FROM ${R.ref} WHERE id = ${id}`),
);

/**
 * `advance()` holds this lock (9.3). Requires a transaction. Postgres: a row lock. SQLite: the
 * transaction already holds the file's only writer.
 */
export const lockAutomationRun = spaceFn(
  (db: Db, id: string): Promise<AutomationRun | null> =>
    R.one(
      db,
      sql`SELECT * FROM ${R.ref} WHERE id = ${id}${db.kind === "pg" ? sql` FOR UPDATE` : sql``}`,
    ),
);

/** Newest first. */
export const listAutomationRuns = spaceFn(
  (db: Db, automationId: string, limit = 50): Promise<AutomationRun[]> =>
    R.all(
      db,
      sql`SELECT * FROM ${R.ref} WHERE automation_id = ${automationId}
        ORDER BY created_at DESC, id DESC LIMIT ${limit}`,
    ),
);

/** The newest run of an automation, any state: the scheduler's "last claimed slot". */
export const getLatestAutomationRun = spaceFn(
  (
    db: Db,
    automationId: string,
    opts: { triggerType?: string } = {},
  ): Promise<AutomationRun | null> =>
    R.one(
      db,
      sql`SELECT * FROM ${R.ref}
        ${where(
          sql`automation_id = ${automationId}`,
          opts.triggerType ? sql`trigger_type = ${opts.triggerType}` : undefined,
        )}
        ORDER BY created_at DESC, id DESC LIMIT 1`,
    ),
);

/** Recovery and overlap checks: runs `queued` or `running`. */
export const listActiveAutomationRuns = spaceFn(
  (db: Db, automationId?: string): Promise<AutomationRun[]> =>
    R.all(
      db,
      sql`SELECT * FROM ${R.ref}
        ${where(
          sql`status IN ${sql.in(ACTIVE)}`,
          automationId ? sql`automation_id = ${automationId}` : undefined,
        )}
        ORDER BY created_at ASC`,
    ),
);

/** queued → running, stamps `started_at` once. Null when not queued or running. */
export const startAutomationRun = spaceFn(
  (db: Db, id: string): Promise<AutomationRun | null> => {
    const at = now();
    return R.one(
      db,
      sql`UPDATE ${R.ref}
        SET status = ${"running"},
          started_at = coalesce(started_at, ${ts.enc(at, db.kind)}),
          updated_at = ${ts.enc(at, db.kind)}
        WHERE id = ${id} AND status IN ${sql.in(ACTIVE)} RETURNING *`,
    );
  },
);

/**
 * Closes a run (compare-and-set on queued / running) and records it on the automation.
 * Null when it was already closed.
 */
export const finishAutomationRun = spaceFn(
  async (
    db: Db,
    id: string,
    status: Exclude<AutomationRunState, "queued" | "running" | "skipped">,
  ): Promise<AutomationRun | null> => {
    const at = now();
    const set = R.set({ status, finishedAt: at, updatedAt: at }, db.kind);
    const row = await R.one(
      db,
      sql`UPDATE ${R.ref} SET ${sql.join(set)}
        WHERE id = ${id} AND status IN ${sql.in(ACTIVE)} RETURNING *`,
    );
    if (row) await recordLastRun(db, row.automationId, row.createdAt, status);
    return row;
  },
);

export const setAutomationRunCard = spaceFn(
  async (db: Db, id: string, cardMessageId: string): Promise<void> => {
    const set = R.set({ cardMessageId, updatedAt: now() }, db.kind);
    await db.run(sql`UPDATE ${R.ref} SET ${sql.join(set)} WHERE id = ${id}`);
  },
);

export const addAutomationRunCost = spaceFn(
  async (db: Db, id: string, microusd: number): Promise<void> => {
    await db.run(
      sql`UPDATE ${R.ref}
        SET cost_microusd = cost_microusd + ${Math.round(microusd)},
          updated_at = ${ts.enc(now(), db.kind)}
        WHERE id = ${id}`,
    );
  },
);

/** AUTO-13: what an automation's runs cost since `since` (its daily cap). */
export const automationSpendSince = spaceFn(
  async (db: Db, automationId: string, since: Date): Promise<number> => {
    const row = await db.one<{ total: unknown }>(
      sql`SELECT coalesce(sum(cost_microusd), 0) AS total FROM ${R.ref}
        WHERE automation_id = ${automationId} AND created_at >= ${ts.enc(since, db.kind)}`,
    );
    return num.dec(row?.total ?? 0, db.kind);
  },
);

// ── Node runs ──────────────────────────────────────────────────────────────

/** Creates `pending` rows for the given nodes; existing rows are left alone. */
export const createNodeRuns = spaceFn(
  async (db: Db, automationRunId: string, nodeIds: string[]): Promise<void> => {
    if (nodeIds.length === 0) return;
    const at = ts.enc(now(), db.kind);
    const rows = nodeIds.map((nodeId) => sql`(${automationRunId}, ${nodeId}, ${at}, ${at})`);
    await db.run(
      sql`INSERT INTO ${N.ref} (automation_run_id, node_id, created_at, updated_at)
        VALUES ${sql.join(rows)} ON CONFLICT DO NOTHING`,
    );
  },
);

export const listNodeRuns = spaceFn(
  (db: Db, automationRunId: string): Promise<AutomationNodeRun[]> =>
    N.all(
      db,
      sql`SELECT * FROM ${N.ref} WHERE automation_run_id = ${automationRunId}
        ORDER BY created_at ASC, node_id ASC`,
    ),
);

export const getNodeRun = spaceFn(
  (db: Db, automationRunId: string, nodeId: string): Promise<AutomationNodeRun | null> =>
    N.one(
      db,
      sql`SELECT * FROM ${N.ref}
        WHERE automation_run_id = ${automationRunId} AND node_id = ${nodeId}`,
    ),
);

export type NodeRunPatch = Partial<{
  status: NodeState;
  attempt: number;
  input: unknown;
  output: unknown;
  port: string | null;
  error: string | null;
  errorReason: string | null;
  waitKind: string | null;
  waitRef: string | null;
  nextAttemptAt: Date | null;
  sessionId: string | null;
  agentRunId: string | null;
  costMicrousd: number;
  startedAt: Date | null;
  finishedAt: Date | null;
}>;

/**
 * Updates a node row. With `expect`, only when its status is one of those (compare-and-set);
 * null otherwise.
 */
export const updateNodeRun = spaceFn(
  (
    db: Db,
    automationRunId: string,
    nodeId: string,
    patch: NodeRunPatch,
    expect?: NodeState[],
  ): Promise<AutomationNodeRun | null> => {
    const set = N.set({ ...patch, updatedAt: now() }, db.kind);
    return N.one(
      db,
      sql`UPDATE ${N.ref} SET ${sql.join(set)}
        ${where(
          sql`automation_run_id = ${automationRunId}`,
          sql`node_id = ${nodeId}`,
          expect && expect.length > 0 ? sql`status IN ${sql.in(expect)}` : undefined,
        )}
        RETURNING *`,
    );
  },
);

/** Waiting nodes, optionally the ones waiting on one thing (`wait_kind`, `wait_ref`). */
export const listWaitingNodeRuns = spaceFn(
  (db: Db, on?: { waitKind: string; waitRef: string }): Promise<AutomationNodeRun[]> =>
    N.all(
      db,
      sql`SELECT * FROM ${N.ref}
        ${where(
          sql`status = ${"waiting"}`,
          on ? sql`wait_kind = ${on.waitKind}` : undefined,
          on ? sql`wait_ref = ${on.waitRef}` : undefined,
        )}`,
    ),
);

/** Pending nodes whose retry is due at `now`. */
export const listDueNodeRetries = spaceFn(
  (db: Db, at: Date = new Date()): Promise<AutomationNodeRun[]> =>
    N.all(
      db,
      sql`SELECT * FROM ${N.ref}
        WHERE status = ${"pending"} AND next_attempt_at <= ${ts.enc(at, db.kind)}
        ORDER BY next_attempt_at ASC`,
    ),
);

/** Recovery (9.4): node rows left `running` by a dead worker. */
export const listRunningNodeRuns = spaceFn(
  (db: Db): Promise<AutomationNodeRun[]> =>
    N.all(db, sql`SELECT * FROM ${N.ref} WHERE status = ${"running"}`),
);
