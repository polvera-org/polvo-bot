// Source-agnostic evals schemas (evals seam, #602). The old PR-shaped ones stay in quality.ts
// until step 4 removes them.
import { z } from "zod";
import type { EvalRubric } from "@polvo/base";

import { isoDate } from "./common.js";
import { PR_QUALITY_RUBRIC } from "./rubrics/pr-quality.js";

/** Canonical JSON for hashing on the server. Keep object order independent of the loader. */
export function canonicalRubricJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown): unknown => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return item;
    const record = item as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, record[key]]),
    );
  });
}

const count = z.number().int().nonnegative();
const delta = z.number().int();
const line = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .regex(/^[^\r\n]+$/);

const evidence = z.array(z.string().trim().min(1).max(240)).min(1).max(6);
export const rubricDimensionScoreSchema = z.strictObject({
  evidence,
  level: z.number().int(),
  reason: line,
});
export type RubricDimensionScore = z.infer<typeof rubricDimensionScoreSchema>;
export const rubricDimensionScoreSchemaFor = (rubric: EvalRubric) =>
  z.strictObject({
    evidence,
    level: z.number().int().min(rubric.anchors.scale.min).max(rubric.anchors.scale.max),
    reason: line,
  });

const tokens = z.strictObject({ prompt: count, completion: count, cached: count });
export const rubricScoresSchema = z.strictObject({
  dimensions: z.record(z.string(), rubricDimensionScoreSchema.nullable()),
  tokens: tokens.optional(),
});
export type RubricScores = z.infer<typeof rubricScoresSchema>;
export const rubricScoresSchemaFor = (rubric: EvalRubric) => {
  const one = rubricDimensionScoreSchemaFor(rubric).nullable();
  return z.strictObject({
    dimensions: z.strictObject(Object.fromEntries(rubric.anchors.dimensions.map((d) => [d.id, one]))),
    tokens: tokens.optional(),
  });
};

const ruleDelta = z.strictObject({ added: count, removed: count, net: delta });
const packageEdge = z.strictObject({
  fromPkg: z.string(),
  toPkg: z.string(),
  kind: z.enum(["package_json", "import", "cargo_toml"]),
  sampleFile: z.string().optional(),
});
export const staticDeltaSchema = z.strictObject({
  lang: z.enum(["ts", "rust", "generic"]),
  eslint: z
    .strictObject({
      warningsAdded: count,
      warningsRemoved: count,
      netDelta: delta,
      byRule: z.record(z.string(), ruleDelta),
      byFile: z.array(
        z.strictObject({ path: z.string(), byRule: z.record(z.string(), ruleDelta) }),
      ),
    })
    .nullable(),
  eslintUnavailableReason: z
    .enum(["no_local_eslint", "not_applicable_rust", "not_applicable_generic"])
    .optional(),
  largeFiles: z.array(
    z.strictObject({
      path: z.string(),
      linesBefore: count,
      linesAfter: count,
      linesDelta: delta,
    }),
  ),
  largeFilesGrown: count,
  importGraph: z
    .strictObject({
      newCrossPackageEdges: z.array(packageEdge),
      removedCrossPackageEdges: z.array(packageEdge),
      packageEdgeViolations: z.array(z.strictObject({ dir: z.string(), message: z.string() })),
      fanOutDelta: z.array(
        z.strictObject({ path: z.string(), before: count, after: count, delta }),
      ),
      maxFanOutDelta: delta,
      maxFanOutAfter: count,
      newCycles: z.array(z.array(z.string()).min(2)),
    })
    .nullable(),
});
export type StaticDelta = z.infer<typeof staticDeltaSchema>;

export const evalStaticUploadSchema = z.strictObject({
  subjectVersion: z.string().min(1).max(200),
  baseVersion: z.string().min(1).max(200),
  staticDelta: staticDeltaSchema,
});

export const evalSkipReason = z.enum(["no_openrouter_key", "budget", "cost_cap", "empty_content"]);

const metaValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export const evalResultRecordSchema = z.strictObject({
  id: z.uuid(),
  source: z.string(),
  subjectRef: z.string(),
  subjectVersion: z.string(),
  baseVersion: z.string().nullable(),
  subjectAt: isoDate,
  subjectMeta: z.record(z.string(), metaValue),
  rubricId: z.string(),
  rubricVersion: z.string(),
  rubricSha256: z.string().regex(/^[0-9a-f]{64}$/),
  state: z.enum(["pending", "scored", "partial", "failed", "skipped"]),
  skipReason: evalSkipReason.nullable(),
  errorMessage: z.string().nullable(),
  judgeModel: z.string(),
  judgeProvider: z.string(),
  contentTruncated: z.boolean(),
  staticDelta: staticDeltaSchema.nullable(),
  rubricScores: rubricScoresSchema.nullable(),
  costMicrousd: count,
  scoredAt: isoDate.nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type EvalResultRecord = z.infer<typeof evalResultRecordSchema>;

export const evalDefectLinkSchema = z.strictObject({
  id: z.uuid(),
  source: z.string(),
  subjectRef: z.string(),
  defectKind: z.enum(["revert", "fix", "issue"]),
  defectRef: z.string(),
  defectUrl: z.url(),
  tier: z.literal([1, 2]),
  confidence: z.enum(["high", "medium"]),
  evidence: line,
  detectedAt: isoDate,
});
export type EvalDefectLink = z.infer<typeof evalDefectLinkSchema>;

export const EVAL_RUBRICS: readonly EvalRubric[] = [PR_QUALITY_RUBRIC];
export const evalRubric = (id: string): EvalRubric | null =>
  EVAL_RUBRICS.find((rubric) => rubric.id === id) ?? null;
export const evalRubricsFor = (kind: string): EvalRubric[] =>
  EVAL_RUBRICS.filter((rubric) => rubric.subjectKind === kind);
