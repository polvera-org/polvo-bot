import type { DatabaseSync } from "node:sqlite";

import * as sqliteVec from "sqlite-vec";

import type { Db } from "../db.js";
import { sql } from "../sql.js";

/**
 * sqlite-vec: the vector half of the research tables on SQLite. `rs_embeddings_vec` (rowid =
 * `rs_embeddings.item_id`) and `rs_clusters_vec` (rowid = `rs_clusters.id`) are `vec0` tables
 * with cosine distance; KNN is `WHERE embedding MATCH ? AND k = ? ORDER BY distance`. They exist
 * only when the extension loads, so the baseline migration cannot create them.
 */

export const VECTOR_DIMS = 768;

/** Loads sqlite-vec into `db`. False (and the reason) when this platform has no build of it. */
export function loadVec(db: DatabaseSync): { ok: true } | { ok: false; reason: string } {
  try {
    sqliteVec.load(db);
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  }
}

/** Creates the space's vector tables. Call only after `loadVec` succeeded. */
export function ensureVecTables(db: DatabaseSync): void {
  for (const table of ["rs_embeddings_vec", "rs_clusters_vec"])
    db.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS ${table} USING vec0(embedding float[${VECTOR_DIMS}] distance_metric=cosine)`,
    );
}

/** True when the space's vector tables exist (sqlite-vec loaded). Research checks this first. */
export async function hasVectors(db: Db): Promise<boolean> {
  if (db.kind !== "sqlite") return true;
  const row = await db.one(
    sql`SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'rs_embeddings_vec'`,
  );
  return row !== undefined;
}
