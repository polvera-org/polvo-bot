/**
 * `@polvo/db/research`: the research repositories (`rs_*` tables), for `packages/plugins/research`.
 * The tables are migrated with every space's schema. These cover the writes and reads every stage
 * needs, with the idempotency the stages rely on (a repeated stage writes nothing new); the
 * pipeline's compound steps are usecases, exported from `@polvo/db`.
 *
 * Vectors: Postgres keeps them in pgvector columns (`<=>` is cosine distance, hnsw indexed).
 * SQLite keeps the same columns as JSON text and indexes embeddings in the sqlite-vec table
 * `rs_embeddings_vec` (`vec0`, `embedding float[768] distance_metric=cosine`, rowid = item id);
 * clusters are few, so their distance is computed over the base column (`vec_distance_cosine`).
 */

import * as pipeline from "./repos/research/pipeline.js";
import * as stories from "./repos/research/stories.js";
import { spaceFns } from "./scope.js";

export * from "./schema/research.js";

export const {
  startResearchRun,
  finishResearchRun,
  researchSlotDone,
  upsertSource,
  listSources,
  markSourceResult,
  recordRunSource,
  upsertItem,
  getItemsByIds,
  updateItem,
  listItemsSince,
  recordItemMetrics,
  upsertEmbedding,
  nearestItems,
  createCluster,
  updateCluster,
  nearestClusters,
  saveSignals,
  latestSignals,
} = spaceFns(pipeline);
export const {
  createStory,
  getStory,
  updateStory,
  listOpenStories,
  addStoryItems,
  addStorySource,
  listStorySources,
  bumpSourceStats,
  getItemText,
  putItemText,
  putDossier,
  getDossier,
  claimDossierDay,
  listWatchlist,
  setWatchlist,
  upsertQuote,
  getQuotes,
  upsertSeries,
  insertHeadline,
  listUnscoredHeadlines,
  scoreHeadline,
  linkStoryTicker,
} = spaceFns(stories);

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
} from "./repos/research/rows.js";
