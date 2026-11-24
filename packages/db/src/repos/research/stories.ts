import { ts } from "../../codec.js";
import type { Db } from "../../db.js";
import { spaceFn } from "../../scope.js";
import { sql } from "../../sql.js";
import { one } from "../util.js";
import {
  js,
  strsEnc,
  toStory,
  toStorySource,
  toItemText,
  toDossier,
  toQuote,
  toHeadline,
  toWatch,
  assigns,
  fromExcluded,
  values,
  STORY_COLS,
  TEXT_COLS,
  QUOTE_COLS,
} from "./rows.js";
import type {
  RsStory,
  RsStorySource,
  RsItemText,
  RsDossier,
  RsQuote,
  RsHeadline,
  RsWatch,
  Row,
} from "./rows.js";

// ── Stories, sources, dossiers ─────────────────────────────────────────────

async function createStoryImpl(db: Db, s: { title: string }): Promise<RsStory> {
  const now = ts.enc(new Date(), db.kind);
  const row = await db.one<Row>(sql`
    INSERT INTO rs_stories (title, first_seen, last_seen) VALUES (${s.title}, ${now}, ${now})
    RETURNING *`);
  return toStory(one(row ? [row] : [], "insert rs_stories"), db.kind);
}
export const createStory = spaceFn(createStoryImpl);

async function getStoryImpl(db: Db, id: number): Promise<RsStory | null> {
  const row = await db.one<Row>(sql`SELECT * FROM rs_stories WHERE id = ${id}`);
  return row ? toStory(row, db.kind) : null;
}
export const getStory = spaceFn(getStoryImpl);

async function updateStoryImpl(
  db: Db,
  id: number,
  patch: Partial<
    Pick<
      RsStory,
      "title" | "lastSeen" | "outletCount" | "prevOutletCount" | "status" | "corroboratedAt"
    >
  >,
): Promise<void> {
  const set = assigns(db, patch, STORY_COLS);
  if (set.length === 0) return;
  await db.run(sql`UPDATE rs_stories SET ${sql.join(set)} WHERE id = ${id}`);
}
export const updateStory = spaceFn(updateStoryImpl);

/** Open stories seen since `since`, most recent first. */
async function listOpenStoriesImpl(db: Db, since: Date, limit = 200): Promise<RsStory[]> {
  const rows = await db.all<Row>(sql`
    SELECT * FROM rs_stories WHERE status = 'open' AND last_seen >= ${ts.enc(since, db.kind)}
    ORDER BY last_seen DESC LIMIT ${limit}`);
  return rows.map((r) => toStory(r, db.kind));
}
export const listOpenStories = spaceFn(listOpenStoriesImpl);

async function addStoryItemsImpl(
  db: Db,
  storyId: number,
  items: { itemId: number; role?: "source" | "reaction" }[],
): Promise<void> {
  if (items.length === 0) return;
  const rows = items.map((i) => sql`(${storyId}, ${i.itemId}, ${i.role ?? "source"})`);
  await db.run(sql`
    INSERT INTO rs_story_items (story_id, item_id, role) VALUES ${sql.join(rows)}
    ON CONFLICT DO NOTHING`);
}
export const addStoryItems = spaceFn(addStoryItemsImpl);

/** Adds a corroborating source; false when the story already had that URL. */
async function addStorySourceImpl(
  db: Db,
  s: {
    storyId: number;
    url: string;
    domain: string;
    title?: string | null;
    foundVia: "pulse" | "gnews" | "rss" | "sonar";
    overlap?: number | null;
  },
): Promise<boolean> {
  const row = await db.one(sql`
    INSERT INTO rs_story_sources (story_id, url, domain, title, found_via, overlap)
    VALUES (${s.storyId}, ${s.url}, ${s.domain}, ${s.title ?? null}, ${s.foundVia},
            ${s.overlap ?? null})
    ON CONFLICT DO NOTHING
    RETURNING url`);
  return row !== undefined;
}
export const addStorySource = spaceFn(addStorySourceImpl);

