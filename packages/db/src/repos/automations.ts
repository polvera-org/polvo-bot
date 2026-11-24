import {
  and,
  arrayContains,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  sql,
} from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { automationNodeRuns, automationRuns, automations } from "../schema/tenant.js";
import type { AutomationRunState, NodeState, SkipReason } from "../schema/tenant.js";
import { defined, one } from "./util.js";

/**
 * Automations (section 9): the graph as JSON, its runs and per-node state. The runner keeps
 * nothing in memory it cannot rebuild from `automation_runs` and `automation_node_runs`.
 * Automations are soft-deleted (`deleted_at`).
 */

export type Automation = typeof automations.$inferSelect;
export type AutomationRun = typeof automationRuns.$inferSelect;
export type AutomationNodeRun = typeof automationNodeRuns.$inferSelect;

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

export async function createAutomation(db: TenantDb, input: AutomationCreate): Promise<Automation> {
  return one(await db.insert(automations).values(input).returning(), "insert automations");
}

export async function getAutomation(db: TenantDb, id: string): Promise<Automation | null> {
  const [row] = await db.select().from(automations).where(eq(automations.id, id));
  return row ?? null;
}

export function listAutomations(
  db: TenantDb,
  opts: { enabledOnly?: boolean; includeDeleted?: boolean } = {},
): Promise<Automation[]> {
  return db
    .select()
    .from(automations)
    .where(
      and(
        opts.includeDeleted ? undefined : isNull(automations.deletedAt),
        opts.enabledOnly ? eq(automations.enabled, true) : undefined,
      ),
    )
    .orderBy(asc(automations.name), asc(automations.id));
}

/**
 * Installed instances of a bundled automation (contract G10): rows with a `source_instance`,
 * not deleted, of `pluginId` (and `key` when given). Ordered by instance.
 */
export function listAutomationInstances(
  db: TenantDb,
  pluginId: string,
  key?: string,
): Promise<Automation[]> {
  return db
    .select()
    .from(automations)
    .where(
      and(
        eq(automations.sourcePlugin, pluginId),
        key === undefined ? undefined : eq(automations.sourceKey, key),
        isNotNull(automations.sourceInstance),
        isNull(automations.deletedAt),
      ),
    )
    .orderBy(asc(automations.sourceKey), asc(automations.sourceInstance));
}

/**
 * The installed copy of a bundled automation, not deleted: the single copy when `instance` is
 * null, else that instance (contract G10). The unique index allows at most one.
 */
export async function findBundledCopy(
  db: TenantDb,
  pluginId: string,
  key: string,
  instance: string | null,
): Promise<Automation | null> {
  const [row] = await db
    .select()
    .from(automations)
    .where(
      and(
        eq(automations.sourcePlugin, pluginId),
        eq(automations.sourceKey, key),
        instance === null
          ? isNull(automations.sourceInstance)
          : eq(automations.sourceInstance, instance),
        isNull(automations.deletedAt),
      ),
    );
  return row ?? null;
}

