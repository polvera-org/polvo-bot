/**
 * Multi-statement and transactional operations for `packages/plugins/research`: one named function
 * per former handle-holding block, each on one connection (`onSpace`) or one transaction
 * (`inSpaceTx`), plus the pipeline's own reads that used to be raw SQL in the plugin.
 *
 * Time windows are measured on the app clock (`now()`), the clock the repositories stamp rows
 * with; callers pass window lengths, not instants. Vectors: pgvector `<=>` on Postgres,
 * sqlite-vec `vec_distance_cosine` over the JSON base columns on SQLite.
 */
import { ts } from "../codec.js";
import type { Db, SpaceRef } from "../db.js";
import type { Sql } from "../sql.js";
import { addStoryItems, createStory } from "../repos/research/stories.js";
import {
  createCluster,
  markSourceResult,
  nearestClusters,
  recordItemMetrics,
  recordRunSource,
  updateCluster,
  updateItem,
  upsertEmbedding,
  upsertItem,
  upsertSource,
} from "../repos/research/pipeline.js";
import { js, num, str, toRun, vecEnc } from "../repos/research/rows.js";
import type { RsNewItem, RsRun, Row } from "../repos/research/rows.js";
import { inSpaceTx, onSpace } from "../scope.js";
import { sql } from "../sql.js";
import { now, stamp } from "../repos/rows.js";

export * from "./research-stories.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number): Date => new Date(Date.now() - ms);

/** Cosine distance between two vector expressions. */
const cosineDistance = (db: Db, a: Sql, b: Sql): Sql =>
  db.kind === "pg" ? sql`(${a} <=> ${b})` : sql`vec_distance_cosine(${a}, ${b})`;

/** `summary->>key` on Postgres, `json_extract` on SQLite. */
const summaryField = (db: Db, key: string) =>
  db.kind === "pg" ? sql`summary->>${key}` : sql`json_extract(summary, ${`$.${key}`})`;

// ── Research runs ──────────────────────────────────────────────────────────

/**
 * The run of `job` whose `summary.runKey` is `key`, opened (summary `{runKey, stages: {}}`) if
 * there is none. Serialised per space and key, so two attempts racing on one key share one run
 * (the lock key names the schema: Postgres advisory locks are database-wide).
 */
export function openResearchRunByKey(
  space: SpaceRef,
  o: { job: string; key: string; trigger: string; pulseSlot: Date },
): Promise<{ run: RsRun; created: boolean }> {
  return inSpaceTx(space, async (db) => {
    await db.lock(`rs_runs:${space.schemaName}:${o.key}`);
    const found = await db.one<Row>(sql`
      SELECT * FROM rs_runs WHERE job = ${o.job} AND ${summaryField(db, "runKey")} = ${o.key}
      ORDER BY id LIMIT 1`);
    if (found) return { run: toRun(found, db.kind), created: false };
    const row = await db.one<Row>(sql`
      INSERT INTO rs_runs (job, pulse_slot, trigger, started_at, status, summary)
      VALUES (${o.job}, ${ts.enc(o.pulseSlot, db.kind)}, ${o.trigger},
              ${stamp(db.kind)}, 'running', ${js.enc({ runKey: o.key, stages: {} }, db.kind)})
      RETURNING *`);
    return { run: toRun(row!, db.kind), created: true };
  });
}

export function getResearchRunOfJob(
  space: SpaceRef,
  job: string,
  id: number,
): Promise<RsRun | null> {
  return onSpace(space, async (db) => {
    const row = await db.one<Row>(sql`SELECT * FROM rs_runs WHERE id = ${id} AND job = ${job}`);
    return row ? toRun(row, db.kind) : null;
  });
}

