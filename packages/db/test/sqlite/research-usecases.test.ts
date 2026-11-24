// The research usecases on SQLite: the statements that differ from Postgres (JSON summary field,
// sqlite-vec distances, the ranking subquery, the score reads) run against a real space file.
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { SpaceRef } from "../../src/db.js";
import { addStorySource, createStory, upsertItem } from "../../src/repos/research.js";
import { useAdapter } from "../../src/scope.js";
import { pgAdapter } from "../../src/pg/adapter.js";
import { openSqlite } from "../../src/sqlite/adapter.js";
import type { SqliteDatabase } from "../../src/sqlite/adapter.js";
import { hasVectors, VECTOR_DIMS } from "../../src/sqlite/vec.js";
import { schemaNameForSpace } from "../../src/tenant.js";
import {
  attachStoryItems,
  clusterResearchItem,
  isStoredResearchUrl,
  openResearchRunByKey,
  saveResearchStage,
  scoreResearchRun,
  stageCountSince,
  storeResearchItem,
  storyRankRows,
  storyReadUrls,
  topResearchStories,
} from "../../src/usecases/research.js";

let dir: string;
let s: SqliteDatabase;
let space: SpaceRef;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "polvo-rs-"));
  s = openSqlite(dir);
  useAdapter(s.adapter);
  const id = randomUUID();
  space = { id, schemaName: schemaNameForSpace(id) };
});
afterEach(async () => {
  useAdapter(pgAdapter);
  await s.close();
  rmSync(dir, { recursive: true, force: true });
});

const unit = (i: number) => Array.from({ length: VECTOR_DIMS }, (_, j) => (j === i ? 1 : 0));
const item = (n: number, platform = "web") => ({
  urlCanonical: `https://news.example/${n}`,
  urlHash: `h${n}`,
  platform,
  title: `Title ${n}`,
  text: `Text ${n}`,
});

describe("research usecases on SQLite", () => {
  it("open a run once per key, store stages in the summary and sum a stage count", async () => {
    const o = { job: "research", key: "k1", trigger: "manual", pulseSlot: new Date() };
    const first = await openResearchRunByKey(space, o);
    const again = await openResearchRunByKey(space, o);
    expect(first.created).toBe(true);
    expect(again).toMatchObject({ created: false, run: { id: first.run.id } });
    await saveResearchStage(space, {
      id: first.run.id,
      stage: "corroborate",
      record: { output: { counts: { sonar: 2 } } },
      last: false,
    });
    await saveResearchStage(space, { id: first.run.id, stage: "dossier", record: {}, last: true });
    const n = await stageCountSince(space, {
      job: "research",
      stage: "corroborate",
      count: "sonar",
      since: new Date(Date.now() - 60_000),
    });
    expect(n).toBe(2);
    const closed = await openResearchRunByKey(space, o);
    expect(closed.run.status).toBe("ok");
    expect(closed.run.summary).toMatchObject({ runKey: "k1", stages: { dossier: {} } });
  });

  it("dedups items by URL and by near vector, clusters, ranks and scores", async () => {
    const vectors = await s.adapter.onSpace(space, (db) => hasVectors(db));
    const run = (
      await openResearchRunByKey(space, {
        job: "research",
        key: "k2",
        trigger: "manual",
        pulseSlot: new Date(),
      })
    ).run;
    const store = (n: number, vec: number[]) =>
      storeResearchItem(space, {
        item: item(n),
        runId: run.id,
        metrics: { likes: n },
        vec,
        model: "m",
        nearDup: { minSimilarity: 0.92, days: 7 },
      });
    expect(await store(1, unit(0))).toBe("new");
    expect(await store(1, unit(0))).toBe("dup_url");
    expect(await store(2, unit(0))).toBe(vectors ? "dup_near" : "new");

    const merge = (c: number[]) => c;
    const a = await clusterResearchItem(space, {
      itemId: 1,
      model: "m",
      vec: unit(1),
      fit: 0.9,
      label: "a",
      since: new Date(Date.now() - 86_400_000),
      minCosine: 0.8,
      merge,
    });
    expect(a.created).toBe(true);

    const ids = await attachStoryItems(space, [
      { storyId: null, title: "Story", items: [{ itemId: 1, role: "source" }] },
    ]);
    expect(ids).toHaveLength(1);
    await addStorySource(space, {
      storyId: ids[0]!,
      url: "https://other.example/x",
      domain: "other.example",
      foundVia: "gnews",
      overlap: 0.5,
    });
    expect(await storyReadUrls(space, ids[0]!)).toEqual([
      "https://news.example/1",
      "https://other.example/x",
    ]);
    const ranked = await storyRankRows(space, {
      purpose: "corroborate",
      windowDays: 3,
      freshHours: 24,
    });
    expect(ranked).toEqual([
      { id: ids[0], title: "Story", outletCount: 0, fit: 0.9, engagement: 1 },
    ]);

    const now = new Date();
    const read = await scoreResearchRun(space, run.id, async (r) => {
      const clusters = await r.clusters({
        activeSince: new Date(now.getTime() - 3_600_000),
        noveltyFrom: new Date(now.getTime() - 86_400_000 * 28),
        noveltyTo: new Date(now.getTime() - 3_600_000),
      });
      const members = await r.members(clusters.map((c) => c.id));
      const metrics = await r.latestMetrics(members.map((m) => m.itemId));
      const links = await r.storyLinks(clusters.map((c) => c.id));
      const stats = await r.sourceStats(["other.example"]);
      return {
        signals: [
          {
            rank: 1,
            clusterId: clusters[0]!.id,
            score: 0.5,
            components: { story_id: ids[0] },
            headline: "h",
            itemIds: [1],
          },
        ],
        result: { clusters, members, metrics, links, stats },
      };
    });
    expect(read.clusters).toHaveLength(1);
    expect(read.members[0]).toMatchObject({ itemId: 1, isDup: false, brandFit: 0.9 });
    expect(read.metrics.length).toBeGreaterThan(0);
    expect(read.links).toEqual([
      {
        clusterId: read.clusters[0]!.id,
        storyId: ids[0],
        domains: ["other.example"],
        urls: ["https://news.example/1"],
      },
    ]);
    const top = await topResearchStories(space, 10);
    expect(top[0]).toMatchObject({ storyId: ids[0], outletCount: 0 });
    expect(top[0]!.sources).toHaveLength(1);
    expect(await isStoredResearchUrl(space, "https://other.example/x")).toBe(true);
    expect(await isStoredResearchUrl(space, "https://nowhere.example/")).toBe(false);
  });

  it("create a story by id without touching others", async () => {
    await upsertItem(space, item(9, "x"));
    const story = await createStory(space, { title: "Kept" });
    const ids = await attachStoryItems(space, [
      { storyId: story.id, title: "ignored", items: [{ itemId: 1, role: "reaction" }] },
    ]);
    expect(ids).toEqual([story.id]);
  });
});