/** Saving a new `graph` bumps `version` (9.6). */
export async function updateAutomation(
  db: TenantDb,
  id: string,
  patch: AutomationPatch,
): Promise<Automation | null> {
  const [row] = await db
    .update(automations)
    .set({
      ...defined(patch),
      ...(patch.graph !== undefined ? { version: sql`${automations.version} + 1` } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(automations.id, id), isNull(automations.deletedAt)))
    .returning();
  return row ?? null;
}

/**
 * Switching on clears `disabled_reason` and records who did it (`enabledBy`, null: the system);
 * switching off may record a reason.
 */
export async function setAutomationEnabled(
  db: TenantDb,
  id: string,
  enabled: boolean,
  disabledReason: string | null = null,
  enabledBy: string | null = null,
): Promise<Automation | null> {
  const [row] = await db
    .update(automations)
    .set({
      enabled,
      disabledReason: enabled ? null : disabledReason,
      ...(enabled ? { enabledBy } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(automations.id, id), isNull(automations.deletedAt)))
    .returning();
  return row ?? null;
}

/** PLG-3: switches off every enabled automation that needs `pluginId`. Returns them. */
export function disableAutomationsRequiring(
  db: TenantDb,
  pluginId: string,
  reason: string,
): Promise<Automation[]> {
  return db
    .update(automations)
    .set({ enabled: false, disabledReason: reason, updatedAt: new Date() })
    .where(
      and(
        eq(automations.enabled, true),
        isNull(automations.deletedAt),
        arrayContains(automations.requiresPlugins, [pluginId]),
      ),
    )
    .returning();
}

/** Soft delete; also switches it off. */
export async function deleteAutomation(db: TenantDb, id: string): Promise<boolean> {
  const rows = await db
    .update(automations)
    .set({ deletedAt: new Date(), enabled: false, updatedAt: new Date() })
    .where(and(eq(automations.id, id), isNull(automations.deletedAt)))
    .returning({ id: automations.id });
  return rows.length > 0;
}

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
export async function fireAutomation(
  db: TenantDb,
  input: FireInput,
): Promise<{ run: AutomationRun; created: boolean } | null> {
  const automation = await getAutomation(db, input.automationId);
  if (!automation) return null;
  const skipped = input.skip !== undefined;
  const [run] = await db
    .insert(automationRuns)
    .values({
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
      // Read in the same statement's snapshot as `graph`, so they describe exactly that copy.
      routineUpdatedBy: automation.updatedBy,
      routineEnabledBy: automation.enabledBy,
      routineHash: automation.contentHash,
      ...(skipped ? { finishedAt: new Date() } : {}),
    })
    .onConflictDoNothing({ target: [automationRuns.automationId, automationRuns.triggerKey] })
    .returning();
  if (run) {
    await db
      .update(automations)
      .set({ lastRunAt: run.createdAt, lastRunStatus: run.status })
      .where(eq(automations.id, automation.id));
    return { run, created: true };
  }
  const existing = one(
    await db
      .select()
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.automationId, automation.id),
          eq(automationRuns.triggerKey, input.triggerKey),
        ),
      ),
    "automation run by trigger key",
  );
  return { run: existing, created: false };
}

export async function getAutomationRun(db: TenantDb, id: string): Promise<AutomationRun | null> {
  const [row] = await db.select().from(automationRuns).where(eq(automationRuns.id, id));
  return row ?? null;
}

/** `advance()` holds this lock (9.3). Requires a transaction (`withTenantDbTx`). */
export async function lockAutomationRun(db: TenantDb, id: string): Promise<AutomationRun | null> {
  const [row] = await db
    .select()
    .from(automationRuns)
    .where(eq(automationRuns.id, id))
    .for("update");
  return row ?? null;
}

/** Newest first. */
export function listAutomationRuns(
  db: TenantDb,
  automationId: string,
  limit = 50,
): Promise<AutomationRun[]> {
  return db
    .select()
    .from(automationRuns)
    .where(eq(automationRuns.automationId, automationId))
    .orderBy(desc(automationRuns.createdAt), desc(automationRuns.id))
    .limit(limit);
}

/** The newest run of an automation, any state: the scheduler's "last claimed slot". */
export async function getLatestAutomationRun(
  db: TenantDb,
  automationId: string,
  opts: { triggerType?: string } = {},
): Promise<AutomationRun | null> {
  const [row] = await db
    .select()
    .from(automationRuns)
    .where(
      and(
        eq(automationRuns.automationId, automationId),
        opts.triggerType ? eq(automationRuns.triggerType, opts.triggerType) : undefined,
      ),
    )
    .orderBy(desc(automationRuns.createdAt), desc(automationRuns.id))
    .limit(1);
  return row ?? null;
}

/** Recovery and overlap checks: runs `queued` or `running`. */
export function listActiveAutomationRuns(
  db: TenantDb,
  automationId?: string,
): Promise<AutomationRun[]> {
  return db
    .select()
    .from(automationRuns)
    .where(
      and(
        inArray(automationRuns.status, ["queued", "running"]),
        automationId ? eq(automationRuns.automationId, automationId) : undefined,
      ),
    )
    .orderBy(asc(automationRuns.createdAt));
}

/** queued → running, stamps `started_at` once. Null when not queued or running. */
export async function startAutomationRun(db: TenantDb, id: string): Promise<AutomationRun | null> {
  const [row] = await db
    .update(automationRuns)
    .set({
      status: "running",
      startedAt: sql`coalesce(${automationRuns.startedAt}, now())`,
      updatedAt: sql`now()`,
    })
    .where(and(eq(automationRuns.id, id), inArray(automationRuns.status, ["queued", "running"])))
    .returning();
  return row ?? null;
}

/**
 * Closes a run (compare-and-set on queued / running) and records it on the automation.
 * Null when it was already closed.
 */
export async function finishAutomationRun(
  db: TenantDb,
  id: string,
  status: Exclude<AutomationRunState, "queued" | "running" | "skipped">,
): Promise<AutomationRun | null> {
  const [row] = await db
    .update(automationRuns)
    .set({ status, finishedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(automationRuns.id, id), inArray(automationRuns.status, ["queued", "running"])))
    .returning();
  if (row) {
    await db
      .update(automations)
      .set({ lastRunAt: row.createdAt, lastRunStatus: status })
      .where(eq(automations.id, row.automationId));
  }
  return row ?? null;
}