/** Stores `summary.stages[stage] = record`; `last` closes the run (`ok`, `finished_at`). */
export function saveResearchStage(
  space: SpaceRef,
  o: { id: number; stage: string; record: unknown; last: boolean },
): Promise<void> {
  return inSpaceTx(space, async (db) => {
    await db.lock(`rs_runs:${space.schemaName}:id:${o.id}`);
    const row = await db.one<Row>(sql`SELECT summary FROM rs_runs WHERE id = ${o.id}`);
    if (!row) return;
    const summary = { ...((js.dec(row.summary, db.kind) ?? {}) as Record<string, unknown>) };
    summary.stages = {
      ...((summary.stages ?? {}) as Record<string, unknown>),
      [o.stage]: o.record,
    };
    const close = o.last ? sql`, status = 'ok', finished_at = ${stamp(db.kind)}` : sql``;
    await db.run(
      sql`UPDATE rs_runs SET summary = ${js.enc(summary, db.kind)} ${close} WHERE id = ${o.id}`,
    );
  });
}

/** Sum of `summary.stages[stage].output.counts[count]` over the runs of `job` started since `since`. */
export function stageCountSince(
  space: SpaceRef,
  o: { job: string; stage: string; count: string; since: Date },
): Promise<number> {
  return onSpace(space, async (db) => {
    const rows = await db.all<Row>(sql`
      SELECT summary FROM rs_runs WHERE job = ${o.job} AND started_at >= ${ts.enc(o.since, db.kind)}`);
    let n = 0;
    for (const r of rows) {
      const s = js.dec(r.summary, db.kind) as {
        stages?: Record<string, { output?: { counts?: Record<string, unknown> } }>;
      } | null;
      const v = Number(s?.stages?.[o.stage]?.output?.counts?.[o.count] ?? 0);
      if (Number.isFinite(v)) n += v;
    }
    return n;
  });
}

/** Sources failing with no success in the last two days (plugin health). */
export function failingResearchSources(
  space: SpaceRef,
  limit = 5,
): Promise<{ sourceKey: string; lastError: string }[]> {
  return onSpace(space, async (db) => {
    const cutoff = ts.enc(ago(2 * DAY), db.kind);
    const rows = await db.all<Row>(sql`
      SELECT source_key, last_error FROM rs_sources
       WHERE last_error IS NOT NULL AND (last_ok_at IS NULL OR last_ok_at < ${cutoff})
       ORDER BY source_key LIMIT ${limit}`);
    return rows.map((r) => ({ sourceKey: String(r.source_key), lastError: String(r.last_error) }));
  });
}

// ── Collect ────────────────────────────────────────────────────────────────

/** Upserts every source; returns their ids in order. */
export function upsertResearchSources(
  space: SpaceRef,
  sources: { sourceKey: string; kind: string; config: unknown }[],
): Promise<number[]> {
  return onSpace(space, async (db) => {
    const ids: number[] = [];
    for (const s of sources) ids.push((await upsertSource(db, s)).id);
    return ids;
  });
}

/** Records how each source did in a run, and marks it ok / failing (`error` undefined: untouched). */
export function recordResearchSourceResults(
  space: SpaceRef,
  results: {
    runId: number;
    sourceId: number;
    status: string;
    itemsSeen: number;
    itemsNew: number;
    durationMs: number;
    error: string | null;
    /** null: ok; a string: failing; undefined: leave the source's status as it is. */
    mark?: string | null;
  }[],
): Promise<void> {
  return onSpace(space, async (db) => {
    for (const { mark, ...r } of results) {
      await recordRunSource(db, r);
      if (mark !== undefined) await markSourceResult(db, r.sourceId, mark);
    }
  });
}

type Metrics = {
  views?: number | null;
  likes?: number | null;
  comments?: number | null;
  shares?: number | null;
};

/**
 * One collected item, with two-layer dedup: `dup_url` (same `url_hash`; its metrics go to the
 * root item) or `dup_near` (a web item whose embedding is within `nearDup.minSimilarity` of one
 * seen in the last `nearDup.days`), else `new` (stored with its embedding and metrics).
 */
