import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EvalDefectLink, StaticDelta } from "@polvo/shared";

import * as evals from "../src/index.js";
import type { EvalResultInput } from "../src/index.js";
import { openTestDb, postgresReachable } from "./helpers.js";
import type { TestSpaces } from "./helpers.js";

const subjectAt = new Date("2026-12-01T00:00:00.000Z");
const source = "github";
const subjectRef = "team/repo#1";
const mergeSha = "a".repeat(40);
const score = {
  source,
  subjectRef,
  subjectVersion: mergeSha,
  baseVersion: "b".repeat(40),
  subjectAt,
  subjectMeta: { headSha: "c".repeat(40), draft: false, additions: 12 },
  rubricId: "pr-quality",
  rubricVersion: "v1",
  rubricSha256: "d".repeat(64),
  state: "scored",
  skipReason: null,
  errorMessage: null,
  judgeModel: "fixture",
  judgeProvider: "fixture",
  contentTruncated: true,
  staticDelta: null,
  rubricScores: {
    dimensions: {
      correctness_scope: { evidence: ["fixture"], level: 3, reason: "Matches the scope." },
      simplicity: null,
    },
  },
  costMicrousd: 12,
  scoredAt: subjectAt,
} satisfies EvalResultInput;

const staticDelta: StaticDelta = {
  lang: "generic",
  eslint: null,
  largeFiles: [],
  largeFilesGrown: 0,
  importGraph: null,
};
const defect = {
  source,
  subjectRef,
  defectKind: "issue",
  defectRef: "team/repo#4",
  defectUrl: "https://example.test/team/repo/issues/4",
  tier: 1,
  confidence: "high",
  evidence: "Reported regression.",
} satisfies Omit<EvalDefectLink, "id" | "detectedAt">;

