import { and, asc, cosineDistance, desc, eq, gte, inArray, sql } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import {
  rsClusters,
  rsDossierDays,
  rsDossiers,
  rsEmbeddings,
  rsItemMetrics,
  rsItemTexts,
  rsItems,
  rsMktHeadlines,
  rsMktQuotes,
  rsMktSeries,
  rsMktWatchlist,
  rsRunSources,
  rsRuns,
  rsSignals,
  rsSourceStats,
  rsSources,
  rsStories,
  rsStoryItems,
  rsStorySources,
  rsStoryTickers,
} from "../schema/research.js";
import { one } from "./util.js";

/**
 * Base repositories for the research tables. `packages/plugins/research` owns the pipeline's
 * own queries (`src/store/`); these cover the writes and reads every stage needs, with the
 * idempotency the stages rely on (a repeated stage writes nothing new).
 */

export type RsRun = typeof rsRuns.$inferSelect;
export type RsSource = typeof rsSources.$inferSelect;
export type RsItem = typeof rsItems.$inferSelect;
export type RsNewItem = typeof rsItems.$inferInsert;
export type RsCluster = typeof rsClusters.$inferSelect;
export type RsSignal = typeof rsSignals.$inferSelect;
export type RsStory = typeof rsStories.$inferSelect;
export type RsItemText = typeof rsItemTexts.$inferSelect;
export type RsDossier = typeof rsDossiers.$inferSelect;
export type RsQuote = typeof rsMktQuotes.$inferSelect;
export type RsHeadline = typeof rsMktHeadlines.$inferSelect;
export type RsWatch = typeof rsMktWatchlist.$inferSelect;

// ── Runs and sources ───────────────────────────────────────────────────────

export async function startResearchRun(
  db: TenantDb,
  r: { job: string; pulseSlot: Date; trigger: string },
): Promise<RsRun> {
  return one(await db.insert(rsRuns).values(r).returning(), "insert rs_runs");
}

export async function finishResearchRun(
  db: TenantDb,
  id: number,
  r: { status: "ok" | "partial" | "failed"; summary?: Record<string, unknown> },
): Promise<RsRun | null> {
  const [row] = await db
    .update(rsRuns)
    .set({ status: r.status, summary: r.summary ?? {}, finishedAt: sql`now()` })
    .where(eq(rsRuns.id, id))
    .returning();
  return row ?? null;
}

