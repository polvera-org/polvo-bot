import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Db } from "../src/db.js";

import type { TenantContext } from "../src/index.js";
import { render } from "../src/sql.js";
import type { Sql } from "../src/sql.js";
import {
  openTestDb,
  postgresReachable,
  SKIP_MESSAGE,
  withSpaceDb,
  withSpaceTx,
  violates,
} from "./helpers.js";
import type { TestSpaces } from "./helpers.js";
import {
  createCluster,
  finishResearchRun,
  latestSignals,
  nearestClusters,
  nearestItems,
  researchSlotDone,
  saveSignals,
  startResearchRun,
  upsertEmbedding,
  upsertItem,
  upsertSource,
} from "../src/repos/research/pipeline.js";
import {
  addStoryItems,
  addStorySource,
  bumpSourceStats,
  claimDossierDay,
  createStory,
  getDossier,
  getItemText,
  insertHeadline,
  putDossier,
  putItemText,
  upsertQuote,
  upsertSeries,
} from "../src/repos/research/stories.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

/** A unit vector along axis `i` (768 dims), optionally nudged toward axis `j`. */
const vec = (i: number, j?: number): number[] => {
  const v = new Array<number>(768).fill(0);
  v[i] = 1;
  if (j !== undefined) v[j] = 0.2;
  return v;
};