export function storeResearchItem(
  space: SpaceRef,
  o: {
    item: Omit<RsNewItem, "duplicateOf">;
    runId: number;
    metrics?: Metrics | null;
    vec: number[] | null;
    model: string;
    nearDup: { minSimilarity: number; days: number };
  },
): Promise<"new" | "dup_url" | "dup_near"> {
  return inSpaceTx(space, async (db) => {
    const existing = await db.one<Row>(
      sql`SELECT id, duplicate_of FROM rs_items WHERE url_hash = ${o.item.urlHash}`,
    );
    if (existing) {
      const root = num(existing.duplicate_of ?? existing.id);
      if (o.metrics) await recordItemMetrics(db, { itemId: root, runId: o.runId, ...o.metrics });
      return "dup_url";
    }
    let duplicateOf: number | null = null;
    if (o.vec && o.item.platform === "web") {
      const v = vecEnc(o.vec);
      const dist = cosineDistance(db, sql`e.vec`, sql`${v}`);
      const near = await db.one<Row>(sql`
        SELECT coalesce(i.duplicate_of, i.id) AS root, 1 - ${dist} AS sim
          FROM rs_embeddings e JOIN rs_items i ON i.id = e.item_id
         WHERE i.platform = 'web' AND i.first_seen_at >= ${ts.enc(ago(o.nearDup.days * DAY), db.kind)}
         ORDER BY ${dist} LIMIT 1`);
      if (near && num(near.sim) >= o.nearDup.minSimilarity) duplicateOf = num(near.root);
    }
    const { item, created } = await upsertItem(db, { ...o.item, duplicateOf });
    if (!created) return "dup_url";
    if (duplicateOf === null && o.vec) await upsertEmbedding(db, item.id, o.model, o.vec);
    if (o.metrics && duplicateOf === null)
      await recordItemMetrics(db, { itemId: item.id, runId: o.runId, ...o.metrics });
    return duplicateOf === null ? "new" : "dup_near";
  });
}

// ── Enrich ─────────────────────────────────────────────────────────────────

export interface PendingEnrichment {
  id: number;
  platform: string;
  title: string | null;
  text: string | null;
  author: string | null;
  /** ISO-8601. */
  publishedAt: string | null;
  topic: string | null;
}

/** Canonical items without enrichment first seen in the last `hours`, newest first. */
export function pendingEnrichment(
  space: SpaceRef,
  o: { hours: number; limit: number },
): Promise<PendingEnrichment[]> {
  return onSpace(space, async (db) => {
    const rows = await db.all<Row>(sql`
      SELECT id, platform, title, text, author, published_at, topic FROM rs_items
       WHERE enrichment IS NULL AND duplicate_of IS NULL
         AND first_seen_at >= ${ts.enc(ago(o.hours * HOUR), db.kind)}
       ORDER BY first_seen_at DESC, id DESC LIMIT ${o.limit}`);
    return rows.map((r) => ({
      id: num(r.id),
      platform: String(r.platform),
      title: str(r.title),
      text: str(r.text),
      author: str(r.author),
      publishedAt: r.published_at == null ? null : ts.dec(r.published_at, db.kind).toISOString(),
      topic: str(r.topic),
    }));
  });
}

export function saveEnrichments(
  space: SpaceRef,
  rows: { id: number; enrichment: unknown }[],
): Promise<void> {
  return onSpace(space, async (db) => {
    for (const r of rows)
      await updateItem(db, r.id, { enrichment: r.enrichment, enrichedAt: now() });
  });
}

// ── Cluster ────────────────────────────────────────────────────────────────

/** Enriched canonical items with no cluster, first seen in the last `days`, oldest first. */
export function unclusteredItems(
  space: SpaceRef,
  o: { days: number; limit: number },
): Promise<{ id: number; enrichment: unknown }[]> {
  return onSpace(space, async (db) => {
    const rows = await db.all<Row>(sql`
      SELECT id, enrichment FROM rs_items
       WHERE enrichment IS NOT NULL AND duplicate_of IS NULL AND cluster_id IS NULL
         AND first_seen_at >= ${ts.enc(ago(o.days * DAY), db.kind)}
       ORDER BY first_seen_at, id LIMIT ${o.limit}`);
    return rows.map((r) => ({ id: num(r.id), enrichment: js.dec(r.enrichment, db.kind) }));
  });
}

