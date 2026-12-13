import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import {
  canonicalRubricJson,
  evalResultRecordSchema,
  evalRubric,
  evalRubricsFor,
  PR_QUALITY_RUBRIC,
  rubricScoresSchemaFor,
} from "../src/index.js";

const score = { evidence: ["src/index.ts:24"], level: 3, reason: "Covers the refusal path." };
const three = { correctness_scope: score, simplicity: score, tests: score };

test("the anchors hash is the one pinned in the signed-off calibration labels", () => {
  expect(createHash("sha256").update(canonicalRubricJson(PR_QUALITY_RUBRIC.anchors)).digest("hex")).toBe(
    "2038627047869afd21a878adc7ce0c7985454a21fd2bd18dea70cee787698c7c",
  );
  expect(PR_QUALITY_RUBRIC.version).toBe(PR_QUALITY_RUBRIC.anchors.version);
});

test("rubric scores accept exactly the rubric's dimensions and scale", () => {
  const schema = rubricScoresSchemaFor(PR_QUALITY_RUBRIC);
  expect(schema.safeParse({ dimensions: three }).success).toBe(true);
  expect(schema.safeParse({ dimensions: { ...three, extra: score } }).success).toBe(false);
  expect(schema.safeParse({ dimensions: { simplicity: score, tests: score } }).success).toBe(false);
  expect(schema.safeParse({ dimensions: { ...three, tests: { ...score, level: 0 } } }).success).toBe(false);
  expect(schema.safeParse({ dimensions: { ...three, tests: { ...score, level: 5 } } }).success).toBe(false);
  expect(schema.safeParse({ dimensions: { ...three, tests: null } }).success).toBe(true);
});

test("the registry finds a rubric by id and by subject kind", () => {
  expect(evalRubric("pr-quality")).toBe(PR_QUALITY_RUBRIC);
  expect(evalRubric("nope")).toBeNull();
  expect(evalRubricsFor("code_change")).toEqual([PR_QUALITY_RUBRIC]);
  expect(evalRubricsFor("other")).toEqual([]);
});

test("a stored record carries the generic subject fields", () => {
  const record = {
    id: "3f2a1c2e-8c1b-4f0e-9a52-0d2b6e6f1a11",
    source: "github",
    subjectRef: "acme/app#12",
    subjectVersion: "a".repeat(40),
    baseVersion: null,
    subjectAt: "2026-12-01T00:00:00.000Z",
    subjectMeta: { headSha: "b".repeat(40) },
    rubricId: "pr-quality",
    rubricVersion: "v1",
    rubricSha256: "2038627047869afd21a878adc7ce0c7985454a21fd2bd18dea70cee787698c7c",
    state: "scored",
    skipReason: null,
    errorMessage: null,
    judgeModel: "m",
    judgeProvider: "p",
    contentTruncated: false,
    staticDelta: null,
    rubricScores: { dimensions: three },
    costMicrousd: 0,
    scoredAt: "2026-12-01T00:00:00.000Z",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
  expect(evalResultRecordSchema.safeParse(record).success).toBe(true);
  expect(evalResultRecordSchema.safeParse({ ...record, skipReason: "empty_diff" }).success).toBe(false);
});
