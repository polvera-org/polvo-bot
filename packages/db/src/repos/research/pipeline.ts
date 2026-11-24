import { ts } from "../../codec.js";
import type { Db } from "../../db.js";
import { sql } from "../../sql.js";
import { one } from "../util.js";
import {
  num,
  js,
  vecEnc,
  idsEnc,
  toRun,
  toSource,
  toItem,
  toCluster,
  toSignal,
  assigns,
  fromExcluded,
  values,
  ITEM_COLS,
  CLUSTER_COLS,
} from "./rows.js";
import type { RsRun, RsSource, RsItem, RsNewItem, RsCluster, RsSignal, Row, Cols } from "./rows.js";

// ── Runs and sources ───────────────────────────────────────────────────────

export async function startResearchRun(
  db: Db,
  r: { job: string; pulseSlot: Date; trigger: string },
): Promise<RsRun> {
  const row = await db.one<Row>(sql`
    INSERT INTO rs_runs (job, pulse_slot, trigger, started_at, status, summary)
    VALUES (${r.job}, ${ts.enc(r.pulseSlot, db.kind)}, ${r.trigger},
            ${ts.enc(new Date(), db.kind)}, 'running', ${js.enc({}, db.kind)})
    RETURNING *`);
  return toRun(one(row ? [row] : [], "insert rs_runs"), db.kind);
}

export async function finishResearchRun(
  db: Db,
  id: number,
  r: { status: "ok" | "partial" | "failed"; summary?: Record<string, unknown> },
): Promise<RsRun | null> {
  const row = await db.one<Row>(sql`
    UPDATE rs_runs
    SET status = ${r.status}, summary = ${js.enc(r.summary ?? {}, db.kind)},
        finished_at = ${ts.enc(new Date(), db.kind)}
    WHERE id = ${id}
    RETURNING *`);
  return row ? toRun(row, db.kind) : null;
}

/** True when a cron slot of `job` already finished ok or partial (the slot is done). */
export async function researchSlotDone(db: Db, job: string, pulseSlot: Date): Promise<boolean> {
  const row = await db.one(sql`
    SELECT id FROM rs_runs
    WHERE job = ${job} AND pulse_slot = ${ts.enc(pulseSlot, db.kind)} AND trigger = 'cron'
      AND status IN ('ok', 'partial')
    LIMIT 1`);
  return row !== undefined;
}

/** Inserts or refreshes a source by its key. */
export async function upsertSource(
  db: Db,
  s: { sourceKey: string; kind: string; config: unknown },
): Promise<RsSource> {
  const row = await db.one<Row>(sql`
    INSERT INTO rs_sources (source_key, kind, config)
    VALUES (${s.sourceKey}, ${s.kind}, ${js.enc(s.config, db.kind)})
    ON CONFLICT (source_key) DO UPDATE SET kind = excluded.kind, config = excluded.config
    RETURNING *`);
  return toSource(one(row ? [row] : [], "upsert rs_sources"), db.kind);
}

export async function listSources(db: Db): Promise<RsSource[]> {
  const rows = await db.all<Row>(sql`SELECT * FROM rs_sources ORDER BY source_key`);
  return rows.map((r) => toSource(r, db.kind));
}

export async function markSourceResult(db: Db, id: number, error: string | null): Promise<void> {
  await db.run(
    error === null
      ? sql`UPDATE rs_sources SET last_ok_at = ${ts.enc(new Date(), db.kind)}, last_error = NULL
            WHERE id = ${id}`
      : sql`UPDATE rs_sources SET last_error = ${error.slice(0, 500)} WHERE id = ${id}`,
  );
}

export async function recordRunSource(
  db: Db,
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
  const cols: Cols = {
    runId: ["run_id"],
    sourceId: ["source_id"],
    status: ["status"],
    itemsSeen: ["items_seen"],
    itemsNew: ["items_new"],
    durationMs: ["duration_ms"],
    error: ["error"],
  };
  await db.run(sql`
    INSERT INTO rs_run_sources ${values(db, row, cols)}
    ON CONFLICT (run_id, source_id) DO UPDATE SET ${sql.join(fromExcluded(row, cols))}`);
}

// ── Items ──────────────────────────────────────────────────────────────────

/** Inserts an item by `url_hash`; an existing one is returned unchanged with `created: false`. */
export async function upsertItem(
  db: Db,
  item: RsNewItem,
): Promise<{ item: RsItem; created: boolean }> {
  const row = await db.one<Row>(sql`
    INSERT INTO rs_items ${values(db, { firstSeenAt: new Date(), ...item }, ITEM_COLS)}
    ON CONFLICT (url_hash) DO NOTHING
    RETURNING *`);
  if (row) return { item: toItem(row, db.kind), created: true };
  const existing = await db.one<Row>(sql`SELECT * FROM rs_items WHERE url_hash = ${item.urlHash}`);
  return {
    item: toItem(one(existing ? [existing] : [], "rs_items by hash"), db.kind),
    created: false,
  };
}

export async function getItemsByIds(db: Db, ids: number[]): Promise<RsItem[]> {
  if (ids.length === 0) return [];
  const rows = await db.all<Row>(sql`SELECT * FROM rs_items WHERE id IN ${sql.in(ids)}`);
  return rows.map((r) => toItem(r, db.kind));
}

export async function updateItem(
  db: Db,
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
  const set = assigns(db, patch, ITEM_COLS);
  if (set.length === 0) return;
  await db.run(sql`UPDATE rs_items SET ${sql.join(set)} WHERE id = ${id}`);
}