describe.skipIf(!reachable)("research tables (@polvo/db/research)", () => {
  let t: TestSpaces;
  let S: TenantContext;

  beforeAll(async () => {
    t = await openTestDb();
    S = (await t.space("research")).ctx;
  });
  afterAll(async () => {
    await t.cleanup();
  });

  it("a repeated stage writes nothing new", async () => {
    const src = await withSpaceDb(S, (db) =>
      upsertSource(db, { sourceKey: "rss:hn", kind: "rss", config: { url: "u" } }),
    );
    const src2 = await withSpaceDb(S, (db) =>
      upsertSource(db, { sourceKey: "rss:hn", kind: "rss", config: { url: "v" } }),
    );
    expect(src2.id).toBe(src.id);
    const run = await withSpaceDb(S, (db) =>
      startResearchRun(db, {
        job: "pulse",
        pulseSlot: new Date("2026-11-10T06:00:00Z"),
        trigger: "cron",
      }),
    );
    const item = {
      urlCanonical: "https://e.x/a",
      urlHash: "a".repeat(64),
      platform: "web",
      title: "A",
      sourceId: src.id,
      firstRunId: run.id,
    };
    const first = await withSpaceDb(S, (db) => upsertItem(db, item));
    const second = await withSpaceDb(S, (db) => upsertItem(db, { ...item, title: "changed" }));
    expect(first.created).toBe(true);
    expect(second).toMatchObject({ created: false, item: { id: first.item.id, title: "A" } });

    expect(await withSpaceDb(S, (db) => researchSlotDone(db, "pulse", run.pulseSlot))).toBe(false);
    await withSpaceDb(S, (db) =>
      finishResearchRun(db, run.id, { status: "ok", summary: { items: 1 } }),
    );
    expect(await withSpaceDb(S, (db) => researchSlotDone(db, "pulse", run.pulseSlot))).toBe(true);
    // The second ok run of the same cron slot is refused by the unique index.
    await expect(
      withSpaceDb(S, async (db) => {
        const r = await startResearchRun(db, {
          job: "pulse",
          pulseSlot: run.pulseSlot,
          trigger: "cron",
        });
        await finishResearchRun(db, r.id, { status: "ok" });
      }),
    ).rejects.toSatisfy(violates("rs_runs_job_slot_ok"));

    expect(await withSpaceDb(S, (db) => claimDossierDay(db, "2026-11-10"))).toBe(true);
    expect(await withSpaceDb(S, (db) => claimDossierDay(db, "2026-11-10"))).toBe(false);
    expect(
      await withSpaceDb(S, (db) =>
        insertHeadline(db, { url: "https://n.x/1", title: "h", publishedAt: new Date() }),
      ),
    ).toBe(true);
    expect(
      await withSpaceDb(S, (db) =>
        insertHeadline(db, { url: "https://n.x/1", title: "h", publishedAt: new Date() }),
      ),
    ).toBe(false);
  });

  it("pgvector: nearest items and clusters by cosine distance", async () => {
    const ids = await withSpaceTx(S, async (db) => {
      const out: number[] = [];
      for (let i = 0; i < 5; i++) {
        const { item } = await upsertItem(db, {
          urlCanonical: `https://e.x/v${i}`,
          urlHash: String(i).repeat(64),
          platform: "web",
        });
        await upsertEmbedding(db, item.id, "nomic-embed-text", vec(i));
        out.push(item.id);
      }
      return out;
    });
    const near = await withSpaceDb(S, (db) => nearestItems(db, vec(3, 1), 2));
    expect(near[0]!.itemId).toBe(ids[3]);
    expect(near[1]!.itemId).toBe(ids[1]);
    expect(near[0]!.distance).toBeLessThan(near[1]!.distance);

    const c1 = await withSpaceDb(S, (db) => createCluster(db, { label: "one", centroid: vec(10) }));
    await withSpaceDb(S, (db) => createCluster(db, { label: "two", centroid: vec(20) }));
    const nc = await withSpaceDb(S, (db) => nearestClusters(db, vec(10, 20), { limit: 1 }));
    expect(nc[0]!.cluster.id).toBe(c1.id);

    const run = await withSpaceDb(S, (db) =>
      startResearchRun(db, { job: "pulse", pulseSlot: new Date(), trigger: "manual" }),
    );
    await withSpaceTx(S, (db) =>
      saveSignals(db, run.id, [
        {
          rank: 1,
          clusterId: c1.id,
          score: 0.9,
          components: {},
          headline: "H",
          itemIds: [ids[0]!],
        },
      ]),
    );
    expect((await withSpaceDb(S, (db) => latestSignals(db))).map((s) => s.headline)).toEqual(["H"]);
  });

  it("stories, sources, texts, dossiers, markets round-trip", async () => {
    const story = await withSpaceDb(S, (db) => createStory(db, { title: "Story" }));
    const { item } = await withSpaceDb(S, (db) =>
      upsertItem(db, { urlCanonical: "https://e.x/s", urlHash: "f".repeat(64), platform: "web" }),
    );
    await withSpaceDb(S, (db) =>
      addStoryItems(db, story.id, [{ itemId: item.id }, { itemId: item.id }]),
    );
    expect(
      await withSpaceDb(S, (db) =>
        addStorySource(db, {
          storyId: story.id,
          url: "https://o.x/1",
          domain: "o.x",
          foundVia: "gnews",
        }),
      ),
    ).toBe(true);
    expect(
      await withSpaceDb(S, (db) =>
        addStorySource(db, {
          storyId: story.id,
          url: "https://o.x/1",
          domain: "o.x",
          foundVia: "gnews",
        }),
      ),
    ).toBe(false);
    await withSpaceDb(S, (db) => bumpSourceStats(db, "o.x", true));
    await withSpaceDb(S, (db) => bumpSourceStats(db, "o.x", false));
    await withSpaceDb(S, (db) =>
      putItemText(db, { url: "https://o.x/1", status: "ok", text: "body", chars: 4 }),
    );
    expect(await withSpaceDb(S, (db) => getItemText(db, "https://o.x/1"))).toMatchObject({
      status: "ok",
      chars: 4,
    });
    await withSpaceDb(S, (db) => putDossier(db, { storyId: story.id, model: "m", json: { a: 1 } }));
    await withSpaceDb(S, (db) =>
      putDossier(db, { storyId: story.id, model: "m2", json: { a: 2 } }),
    );
    expect(await withSpaceDb(S, (db) => getDossier(db, story.id))).toMatchObject({
      model: "m2",
      json: { a: 2 },
    });
    await withSpaceDb(S, (db) =>
      upsertQuote(db, { symbol: "^BVSP", price: 1, fetchedAt: new Date() }),
    );
    await withSpaceDb(S, (db) =>
      upsertQuote(db, { symbol: "^BVSP", price: 2, fetchedAt: new Date() }),
    );
    await withSpaceDb(S, (db) =>
      upsertSeries(db, [{ symbol: "^BVSP", day: "2026-11-09", close: 1 }]),
    );
    await withSpaceDb(S, (db) =>
      upsertSeries(db, [{ symbol: "^BVSP", day: "2026-11-09", close: 3 }]),
    );
  });
});

