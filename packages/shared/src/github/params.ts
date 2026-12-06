import { z } from "zod";

// --- parameters shared by nodes and the repo view ------------------------------------------------

/**
 * A harness id, as the kernel shapes one (`HARNESS_ID_RE`, copied: shared does not import the
 * kernel). Which harness may run on GitHub is the server's call, not this schema's: it must be a
 * registered harness that implements the untrusted profile, checked where a run starts.
 */
export const githubHarness = z.string().regex(/^[a-z][a-z0-9-]{1,30}$/);
export type GithubHarness = z.infer<typeof githubHarness>;

export const GITHUB_DEFAULT_CAPS = {
  reviewsPerDay: 20,
  fixesPerDay: 5,
  /** Reviews of one PR, over all its head commits. */
  reviewsPerPr: 10,
  /** Fix PRs opened into one PR. */
  fixPrsPerPr: 3,
  /**
   * Reviews a day of pull requests from forks, for a trigger that reviews them (`forks: review`).
   * A cap of their own: an outsider's pull requests never use up the owner's `reviewsPerDay`.
   */
  forkReviewsPerDay: 3,
} as const;
/** Hard ceilings, enforced by the node schemas: a custom automation cannot go past them. */
export const GITHUB_MAX_CAPS = {
  reviewsPerDay: 500,
  fixesPerDay: 100,
  reviewsPerPr: 50,
  fixPrsPerPr: 10,
  forkReviewsPerDay: 100,
} as const;

/** A check command, run in the sandbox (no network, no secrets) before a fix PR opens. */
export const githubCheckCommand = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\n\r\0]+$/);

/**
 * The trigger's label filter (#235): only pull requests carrying this label, compared without
 * regard to case. `""`: every pull request. Not checked against GitHub (it may be created later).
 */
export const githubOnlyLabel = z
  .string()
  .trim()
  .max(50)
  .regex(/^[^\n\r\0]*$/);