/** Items first seen since `since`, newest first. */
export async function listItemsSince(db: Db, since: Date, limit = 500): Promise<RsItem[]> {
  const rows = await db.all<Row>(sql`
    SELECT * FROM rs_items WHERE first_seen_at >= ${ts.enc(since, db.kind)}
    ORDER BY first_seen_at DESC LIMIT ${limit}`);
  return rows.map((r) => toItem(r, db.kind));
}

export async function recordItemMetrics(
  db: Db,
  m: {
    itemId: number;
    runId: number;
    views?: number | null;
    likes?: number | null;
    comments?: number | null;
    shares?: number | null;
  },
): Promise<void> {
  await db.run(sql`
    INSERT INTO rs_item_metrics (item_id, run_id, observed_at, views, likes, comments, shares)
    VALUES (${m.itemId}, ${m.runId}, ${ts.enc(new Date(), db.kind)}, ${m.views ?? null},
            ${m.likes ?? null}, ${m.comments ?? null}, ${m.shares ?? null})
    ON CONFLICT DO NOTHING`);
}

// ── Embeddings and clusters (pgvector / sqlite-vec) ────────────────────────

export async function upsertEmbedding(
  db: Db,
  itemId: number,
  model: string,
  vec: number[],
): Promise<void> {
  const v = vecEnc(vec);
  await db.run(sql`
    INSERT INTO rs_embeddings (item_id, model, vec) VALUES (${itemId}, ${model}, ${v})
    ON CONFLICT (item_id) DO UPDATE SET model = excluded.model, vec = excluded.vec`);
  if (db.kind === "sqlite") {
    // vec0 has no upsert.
    await db.run(sql`DELETE FROM rs_embeddings_vec WHERE rowid = ${itemId}`);
    await db.run(sql`INSERT INTO rs_embeddings_vec (rowid, embedding) VALUES (${itemId}, ${v})`);
  }
}

/** Nearest items by cosine distance (hnsw on Postgres, vec0 KNN on SQLite). */
export async function nearestItems(
  db: Db,
  vec: number[],
  limit = 10,
): Promise<{ itemId: number; distance: number }[]> {
  const v = vecEnc(vec);
  const rows = await db.all<Row>(
    db.kind === "pg"
      ? sql`SELECT item_id, vec <=> ${v} AS distance FROM rs_embeddings
            ORDER BY distance LIMIT ${limit}`
      : sql`SELECT rowid AS item_id, distance FROM rs_embeddings_vec
            WHERE embedding MATCH ${v} AND k = ${limit} ORDER BY distance`,
  );
  return rows.map((r) => ({ itemId: num(r.item_id), distance: num(r.distance) }));
}

export async function createCluster(
  db: Db,
  c: { label?: string | null; centroid: number[]; nItems?: number },
): Promise<RsCluster> {
  const now = new Date();
  const row = await db.one<Row>(sql`
    INSERT INTO rs_clusters ${values(db, { ...c, firstSeenAt: now, lastSeenAt: now }, CLUSTER_COLS)}
    RETURNING *`);
  return toCluster(one(row ? [row] : [], "insert rs_clusters"), db.kind);
}

export async function updateCluster(
  db: Db,
  id: number,
  patch: { label?: string | null; centroid?: number[]; nItems?: number },
): Promise<void> {
  const set = assigns(db, { ...patch, lastSeenAt: new Date() }, CLUSTER_COLS);
  await db.run(sql`UPDATE rs_clusters SET ${sql.join(set)} WHERE id = ${id}`);
}

/** Nearest clusters by cosine distance among those seen since `since`. */
export async function nearestClusters(
  db: Db,
  vec: number[],
  opts: { since?: Date; limit?: number } = {},
): Promise<{ cluster: RsCluster; distance: number }[]> {
  const v = vecEnc(vec);
  const distance =
    db.kind === "pg" ? sql`centroid <=> ${v}` : sql`vec_distance_cosine(centroid, ${v})`;
  const where = opts.since ? sql`WHERE last_seen_at >= ${ts.enc(opts.since, db.kind)}` : sql``;
  const rows = await db.all<Row>(sql`
    SELECT *, ${distance} AS distance FROM rs_clusters ${where}
    ORDER BY distance LIMIT ${opts.limit ?? 5}`);
  return rows.map((r) => ({ cluster: toCluster(r, db.kind), distance: num(r.distance) }));
}

// ── Signals ────────────────────────────────────────────────────────────────

/** Replaces a run's signal snapshot. Several statements: call inside `inSpaceTx`. */
export async function saveSignals(
  db: Db,
  runId: number,
  signals: Omit<RsSignal, "runId">[],
): Promise<void> {
  await db.run(sql`DELETE FROM rs_signals WHERE run_id = ${runId}`);
  if (signals.length === 0) return;
  const rows = signals.map(
    (s) =>
      sql`(${runId}, ${s.rank}, ${s.clusterId}, ${s.score}, ${js.enc(s.components, db.kind)},
           ${s.headline}, ${idsEnc(s.itemIds, db.kind)})`,
  );
  await db.run(sql`
    INSERT INTO rs_signals (run_id, rank, cluster_id, score, components, headline, item_ids)
    VALUES ${sql.join(rows)}`);
}

/** The signals of the newest run that has any, by rank. */
export async function latestSignals(db: Db): Promise<RsSignal[]> {
  const rows = await db.all<Row>(sql`
    SELECT * FROM rs_signals WHERE run_id = (SELECT max(run_id) FROM rs_signals)
    ORDER BY rank`);
  return rows.map((r) => toSignal(r, db.kind));
}