async function listStorySourcesImpl(db: Db, storyId: number): Promise<RsStorySource[]> {
  const rows = await db.all<Row>(
    sql`SELECT * FROM rs_story_sources WHERE story_id = ${storyId} ORDER BY domain`,
  );
  return rows.map(toStorySource);
}
export const listStorySources = spaceFn(listStorySourcesImpl);

/** Counts a domain as seen (and corroborated) for learned reliability. */
async function bumpSourceStatsImpl(db: Db, domain: string, corroborated: boolean): Promise<void> {
  const c = corroborated ? 1 : 0;
  await db.run(sql`
    INSERT INTO rs_source_stats (domain, seen_count, corroborated_count) VALUES (${domain}, 1, ${c})
    ON CONFLICT (domain) DO UPDATE SET
      seen_count = rs_source_stats.seen_count + 1,
      corroborated_count = rs_source_stats.corroborated_count + excluded.corroborated_count`);
}
export const bumpSourceStats = spaceFn(bumpSourceStatsImpl);

async function getItemTextImpl(db: Db, url: string): Promise<RsItemText | null> {
  const row = await db.one<Row>(sql`SELECT * FROM rs_item_texts WHERE url = ${url}`);
  return row ? toItemText(row, db.kind) : null;
}
export const getItemText = spaceFn(getItemTextImpl);

async function putItemTextImpl(
  db: Db,
  t: Pick<RsItemText, "url" | "status"> & Partial<Omit<RsItemText, "url" | "status">>,
): Promise<void> {
  const row = { ...t, fetchedAt: t.fetchedAt ?? new Date() };
  await db.run(sql`
    INSERT INTO rs_item_texts ${values(db, row, TEXT_COLS)}
    ON CONFLICT (url) DO UPDATE SET ${sql.join(fromExcluded(row, TEXT_COLS))}`);
}
export const putItemText = spaceFn(putItemTextImpl);

async function putDossierImpl(
  db: Db,
  d: { storyId: number; model: string; json: unknown },
): Promise<void> {
  await db.run(sql`
    INSERT INTO rs_dossiers (story_id, model, json, created_at)
    VALUES (${d.storyId}, ${d.model}, ${js.enc(d.json, db.kind)}, ${ts.enc(new Date(), db.kind)})
    ON CONFLICT (story_id) DO UPDATE SET
      model = excluded.model, json = excluded.json, created_at = excluded.created_at`);
}
export const putDossier = spaceFn(putDossierImpl);

async function getDossierImpl(db: Db, storyId: number): Promise<RsDossier | null> {
  const row = await db.one<Row>(sql`SELECT * FROM rs_dossiers WHERE story_id = ${storyId}`);
  return row ? toDossier(row, db.kind) : null;
}
export const getDossier = spaceFn(getDossierImpl);

/** Claims the daily dossier stage for `day` (YYYY-MM-DD). True for the one claimer. */
async function claimDossierDayImpl(db: Db, day: string): Promise<boolean> {
  const row = await db.one(sql`
    INSERT INTO rs_dossier_days (day, claimed_at) VALUES (${day}, ${ts.enc(new Date(), db.kind)})
    ON CONFLICT DO NOTHING
    RETURNING claimed_at`);
  return row !== undefined;
}
export const claimDossierDay = spaceFn(claimDossierDayImpl);

// ── Markets ────────────────────────────────────────────────────────────────

async function listWatchlistImpl(db: Db): Promise<RsWatch[]> {
  const rows = await db.all<Row>(sql`SELECT * FROM rs_mkt_watchlist ORDER BY symbol`);
  return rows.map(toWatch);
}
export const listWatchlist = spaceFn(listWatchlistImpl);

