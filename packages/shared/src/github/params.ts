import { z } from "zod";

// --- parameters shared by nodes and the repo view ------------------------------------------------

export const GITHUB_HARNESSES = ["claude", "cursor"] as const;
export const githubHarness = z.enum(GITHUB_HARNESSES);
export type GithubHarness = z.infer<typeof githubHarness>;

export const GITHUB_DEFAULT_CAPS = {
  reviewsPerDay: 20,
  fixesPerDay: 5,
  /** Reviews of one PR, over all its head commits. */
  reviewsPerPr: 10,
  /** Fix PRs opened into one PR. */
  fixPrsPerPr: 3,
} as const;
/** Hard ceilings, enforced by the node schemas: a custom automation cannot go past them. */
export const GITHUB_MAX_CAPS = {
  reviewsPerDay: 500,
  fixesPerDay: 100,
  reviewsPerPr: 50,
  fixPrsPerPr: 10,
} as const;

/** A check command, run in the sandbox (no network, no secrets) before a fix PR opens. */
export const githubCheckCommand = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\n\r\0]+$/);
