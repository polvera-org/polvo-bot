/**
 * Research usecases, continued: the reads behind scoring, story ranking, corroboration, dossiers
 * and the plugin's read-only tools. Re-exported by `./research.ts`.
 */
import { bool, ts } from "../codec.js";
import type { Db, SpaceRef } from "../db.js";
import {
  addStorySource,
  bumpSourceStats,
  getDossier,
  listStorySources,
  setWatchlist,
  updateStory,
} from "../repos/research/stories.js";
import { latestSignals, saveSignals } from "../repos/research/pipeline.js";
import { js, num, numOrNull, str } from "../repos/research/rows.js";
import type { RsDossier, RsSignal, RsStorySource, RsWatch, Row } from "../repos/research/rows.js";
import { inSpaceTx, onSpace } from "../scope.js";
import { sql } from "../sql.js";
import type { Sql } from "../sql.js";
import { now } from "../repos/rows.js";

const HOUR = 3_600_000;
const ago = (ms: number): Date => new Date(Date.now() - ms);

/** Cosine distance between two vector expressions: pgvector `<=>`, sqlite-vec on SQLite. */
const cosineDistance = (db: Db, a: Sql, b: Sql): Sql =>
  db.kind === "pg" ? sql`(${a} <=> ${b})` : sql`vec_distance_cosine(${a}, ${b})`;

// ── Signals and the watchlist (several statements: one transaction) ────────

/** Replaces a run's signal snapshot. */
export function replaceSignals(
  space: SpaceRef,
  runId: number,
  signals: Omit<RsSignal, "runId">[],
): Promise<void> {
  return inSpaceTx(space, (db) => saveSignals(db, runId, signals));
}

/** Replaces the watchlist. */
export function replaceWatchlist(space: SpaceRef, rows: RsWatch[]): Promise<void> {
  return inSpaceTx(space, (db) => setWatchlist(db, rows));
}

// ── Score ──────────────────────────────────────────────────────────────────

export interface ScoreCluster {
  id: number;
  label: string | null;
  firstSeenAt: Date;
  /** Best cosine similarity to a cluster first seen in the novelty window; null: none. */
  novelty: number | null;
}

export interface ScoreMember {
  itemId: number;
  /** The item's cluster, or its root's for a duplicate. */
  clusterId: number;
  isDup: boolean;
  sourceId: number | null;
  urlCanonical: string;
  firstSeenAt: Date;
  publishedAt: Date | null;
  /** The item's enrichment, or its root's. */
  enrichment: unknown;
  brandFit: number | null;
}

export interface ScoreObservation {
  itemId: number;
  observedAt: Date;
  views: unknown;
  likes: unknown;
  comments: unknown;
  shares: unknown;
}

export interface ScoreStoryLink {
  clusterId: number;
  storyId: number;
  /** Distinct corroborating outlet domains of the story. */
  domains: string[];
  /** Distinct canonical URLs of the cluster's items that are the story's sources. */
  urls: string[];
}

/** The reads scoring needs, bound to the scoring transaction. */
export interface ScoreReads {
  /** Clusters seen since `activeSince`; novelty against clusters first seen in `[noveltyFrom, noveltyTo)`. */
  clusters(o: { activeSince: Date; noveltyFrom: Date; noveltyTo: Date }): Promise<ScoreCluster[]>;
  members(clusterIds: number[]): Promise<ScoreMember[]>;
  /** The two latest metric observations per item. */
  latestMetrics(itemIds: number[]): Promise<ScoreObservation[]>;
  storyLinks(clusterIds: number[]): Promise<ScoreStoryLink[]>;
  sourceStats(
    domains: string[],
  ): Promise<{ domain: string; weight: number; seen: number; corroborated: number }[]>;
}

