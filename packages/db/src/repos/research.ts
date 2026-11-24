/**
 * Base repositories for the research tables. `packages/plugins/research` owns the pipeline's
 * own queries (`src/store/`); these cover the writes and reads every stage needs, with the
 * idempotency the stages rely on (a repeated stage writes nothing new).
 *
 * Vectors: Postgres keeps them in pgvector columns (`<=>` is cosine distance, hnsw indexed).
 * SQLite keeps the same columns as JSON text and indexes embeddings in the sqlite-vec table
 * `rs_embeddings_vec` (`vec0`, `embedding float[768] distance_metric=cosine`, rowid = item id);
 * clusters are few, so their distance is computed over the base column (`vec_distance_cosine`).
 */

export type {
  RsCluster,
  RsDossier,
  RsHeadline,
  RsItem,
  RsItemText,
  RsNewItem,
  RsQuote,
  RsRun,
  RsSignal,
  RsSource,
  RsStory,
  RsStorySource,
  RsWatch,
} from "./research/rows.js";
export * from "./research/pipeline.js";
export * from "./research/stories.js";
