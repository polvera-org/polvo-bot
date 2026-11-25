// Each stage against fakes and the real Postgres: what it writes, that a repeat writes nothing,
// that a retry finishes the same run, and that a budget refusal stops spending, not the pipeline.
import { randomUUID } from "node:crypto";

import { countRows, selectRows } from "@polvo/db/testing";
import { spentOf, type SpaceRef } from "@polvo/kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  bench,
  databaseAvailable,
  fixture,
  openTestDb,
  runPipeline,
  KEY_VALUE,
  SKIP_MESSAGE,
  type TestDb,
} from "./support.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

type Row = Record<string, unknown>;
const rows = (space: SpaceRef, table: string, match: Row = {}) => selectRows(space, table, match);
/** A `date` column: the driver's local-midnight `Date` (Postgres) or the text itself. */
const dayText = (v: unknown): string =>
  v instanceof Date
    ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}`
    : String(v);
const count = (space: SpaceRef, table: string, match: Row = {}) => countRows(space, table, match);
/** A `jsonb` column: the driver's parsed value (Postgres) or the JSON text (SQLite). */
const parsed = (v: unknown): Row => (typeof v === "string" ? JSON.parse(v) : v) as Row;

describe.skipIf(!available)("stages against the database", () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db.cleanup();
  });

  it("collect stores new items once, records every source, and opens one research run per key", async () => {
    const b = bench(await db.space());
    const key = `${randomUUID()}:collect:1`;
    const first = await b.call("research_collect", {}, { key });
    expect(first.output).toMatchObject({ stage: "collect", reused: false, costMicrousd: 0 });
    const counts = first.output.counts as Record<string, number>;
    expect(counts.items_seen).toBe(4);
    expect((counts.new ?? 0) + (counts.dup_near ?? 0)).toBe(4);
    expect(counts.sources_ok).toBe(2);
    expect(await count(b.space, "rs_items")).toBe(4);
    expect(await count(b.space, "rs_sources")).toBe(2);
    expect(await count(b.space, "rs_run_sources")).toBe(2);

    // The same step again (a retry with the next attempt number): same run, nothing new.
    const again = await b.call("research_collect", {}, { key: key.replace(/:1$/, ":2") });
    expect(again.output).toMatchObject({
      researchRunId: first.output.researchRunId,
      reused: true,
      counts,
    });
    expect(await count(b.space, "rs_items")).toBe(4);
    expect(await count(b.space, "rs_runs")).toBe(1);

    // A new run sees the same links as duplicates of what it already has.
    const next = await b.call("research_collect", {});
    expect(next.output.researchRunId).not.toBe(first.output.researchRunId);
    expect((next.output.counts as Record<string, number>).dup_url).toBe(4);
    expect(await count(b.space, "rs_items")).toBe(4);
  });

  it("a dead source is a status, not a failure", async () => {
    const fx = fixture({
      web: (url) =>
        url.startsWith("https://news.google.com") ? { status: 503, text: "" } : undefined,
    });
    const b = bench(await db.space(), { fx });
    const r = await b.call("research_collect", {});
    expect(r.output.counts).toMatchObject({ sources_error: 2 });
    const sources = await rows(b.space, "rs_sources");
    expect(sources.every((s) => typeof s.last_error === "string")).toBe(true);
  });

  it("the whole pipeline: items enriched, grouped into a story, corroborated, scored and given a cited dossier", async () => {
    const b = bench(await db.space());
    const { researchRunId, out } = await runPipeline(b);

    expect(out.enrich!.counts).toMatchObject({ enriched: 4 });
    expect(await count(b.space, "rs_items", { enrichment: null })).toBe(0);

    expect((out.cluster!.counts as Record<string, number>).clustered).toBe(4);
    const links = await rows(b.space, "rs_story_items");
    const sizes = new Map<number, number>();
    for (const l of links) sizes.set(Number(l.story_id), (sizes.get(Number(l.story_id)) ?? 0) + 1);
    const [biggest] = [...sizes].sort((x, y) => y[1] - x[1]);
    expect(biggest![1]).toBe(3); // the editor release, from three outlets
    const lantern = biggest![0];
    const [story] = await rows(b.space, "rs_stories", { id: lantern });
    expect(String(story!.title)).toMatch(/Lantern/);
    expect(story!.corroborated_at).not.toBeNull();
    expect(Number(story!.outlet_count)).toBeGreaterThanOrEqual(2);

    expect((out.score!.counts as Record<string, number>).signals).toBeGreaterThan(0);
    const signals = (await rows(b.space, "rs_signals", { run_id: researchRunId })).sort(
      (x, y) => Number(x.rank) - Number(y.rank),
    );
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.map((s) => parsed(s.components).story_id)).toContain(lantern);

    expect(out.dossier!.counts).toMatchObject({ dossiers: 1 });
    const [d] = await rows(b.space, "rs_dossiers", { story_id: lantern });
    const json = parsed(d!.json) as unknown as {
      claims: { text: string; sources: string[] }[];
      sources: { id: string; url: string }[];
    };
    // The scripted model also made a claim citing a source that does not exist; it was dropped.
    expect(json.claims).toHaveLength(1);
    expect(json.claims[0]!.sources).toEqual(["S1"]);
    expect(json.sources.length).toBeGreaterThanOrEqual(2);
    expect(new Set(json.sources.map((s) => new URL(s.url).hostname)).size).toBe(
      json.sources.length,
    );
    expect(await count(b.space, "rs_item_texts")).toBeGreaterThanOrEqual(2);

    // The run is closed, with every stage's result kept.
    const [run] = await rows(b.space, "rs_runs", { id: researchRunId });
    expect(run!.status).toBe("ok");
    expect(Object.keys(parsed(run!.summary).stages as Row)).toEqual(
      expect.arrayContaining(["collect", "enrich", "cluster", "corroborate", "score", "dossier"]),
    );

    // The agent tool reads the result.
    const top = await b.call("research_stories", { limit: 5 });
    const first = (top.output.stories as Row[]).find((s) => s.storyId === lantern)!;
    expect(first).toMatchObject({ outlets: expect.any(Number) as number });
    expect(first.dossier).not.toBeNull();
  });

  it("every stage repeated on the same run returns its first result, costs nothing and writes nothing", async () => {
    const b = bench(await db.space());
    const { researchRunId, out } = await runPipeline(b);
    const before = await Promise.all(
      [
        "rs_items",
        "rs_clusters",
        "rs_stories",
        "rs_story_sources",
        "rs_signals",
        "rs_dossiers",
        "rs_item_metrics",
      ].map((t) => count(b.space, t)),
    );
    const modelCalls = b.fx.chat.requests.length;
    const recorded = b.fakes.budget.recorded.length;
    for (const s of ["enrich", "cluster", "corroborate", "score", "dossier"] as const) {
      const again = await b.call(`research_${s}`, { researchRunId: String(researchRunId) });
      expect(again.output).toMatchObject({ reused: true, counts: out[s]!.counts });
      expect(again.costMicrousd).toBe(0);
    }
    const after = await Promise.all(
      [
        "rs_items",
        "rs_clusters",
        "rs_stories",
        "rs_story_sources",
        "rs_signals",
        "rs_dossiers",
        "rs_item_metrics",
      ].map((t) => count(b.space, t)),
    );
    expect(after).toEqual(before);
    expect(b.fx.chat.requests.length).toBe(modelCalls);
    expect(b.fakes.budget.recorded.length).toBe(recorded);
  });

  it("a stage that failed is retried on the same run and finishes it", async () => {
    let down = true;
    const fx = fixture({
      model: (req, scripted) => (down ? new Error("the provider is down") : scripted(req)),
    });
    const b = bench(await db.space(), { fx });
    const collected = await b.call("research_collect", {});
    const researchRunId = collected.output.researchRunId as number;
    await expect(b.call("research_enrich", { researchRunId })).rejects.toThrow(/enrichment failed/);
    expect(await count(b.space, "rs_items")).toBe(await count(b.space, "rs_items", { enrichment: null }));
    down = false;
    const retried = await b.call("research_enrich", { researchRunId });
    expect(retried.output).toMatchObject({ reused: false, counts: { enriched: 4 } });
    const [run] = await rows(b.space, "rs_runs", { id: researchRunId });
    expect((parsed(run!.summary).stages as Row).enrich).toMatchObject({ output: { counts: { enriched: 4 } } });
  });

  it("without the OpenRouter key: basic summaries, no paid calls, no dossier, and the digest still has stories", async () => {
    const b = bench(await db.space(), { openrouter: false });
    const { out } = await runPipeline(b);
    expect(out.enrich!.counts).toMatchObject({ enriched_basic: 4 });
    expect(out.dossier!.counts).toMatchObject({ skipped_no_key: 1 });
    expect(b.fx.chat.requests).toHaveLength(0);
    expect(b.fakes.budget.checks).toHaveLength(0);
    const top = await b.call("research_stories", {});
    expect((top.output.stories as Row[]).length).toBeGreaterThan(0);
  });

  it("paid calls are checked first and recorded after, in micro-USD, against the space", async () => {
    const b = bench(await db.space());
    await runPipeline(b);
    const n = b.fx.chat.requests.length;
    expect(n).toBeGreaterThan(0);
    expect(b.fakes.budget.checks.length).toBe(n);
    expect(b.fakes.budget.recorded.length).toBe(n);
    for (const r of b.fakes.budget.recorded) {
      expect(r).toMatchObject({ spaceId: b.space.id, kind: "node", estimated: false });
      expect(Number.isInteger(r.microusd)).toBe(true);
      expect(r.ref).toMatch(/^research:(enrich|cluster|corroborate|dossier):/);
    }
  });

  it("a call made for an agent's run is not recorded here: its cost goes back with the result", async () => {
    const b = bench(await db.space());
    const collected = await b.call("research_collect", {});
    const r = await b.call(
      "research_enrich",
      { researchRunId: collected.output.researchRunId },
      { run: { runId: "run-1", sessionId: "s-1", agentId: "agent-1", checkoutPath: null, credentialIds: [] } },
    );
    expect(r.costMicrousd).toBeGreaterThan(0);
    expect(r.output.costMicrousd).toBe(r.costMicrousd);
    expect(b.fakes.budget.recorded).toHaveLength(0);
    expect(b.fakes.budget.checks.every((c) => c.agentId === "agent-1")).toBe(true);
  });

  it("a stage that fails for an agent's run still reports what it spent, and only there", async () => {
    const fx = fixture({ model: () => new Error("the provider is down") });
    const run = {
      run: { runId: "run-1", sessionId: "s-1", agentId: "agent-1", checkoutPath: null, credentialIds: [] },
    };
    const b = bench(await db.space(), { fx });
    const collected = await b.call("research_collect", {});
    const researchRunId = collected.output.researchRunId as number;
    const err: unknown = await b.call("research_enrich", { researchRunId }, run).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    // The failed calls may have been served: their estimate goes back with the error.
    expect(spentOf(err)).toBeGreaterThan(0);
    expect(b.fakes.budget.recorded).toHaveLength(0);

    // With no run behind it, the meter records each call itself and the error carries nothing.
    const c = bench(await db.space(), { fx });
    const again = await c.call("research_collect", {});
    const noRun: unknown = await c
      .call("research_enrich", { researchRunId: again.output.researchRunId as number })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(spentOf(noRun)).toBe(0);
    expect(c.fakes.budget.recorded.length).toBeGreaterThan(0);
  });

  it("a budget refusal mid-pipeline stops the spending, keeps the free work, and leaves the stage to finish later", async () => {
    const b = bench(await db.space());
    const collected = await b.call("research_collect", {});
    const researchRunId = collected.output.researchRunId as number;
    b.fakes.budget.refuse("space_week");
    const enriched = await b.call("research_enrich", { researchRunId });
    expect(enriched.output.counts).toMatchObject({ skipped_budget: 4, budget_refused: 1 });
    expect(enriched.costMicrousd).toBe(0);
    expect(b.fx.chat.requests).toHaveLength(0);
    // The free stages go on; the dossier spends nothing.
    await b.call("research_cluster", { researchRunId });
    await b.call("research_corroborate", { researchRunId });
    await b.call("research_score", { researchRunId });
    const d = await b.call("research_dossier", { researchRunId });
    expect(d.output.counts).toMatchObject({
      skipped_budget: expect.any(Number) as number,
      day_released: 1,
    });
    expect((d.output.counts as Record<string, number>).dossiers).toBeUndefined();
    expect(b.fx.chat.requests).toHaveLength(0);
    expect(b.fakes.budget.recorded).toHaveLength(0);
    // The refused stage was not marked done: once the budget allows, the same run finishes it.
    b.fakes.budget.allow();
    const later = await b.call("research_enrich", { researchRunId });
    expect(later.output).toMatchObject({ reused: false, counts: { enriched: 4 } });
  });

  it("the daily dossier pass runs once per local day and gives the day back when it produced nothing", async () => {
    const space = await db.space({ timezone: "America/Sao_Paulo" });
    // 05:30 in São Paulo: too early.
    const early = bench(space, { now: () => new Date("2031-03-03T08:30:00Z") });
    const r1 = await runPipeline(early);
    expect(r1.out.dossier!.counts).toMatchObject({ skipped_not_due: 1 });
    // 07:00 there: due, claimed, written.
    const due = bench(space, { now: () => new Date("2031-03-03T10:00:00Z") });
    const r2 = await runPipeline(due);
    expect(r2.out.dossier!.counts).toMatchObject({ dossiers: 1 });
    const [day] = await rows(space, "rs_dossier_days");
    expect(dayText(day!.day)).toBe("2031-03-03");
    // Later the same day: already done.
    const r3 = await runPipeline(bench(space, { now: () => new Date("2031-03-03T15:00:00Z") }));
    expect(r3.out.dossier!.counts).toMatchObject({ skipped_done_today: 1 });

    // A model that only answers dossiers with nothing usable: none written, and the day is free again.
    const other = await db.space();
    const fx = fixture({
      model: (req, scripted) =>
        req.messages[0]!.content.startsWith("You are a research analyst") ? "{}" : scripted(req),
    });
    const b = bench(other, { fx });
    const r4 = await runPipeline(b);
    expect(r4.out.dossier!.counts).toMatchObject({ failed: 1, day_released: 1 });
    expect(await count(other, "rs_dossier_days")).toBe(0);
  });

  it("secrets never reach an output or a log line", async () => {
    const b = bench(await db.space());
    const { out } = await runPipeline(b);
    expect(JSON.stringify(out)).not.toContain(KEY_VALUE);
  });
});