function scoreReads(db: Db): ScoreReads {
  return {
    async clusters(o) {
      const dist = cosineDistance(db, sql`o.centroid`, sql`c.centroid`);
      const rows = await db.all<Row>(sql`
        SELECT c.id, c.label, c.first_seen_at,
               (SELECT max(1 - ${dist}) FROM rs_clusters o
                 WHERE o.id <> c.id AND o.first_seen_at >= ${ts.enc(o.noveltyFrom, db.kind)}
                   AND o.first_seen_at < ${ts.enc(o.noveltyTo, db.kind)}) AS novelty
          FROM rs_clusters c WHERE c.last_seen_at >= ${ts.enc(o.activeSince, db.kind)}`);
      return rows.map((r) => ({
        id: num(r.id),
        label: str(r.label),
        firstSeenAt: ts.dec(r.first_seen_at, db.kind),
        novelty: numOrNull(r.novelty),
      }));
    },
    async members(ids) {
      if (!ids.length) return [];
      const rows = await db.all<Row>(sql`
        SELECT i.id AS item_id, coalesce(i.cluster_id, root.cluster_id) AS cluster_id,
               i.duplicate_of IS NOT NULL AS is_dup, i.source_id, i.url_canonical, i.first_seen_at,
               i.published_at, coalesce(i.enrichment, root.enrichment) AS enrichment, i.brand_fit
          FROM rs_items i LEFT JOIN rs_items root ON root.id = i.duplicate_of
         WHERE coalesce(i.cluster_id, root.cluster_id) IN ${sql.in(ids)}`);
      return rows.map((r) => ({
        itemId: num(r.item_id),
        clusterId: num(r.cluster_id),
        isDup: bool.dec(r.is_dup, db.kind),
        sourceId: numOrNull(r.source_id),
        urlCanonical: String(r.url_canonical),
        firstSeenAt: ts.dec(r.first_seen_at, db.kind),
        publishedAt: r.published_at == null ? null : ts.dec(r.published_at, db.kind),
        enrichment: r.enrichment == null ? null : js.dec(r.enrichment, db.kind),
        brandFit: numOrNull(r.brand_fit),
      }));
    },
    async latestMetrics(ids) {
      if (!ids.length) return [];
      const rows = await db.all<Row>(sql`
        SELECT item_id, observed_at, views, likes, comments, shares FROM (
          SELECT *, row_number() OVER (PARTITION BY item_id ORDER BY observed_at DESC) AS rn
            FROM rs_item_metrics WHERE item_id IN ${sql.in(ids)}) x WHERE rn <= 2`);
      return rows.map((r) => ({
        itemId: num(r.item_id),
        observedAt: ts.dec(r.observed_at, db.kind),
        views: r.views,
        likes: r.likes,
        comments: r.comments,
        shares: r.shares,
      }));
    },
    async storyLinks(ids) {
      if (!ids.length) return [];
      const rows = await db.all<Row>(sql`
        SELECT i.cluster_id, s.id AS story_id, ss.domain, i.url_canonical, si.role
          FROM rs_items i
          JOIN rs_story_items si ON si.item_id = i.id
          JOIN rs_stories s ON s.id = si.story_id
          LEFT JOIN rs_story_sources ss ON ss.story_id = s.id
         WHERE i.cluster_id IN ${sql.in(ids)}`);
      const out = new Map<string, { link: ScoreStoryLink; d: Set<string>; u: Set<string> }>();
      for (const r of rows) {
        const key = `${num(r.cluster_id)}:${num(r.story_id)}`;
        let e = out.get(key);
        if (!e) {
          e = {
            link: { clusterId: num(r.cluster_id), storyId: num(r.story_id), domains: [], urls: [] },
            d: new Set(),
            u: new Set(),
          };
          out.set(key, e);
        }
        if (r.domain != null) e.d.add(r.domain as string);
        if (r.role === "source") e.u.add(String(r.url_canonical));
      }
      return [...out.values()].map(({ link, d, u }) => ({
        ...link,
        domains: [...d],
        urls: [...u],
      }));
    },
    async sourceStats(domains) {
      if (!domains.length) return [];
      const rows = await db.all<Row>(sql`
        SELECT domain, weight, seen_count, corroborated_count FROM rs_source_stats
         WHERE domain IN ${sql.in(domains)}`);
      return rows.map((r) => ({
        domain: String(r.domain),
        weight: num(r.weight),
        seen: num(r.seen_count),
        corroborated: num(r.corroborated_count),
      }));
    },
  };
}

