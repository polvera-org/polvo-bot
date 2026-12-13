import { z } from "zod";

import { isoDate } from "./common.js";
import rubric from "./rubrics/pr-quality-v1.json" with { type: "json" };

export const PR_QUALITY_RUBRIC_VERSION = "v1";
export const PR_QUALITY_DIMENSIONS = ["correctness_scope", "simplicity", "tests"] as const;
export const PR_QUALITY_RUBRIC_V1 = rubric;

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

export const prRubricDimensionSchema = z.strictObject({
  evidence: z.array(z.string().trim().min(1).max(240)).min(1).max(6),
  level: z.literal([1, 2, 3, 4]),
  reason: line,
});
export type PrRubricDimension = z.infer<typeof prRubricDimensionSchema>;

export const prRubricScoresSchema = z.strictObject({
  correctness_scope: prRubricDimensionSchema.nullable(),
  simplicity: prRubricDimensionSchema.nullable(),
  tests: prRubricDimensionSchema.nullable(),
  tokens: z.strictObject({ prompt: count, completion: count, cached: count }).optional(),
});
export type PrRubricScores = z.infer<typeof prRubricScoresSchema>;

const ruleDelta = z.strictObject({ added: count, removed: count, net: delta });
const packageEdge = z.strictObject({
  fromPkg: z.string(),
  toPkg: z.string(),
  kind: z.enum(["package_json", "import", "cargo_toml"]),
  sampleFile: z.string().optional(),
});
export const prStaticDeltaSchema = z.strictObject({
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
export type PrStaticDelta = z.infer<typeof prStaticDeltaSchema>;

export const prStaticUploadSchema = z.strictObject({
  baseSha: z.string().regex(/^[a-f0-9]{40}$/),
  mergeSha: z.string().regex(/^[a-f0-9]{40}$/),
  staticDelta: prStaticDeltaSchema,
});

export const prEscapedDefectSchema = z.strictObject({
  id: z.uuid(),
  introducedRepo: z.string(),
  introducedPrNumber: count.positive(),
  defectKind: z.enum(["revert", "fix_pr", "bug_issue"]),
  defectRef: z.string(),
  defectUrl: z.url(),
  tier: z.literal([1, 2]),
  confidence: z.enum(["high", "medium"]),
  evidence: line,
  detectedAt: isoDate,
});
export type PrEscapedDefect = z.infer<typeof prEscapedDefectSchema>;

export const prQualityRecordSchema = z.strictObject({
  id: z.uuid(),
  fullName: z.string(),
  prNumber: count.positive(),
  mergeSha: z.string(),
  baseSha: z.string(),
  headSha: z.string(),
  mergedAt: isoDate,
  state: z.enum(["pending", "scored", "partial", "failed", "skipped"]),
  skipReason: z
    .enum(["no_openrouter_key", "budget", "cost_cap", "not_merged", "empty_diff"])
    .nullable(),
  errorMessage: z.string().nullable(),
  rubricVersion: z.string(),
  rubricSha256: z.string().regex(/^[0-9a-f]{64}$/),
  judgeModel: z.string(),
  judgeProvider: z.string(),
  diffTruncated: z.boolean(),
  staticDelta: prStaticDeltaSchema.nullable(),
  rubricScores: prRubricScoresSchema.nullable(),
  costMicrousd: count,
  scoredAt: isoDate.nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type PrQualityRecord = z.infer<typeof prQualityRecordSchema>;
