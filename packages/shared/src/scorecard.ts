import { z } from "zod";

import { githubFullName, gitSha } from "./github/names.js";
import { isoDate } from "./common.js";

const days = z.number().int().min(1).max(90);
const cursor = z.string().min(1).max(1024);
export const agentScorecardInput = z.strictObject({
  days: days.optional(),
  cursor: cursor.optional(),
});
export const agentScorecardQuery = agentScorecardInput.extend({
  days: z
    .string()
    .regex(/^[1-9][0-9]?$/)
    .transform(Number)
    .pipe(days)
    .optional(),
});

const count = z.number().int().nonnegative();
const range = z.object({ from: isoDate, to: isoDate });
const measure = z.object({ sum: count, samples: count });
const group = z.object({
  pulls: count,
  measures: z.object({
    startToOpenMs: measure,
    openToMergeMs: measure,
    runMs: measure,
    postedRounds: measure,
    deliveredFindings: measure,
    ownerRequests: measure,
    veroRequests: measure,
  }),
});
const dimension = z.object({ level: z.literal([1, 2, 3, 4]), reason: z.string() }).nullable();
const staticDelta = z.object({
  warningsAdded: count.nullable(),
  warningsRemoved: count.nullable(),
  largeFilesGrown: count,
  crossPackageEdgesAdded: count.nullable(),
  cyclesAdded: count.nullable(),
});
const row = z.object({
  repo: githubFullName,
  number: count.positive(),
  mergeSha: gitSha,
  createdAt: isoDate,
  mergedAt: isoDate,
  size: z.enum(["S", "M", "L", "unknown"]),
  speed: z.object({
    startedAt: isoDate.nullable(),
    startToOpenMs: count.nullable(),
    openToMergeMs: count,
    runMs: count.nullable(),
  }),
  reviews: z.object({
    postedRounds: count.nullable(),
    deliveredFindings: count.nullable(),
    ownerRequests: count.nullable(),
    veroRequests: count.nullable(),
  }),
  quality: z
    .object({
      staticDelta: staticDelta.nullable(),
      rubricVersion: z.string(),
      rubricSha256: z.string(),
      rubricScores: z.object({
        correctness_scope: dimension,
        simplicity: dimension,
        tests: dimension,
      }),
    })
    .nullable(),
  escapedDefects: z
    .object({
      count,
      links: z.array(z.object({ label: z.string(), url: z.url() })).max(3),
    })
    .nullable(),
});

export const agentScorecardSchema = z.object({
  window: range,
  partial: z.boolean(),
  rows: z.array(row).max(20),
  totals: z.object({
    all: group,
    bySize: z.object({ S: group, M: group, L: group, unknown: group }),
  }),
  nextCursor: cursor.nullable(),
});

export type AgentScorecardDto = z.infer<typeof agentScorecardSchema>;
export type AgentScorecardRow = z.infer<typeof row>;
export type AgentScorecardInput = z.input<typeof agentScorecardInput>;
