import { bool, json, ts } from "../codec.js";
import type { Db } from "../db.js";
import { spaceFn } from "../scope.js";
import { sql } from "../sql.js";
import type { Dialect } from "../sql.js";
import { at, atN, flag, insertValues, parsed, strN } from "./sql-write.js";
import type { Raw } from "./sql-write.js";
import { one } from "./util.js";

/**
 * Per-space plugin toggles, non-secret settings and the plugin's own data (the kernel's
 * PluginStateStore). `savePluginState` never touches `data`, nor `savePluginData` the rest.
 */

export interface PluginStateRow {
  pluginId: string;
  enabled: boolean;
  config: unknown;
  error: string | null;
  enabledAt: Date | null;
  data: unknown;
  createdAt: Date;
  updatedAt: Date;
}

const toState = (r: Raw, d: Dialect): PluginStateRow => ({
  pluginId: r.plugin_id as string,
  enabled: flag(r.enabled),
  config: parsed(r.config, d),
  error: strN(r.error),
  enabledAt: atN(r.enabled_at),
  data: parsed(r.data, d),
  createdAt: at(r.created_at),
  updatedAt: at(r.updated_at),
});

async function listPluginStatesImpl(db: Db): Promise<PluginStateRow[]> {
  return (await db.all(sql`SELECT * FROM plugin_state ORDER BY plugin_id`)).map((r) => toState(r, db.kind));
}

async function getPluginStateImpl(db: Db, pluginId: string): Promise<PluginStateRow | null> {
  const row = await db.one(sql`SELECT * FROM plugin_state WHERE plugin_id = ${pluginId}`);
  return row ? toState(row, db.kind) : null;
}

/**
 * Upsert. `enabled_at` is stamped when the plugin goes from off (or absent) to on, kept while
 * it stays on, cleared when it goes off. Saving clears a recorded error.
 */
async function savePluginStateImpl(
  db: Db,
  s: { pluginId: string; enabled: boolean; config: Record<string, unknown> },
): Promise<PluginStateRow> {
  const t = ts.enc(new Date(), db.kind);
  const values = insertValues({
    plugin_id: s.pluginId,
    enabled: bool.enc(s.enabled, db.kind),
    config: json().enc(s.config, db.kind),
    enabled_at: s.enabled ? t : null,
    created_at: t,
    updated_at: t,
  });
  const enabledAt = s.enabled
    ? sql`CASE WHEN plugin_state.enabled THEN plugin_state.enabled_at ELSE ${t} END`
    : sql`NULL`;
  return toState(
    one(
      await db.all(
        sql`INSERT INTO plugin_state ${values} ON CONFLICT (plugin_id) DO UPDATE SET
              enabled = excluded.enabled, config = excluded.config, error = NULL,
              enabled_at = ${enabledAt}, updated_at = excluded.updated_at
            RETURNING *`,
      ),
      "upsert plugin_state",
    ),
    db.kind,
  );
}

/** Upserts one column of the plugin's row, creating the row if absent. */
async function upsertColumn(db: Db, pluginId: string, col: "error" | "data", v: unknown) {
  const t = ts.enc(new Date(), db.kind);
  const values = insertValues({ plugin_id: pluginId, [col]: v, created_at: t, updated_at: t });
  await db.run(
    sql`INSERT INTO plugin_state ${values} ON CONFLICT (plugin_id) DO UPDATE SET
          ${sql.id(col)} = excluded.${sql.id(col)}, updated_at = excluded.updated_at`,
  );
}

/** Records (or clears, with null) why enabling failed. Creates the row if absent. */
async function setPluginErrorImpl(db: Db, pluginId: string, error: string | null): Promise<void> {
  await upsertColumn(db, pluginId, "error", error);
}

/** Replaces what the plugin keeps for itself (`SpaceContext.data`). Creates the row if absent. */
async function savePluginDataImpl(
  db: Db,
  pluginId: string,
  data: Record<string, unknown>,
): Promise<void> {
  await upsertColumn(db, pluginId, "data", json().enc(data, db.kind));
}

export const listPluginStates = spaceFn(listPluginStatesImpl);
export const getPluginState = spaceFn(getPluginStateImpl);
export const savePluginState = spaceFn(savePluginStateImpl);
export const setPluginError = spaceFn(setPluginErrorImpl);
export const savePluginData = spaceFn(savePluginDataImpl);
