import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  char,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  vector,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

/**
 * Research tables, per space, ported from `cib:packages/db/migrations/` 001, 008, 009 and 010
 * with an `rs_` prefix. Columns are as in the source minus every `brand` column: the space
 * is the brand now. `item_brands` folds into `rs_items` (source, topic, region, first run,
 * cluster, fit); `pillar_embeddings`, `cost_ledger` and the `latest_signals` view are
 * dropped. Ids stay `bigserial` as in the source.
 *
 * Applied with the tenant migrations (one folder, `drizzle-tenant.config.ts`). Plugin
 * queries live in `packages/plugins/research`, written against these table objects through
 * `@polvo/db/research`. The `vector` type comes from the pgvector extension the landlord
 * baseline creates in `public`, which is on every tenant `search_path`.
 */

const EMBEDDING_DIM = 768;
const ts = (name: string) => timestamp(name, { withTimezone: true });

export const rsRuns = pgTable(
  "rs_runs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    // 'pulse' | 'curation' | ...
    job: text("job").notNull(),
    // 6h slot start
    pulseSlot: ts("pulse_slot").notNull(),
    // 'cron' | 'manual'
    trigger: text("trigger").notNull(),
    startedAt: ts("started_at").notNull().defaultNow(),
    finishedAt: ts("finished_at"),
    // running | ok | partial | failed
    status: text("status").notNull().default("running"),
    summary: jsonb("summary")
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (t) => [
    uniqueIndex("rs_runs_job_slot_ok")
      .on(t.job, t.pulseSlot)
      .where(sql`${t.status} in ('ok', 'partial') and ${t.trigger} = 'cron'`),
  ],
);

export const rsSources = pgTable("rs_sources", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  sourceKey: text("source_key").notNull().unique(),
  // rss | sonar | deepapi | curation | ...
  kind: text("kind").notNull(),
  config: jsonb("config").notNull(),
  lastOkAt: ts("last_ok_at"),
  lastError: text("last_error"),
});

/** Per-run, per-source log row (failure isolation evidence). */
export const rsRunSources = pgTable(
  "rs_run_sources",
  {
    runId: bigint("run_id", { mode: "number" })
      .notNull()
      .references(() => rsRuns.id, { onDelete: "cascade" }),
    sourceId: bigint("source_id", { mode: "number" })
      .notNull()
      .references(() => rsSources.id),
    // ok | error | skipped_budget | skipped_schedule | timeout
    status: text("status").notNull(),
    itemsSeen: integer("items_seen").notNull().default(0),
    itemsNew: integer("items_new").notNull().default(0),
    durationMs: integer("duration_ms"),
    // redacted, max 500 chars
    error: text("error"),
  },
  (t) => [primaryKey({ columns: [t.runId, t.sourceId] })],
);

export const rsClusters = pgTable(
  "rs_clusters",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    label: text("label"),
    centroid: vector("centroid", { dimensions: EMBEDDING_DIM }).notNull(),
    nItems: integer("n_items").notNull().default(0),
    firstSeenAt: ts("first_seen_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
  },
  (t) => [
    index("rs_clusters_last_seen_idx").on(t.lastSeenAt),
    index("rs_clusters_hnsw").using("hnsw", t.centroid.op("vector_cosine_ops")),
  ],
);

export const rsItems = pgTable(
  "rs_items",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    urlCanonical: text("url_canonical").notNull(),
    urlHash: char("url_hash", { length: 64 }).notNull().unique(),
    platform: text("platform").notNull(),
    title: text("title"),
    text: text("text"),
    author: text("author"),
    publishedAt: ts("published_at"),
    firstSeenAt: ts("first_seen_at").notNull().defaultNow(),
    lang: text("lang"),
    // Set when near-duplicate; the canonical item has null.
    duplicateOf: bigint("duplicate_of", { mode: "number" }).references(
      (): AnyPgColumn => rsItems.id,
    ),
    enrichment: jsonb("enrichment"),
    enrichedAt: ts("enriched_at"),
    raw: jsonb("raw"),
    // Folded from cib `item_brands`.
    sourceId: bigint("source_id", { mode: "number" }).references(() => rsSources.id),
    topic: text("topic"),
    region: text("region"),
    firstRunId: bigint("first_run_id", { mode: "number" }).references(() => rsRuns.id),
    clusterId: bigint("cluster_id", { mode: "number" }).references(() => rsClusters.id),
    // max cosine to the pillars, cached
    brandFit: real("brand_fit"),
  },
  (t) => [
    index("rs_items_first_seen_idx").on(t.firstSeenAt),
    index("rs_items_cluster_idx").on(t.clusterId),
  ],
);

