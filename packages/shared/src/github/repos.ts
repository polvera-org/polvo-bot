import { z } from "zod";

import { isoDate } from "../common.js";
import { githubFullName } from "./names.js";

// --- repos ---------------------------------------------------------------------------------------
// Connecting GitHub is a token and a repo list (#622): the per-repo switches that installed ready-made
// automations went with those automations (#623). A repo lists the owner's own automations that
// watch it, and the plugin's own per-repo pause.

/** An enabled automation of the owner's whose GitHub trigger watches a repo. */
export const githubRepoAutomationSchema = z.object({
  automationId: z.uuid(),
  name: z.string(),
  /** Web path to open it: `/automations/<id>`. */
  href: z.string(),
});
export type GithubRepoAutomation = z.infer<typeof githubRepoAutomationSchema>;

export const GITHUB_POLL_OUTCOMES = ["ok", "not_modified", "rate_limited", "error"] as const;

export const githubPollSchema = z.object({
  at: isoDate,
  outcome: z.enum(GITHUB_POLL_OUTCOMES),
  /** Open PRs seen at that poll. */
  openPrs: z.number().int().nonnegative(),
  /** Set when `outcome` is `rate_limited` or `error`. */
  message: z.string().nullable(),
});
export type GithubPoll = z.infer<typeof githubPollSchema>;

/** One repo as the token sees it, joined with what acts on it. */
export const githubRepoSchema = z.object({
  fullName: githubFullName,
  private: z.boolean(),
  defaultBranch: z.string(),
  /** The token can push here (needed for fixes). */
  canPush: z.boolean(),
  /** Archived on GitHub: nothing runs on it. */
  archived: z.boolean(),
  /** The plugin's own per-repo pause: no automation runs on this repo while it is set. */
  paused: z.boolean(),
  /** The owner's enabled automations whose GitHub trigger watches this repo, by id. */
  automations: z.array(githubRepoAutomationSchema),
  /** The plugin-managed workspace backing this repo. Null until a run first needs it. */
  workspaceId: z.uuid().nullable(),
  /** The trigger's last poll of this repo, over all automations watching it. */
  lastPoll: githubPollSchema.nullable(),
  nextPollAt: isoDate.nullable(),
});
export type GithubRepoDto = z.infer<typeof githubRepoSchema>;

/** `GET /api/plugins/github/repos`: repos with an automation watching them first, then by name. */
export const githubRepoListSchema = z.object({
  items: z.array(githubRepoSchema),
  /** True when the token sees more repos than the list holds (cap 500). */
  truncated: z.boolean(),
  fetchedAt: isoDate,
});
export type GithubRepoListDto = z.infer<typeof githubRepoListSchema>;

/** `POST /api/plugins/github/repos/:owner/:repo/pause` and `POST /api/plugins/github/pause` (all repos). */
export const githubPauseInput = z.object({ paused: z.boolean() });
export type GithubPauseInput = z.input<typeof githubPauseInput>;
