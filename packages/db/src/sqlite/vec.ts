import type { DatabaseSync } from "node:sqlite";

import { errorMessage } from "@polvo/base";
import * as sqliteVec from "sqlite-vec";

import { DbError } from "../db-error.js";

/**
 * sqlite-vec on SQLite. `rs_embeddings.vec` / `rs_clusters.centroid` hold JSON text; KNN over
 * embeddings uses the `vec0` table `rs_embeddings_vec` (rowid = `rs_embeddings.item_id`, cosine):
 * `WHERE embedding MATCH ? AND k = ? ORDER BY distance`. Clusters use `vec_distance_cosine` on the
 * base table. The vec0 table exists only when the extension loads, so the migration cannot make it.
 */

export const VECTOR_DIMS = 768;

/**
 * Loads sqlite-vec into `db`. Required: without it the research stages have no vector search,
 * so a platform without a build of it fails here, when the database opens, not mid-run.
 */
export function loadVec(db: DatabaseSync): void {
  try {
    sqliteVec.load(db);
  } catch (err) {
    throw new DbError(
      "unsupported",
      `SQLite needs the sqlite-vec extension, and it did not load on this platform ` +
        `(${process.platform}-${process.arch}): ${errorMessage(err)}. ` +
        "Install the sqlite-vec build for this platform, or use Postgres (POLVO_DB=postgres://…).",
      { cause: err },
    );
  }
}

/** Creates the space's vec0 table. Call after `loadVec`. */
export function ensureVecTables(db: DatabaseSync): void {
  db.exec(
    `CREATE VIRTUAL TABLE IF NOT EXISTS rs_embeddings_vec USING vec0(embedding float[${VECTOR_DIMS}] distance_metric=cosine)`,
  );
}
