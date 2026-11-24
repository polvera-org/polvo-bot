import { asc, eq, sql } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { pluginState } from "../schema/tenant.js";
import { one } from "./util.js";

/**
 * Per-space plugin toggles, non-secret settings and the plugin's own data (the kernel's
 * PluginStateStore). `savePluginState` never touches `data`, nor `savePluginData` the rest.
 */

export type PluginStateRow = typeof pluginState.$inferSelect;

export function listPluginStates(db: TenantDb): Promise<PluginStateRow[]> {
  return db.select().from(pluginState).orderBy(asc(pluginState.pluginId));
}

export async function getPluginState(
  db: TenantDb,
  pluginId: string,
): Promise<PluginStateRow | null> {
  const [row] = await db.select().from(pluginState).where(eq(pluginState.pluginId, pluginId));
  return row ?? null;
}

/**
 * Upsert. `enabled_at` is stamped when the plugin goes from off (or absent) to on, kept while
 * it stays on, cleared when it goes off. Saving clears a recorded error.
 */
export async function savePluginState(
  db: TenantDb,
  s: { pluginId: string; enabled: boolean; config: Record<string, unknown> },
): Promise<PluginStateRow> {
  return one(
    await db
      .insert(pluginState)
      .values({ ...s, enabledAt: s.enabled ? new Date() : null })
      .onConflictDoUpdate({
        target: pluginState.pluginId,
        set: {
          enabled: s.enabled,
          config: s.config,
          error: null,
          enabledAt: s.enabled
            ? sql`case when ${pluginState.enabled} then ${pluginState.enabledAt} else now() end`
            : null,
          updatedAt: new Date(),
        },
      })
      .returning(),
    "upsert plugin_state",
  );
}

/** Records (or clears, with null) why enabling failed. Creates the row if absent. */
export async function setPluginError(
  db: TenantDb,
  pluginId: string,
  error: string | null,
): Promise<void> {
  await db
    .insert(pluginState)
    .values({ pluginId, error })
    .onConflictDoUpdate({ target: pluginState.pluginId, set: { error, updatedAt: new Date() } });
}

/** Replaces what the plugin keeps for itself (`SpaceContext.data`). Creates the row if absent. */
export async function savePluginData(
  db: TenantDb,
  pluginId: string,
  data: Record<string, unknown>,
): Promise<void> {
  await db
    .insert(pluginState)
    .values({ pluginId, data })
    .onConflictDoUpdate({ target: pluginState.pluginId, set: { data, updatedAt: new Date() } });
}
