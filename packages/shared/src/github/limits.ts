import { z } from "zod";

import { isoDate } from "../common.js";
import { githubFullName } from "./names.js";
import { githubConnectionSchema } from "./connection.js";

// --- limits --------------------------------------------------------------------------------------

export const githubRepoUsageSchema = z.object({
  repo: githubFullName,
  reviews: z.number().int().nonnegative(),
  /** The cap of the repo's managed automation. Each node enforces its own configured cap. */
  reviewsPerDay: z.number().int().nonnegative(),
  fixes: z.number().int().nonnegative(),
  fixesPerDay: z.number().int().nonnegative(),
});
export type GithubRepoUsage = z.infer<typeof githubRepoUsageSchema>;

/** `GET /api/plugins/github/limits`: today's counters against the caps. */
export const githubLimitsSchema = z.object({
  /** `YYYY-MM-DD` in the space's time zone. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  resetsAt: isoDate,
  repos: z.array(githubRepoUsageSchema),
  running: z.number().int().nonnegative(),
  queued: z.number().int().nonnegative(),
  /** GitHub's core rate limit for the token, from the last response. Null before the first call. */
  rateLimit: z
    .object({
      limit: z.number().int().nonnegative(),
      remaining: z.number().int().nonnegative(),
      resetsAt: isoDate,
    })
    .nullable(),
});
export type GithubLimitsDto = z.infer<typeof githubLimitsSchema>;

/** `GET /api/plugins/github/overview`: what the screen needs on open, in one request. */
export const githubOverviewSchema = z.object({
  connection: githubConnectionSchema,
  limits: githubLimitsSchema,
  /** Every GitHub trigger is paused (`POST /api/plugins/github/pause`), custom automations too. */
  paused: z.boolean(),
});
export type GithubOverviewDto = z.infer<typeof githubOverviewSchema>;