describe("research vectors on SQLite (sqlite-vec statements)", () => {
  /** A `Db` that records rendered statements and answers from `rows`. */
  const fake = (rows: Record<string, unknown>[] = []) => {
    const seen: { text: string; params: unknown[] }[] = [];
    const db: Db = {
      kind: "sqlite",
      all: <R>(q: Sql) => (seen.push(render(q, "sqlite")), Promise.resolve(rows as R[])),
      one: <R>(q: Sql) => (
        seen.push(render(q, "sqlite")),
        Promise.resolve(rows[0] as R | undefined)
      ),
      run: (q: Sql) => (seen.push(render(q, "sqlite")), Promise.resolve({ changes: 1 })),
      lock: () => Promise.resolve(),
    };
    return { db, seen };
  };
  const flat = (t: string) => t.replace(/\s+/g, " ").trim();

  it("upsertEmbedding keeps the vec0 index in step with the base row", async () => {
    const { db, seen } = fake();
    await upsertEmbedding(db, 7, "m", [1, 0]);
    expect(seen.map((s) => flat(s.text))).toEqual([
      "INSERT INTO rs_embeddings (item_id, model, vec) VALUES (?, ?, ?) ON CONFLICT (item_id) DO UPDATE SET model = excluded.model, vec = excluded.vec",
      "DELETE FROM rs_embeddings_vec WHERE rowid = ?",
      "INSERT INTO rs_embeddings_vec (rowid, embedding) VALUES (?, ?)",
    ]);
    expect(seen[2]!.params).toEqual([7, "[1,0]"]);
  });

  it("nearestItems is a vec0 KNN query; nearestClusters uses vec_distance_cosine", async () => {
    const items = fake([{ item_id: 3, distance: 0.1 }]);
    expect(await nearestItems(items.db, [0, 1], 2)).toEqual([{ itemId: 3, distance: 0.1 }]);
    expect(flat(items.seen[0]!.text)).toBe(
      "SELECT rowid AS item_id, distance FROM rs_embeddings_vec WHERE embedding MATCH ? AND k = ? ORDER BY distance",
    );
    expect(items.seen[0]!.params).toEqual(["[0,1]", 2]);

    const at = "2026-11-24T00:00:00.000Z";
    const clusters = fake([
      {
        id: 1,
        label: null,
        centroid: "[0,1]",
        n_items: 2,
        first_seen_at: at,
        last_seen_at: at,
        distance: 0,
      },
    ]);
    const [c] = await nearestClusters(clusters.db, [0, 1], { since: new Date(at), limit: 1 });
    expect(c).toMatchObject({ distance: 0, cluster: { id: 1, centroid: [0, 1], nItems: 2 } });
    expect(c!.cluster.lastSeenAt.toISOString()).toBe(at);
    expect(flat(clusters.seen[0]!.text)).toBe(
      "SELECT *, vec_distance_cosine(centroid, ?) AS distance FROM rs_clusters WHERE last_seen_at >= ? ORDER BY distance LIMIT ?",
    );
    expect(clusters.seen[0]!.params).toEqual(["[0,1]", at, 1]);
  });
});
