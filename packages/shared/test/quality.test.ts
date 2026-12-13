import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import {
  canonicalRubricJson,
  PR_QUALITY_RUBRIC_V1,
  prRubricDimensionSchema,
} from "../src/index.js";

test("all three rubric dimensions anchor each level and wording contributes to the hash", () => {
  expect(PR_QUALITY_RUBRIC_V1.dimensions.map(({ id }) => id)).toEqual([
    "correctness_scope",
    "simplicity",
    "tests",
  ]);
  for (const dimension of PR_QUALITY_RUBRIC_V1.dimensions) {
    expect(dimension.levels.map(({ level }) => level)).toEqual([1, 2, 3, 4]);
    expect(dimension.levels.every(({ anchor, example }) => anchor && example)).toBe(true);
  }
  const hash = (rubric: unknown) =>
    createHash("sha256").update(canonicalRubricJson(rubric)).digest("hex");
  const updated = structuredClone(PR_QUALITY_RUBRIC_V1);
  updated.dimensions[0]!.levels[0]!.anchor += ".";
  expect(hash(updated)).not.toBe(hash(PR_QUALITY_RUBRIC_V1));
  expect(hash({ a: 1, b: 2 })).toBe(hash({ b: 2, a: 1 }));
});

test("rejects scores outside the rubric and missing evidence", () => {
  const score = { evidence: ["src/index.ts:24"], level: 4, reason: "Covers the refusal path." };
  expect(prRubricDimensionSchema.parse(score)).toEqual(score);
  expect(prRubricDimensionSchema.safeParse({ ...score, evidence: [] }).success).toBe(false);
  expect(prRubricDimensionSchema.safeParse({ ...score, level: 5 }).success).toBe(false);
});

test("requires a full authoritative merge SHA in static uploads", async () => {
  const { prStaticUploadSchema } = await import("../src/quality.js");
  const staticDelta = { lang: "ts", eslint: null, importGraph: null, largeFiles: [], largeFilesGrown: 0 };
  const mergeSha = "a".repeat(40);
  const baseSha = "b".repeat(40);
  expect(prStaticUploadSchema.safeParse({ baseSha, mergeSha, staticDelta }).success).toBe(true);
  expect(prStaticUploadSchema.safeParse(staticDelta).success).toBe(false);
  expect(prStaticUploadSchema.safeParse({ baseSha, mergeSha: "abcdef0", staticDelta }).success).toBe(false);
  expect(prStaticUploadSchema.safeParse({ baseSha, mergeSha, staticDelta, force: true }).success).toBe(false);
});