/**
 * Puts one item in a theme cluster: the nearest seen since `since` when within `minCosine`
 * (running-mean centroid via `merge`), else a new one. Returns whether a cluster was created.
 */
export function clusterResearchItem(
  space: SpaceRef,
  o: {
    itemId: number;
    model: string;
    vec: number[];
    fit: number | null;
    label: string | null;
    since: Date;
    minCosine: number;
    merge: (centroid: number[], n: number, vec: number[]) => number[];
  },
): Promise<{ created: boolean }> {
  return inSpaceTx(space, async (db) => {
    await upsertEmbedding(db, o.itemId, o.model, o.vec);
    const [near] = await nearestClusters(db, o.vec, { since: o.since, limit: 1 });
    let clusterId: number;
    let created = false;
    if (near && 1 - near.distance >= o.minCosine) {
      clusterId = near.cluster.id;
      await updateCluster(db, clusterId, {
        centroid: o.merge(near.cluster.centroid, near.cluster.nItems, o.vec),
        nItems: near.cluster.nItems + 1,
      });
    } else {
      clusterId = (await createCluster(db, { label: o.label, centroid: o.vec, nItems: 1 })).id;
      created = true;
    }
    await updateItem(db, o.itemId, { clusterId, brandFit: o.fit });
    return { created };
  });
}

export interface StoryCandidates {
  items: { id: number; url: string; title: string | null; text: string | null; platform: string }[];
  /** One row per (open story, item); `url` / `itemTitle` null for a story without items. */
  open: { id: number; title: string; url: string | null; itemTitle: string | null }[];
}

/** Canonical items in no story (last `itemDays`), and open stories seen in the last `openDays`. */
export function storyCandidates(
  space: SpaceRef,
  o: { itemDays: number; openDays: number },
): Promise<StoryCandidates> {
  return onSpace(space, async (db) => {
    const items = await db.all<Row>(sql`
      SELECT i.id, i.url_canonical AS url, i.title, i.text, i.platform FROM rs_items i
       WHERE i.duplicate_of IS NULL AND i.first_seen_at >= ${ts.enc(ago(o.itemDays * DAY), db.kind)}
         AND NOT EXISTS (SELECT 1 FROM rs_story_items si WHERE si.item_id = i.id)
       ORDER BY i.first_seen_at, i.id LIMIT 1000`);
    const open = await db.all<Row>(sql`
      SELECT s.id, s.title, i.url_canonical AS url, i.title AS item_title
        FROM rs_stories s
        LEFT JOIN rs_story_items si ON si.story_id = s.id
        LEFT JOIN rs_items i ON i.id = si.item_id
       WHERE s.status = 'open' AND s.last_seen >= ${ts.enc(ago(o.openDays * DAY), db.kind)}
       ORDER BY s.id`);
    return {
      items: items.map((r) => ({
        id: num(r.id),
        url: String(r.url),
        title: str(r.title),
        text: str(r.text),
        platform: String(r.platform),
      })),
      open: open.map((r) => ({
        id: num(r.id),
        title: String(r.title),
        url: str(r.url),
        itemTitle: str(r.item_title),
      })),
    };
  });
}

/**
 * Attaches items to stories in one transaction: stories without an id are created first, then
 * every group's items are added and its `last_seen` moved to now. Returns the story ids in order.
 */
export function attachStoryItems(
  space: SpaceRef,
  groups: {
    storyId: number | null;
    title: string;
    items: { itemId: number; role?: "source" | "reaction" }[];
  }[],
): Promise<number[]> {
  return inSpaceTx(space, async (db) => {
    const ids: number[] = [];
    for (const g of groups) ids.push(g.storyId ?? (await createStory(db, { title: g.title })).id);
    for (const [i, g] of groups.entries()) await addStoryItems(db, ids[i]!, g.items);
    if (ids.length)
      await db.run(sql`
        UPDATE rs_stories SET last_seen = ${stamp(db.kind)} WHERE id IN ${sql.in(ids)}`);
    return ids;
  });
}