/** True when a cron slot of `job` already finished ok or partial (the slot is done). */
export async function researchSlotDone(
  db: TenantDb,
  job: string,
  pulseSlot: Date,
): Promise<boolean> {
  const rows = await db
    .select({ id: rsRuns.id })
    .from(rsRuns)
    .where(
      and(
        eq(rsRuns.job, job),
        eq(rsRuns.pulseSlot, pulseSlot),
        eq(rsRuns.trigger, "cron"),
        inArray(rsRuns.status, ["ok", "partial"]),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Inserts or refreshes a source by its key. */
export async function upsertSource(
  db: TenantDb,
  s: { sourceKey: string; kind: string; config: unknown },
): Promise<RsSource> {
  return one(
    await db
      .insert(rsSources)
      .values(s)
      .onConflictDoUpdate({ target: rsSources.sourceKey, set: { kind: s.kind, config: s.config } })
      .returning(),
    "upsert rs_sources",
  );
}

export function listSources(db: TenantDb): Promise<RsSource[]> {
  return db.select().from(rsSources).orderBy(asc(rsSources.sourceKey));
}

export async function markSourceResult(
  db: TenantDb,
  id: number,
  error: string | null,
): Promise<void> {
  await db
    .update(rsSources)
    .set(
      error === null
        ? { lastOkAt: sql`now()`, lastError: null }
        : { lastError: error.slice(0, 500) },
    )
    .where(eq(rsSources.id, id));
}

export async function recordRunSource(
  db: TenantDb,
  r: {
    runId: number;
    sourceId: number;
    status: string;
    itemsSeen?: number;
    itemsNew?: number;
    durationMs?: number | null;
    error?: string | null;
  },
): Promise<void> {
  const row = { ...r, error: r.error ? r.error.slice(0, 500) : null };
  await db
    .insert(rsRunSources)
    .values(row)
    .onConflictDoUpdate({ target: [rsRunSources.runId, rsRunSources.sourceId], set: row });
}

// ── Items ──────────────────────────────────────────────────────────────────

/** Inserts an item by `url_hash`; an existing one is returned unchanged with `created: false`. */
export async function upsertItem(
  db: TenantDb,
  item: RsNewItem,
): Promise<{ item: RsItem; created: boolean }> {
  const [row] = await db
    .insert(rsItems)
    .values(item)
    .onConflictDoNothing({ target: rsItems.urlHash })
    .returning();
  if (row) return { item: row, created: true };
  const existing = one(
    await db.select().from(rsItems).where(eq(rsItems.urlHash, item.urlHash)),
    "rs_items by hash",
  );
  return { item: existing, created: false };
}

export function getItemsByIds(db: TenantDb, ids: number[]): Promise<RsItem[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return db.select().from(rsItems).where(inArray(rsItems.id, ids));
}

export async function updateItem(
  db: TenantDb,
  id: number,
  patch: Partial<
    Pick<
      RsItem,
      | "enrichment"
      | "enrichedAt"
      | "duplicateOf"
      | "clusterId"
      | "brandFit"
      | "topic"
      | "region"
      | "lang"
    >
  >,
): Promise<void> {
  await db.update(rsItems).set(patch).where(eq(rsItems.id, id));
}

/** Items first seen since `since`, newest first. */
export function listItemsSince(db: TenantDb, since: Date, limit = 500): Promise<RsItem[]> {
  return db
    .select()
    .from(rsItems)
    .where(gte(rsItems.firstSeenAt, since))
    .orderBy(desc(rsItems.firstSeenAt))
    .limit(limit);
}

export async function recordItemMetrics(
  db: TenantDb,
  m: {
    itemId: number;
    runId: number;
    views?: number | null;
    likes?: number | null;
    comments?: number | null;
    shares?: number | null;
  },
): Promise<void> {
  await db.insert(rsItemMetrics).values(m).onConflictDoNothing();
}

// ── Embeddings and clusters (pgvector) ─────────────────────────────────────

export async function upsertEmbedding(
  db: TenantDb,
  itemId: number,
  model: string,
  vec: number[],
): Promise<void> {
  await db
    .insert(rsEmbeddings)
    .values({ itemId, model, vec })
    .onConflictDoUpdate({ target: rsEmbeddings.itemId, set: { model, vec } });
}

/** Nearest items by cosine distance (hnsw index). */
export async function nearestItems(
  db: TenantDb,
  vec: number[],
  limit = 10,
): Promise<{ itemId: number; distance: number }[]> {
  const distance = cosineDistance(rsEmbeddings.vec, vec);
  const rows = await db
    .select({ itemId: rsEmbeddings.itemId, distance: sql<number>`${distance}` })
    .from(rsEmbeddings)
    .orderBy(distance)
    .limit(limit);
  return rows.map((r) => ({ itemId: r.itemId, distance: Number(r.distance) }));
}

export async function createCluster(
  db: TenantDb,
  c: { label?: string | null; centroid: number[]; nItems?: number },
): Promise<RsCluster> {
  return one(await db.insert(rsClusters).values(c).returning(), "insert rs_clusters");
}

export async function updateCluster(
  db: TenantDb,
  id: number,
  patch: { label?: string | null; centroid?: number[]; nItems?: number },
): Promise<void> {
  await db
    .update(rsClusters)
    .set({ ...patch, lastSeenAt: sql`now()` })
    .where(eq(rsClusters.id, id));
}

/** Nearest clusters by cosine distance among those seen since `since`. */
export async function nearestClusters(
  db: TenantDb,
  vec: number[],
  opts: { since?: Date; limit?: number } = {},
): Promise<{ cluster: RsCluster; distance: number }[]> {
  const distance = cosineDistance(rsClusters.centroid, vec);
  const rows = await db
    .select({ cluster: rsClusters, distance: sql<number>`${distance}` })
    .from(rsClusters)
    .where(opts.since ? gte(rsClusters.lastSeenAt, opts.since) : undefined)
    .orderBy(distance)
    .limit(opts.limit ?? 5);
  return rows.map((r) => ({ cluster: r.cluster, distance: Number(r.distance) }));
}

// ── Signals ────────────────────────────────────────────────────────────────

/** Replaces a run's signal snapshot. Several statements: call inside `withTenantDbTx`. */
export async function saveSignals(
  db: TenantDb,
  runId: number,
  signals: Omit<typeof rsSignals.$inferInsert, "runId">[],
): Promise<void> {
  await db.delete(rsSignals).where(eq(rsSignals.runId, runId));
  if (signals.length > 0) await db.insert(rsSignals).values(signals.map((s) => ({ ...s, runId })));
}

/** The signals of the newest run that has any, by rank. */
export async function latestSignals(db: TenantDb): Promise<RsSignal[]> {
  return db
    .select()
    .from(rsSignals)
    .where(sql`${rsSignals.runId} = (select max(run_id) from rs_signals)`)
    .orderBy(asc(rsSignals.rank));
}

// ── Stories, sources, dossiers ─────────────────────────────────────────────

export async function createStory(db: TenantDb, s: { title: string }): Promise<RsStory> {
  return one(await db.insert(rsStories).values(s).returning(), "insert rs_stories");
}

export async function getStory(db: TenantDb, id: number): Promise<RsStory | null> {
  const [row] = await db.select().from(rsStories).where(eq(rsStories.id, id));
  return row ?? null;
}

export async function updateStory(
  db: TenantDb,
  id: number,
  patch: Partial<
    Pick<
      RsStory,
      "title" | "lastSeen" | "outletCount" | "prevOutletCount" | "status" | "corroboratedAt"
    >
  >,
): Promise<void> {
  await db.update(rsStories).set(patch).where(eq(rsStories.id, id));
}

/** Open stories seen since `since`, most recent first. */
export function listOpenStories(db: TenantDb, since: Date, limit = 200): Promise<RsStory[]> {
  return db
    .select()
    .from(rsStories)
    .where(and(eq(rsStories.status, "open"), gte(rsStories.lastSeen, since)))
    .orderBy(desc(rsStories.lastSeen))
    .limit(limit);
}

export async function addStoryItems(
  db: TenantDb,
  storyId: number,
  items: { itemId: number; role?: "source" | "reaction" }[],
): Promise<void> {
  if (items.length === 0) return;
  await db
    .insert(rsStoryItems)
    .values(items.map((i) => ({ storyId, itemId: i.itemId, role: i.role ?? "source" })))
    .onConflictDoNothing();
}

/** Adds a corroborating source; false when the story already had that URL. */
export async function addStorySource(
  db: TenantDb,
  s: {
    storyId: number;
    url: string;
    domain: string;
    title?: string | null;
    foundVia: "pulse" | "gnews" | "rss" | "sonar";
    overlap?: number | null;
  },
): Promise<boolean> {
  const rows = await db
    .insert(rsStorySources)
    .values(s)
    .onConflictDoNothing()
    .returning({ url: rsStorySources.url });
  return rows.length > 0;
}

export function listStorySources(
  db: TenantDb,
  storyId: number,
): Promise<(typeof rsStorySources.$inferSelect)[]> {
  return db
    .select()
    .from(rsStorySources)
    .where(eq(rsStorySources.storyId, storyId))
    .orderBy(asc(rsStorySources.domain));
}

/** Counts a domain as seen (and corroborated) for learned reliability. */
export async function bumpSourceStats(
  db: TenantDb,
  domain: string,
  corroborated: boolean,
): Promise<void> {
  await db
    .insert(rsSourceStats)
    .values({ domain, seenCount: 1, corroboratedCount: corroborated ? 1 : 0 })
    .onConflictDoUpdate({
      target: rsSourceStats.domain,
      set: {
        seenCount: sql`${rsSourceStats.seenCount} + 1`,
        corroboratedCount: sql`${rsSourceStats.corroboratedCount} + ${corroborated ? 1 : 0}`,
      },
    });
}

export async function getItemText(db: TenantDb, url: string): Promise<RsItemText | null> {
  const [row] = await db.select().from(rsItemTexts).where(eq(rsItemTexts.url, url));
  return row ?? null;
}

export async function putItemText(db: TenantDb, t: typeof rsItemTexts.$inferInsert): Promise<void> {
  const row = { ...t, fetchedAt: t.fetchedAt ?? new Date() };
  await db
    .insert(rsItemTexts)
    .values(row)
    .onConflictDoUpdate({ target: rsItemTexts.url, set: row });
}

export async function putDossier(
  db: TenantDb,
  d: { storyId: number; model: string; json: unknown },
): Promise<void> {
  await db
    .insert(rsDossiers)
    .values(d)
    .onConflictDoUpdate({
      target: rsDossiers.storyId,
      set: { model: d.model, json: d.json, createdAt: sql`now()` },
    });
}

export async function getDossier(db: TenantDb, storyId: number): Promise<RsDossier | null> {
  const [row] = await db.select().from(rsDossiers).where(eq(rsDossiers.storyId, storyId));
  return row ?? null;
}

/** Claims the daily dossier stage for `day` (YYYY-MM-DD). True for the one claimer. */
export async function claimDossierDay(db: TenantDb, day: string): Promise<boolean> {
  const rows = await db
    .insert(rsDossierDays)
    .values({ day })
    .onConflictDoNothing()
    .returning({ day: rsDossierDays.day });
  return rows.length > 0;
}

// ── Markets ────────────────────────────────────────────────────────────────

export function listWatchlist(db: TenantDb): Promise<RsWatch[]> {
  return db.select().from(rsMktWatchlist).orderBy(asc(rsMktWatchlist.symbol));
}

/** Replaces the watchlist. Several statements: call inside `withTenantDbTx`. */
export async function setWatchlist(db: TenantDb, rows: RsWatch[]): Promise<void> {
  await db.delete(rsMktWatchlist);
  if (rows.length > 0) await db.insert(rsMktWatchlist).values(rows);
}

export async function upsertQuote(db: TenantDb, q: typeof rsMktQuotes.$inferInsert): Promise<void> {
  await db.insert(rsMktQuotes).values(q).onConflictDoUpdate({ target: rsMktQuotes.symbol, set: q });
}

export function getQuotes(db: TenantDb, symbols: string[]): Promise<RsQuote[]> {
  if (symbols.length === 0) return Promise.resolve([]);
  return db.select().from(rsMktQuotes).where(inArray(rsMktQuotes.symbol, symbols));
}

export async function upsertSeries(
  db: TenantDb,
  rows: { symbol: string; day: string; close: number }[],
): Promise<void> {
  if (rows.length === 0) return;
  await db
    .insert(rsMktSeries)
    .values(rows)
    .onConflictDoUpdate({
      target: [rsMktSeries.symbol, rsMktSeries.day],
      set: { close: sql`excluded.close` },
    });
}

/** Inserts a headline by URL; false when it was already stored. */
export async function insertHeadline(
  db: TenantDb,
  h: { url: string; title: string; publishedAt: Date; symbols?: string[] },
): Promise<boolean> {
  const rows = await db
    .insert(rsMktHeadlines)
    .values(h)
    .onConflictDoNothing()
    .returning({ id: rsMktHeadlines.id });
  return rows.length > 0;
}

export function listUnscoredHeadlines(db: TenantDb, limit = 100): Promise<RsHeadline[]> {
  return db
    .select()
    .from(rsMktHeadlines)
    .where(sql`${rsMktHeadlines.scoredAt} is null`)
    .orderBy(desc(rsMktHeadlines.publishedAt))
    .limit(limit);
}

export async function scoreHeadline(
  db: TenantDb,
  id: number,
  s: { score: number; label: "bull" | "bear" | "neutral" },
): Promise<void> {
  await db
    .update(rsMktHeadlines)
    .set({ ...s, scoredAt: sql`now()` })
    .where(eq(rsMktHeadlines.id, id));
}

export async function linkStoryTicker(
  db: TenantDb,
  t: { storyId: number; symbol: string; via: string },
): Promise<void> {
  await db.insert(rsStoryTickers).values(t).onConflictDoNothing();
}
