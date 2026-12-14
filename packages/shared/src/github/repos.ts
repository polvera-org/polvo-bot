import { z } from "zod";

import { isoDate } from "../common.js";
import { githubFullName } from "./names.js";
import { GITHUB_DEFAULT_CAPS, GITHUB_MAX_CAPS, githubCheckCommand, githubHarness, githubOnlyLabel } from "./params.js";
import { answerersField, GITHUB_MAX_ANSWERERS, githubLogin } from "./answerers.js";
import { githubChecksMode, githubLandFixes } from "./nodes.js";
import { GITHUB_BUNDLE_KEYS, type GithubAutomationParams, type GithubPreset } from "./bundled.js";

// --- repos ---------------------------------------------------------------------------------------
// The per-repo switches installed the bundled automations, which went in #623. The API no longer
// serves the settings and the patch (GET /repos reports every switch off); the web's GitHub screen
// and its mock still read these types until #622 removes the switches.

/** The fix select on the GitHub screen: Off, Small things, Everything it can. */
export const GITHUB_FIX_MODES = ["off", "small", "all"] as const;
export const githubFixMode = z.enum(GITHUB_FIX_MODES);
export type GithubFixMode = z.infer<typeof githubFixMode>;

/**
 * The switches, as the repo row shows them. A view onto the managed automations: `autoReview`
 * is "a managed GitHub automation is enabled for this repo", `fixMode` is which one (`small`:
 * Review and fix PRs, `all`: Review and fix issues). The rest are that automation's parameters,
 * except `paused`, which is the plugin's own per-repo flag and also stops custom automations on
 * the repo (the trigger checks it).
 */
export const githubRepoSettingsSchema = z.object({
  autoReview: z.boolean(),
  /**
   * `fixMode !== "off"`. Kept for one release for older clients; `fixMode` is the source of
   * truth. Never applies to PRs from forks (the fix node refuses them).
   */
  autoFix: z.boolean(),
  /** Needs `autoReview` for anything but `off`. */
  fixMode: githubFixMode,
  paused: z.boolean(),
  harness: githubHarness,
  reviewsPerDay: z.number().int().min(0).max(GITHUB_MAX_CAPS.reviewsPerDay),
  /** Fix runs, not fix PRs: a fix run that escalates counts too. */
  fixesPerDay: z.number().int().min(0).max(GITHUB_MAX_CAPS.fixesPerDay),
  /** Checks for fix PRs. Empty: the fix PR says none ran. */
  checks: z.array(githubCheckCommand).max(5),
  /**
   * Who may answer the bot's questions. Empty: the repository's owners, members and collaborators
   * (GitHub's `author_association`); nobody else's comment is read.
   */
  answerers: answerersField,
  /**
   * Where a green fix of "Review and fix issues" goes. `same_repo`: onto the branch of any pull
   * request from this repository, people's too. Anything else: onto pull requests Polvo opened
   * (`own_prs`), the preset's behaviour. Other presets never land.
   */
  landFixes: githubLandFixes,
  /** "Everything it can": what gates a fix before it lands (`GITHUB_CHECKS_MODES`). */
  checksMode: githubChecksMode,
  /** Auto review acts only on pull requests with this label (any letter case). `""`: on every one. */
  onlyLabel: githubOnlyLabel,
});
export type GithubRepoSettings = z.infer<typeof githubRepoSettingsSchema>;

export const githubRepoSettingsDefaults: GithubRepoSettings = {
  autoReview: false,
  autoFix: false,
  fixMode: "off",
  paused: false,
  harness: "claude",
  reviewsPerDay: GITHUB_DEFAULT_CAPS.reviewsPerDay,
  fixesPerDay: GITHUB_DEFAULT_CAPS.fixesPerDay,
  checks: [],
  answerers: [],
  landFixes: "never",
  checksMode: "ci",
  onlyLabel: "",
};

export const presetOf = (s: Pick<GithubRepoSettings, "autoReview" | "fixMode">): GithubPreset =>
  !s.autoReview
    ? "none"
    : s.fixMode === "all"
      ? "review_resolve"
      : s.fixMode === "small"
        ? "review_fix"
        : "review";