/** Replaces the watchlist. Several statements: call inside `inSpaceTx`. */
async function setWatchlistImpl(db: Db, rows: RsWatch[]): Promise<void> {
  await db.run(sql`DELETE FROM rs_mkt_watchlist`);
  if (rows.length === 0) return;
  const vals = rows.map((w) => sql`(${w.symbol}, ${w.label}, ${w.kind})`);
  await db.run(sql`INSERT INTO rs_mkt_watchlist (symbol, label, kind) VALUES ${sql.join(vals)}`);
}
export const setWatchlist = spaceFn(setWatchlistImpl);

async function upsertQuoteImpl(
  db: Db,
  q: Pick<RsQuote, "symbol" | "fetchedAt"> & Partial<Omit<RsQuote, "symbol" | "fetchedAt">>,
): Promise<void> {
  await db.run(sql`
    INSERT INTO rs_mkt_quotes ${values(db, q, QUOTE_COLS)}
    ON CONFLICT (symbol) DO UPDATE SET ${sql.join(fromExcluded(q, QUOTE_COLS))}`);
}
export const upsertQuote = spaceFn(upsertQuoteImpl);

async function getQuotesImpl(db: Db, symbols: string[]): Promise<RsQuote[]> {
  if (symbols.length === 0) return [];
  const rows = await db.all<Row>(
    sql`SELECT * FROM rs_mkt_quotes WHERE symbol IN ${sql.in(symbols)}`,
  );
  return rows.map((r) => toQuote(r, db.kind));
}
export const getQuotes = spaceFn(getQuotesImpl);

async function upsertSeriesImpl(
  db: Db,
  rows: { symbol: string; day: string; close: number }[],
): Promise<void> {
  if (rows.length === 0) return;
  const vals = rows.map((r) => sql`(${r.symbol}, ${r.day}, ${r.close})`);
  await db.run(sql`
    INSERT INTO rs_mkt_series (symbol, day, close) VALUES ${sql.join(vals)}
    ON CONFLICT (symbol, day) DO UPDATE SET close = excluded.close`);
}
export const upsertSeries = spaceFn(upsertSeriesImpl);

/** Inserts a headline by URL; false when it was already stored. */
async function insertHeadlineImpl(
  db: Db,
  h: { url: string; title: string; publishedAt: Date; symbols?: string[] },
): Promise<boolean> {
  const row = await db.one(sql`
    INSERT INTO rs_mkt_headlines (url, title, published_at, symbols)
    VALUES (${h.url}, ${h.title}, ${ts.enc(h.publishedAt, db.kind)},
            ${strsEnc(h.symbols ?? [], db.kind)})
    ON CONFLICT DO NOTHING
    RETURNING id`);
  return row !== undefined;
}
export const insertHeadline = spaceFn(insertHeadlineImpl);

async function listUnscoredHeadlinesImpl(db: Db, limit = 100): Promise<RsHeadline[]> {
  const rows = await db.all<Row>(sql`
    SELECT * FROM rs_mkt_headlines WHERE scored_at IS NULL
    ORDER BY published_at DESC LIMIT ${limit}`);
  return rows.map((r) => toHeadline(r, db.kind));
}
export const listUnscoredHeadlines = spaceFn(listUnscoredHeadlinesImpl);

async function scoreHeadlineImpl(
  db: Db,
  id: number,
  s: { score: number; label: "bull" | "bear" | "neutral" },
): Promise<void> {
  await db.run(sql`
    UPDATE rs_mkt_headlines
    SET score = ${s.score}, label = ${s.label}, scored_at = ${ts.enc(new Date(), db.kind)}
    WHERE id = ${id}`);
}
export const scoreHeadline = spaceFn(scoreHeadlineImpl);

async function linkStoryTickerImpl(
  db: Db,
  t: { storyId: number; symbol: string; via: string },
): Promise<void> {
  await db.run(sql`
    INSERT INTO rs_story_tickers (story_id, symbol, via) VALUES (${t.storyId}, ${t.symbol}, ${t.via})
    ON CONFLICT DO NOTHING`);
}
export const linkStoryTicker = spaceFn(linkStoryTickerImpl);
