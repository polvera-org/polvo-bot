import type { DatabaseSync } from "node:sqlite";

import * as sqliteVec from "sqlite-vec";

import type { Db } from "../db.js";
import { sql } from "../sql.js";

/**
 * sqlite-vec on SQLite. `rs_embeddings.vec` / `rs_clusters.centroid` hold JSON text; KNN over
 * embeddings uses the `vec0` table `rs_embeddings_vec` (rowid = `rs_embeddings.item_id`, cosine):
 * `WHERE embedding MATCH ? AND k = ? ORDER BY distance`. Clusters use `vec_distance_cosine` on the
 * base table. The vec0 table exists only when the extension loads, so the migration cannot make it.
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

/** Creates the space's vec0 table. Call only after `loadVec` succeeded. */
export function ensureVecTables(db: DatabaseSync): void {
  db.exec(
    `CREATE VIRTUAL TABLE IF NOT EXISTS rs_embeddings_vec USING vec0(embedding float[${VECTOR_DIMS}] distance_metric=cosine)`,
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