export async function setAutomationRunCard(
  db: TenantDb,
  id: string,
  cardMessageId: string,
): Promise<void> {
  await db
    .update(automationRuns)
    .set({ cardMessageId, updatedAt: sql`now()` })
    .where(eq(automationRuns.id, id));
}

export async function addAutomationRunCost(
  db: TenantDb,
  id: string,
  microusd: number,
): Promise<void> {
  await db
    .update(automationRuns)
    .set({
      costMicrousd: sql`${automationRuns.costMicrousd} + ${Math.round(microusd)}`,
      updatedAt: sql`now()`,
    })
    .where(eq(automationRuns.id, id));
}

/** AUTO-13: what an automation's runs cost since `since` (its daily cap). */
export async function automationSpendSince(
  db: TenantDb,
  automationId: string,
  since: Date,
): Promise<number> {
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${automationRuns.costMicrousd}), 0)` })
    .from(automationRuns)
    .where(
      and(eq(automationRuns.automationId, automationId), gte(automationRuns.createdAt, since)),
    );
  return Number(row?.total ?? 0);
}

// ── Node runs ──────────────────────────────────────────────────────────────

/** Creates `pending` rows for the given nodes; existing rows are left alone. */
export async function createNodeRuns(
  db: TenantDb,
  automationRunId: string,
  nodeIds: string[],
): Promise<void> {
  if (nodeIds.length === 0) return;
  await db
    .insert(automationNodeRuns)
    .values(nodeIds.map((nodeId) => ({ automationRunId, nodeId })))
    .onConflictDoNothing();
}

export function listNodeRuns(db: TenantDb, automationRunId: string): Promise<AutomationNodeRun[]> {
  return db
    .select()
    .from(automationNodeRuns)
    .where(eq(automationNodeRuns.automationRunId, automationRunId))
    .orderBy(asc(automationNodeRuns.createdAt), asc(automationNodeRuns.nodeId));
}

export async function getNodeRun(
  db: TenantDb,
  automationRunId: string,
  nodeId: string,
): Promise<AutomationNodeRun | null> {
  const [row] = await db
    .select()
    .from(automationNodeRuns)
    .where(
      and(
        eq(automationNodeRuns.automationRunId, automationRunId),
        eq(automationNodeRuns.nodeId, nodeId),
      ),
    );
  return row ?? null;
}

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
export async function updateNodeRun(
  db: TenantDb,
  automationRunId: string,
  nodeId: string,
  patch: NodeRunPatch,
  expect?: NodeState[],
): Promise<AutomationNodeRun | null> {
  const [row] = await db
    .update(automationNodeRuns)
    .set({ ...defined(patch), updatedAt: sql`now()` })
    .where(
      and(
        eq(automationNodeRuns.automationRunId, automationRunId),
        eq(automationNodeRuns.nodeId, nodeId),
        expect && expect.length > 0 ? inArray(automationNodeRuns.status, expect) : undefined,
      ),
    )
    .returning();
  return row ?? null;
}

/** Waiting nodes, optionally the ones waiting on one thing (`wait_kind`, `wait_ref`). */
export function listWaitingNodeRuns(
  db: TenantDb,
  on?: { waitKind: string; waitRef: string },
): Promise<AutomationNodeRun[]> {
  return db
    .select()
    .from(automationNodeRuns)
    .where(
      and(
        eq(automationNodeRuns.status, "waiting"),
        on ? eq(automationNodeRuns.waitKind, on.waitKind) : undefined,
        on ? eq(automationNodeRuns.waitRef, on.waitRef) : undefined,
      ),
    );
}

/** Pending nodes whose retry is due at `now`. */
export function listDueNodeRetries(
  db: TenantDb,
  now: Date = new Date(),
): Promise<AutomationNodeRun[]> {
  return db
    .select()
    .from(automationNodeRuns)
    .where(
      and(eq(automationNodeRuns.status, "pending"), lte(automationNodeRuns.nextAttemptAt, now)),
    )
    .orderBy(asc(automationNodeRuns.nextAttemptAt));
}

/** Recovery (9.4): node rows left `running` by a dead worker. */
export function listRunningNodeRuns(db: TenantDb): Promise<AutomationNodeRun[]> {
  return db.select().from(automationNodeRuns).where(eq(automationNodeRuns.status, "running"));
}