describe.skipIf(!(await postgresReachable()))("eval storage", () => {
  let db: TestSpaces;
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db?.cleanup();
  });

  it("round-trips a result, including subject meta, and isolates spaces", async () => {
    const { space } = await db.space();
    const { space: other } = await db.space();
    const first = await evals.upsertEvalResult(space, score);
    expect(first).toMatchObject({ ...score, subjectMeta: score.subjectMeta });
    expect(await evals.upsertEvalResult(space, score)).toMatchObject({
      id: first.id,
      createdAt: first.createdAt,
    });
    expect(await evals.getEvalResult(space, { source, subjectRef, rubricId: "pr-quality" })).toEqual(
      expect.objectContaining({ id: first.id }),
    );
    expect(await evals.getEvalResult(other, { source, subjectRef, rubricId: "pr-quality" })).toBeNull();
    expect(await evals.listEvalResults(other)).toEqual([]);
  });

  it("keeps one row per 5-key and reads the newest subject version first", async () => {
    const { space } = await db.space();
    const first = await evals.upsertEvalResult(space, score);
    const newer = await evals.upsertEvalResult(space, {
      ...score,
      subjectVersion: "e".repeat(40),
      subjectAt: new Date(+subjectAt + 1000),
    });
    expect(newer.id).not.toBe(first.id);
    expect(await evals.listEvalResults(space, { source })).toHaveLength(2);
    expect(
      await evals.getEvalResult(space, { source, subjectRef, rubricId: "pr-quality" }),
    ).toMatchObject({ id: newer.id });
    expect(
      await evals.getEvalResult(space, {
        source,
        subjectRef,
        rubricId: "pr-quality",
        subjectVersion: mergeSha,
      }),
    ).toMatchObject({ id: first.id });
    await evals.upsertEvalResult(space, { ...score, rubricVersion: "v10" });
    await evals.upsertEvalResult(space, { ...score, rubricVersion: "v2" });
    expect(
      await evals.getEvalResult(space, {
        source,
        subjectRef,
        rubricId: "pr-quality",
        subjectVersion: mergeSha,
      }),
    ).toMatchObject({ rubricVersion: "v10" });
    expect(
      await evals.getEvalResult(space, {
        source,
        subjectRef,
        rubricId: "pr-quality",
        rubricVersion: "v2",
      }),
    ).toMatchObject({ rubricVersion: "v2" });
  });

  it("refuses values the contract does not allow", async () => {
    const { space } = await db.space();
    await expect(
      evals.upsertEvalResult(space, { ...score, skipReason: "not_merged" as never }),
    ).rejects.toThrow();
    await expect(evals.upsertEvalResult(space, { ...score, costMicrousd: -1 })).rejects.toThrow();
    await expect(evals.upsertEvalResult(space, { ...score, subjectVersion: "" })).rejects.toThrow();
    await expect(
      evals.recordEvalDefectLink(space, { ...defect, defectKind: "fix_pr" as never }),
    ).rejects.toThrow();
    expect(await evals.listEvalResults(space)).toEqual([]);
    expect(await evals.listEvalDefectLinks(space)).toEqual([]);
  });

  it("patches only the static delta and misses on a wrong version", async () => {
    const { space } = await db.space();
    const key = {
      source,
      subjectRef,
      subjectVersion: mergeSha,
      rubricId: "pr-quality",
      rubricVersion: "v1",
    };
    expect(await evals.mergeEvalStaticDelta(space, { ...key, staticDelta })).toBeNull();
    const before = await evals.upsertEvalResult(space, score);
    expect(
      await evals.mergeEvalStaticDelta(space, {
        ...key,
        subjectVersion: "f".repeat(40),
        staticDelta,
      }),
    ).toBeNull();
    const after = await evals.mergeEvalStaticDelta(space, { ...key, staticDelta });
    expect(after?.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    expect(after).toEqual({ ...before, staticDelta, updatedAt: after?.updatedAt });
  });

  it.each([null, staticDelta])("keeps an uploaded delta through a re-upsert (%j)", async (baseline) => {
    const { space } = await db.space();
    const uploaded = {
      ...staticDelta,
      largeFiles: [{ path: "example.ts", linesBefore: 499, linesAfter: 501, linesDelta: 2 }],
      largeFilesGrown: 1,
    };
    await evals.upsertEvalResult(space, score);
    await evals.mergeEvalStaticDelta(space, { ...score, staticDelta: uploaded });
    expect(
      await evals.upsertEvalResult(space, { ...score, staticDelta: baseline, costMicrousd: 42 }),
    ).toMatchObject({ staticDelta: uploaded, costMicrousd: 42 });
    // A row without a delta takes the one the scorer brings.
    const { space: fresh } = await db.space();
    await evals.upsertEvalResult(fresh, score);
    expect(await evals.upsertEvalResult(fresh, { ...score, staticDelta })).toMatchObject({
      staticDelta,
    });
  });

  it("lists in deterministic bounded pages with half-open dates and empty filters", async () => {
    const { space } = await db.space();
    for (const n of [3, 1, 2]) {
      await evals.upsertEvalResult(space, { ...score, subjectRef: `team/repo#${n}` });
    }
    await evals.upsertEvalResult(space, { ...score, source: "other" });
    await evals.upsertEvalResult(space, {
      ...score,
      subjectRef: "team/repo#4",
      subjectAt: new Date(+subjectAt + 1),
    });
    const rows = await evals.listEvalResults(space, {
      source,
      subjectRefs: ["team/repo#1", "team/repo#2", "team/repo#3", "team/repo#4"],
      rubricId: "pr-quality",
      since: subjectAt,
      until: new Date(+subjectAt + 1),
      limit: 2,
    });
    expect(rows.map((row) => row.subjectRef)).toEqual(["team/repo#1", "team/repo#2"]);
    expect(await evals.listEvalResults(space, { subjectRefs: [] })).toEqual([]);
    expect(await evals.listEvalResults(space, { limit: -1 })).toEqual([]);
    expect(await evals.listEvalResults(space, { limit: 100000 })).toHaveLength(5);
  });

  it("records one immutable first sighting per defect identity and isolates spaces", async () => {
    const { space } = await db.space();
    const { space: other } = await db.space();
    const attempts = await Promise.all([
      evals.recordEvalDefectLink(space, defect),
      evals.recordEvalDefectLink(space, { ...defect, evidence: "Another scan." }),
    ]);
    const recorded = attempts.find(Boolean);
    expect(attempts.filter(Boolean)).toHaveLength(1);
    const later = await evals.recordEvalDefectLink(space, { ...defect, defectKind: "fix" });
    expect(await evals.listEvalDefectLinks(space, { source, limit: 1 })).toEqual([later]);
    expect(await evals.listEvalDefectLinks(space, { subjectRefs: [subjectRef] })).toEqual([
      later,
      recorded,
    ]);
    expect(await evals.listEvalDefectLinks(space, { subjectRefs: [] })).toEqual([]);
    expect(await evals.listEvalDefectLinks(other)).toEqual([]);
  });
});