/**
 * Scores a run in one transaction: `score` reads through `ScoreReads` and returns the signals,
 * which replace the run's snapshot. Returns what `score` returned alongside.
 */
export function scoreResearchRun<T>(
  space: SpaceRef,
  runId: number,
  score: (reads: ScoreReads) => Promise<{ signals: Omit<RsSignal, "runId">[]; result: T }>,
): Promise<T> {
  return inSpaceTx(space, async (db) => {
    const { signals, result } = await score(scoreReads(db));
    await saveSignals(db, runId, signals);
    return result;
  });
}

// ── Stories: ranking and corroboration ─────────────────────────────────────

export interface StoryRankRow {
  id: number;
  title: string;
  outletCount: number;
  /** Best item fit, 0.5 when unknown. */
  fit: number;
  /** Sum of each item's latest engagement. */
  engagement: number;
}

/**
 * Open stories seen in the last `windowDays` with their fit and engagement. `corroborate`: not
 * corroborated in the last `freshHours`, with an article source. `dossier`: corroborated, with
 * no dossier from the last `freshHours`.
 */
export function storyRankRows(
  space: SpaceRef,
  o: { purpose: "corroborate" | "dossier"; windowDays: number; freshHours: number },
): Promise<StoryRankRow[]> {
  return onSpace(space, async (db) => {
    const cutoff = ts.enc(ago(o.freshHours * HOUR), db.kind);
    const filter =
      o.purpose === "corroborate"
        ? sql`(s.corroborated_at IS NULL OR s.corroborated_at < ${cutoff})
              AND EXISTS (SELECT 1 FROM rs_story_items src WHERE src.story_id = s.id AND src.role = 'source')`
        : sql`s.corroborated_at IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM rs_dossiers d WHERE d.story_id = s.id AND d.created_at > ${cutoff})`;
    const rows = await db.all<Row>(sql`
      SELECT s.id, s.title, s.outlet_count,
             coalesce(max(x.brand_fit), 0.5) AS fit, coalesce(sum(x.eng), 0) AS engagement
        FROM rs_stories s
        JOIN (SELECT si.story_id, i.brand_fit,
                     (SELECT coalesce(views, 0) * 0.01 + coalesce(likes, 0) + 2 * coalesce(comments, 0)
                             + 3 * coalesce(shares, 0)
                        FROM rs_item_metrics WHERE item_id = si.item_id
                       ORDER BY observed_at DESC LIMIT 1) AS eng
                FROM rs_story_items si JOIN rs_items i ON i.id = si.item_id) x ON x.story_id = s.id
       WHERE s.status = 'open' AND s.last_seen >= ${ts.enc(ago(o.windowDays * 24 * HOUR), db.kind)}
         AND ${filter}
       GROUP BY s.id, s.title, s.outlet_count`);
    return rows.map((r) => ({
      id: num(r.id),
      title: String(r.title),
      outletCount: num(r.outlet_count),
      fit: num(r.fit),
      engagement: num(r.engagement),
    }));
  });
}

/** Distinct web items with a title first seen in the last `days`. */
export function recentWebTitles(
  space: SpaceRef,
  o: { days: number; limit: number },
): Promise<{ url: string; title: string }[]> {
  return onSpace(space, async (db) => {
    const rows = await db.all<Row>(sql`
      SELECT DISTINCT url_canonical AS url, title FROM rs_items
       WHERE platform = 'web' AND title IS NOT NULL
         AND first_seen_at >= ${ts.enc(ago(o.days * 24 * HOUR), db.kind)}
       LIMIT ${o.limit}`);
    return rows.map((r) => ({ url: String(r.url), title: String(r.title) }));
  });
}

/** Canonical URLs of a story's own source items. */
export function storySourceItemUrls(space: SpaceRef, storyId: number): Promise<string[]> {
  return onSpace(space, async (db) => {
    const rows = await db.all<Row>(sql`
      SELECT i.url_canonical AS url FROM rs_story_items si JOIN rs_items i ON i.id = si.item_id
       WHERE si.story_id = ${storyId} AND si.role = 'source'`);
    return rows.map((r) => String(r.url));
  });
}

