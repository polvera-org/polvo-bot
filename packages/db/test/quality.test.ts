import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrEscapedDefect, PrQualityRecord, PrStaticDelta } from "@polvo/shared";

import * as quality from "../src/index.js";
import { openTestDb, postgresReachable } from "./helpers.js";
import type { TestSpaces } from "./helpers.js";

const mergedAt = new Date("2026-12-01T00:00:00.000Z");
const fullName = "team/repo";
const mergeSha = "a".repeat(40);
const score = {
  fullName,
  prNumber: 1,
  mergeSha,
  baseSha: "b".repeat(40),
  headSha: "c".repeat(40),
  mergedAt,
  state: "scored",
  skipReason: null,
  errorMessage: null,
  rubricVersion: "v1",
  rubricSha256: "d".repeat(64),
  judgeModel: "fixture",
  judgeProvider: "fixture",
  diffTruncated: true,
  staticDelta: null,
  rubricScores: {
    correctness_scope: { evidence: ["fixture"], level: 3, reason: "Matches the scope." },
    simplicity: null,
    tests: null,
  },
  costMicrousd: 12,
  scoredAt: mergedAt,
} satisfies Omit<PrQualityRecord, "id" | "createdAt" | "updatedAt" | "mergedAt" | "scoredAt"> & {
  mergedAt: Date;
  scoredAt: Date;
};

const staticDelta: PrStaticDelta = {
  lang: "generic",
  eslint: null,
  largeFiles: [],
  largeFilesGrown: 0,
  importGraph: null,
};
const defect = {
  introducedRepo: fullName,
  introducedPrNumber: 1,
  defectKind: "bug_issue",
  defectRef: "team/repo#4",
  defectUrl: "https://example.test/team/repo/issues/4",
  tier: 1,
  confidence: "high",
  evidence: "Reported regression.",
} satisfies Omit<PrEscapedDefect, "id" | "detectedAt">;