/** An automation that acts on a repo: a managed one, or one the owner built or duplicated. */
export const githubRepoAutomationSchema = z.object({
  automationId: z.uuid(),
  name: z.string(),
  enabled: z.boolean(),
  /** The bundled automation it was installed from, for a managed one. Null for one built by hand. */
  sourceKey: z
    .enum([GITHUB_BUNDLE_KEYS.reviewPrs, GITHUB_BUNDLE_KEYS.reviewFixPrs, GITHUB_BUNDLE_KEYS.reviewResolvePrs])
    .nullable(),
  /** Edited in the automations editor since install (the source's `edited`), or built by hand. */
  custom: z.boolean(),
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

/**
 * One repo as the token sees it, joined with what acts on it.
 *
 * - `view: "switches"`: show the two switches with `settings`. The backing automation (if any) is
 *   `automation`, a managed, unedited copy.
 * - `view: "custom"`: the managed automation was edited, so the row shows "Custom automation"
 *   and links to `automation.href` instead of the switches. `settings` still says what it was.
 */
export const githubRepoSchema = z.object({
  fullName: githubFullName,
  private: z.boolean(),
  defaultBranch: z.string(),
  /** The token can push here (needed for fixes). */
  canPush: z.boolean(),
  /** Archived repos are listed but cannot be switched on. */
  archived: z.boolean(),
  view: z.enum(["switches", "custom"]),
  settings: githubRepoSettingsSchema,
  /** The enabled managed automation for this repo, or the edited one. Null: none enabled. */
  automation: githubRepoAutomationSchema.nullable(),
  /** Other enabled automations whose GitHub trigger watches this repo (built or duplicated by the owner). */
  others: z.array(githubRepoAutomationSchema),
  /** The plugin-managed workspace backing this repo. Null until a run first needs it. */
  workspaceId: z.uuid().nullable(),
  /** The trigger's last poll of this repo, over all automations watching it. */
  lastPoll: githubPollSchema.nullable(),
  nextPollAt: isoDate.nullable(),
});
export type GithubRepoDto = z.infer<typeof githubRepoSchema>;

/** `GET /api/plugins/github/repos`: repos with an automation first, then by name. */
export const githubRepoListSchema = z.object({
  items: z.array(githubRepoSchema),
  /** True when the token sees more repos than the list holds (cap 500). */
  truncated: z.boolean(),
  fetchedAt: isoDate,
});
export type GithubRepoListDto = z.infer<typeof githubRepoListSchema>;

/**
 * `PATCH /api/plugins/github/repos/:owner/:repo`: the switches and the managed automation's
 * parameters. The server installs, enables, disables or re-parameterises the managed
 * automations (contract §1.2). A fix mode other than `off` (or `autoFix: true`, which older
 * clients send) needs `autoReview` true after the patch; turning `autoReview` off turns fixing
 * off too. `answerers` are logins here: the server resolves them to ids before it saves them.
 * `409` when the repo's automation is custom.
 */
export const githubRepoPatch = githubRepoSettingsSchema
  .omit({ paused: true, answerers: true })
  .partial()
  .extend({ answerers: z.array(githubLogin).max(GITHUB_MAX_ANSWERERS).optional() })
  .refine((p) => Object.keys(p).length > 0, "Nothing to change.")
  .refine((p) => !(p.autoFix === true && p.autoReview === false), {
    message: "Auto fix needs Auto review.",
    path: ["autoFix"],
  })
  .refine((p) => !(p.fixMode !== undefined && p.fixMode !== "off" && p.autoReview === false), {
    message: "Fixing needs Auto review.",
    path: ["fixMode"],
  })
  .refine(
    (p) => p.autoFix === undefined || p.fixMode === undefined || p.autoFix === (p.fixMode !== "off"),
    { message: "Auto fix and the fix mode disagree.", path: ["autoFix"] },
  );
export type GithubRepoPatch = z.input<typeof githubRepoPatch>;

/**
 * `GET /api/plugins/github/repos/:owner/:repo/check-suggestions`: check commands the screen may
 * offer, named after the default branch's root `package.json` scripts. The owner confirms them;
 * nothing is run because it was suggested.
 */
export const githubCheckSuggestionsSchema = z.object({ commands: z.array(githubCheckCommand).max(5) });
export type GithubCheckSuggestionsDto = z.infer<typeof githubCheckSuggestionsSchema>;

/** `POST /api/plugins/github/repos/:owner/:repo/pause` and `POST /api/plugins/github/pause` (all repos). */
export const githubPauseInput = z.object({ paused: z.boolean() });
export type GithubPauseInput = z.input<typeof githubPauseInput>;

/**
 * `POST /api/plugins/github/repos/:owner/:repo/automation/reset`: puts the managed automation
 * back to its bundled form with the current parameters, dropping the owner's edits. The edits
 * are lost, so the body must say so.
 */
export const githubAutomationResetInput = z.object({ discardEdits: z.literal(true) });
export type GithubAutomationResetInput = z.input<typeof githubAutomationResetInput>;

/**
 * The patch after defaults and the fix rules: what the server applies. `autoFix` alone (an
 * older client) maps to `small`, or keeps the current mode when one is on. `answerers` are not
 * applied here: they are logins, and the server sets the resolved ids itself.
 */
export function applyGithubRepoPatch(
  current: GithubRepoSettings,
  patch: z.infer<typeof githubRepoPatch>,
): GithubRepoSettings {
  const { answerers: _logins, ...rest } = patch;
  const next: GithubRepoSettings = { ...current, ...rest };
  if (rest.fixMode === undefined && rest.autoFix !== undefined)
    next.fixMode = !rest.autoFix ? "off" : current.fixMode === "off" ? "small" : current.fixMode;
  if (!next.autoReview) next.fixMode = "off";
  next.autoFix = next.fixMode !== "off";
  return next;
}

/** The managed automation's parameters for a repo's settings. */
export const paramsOf = (repo: string, s: GithubRepoSettings): GithubAutomationParams => ({
  repo,
  harness: s.harness,
  reviewsPerDay: s.reviewsPerDay,
  fixesPerDay: s.fixesPerDay,
  checks: s.checks,
  answerers: s.answerers,
  // Landing is part of "Review and fix issues" only (design §2.2); `same_repo` is the owner's
  // choice there, anything else the preset's `own_prs`.
  landFixes: s.fixMode !== "all" ? "never" : s.landFixes === "same_repo" ? "same_repo" : "own_prs",
  checksMode: s.checksMode,
  onlyLabel: s.onlyLabel,
});