/**
 * Stores a corroboration pass in one transaction: new sources, outlet counts (`previous` kept),
 * and the reliability stats of each outlet newly seen (`corroborated` when enough agreed).
 */
export function saveCorroboration(
  space: SpaceRef,
  o: {
    storyId: number;
    previous: number;
    outletCount: number;
    corroborated: boolean;
    sources: {
      url: string;
      domain: string;
      title: string | null;
      foundVia: "pulse" | "gnews" | "rss" | "sonar";
      overlap: number | null;
    }[];
  },
): Promise<void> {
  return inSpaceTx(space, async (db) => {
    const fresh = new Set<string>();
    for (const s of o.sources)
      if (await addStorySource(db, { storyId: o.storyId, ...s })) fresh.add(s.domain);
    const time = now();
    await updateStory(db, o.storyId, {
      prevOutletCount: o.previous,
      outletCount: o.outletCount,
      lastSeen: time,
      corroboratedAt: time,
    });
    for (const domain of fresh) await bumpSourceStats(db, domain, o.corroborated);
  });
}

// ── Dossiers ───────────────────────────────────────────────────────────────

/** URLs to read for a story: its own items first, then corroborating sources by overlap. */
export function storyReadUrls(space: SpaceRef, storyId: number): Promise<string[]> {
  return onSpace(space, async (db) => {
    const rows = await db.all<Row>(sql`
      SELECT url FROM (
        SELECT i.url_canonical AS url, 0 AS pri, CAST(1 AS REAL) AS overlap FROM rs_story_items si
          JOIN rs_items i ON i.id = si.item_id WHERE si.story_id = ${storyId} AND si.role = 'source'
        UNION ALL
        SELECT url, CASE WHEN found_via = 'pulse' THEN 0 ELSE 1 END, overlap
          FROM rs_story_sources WHERE story_id = ${storyId}
      ) x ORDER BY pri, overlap DESC NULLS LAST, url`);
    return rows.map((r) => String(r.url));
  });
}

/** Gives back a claimed dossier day, so a later run can try again. */
export function releaseDossierDay(space: SpaceRef, day: string): Promise<void> {
  return onSpace(space, async (db) => {
    await db.run(sql`DELETE FROM rs_dossier_days WHERE day = ${day}`);
  });
}

// ── Tools ──────────────────────────────────────────────────────────────────

export interface TopStory {
  signal: RsSignal;
  storyId: number | null;
  outletCount: number;
  sources: RsStorySource[];
  dossier: RsDossier | null;
}

/** The newest signals by rank (up to `limit`), each with its story's outlets and dossier. */
export function topResearchStories(space: SpaceRef, limit: number): Promise<TopStory[]> {
  return onSpace(space, async (db) => {
    const out: TopStory[] = [];
    for (const signal of (await latestSignals(db)).slice(0, limit)) {
      const storyId = Number((signal.components as Record<string, unknown>)?.story_id) || null;
      const story = storyId
        ? await db.one<Row>(sql`SELECT outlet_count FROM rs_stories WHERE id = ${storyId}`)
        : undefined;
      out.push({
        signal,
        storyId,
        outletCount: num(story?.outlet_count ?? 0),
        sources: storyId ? await listStorySources(db, storyId) : [],
        dossier: storyId ? await getDossier(db, storyId) : null,
      });
    }
    return out;
  });
}

/** True when `url` is one the pipeline stored: an item or a story source. */
export function isStoredResearchUrl(space: SpaceRef, url: string): Promise<boolean> {
  return onSpace(space, async (db) => {
    const row = await db.one<Row>(sql`
      SELECT 1 AS hit FROM rs_items WHERE url_canonical = ${url}
      UNION ALL SELECT 1 FROM rs_story_sources WHERE url = ${url} LIMIT 1`);
    return row !== undefined;
  });
}