/** One row per observation; traction = delta between pulses. */
export const rsItemMetrics = pgTable(
  "rs_item_metrics",
  {
    itemId: bigint("item_id", { mode: "number" })
      .notNull()
      .references(() => rsItems.id, { onDelete: "cascade" }),
    runId: bigint("run_id", { mode: "number" })
      .notNull()
      .references(() => rsRuns.id),
    observedAt: ts("observed_at").notNull().defaultNow(),
    views: bigint("views", { mode: "number" }),
    likes: bigint("likes", { mode: "number" }),
    comments: bigint("comments", { mode: "number" }),
    shares: bigint("shares", { mode: "number" }),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.runId] })],
);

/** Full-text cache (public page content, keyed by URL). */
export const rsItemTexts = pgTable(
  "rs_item_texts",
  {
    url: text("url").primaryKey(),
    fetchedAt: ts("fetched_at").notNull().defaultNow(),
    status: text("status").notNull(),
    title: text("title"),
    byline: text("byline"),
    publishedAt: ts("published_at"),
    text: text("text"),
    chars: integer("chars").notNull().default(0),
    via: text("via"),
  },
  (t) => [
    check(
      "rs_item_texts_status_check",
      sql`${t.status} in ('ok', 'thin', 'paywall', 'blocked', 'error')`,
    ),
    check("rs_item_texts_via_check", sql`${t.via} is null or ${t.via} in ('raw', 'deepapi')`),
  ],
);

export const rsEmbeddings = pgTable(
  "rs_embeddings",
  {
    itemId: bigint("item_id", { mode: "number" })
      .primaryKey()
      .references(() => rsItems.id, { onDelete: "cascade" }),
    // e.g. 'nomic-embed-text'
    model: text("model").notNull(),
    vec: vector("vec", { dimensions: EMBEDDING_DIM }).notNull(),
  },
  (t) => [index("rs_embeddings_hnsw").using("hnsw", t.vec.op("vector_cosine_ops"))],
);

/** Snapshot: top signals per run. */
export const rsSignals = pgTable(
  "rs_signals",
  {
    runId: bigint("run_id", { mode: "number" })
      .notNull()
      .references(() => rsRuns.id, { onDelete: "cascade" }),
    rank: smallint("rank").notNull(),
    clusterId: bigint("cluster_id", { mode: "number" })
      .notNull()
      .references(() => rsClusters.id),
    score: real("score").notNull(),
    // { velocity, traction, novelty, fit, raw: {...} }
    components: jsonb("components").notNull(),
    headline: text("headline").notNull(),
    // up to 5 representative items, best first
    itemIds: bigint("item_ids", { mode: "number" }).array().notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.rank] })],
);

export const rsStories = pgTable(
  "rs_stories",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    title: text("title").notNull(),
    firstSeen: ts("first_seen").notNull().defaultNow(),
    lastSeen: ts("last_seen").notNull().defaultNow(),
    // distinct independent outlet domains now
    outletCount: integer("outlet_count").notNull().default(0),
    // outlet_count before the last corroboration pass
    prevOutletCount: integer("prev_outlet_count").notNull().default(0),
    status: text("status").notNull().default("open"),
    // last corroboration pass (cib 010)
    corroboratedAt: ts("corroborated_at"),
  },
  (t) => [
    check("rs_stories_status_check", sql`${t.status} in ('open', 'closed')`),
    index("rs_stories_last_seen_idx").on(t.lastSeen.desc()),
  ],
);

export const rsStoryItems = pgTable(
  "rs_story_items",
  {
    storyId: bigint("story_id", { mode: "number" })
      .notNull()
      .references(() => rsStories.id, { onDelete: "cascade" }),
    itemId: bigint("item_id", { mode: "number" })
      .notNull()
      .references(() => rsItems.id, { onDelete: "cascade" }),
    // social posts are reactions, never sources
    role: text("role").notNull().default("source"),
  },
  (t) => [
    primaryKey({ columns: [t.storyId, t.itemId] }),
    check("rs_story_items_role_check", sql`${t.role} in ('source', 'reaction')`),
    index("rs_story_items_item_idx").on(t.itemId),
  ],
);