describe.skipIf(!(await postgresReachable()))("PR quality storage", () => {
  let db: TestSpaces;
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db?.cleanup();
  });

  it("upserts by space, repository, PR and rubric, and gates reads on the merge SHA", async () => {
    const { space } = await db.space();
    const { space: other } = await db.space();
    const first = await quality.upsertPrQuality(space, score);
    expect(await quality.upsertPrQuality(space, score)).toMatchObject({
      id: first.id,
      createdAt: first.createdAt,
      mergeSha,
    });
    const replacement = "e".repeat(40);
    await quality.upsertPrQuality(space, { ...score, mergeSha: replacement, rubricVersion: "v2" });
    expect(await quality.getPrQuality(space, fullName, 1)).toMatchObject({ mergeSha: replacement });
    expect(await quality.getPrQuality(space, fullName, 1, "v2", mergeSha)).toBeNull();
    expect(await quality.getPrQuality(space, fullName, 1, undefined, mergeSha)).toMatchObject({
      id: first.id,
    });
    const rescored = await quality.upsertPrQuality(space, { ...score, mergeSha: replacement });
    expect(rescored).toMatchObject({ id: first.id, mergeSha: replacement });
    expect(await quality.getPrQuality(space, fullName, 1, "v1", mergeSha)).toBeNull();
    expect(await quality.listPrQuality(space, { fullName })).toHaveLength(2);
    expect(await quality.getPrQuality(other, fullName, 1)).toBeNull();
    expect(await quality.listPrQuality(other, {})).toEqual([]);
  });

  it("refuses invalid row identity and cost without storing a score", async () => {
    const { space } = await db.space();
    await expect(quality.upsertPrQuality(space, { ...score, mergeSha: "" })).rejects.toThrow();
    await expect(quality.upsertPrQuality(space, { ...score, costMicrousd: -1 })).rejects.toThrow();
    expect(await quality.getPrQuality(space, fullName, 1)).toBeNull();
  });

  it("patches only static delta and update time and refuses a missing or stale row", async () => {
    const { space } = await db.space();
    const { fullName, prNumber, rubricVersion } = score;
    const patch = { fullName, prNumber, rubricVersion, mergeSha, staticDelta };
    expect(await quality.mergePrStaticDelta(space, patch)).toBeNull();
    const before = await quality.upsertPrQuality(space, score);
    expect(
      await quality.mergePrStaticDelta(space, { ...patch, mergeSha: "f".repeat(40) }),
    ).toBeNull();
    const after = await quality.mergePrStaticDelta(space, patch);
    expect(after?.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    expect(after).toEqual({ ...before, staticDelta, updatedAt: after?.updatedAt });
  });

  it.each([null, staticDelta])(
    "preserves an uploaded delta on same-merge scoring (%j)",
    async (baseline) => {
      const { space } = await db.space();
      const uploaded = {
        ...staticDelta,
        largeFiles: [{ path: "example.ts", linesBefore: 499, linesAfter: 501, linesDelta: 2 }],
        largeFilesGrown: 1,
      };
      await quality.upsertPrQuality(space, score);
      expect((await quality.upsertPrQuality(space, { ...score, staticDelta })).staticDelta).toEqual(
        staticDelta,
      );
      expect(
        await quality.mergePrStaticDelta(space, { ...score, staticDelta: uploaded }),
      ).toMatchObject({
        staticDelta: uploaded,
      });
      const rescored = await quality.upsertPrQuality(space, {
        ...score,
        staticDelta: baseline,
        costMicrousd: 42,
      });
      expect(rescored).toMatchObject({ staticDelta: uploaded, costMicrousd: 42 });

      const replacement = "f".repeat(40);
      expect(
        await quality.upsertPrQuality(space, {
          ...score,
          mergeSha: replacement,
          staticDelta: baseline,
        }),
      ).toMatchObject({
        mergeSha: replacement,
        staticDelta: baseline,
      });
      expect(
        await quality.mergePrStaticDelta(space, { ...score, staticDelta: uploaded }),
      ).toBeNull();
      expect(await quality.getPrQuality(space, fullName, 1)).toMatchObject({
        mergeSha: replacement,
        staticDelta: baseline,
      });
    },
  );

  it("keeps deterministic bounded pages, half-open dates, and empty PR filters", async () => {
    const { space } = await db.space();
    for (const prNumber of [3, 1, 2]) {
      await quality.upsertPrQuality(space, { ...score, prNumber });
    }
    await quality.upsertPrQuality(space, { ...score, fullName: "team/other" });
    await quality.upsertPrQuality(space, {
      ...score,
      prNumber: 4,
      mergedAt: new Date(+mergedAt + 1),
    });
    const rows = await quality.listPrQuality(space, {
      fullName,
      prNumbers: [1, 2, 3, 4],
      since: mergedAt,
      until: new Date(+mergedAt + 1),
      limit: 2,
    });
    expect(rows.map((row) => row.prNumber)).toEqual([1, 2]);
    expect(await quality.listPrQuality(space, { prNumbers: [] })).toEqual([]);
    expect(await quality.listPrQuality(space, { limit: -1 })).toEqual([]);
  });

  it("records one immutable first sighting per defect identity and isolates spaces", async () => {
    const { space } = await db.space();
    const { space: other } = await db.space();
    const attempts = await Promise.all([
      quality.recordPrEscapedDefect(space, defect),
      quality.recordPrEscapedDefect(space, { ...defect, evidence: "Another scan." }),
    ]);
    const recorded = attempts.find(Boolean);
    expect(attempts.filter(Boolean)).toHaveLength(1);
    const later = await quality.recordPrEscapedDefect(space, { ...defect, defectKind: "fix_pr" });
    expect(
      await quality.listPrEscapedDefects(space, { introducedRepo: fullName, limit: 1 }),
    ).toEqual([later]);
    expect(await quality.listPrEscapedDefects(space, { introducedPrNumbers: [1] })).toEqual([
      later,
      recorded,
    ]);
    expect(await quality.listPrEscapedDefects(space, { introducedPrNumbers: [] })).toEqual([]);
    expect(await quality.listPrEscapedDefects(other, {})).toEqual([]);
  });
});