export const rsStorySources = pgTable(
  "rs_story_sources",
  {
    storyId: bigint("story_id", { mode: "number" })
      .notNull()
      .references(() => rsStories.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    domain: text("domain").notNull(),
    title: text("title"),
    foundVia: text("found_via").notNull(),
    // headline overlap / similarity that passed the gate
    overlap: real("overlap"),
  },
  (t) => [
    primaryKey({ columns: [t.storyId, t.url] }),
    check(
      "rs_story_sources_found_via_check",
      sql`${t.foundVia} in ('pulse', 'gnews', 'rss', 'sonar')`,
    ),
    index("rs_story_sources_domain_idx").on(t.domain),
  ],
);

/** Learned outlet reliability inputs: reliability = (corroborated + 1) / (seen + 2). */
export const rsSourceStats = pgTable("rs_source_stats", {
  domain: text("domain").primaryKey(),
  weight: real("weight").notNull().default(1),
  seenCount: integer("seen_count").notNull().default(0),
  corroboratedCount: integer("corroborated_count").notNull().default(0),
  origin: text("origin"),
});

export const rsDossiers = pgTable(
  "rs_dossiers",
  {
    storyId: bigint("story_id", { mode: "number" })
      .primaryKey()
      .references(() => rsStories.id, { onDelete: "cascade" }),
    model: text("model").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    json: jsonb("json").notNull(),
  },
  (t) => [index("rs_dossiers_created_idx").on(t.createdAt.desc())],
);

/** One row per calendar day (space time zone) once the daily dossier stage is claimed. */
export const rsDossierDays = pgTable("rs_dossier_days", {
  day: date("day", { mode: "string" }).primaryKey(),
  claimedAt: ts("claimed_at").notNull().defaultNow(),
});

// ── Markets (cib 009) ──────────────────────────────────────────────────────

export const rsMktWatchlist = pgTable(
  "rs_mkt_watchlist",
  {
    symbol: text("symbol").primaryKey(),
    label: text("label").notNull(),
    kind: text("kind").notNull(),
  },
  (t) => [
    check(
      "rs_mkt_watchlist_kind_check",
      sql`${t.kind} in ('index', 'equity', 'etf', 'fx', 'crypto')`,
    ),
  ],
);

export const rsMktQuotes = pgTable("rs_mkt_quotes", {
  symbol: text("symbol").primaryKey(),
  price: real("price"),
  // vs previous close, percent
  changePct: real("change_pct"),
  currency: text("currency"),
  marketTime: ts("market_time"),
  // last attempt
  fetchedAt: ts("fetched_at").notNull(),
  // last attempt failed (readers also treat a quote older than 30 min as stale)
  stale: boolean("stale").notNull().default(false),
});

export const rsMktSeries = pgTable(
  "rs_mkt_series",
  {
    symbol: text("symbol").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    close: real("close").notNull(),
  },
  (t) => [primaryKey({ columns: [t.symbol, t.day] })],
);

export const rsMktHeadlines = pgTable(
  "rs_mkt_headlines",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    url: text("url").notNull().unique(),
    title: text("title").notNull(),
    publishedAt: ts("published_at").notNull(),
    symbols: text("symbols")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    // price implication, null until scored
    score: real("score"),
    label: text("label"),
    scoredAt: ts("scored_at"),
  },
  (t) => [
    check("rs_mkt_headlines_score_check", sql`${t.score} is null or ${t.score} between -1 and 1`),
    check(
      "rs_mkt_headlines_label_check",
      sql`${t.label} is null or ${t.label} in ('bull', 'bear', 'neutral')`,
    ),
    index("rs_mkt_headlines_published_idx").on(t.publishedAt.desc()),
    index("rs_mkt_headlines_unscored_idx")
      .on(t.publishedAt.desc())
      .where(sql`${t.scoredAt} is null`),
    index("rs_mkt_headlines_symbols_idx").using("gin", t.symbols),
  ],
);

/** story_id points at rs_stories with no FK on purpose, as in the source. */
export const rsStoryTickers = pgTable(
  "rs_story_tickers",
  {
    storyId: bigint("story_id", { mode: "number" }).notNull(),
    symbol: text("symbol").notNull(),
    // what linked them, e.g. alias:Dior
    via: text("via").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.storyId, t.symbol] }),
    index("rs_story_tickers_symbol_idx").on(t.symbol),
  ],
);
