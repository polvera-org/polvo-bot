import { z } from "zod";

import { isoDate, pageOf } from "./common.js";

/**
 * PROVISIONAL (step `contract` of `docs/plans/health-github.flow.yaml`; the full contract, with
 * routes, state rules and kernel gaps, is `docs/plans/health-github.contract.md`).
 *
 * The GitHub plugin (`packages/plugins/github`, id `github`). A bot machine-user's fine-grained
 * token is pasted once; the owner then switches repos on, each with Auto review and Auto fix. The
 * plugin polls open PRs, reviews each new head commit with a harness run in a read-only checkout,
 * fixes minor findings on stacked `agent/fix-<pr>-<sha>` PRs, and escalates the rest through
 * Approvals. Routes live under `/api/plugins/github/…`.
 */

export const GITHUB_PLUGIN_ID = "github";

// --- names ---------------------------------------------------------------------------------------

/** A GitHub user or organisation login. */
export const GITHUB_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
/** A repository name. `.` and `..` are refused separately. */
export const GITHUB_REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
/** `owner/repo`. */
export const GITHUB_FULL_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
/** A full commit id, lowercase. */
export const GIT_SHA_RE = /^[0-9a-f]{40}$/;
/** The stacked fix branch: `agent/fix-<pr>-<first 12 of the head sha>`. Matches the push guard. */
export const GITHUB_FIX_BRANCH_RE = /^agent\/fix-[1-9][0-9]*-[0-9a-f]{12}$/;

export const githubFullName = z
  .string()
  .regex(GITHUB_FULL_NAME_RE)
  .refine((s) => !/\/\.{1,2}$/.test(s), "Not a repository name.");
export const gitSha = z.string().regex(GIT_SHA_RE);

/** The fix branch for a PR and its pinned head. */
export const githubFixBranch = (prNumber: number, headSha: string): string =>
  `agent/fix-${prNumber}-${headSha.slice(0, 12).toLowerCase()}`;

// --- connection ----------------------------------------------------------------------------------

export const GITHUB_TOKEN_STATUSES = [
  /** No token saved. */
  "missing",
  "ok",
  /** Works, but expires within `GITHUB_EXPIRING_DAYS`. */
  "expiring",
  "expired",
  /** GitHub refused it (401): revoked, mistyped, or not a token. */
  "invalid",
  /** Works, but lacks a permission an enabled feature needs (see `missing`). */
  "insufficient_scopes",
] as const;
export const githubTokenStatus = z.enum(GITHUB_TOKEN_STATUSES);
export type GithubTokenStatus = z.infer<typeof githubTokenStatus>;

export const GITHUB_EXPIRING_DAYS = 7;

/** Fine-grained token permissions the plugin uses. */
export const GITHUB_PERMISSIONS = ["metadata", "contents", "pull_requests"] as const;
export const githubPermission = z.enum(GITHUB_PERMISSIONS);
export type GithubPermission = z.infer<typeof githubPermission>;

/**
 * One permission and the access the token was found to have. `unknown`: not probed yet (a
 * fine-grained token does not list its permissions; the plugin learns them from GitHub's
 * `x-accepted-github-permissions` answers and from probes).
 */
export const githubScopeSchema = z.object({
  permission: githubPermission,
  access: z.enum(["none", "read", "write", "unknown"]),
});
export type GithubScope = z.infer<typeof githubScopeSchema>;

/**
 * `GET /api/plugins/github/connection`. The token belongs to a bot machine-user; its numeric id is
 * what loop prevention matches (never a login or display name).
 */
export const githubConnectionSchema = z.object({
  status: githubTokenStatus,
  /** One honest sentence: "Connected as polvo-bot. The token expires in 5 days." */
  message: z.string(),
  /** What to do, when there is something to do. */
  fix: z.string().optional(),
  /** The bot account's login. Null while `missing` or `invalid`. */
  login: z.string().nullable(),
  /** The bot account's numeric GitHub id. */
  userId: z.number().int().positive().nullable(),
  avatarUrl: z.url().nullable(),
  /** From the token's prefix: `github_pat_` fine-grained, `ghp_` classic. */
  tokenKind: z.enum(["fine_grained", "classic", "unknown"]).nullable(),
  /** What the token was found to have. */
  scopes: z.array(githubScopeSchema),
  /** What an enabled feature needs and the token lacks (contents write only once Auto fix is on). */
  missing: z.array(githubScopeSchema),
  /** From `github-authentication-token-expiration`. Null: never expires, or not known. */
  expiresAt: isoDate.nullable(),
  /** GitHub's token page with the permissions prefilled where GitHub allows it. */
  tokenPageUrl: z.url(),
  checkedAt: isoDate.nullable(),
});
export type GithubConnectionDto = z.infer<typeof githubConnectionSchema>;

/** `POST /api/plugins/github/connection`: checked against GitHub before it is saved. */
export const githubConnectInput = z.object({
  token: z
    .string()
    .trim()
    .min(20)
    .max(255)
    .regex(/^[A-Za-z0-9_]+$/, "That does not look like a GitHub token."),
});
export type GithubConnectInput = z.input<typeof githubConnectInput>;

// --- repos ---------------------------------------------------------------------------------------

export const GITHUB_HARNESSES = ["claude", "cursor"] as const;
export const githubHarness = z.enum(GITHUB_HARNESSES);
export type GithubHarness = z.infer<typeof githubHarness>;

export const GITHUB_DEFAULT_CAPS = { reviewsPerDay: 20, fixesPerDay: 5 } as const;
export const GITHUB_MAX_CAPS = { reviewsPerDay: 500, fixesPerDay: 100 } as const;

/** A check command the owner declares for a repo, run in the sandbox before a fix PR opens. */
export const githubCheckCommand = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\n\r\0]+$/);

/** Per-repo settings. Everything is off for a repo the owner has not touched. */
export const githubRepoSettingsSchema = z.object({
  autoReview: z.boolean(),
  /** Needs `autoReview`. Never applies to PRs from forks. */
  autoFix: z.boolean(),
  /** Stops polling and new runs for this repo; runs in flight finish. */
  paused: z.boolean(),
  /** The harness review and fix runs use for this repo. */
  harness: githubHarness,
  reviewsPerDay: z.number().int().min(0).max(GITHUB_MAX_CAPS.reviewsPerDay),
  /** Fix runs, not fix PRs: a fix run that escalates counts too. */
  fixesPerDay: z.number().int().min(0).max(GITHUB_MAX_CAPS.fixesPerDay),
  /** Commands that must pass in the sandbox before a fix PR opens. Empty: the PR says none ran. */
  checks: z.array(githubCheckCommand).max(5),
});
export type GithubRepoSettings = z.infer<typeof githubRepoSettingsSchema>;

export const githubRepoSettingsDefaults: GithubRepoSettings = {
  autoReview: false,
  autoFix: false,
  paused: false,
  harness: "claude",
  reviewsPerDay: GITHUB_DEFAULT_CAPS.reviewsPerDay,
  fixesPerDay: GITHUB_DEFAULT_CAPS.fixesPerDay,
  checks: [],
};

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

/** One repo as the token sees it, joined with the owner's settings for it. */
export const githubRepoSchema = z.object({
  fullName: githubFullName,
  private: z.boolean(),
  defaultBranch: z.string(),
  /** The token can push here (needed for Auto fix). */
  canPush: z.boolean(),
  /** Archived repos are listed but cannot be switched on. */
  archived: z.boolean(),
  settings: githubRepoSettingsSchema,
  /** The plugin-managed workspace backing this repo. Null until the repo is first switched on. */
  workspaceId: z.uuid().nullable(),
  /** Null: never polled (switched off, or not yet). */
  lastPoll: githubPollSchema.nullable(),
  /** Null while not polled (off, paused, or the token is not usable). */
  nextPollAt: isoDate.nullable(),
});
export type GithubRepoDto = z.infer<typeof githubRepoSchema>;

/** `GET /api/plugins/github/repos`: switched-on repos first, then by name. */
export const githubRepoListSchema = z.object({
  items: z.array(githubRepoSchema),
  /** True when the token sees more repos than the list holds (cap 500). */
  truncated: z.boolean(),
  fetchedAt: isoDate,
});
export type GithubRepoListDto = z.infer<typeof githubRepoListSchema>;

/**
 * `PATCH /api/plugins/github/repos/:owner/:repo`: the toggles, the harness, the caps and the
 * checks. Rules (also enforced by the server, 400 `validation_error` with `issues`):
 * `autoFix: true` needs `autoReview` true after the patch; turning `autoReview` off turns
 * `autoFix` off too.
 */
export const githubRepoPatch = githubRepoSettingsSchema
  .omit({ paused: true })
  .partial()
  .refine((p) => Object.keys(p).length > 0, "Nothing to change.")
  .refine((p) => !(p.autoFix === true && p.autoReview === false), {
    message: "Auto fix needs Auto review.",
    path: ["autoFix"],
  });
export type GithubRepoPatch = z.input<typeof githubRepoPatch>;

/** `POST /api/plugins/github/repos/:owner/:repo/pause` and `POST /api/plugins/github/pause` (all repos). */
export const githubPauseInput = z.object({ paused: z.boolean() });
export type GithubPauseInput = z.input<typeof githubPauseInput>;

/** The patch after defaults and the autoFix rule: what the server stores. */
export function applyGithubRepoPatch(
  current: GithubRepoSettings,
  patch: z.infer<typeof githubRepoPatch>,
): GithubRepoSettings {
  const next = { ...current, ...patch };
  if (!next.autoReview) next.autoFix = false;
  return next;
}

// --- findings ------------------------------------------------------------------------------------

export const GITHUB_FINDING_SEVERITIES = ["minor", "needs_human"] as const;
export const githubFindingSeverity = z.enum(GITHUB_FINDING_SEVERITIES);
export type GithubFindingSeverity = z.infer<typeof githubFindingSeverity>;

export const GITHUB_FINDING_CATEGORIES = [
  "style",
  "lint",
  "typo",
  "bug",
  "design",
  "security",
  "behaviour",
  "tests",
  "other",
] as const;

/**
 * One finding as the Reviewer agent must output it (inside a fenced `polvo-findings` JSON block,
 * see the contract). Lengths are hard caps: longer output is invalid, not truncated.
 */
export const githubFindingSchema = z.strictObject({
  severity: githubFindingSeverity,
  category: z.enum(GITHUB_FINDING_CATEGORIES),
  /** Repo-relative, forward slashes, no `..`. Null: about the PR as a whole. */
  path: z
    .string()
    .min(1)
    .max(400)
    .regex(/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[^\0\n\r]+$/)
    .nullable(),
  /** Line in the PR's head version of `path` (the RIGHT side). Null: file-level. */
  line: z.number().int().positive().nullable(),
  /** One line. */
  title: z.string().min(1).max(120),
  /** Plain text; markdown is escaped before posting. */
  body: z.string().min(1).max(2000),
  /** For `minor`: what to change, in words. Code goes in the fix run, never in a suggestion block. */
  fix: z.string().max(1000).nullable(),
});
export type GithubFinding = z.infer<typeof githubFindingSchema>;

export const githubFindingsSchema = z.strictObject({
  version: z.literal(1),
  /** A short overall verdict, plain text. */
  summary: z.string().max(1500),
  findings: z.array(githubFindingSchema).max(50),
});
export type GithubFindings = z.infer<typeof githubFindingsSchema>;

// --- runs ----------------------------------------------------------------------------------------

export const GITHUB_RUN_KINDS = ["review", "fix"] as const;
export const githubRunKind = z.enum(GITHUB_RUN_KINDS);
export type GithubRunKind = z.infer<typeof githubRunKind>;

export const GITHUB_RUN_STATES = [
  "queued",
  "running",
  /** Review posted on GitHub with no finding that needs a human, and nothing left to fix. */
  "posted",
  /** Fix PR opened. */
  "fixed",
  /** A finding needs the owner: an approval is open and a `needs-human` comment is on the PR. */
  "escalated",
  "skipped",
  "failed",
] as const;
export const githubRunState = z.enum(GITHUB_RUN_STATES);
export type GithubRunState = z.infer<typeof githubRunState>;

export const GITHUB_TERMINAL_RUN_STATES: readonly GithubRunState[] = [
  "posted",
  "fixed",
  "escalated",
  "skipped",
  "failed",
];
export const isTerminalGithubRunState = (s: GithubRunState): boolean =>
  GITHUB_TERMINAL_RUN_STATES.includes(s);

/** Why a run is `skipped`, `failed` or `escalated`. Each reason belongs to exactly those states. */
export const GITHUB_RUN_REASONS = {
  skipped: [
    /** The head commit is the bot's own (token user id or the commit trailer). */
    "own_commit",
    /** A fix on a PR from a fork: never. */
    "fork",
    /** This head commit already has a review. */
    "duplicate",
    /** The PR moved on (new head, closed, merged) before the run started or while it ran. */
    "stale_head",
    "paused",
    "daily_cap",
    "pr_cap",
    /** The kernel budget refused the run. */
    "budget",
    "draft",
    /** Diff over the size the Reviewer is given. */
    "too_large",
  ],
  failed: [
    "checkout_failed",
    "harness_error",
    /** The Reviewer's output did not parse as `githubFindingsSchema`. */
    "invalid_output",
    "post_failed",
    "push_failed",
    "token_problem",
  ],
  escalated: [
    "needs_human",
    /** A fix run's checks failed; the finding goes to the owner instead. */
    "checks_failed",
    /** The fix did not apply cleanly or touched files it must not (CI config, sensitive paths). */
    "fix_refused",
  ],
} as const;
export const GITHUB_RUN_REASON_LIST = [
  ...GITHUB_RUN_REASONS.skipped,
  ...GITHUB_RUN_REASONS.failed,
  ...GITHUB_RUN_REASONS.escalated,
] as const;
export const githubRunReason = z.enum(GITHUB_RUN_REASON_LIST);
export type GithubRunReason = z.infer<typeof githubRunReason>;

export const GITHUB_RUN_TRIGGERS = ["poll", "rerun", "approval"] as const;

export const githubRunSchema = z
  .object({
    id: z.uuid(),
    repo: githubFullName,
    prNumber: z.number().int().positive(),
    /** As GitHub had it at poll time. Untrusted text: render as plain text only. */
    prTitle: z.string(),
    prUrl: z.url(),
    /** The pinned head commit this run is about. */
    headSha: gitSha,
    /** The PR comes from a fork (review only). */
    fromFork: z.boolean(),
    kind: githubRunKind,
    state: githubRunState,
    reason: githubRunReason.nullable(),
    /** Plain words for the reason or the outcome. */
    message: z.string().nullable(),
    trigger: z.enum(GITHUB_RUN_TRIGGERS),
    findings: z.object({
      minor: z.number().int().nonnegative(),
      needsHuman: z.number().int().nonnegative(),
    }),
    links: z.object({
      /** The posted GitHub review. */
      review: z.url().nullable(),
      /** The stacked fix PR. */
      fixPr: z.url().nullable(),
      /** The polvo session holding the harness run's log. */
      sessionId: z.uuid().nullable(),
      /** The open or decided escalation. */
      approvalId: z.uuid().nullable(),
    }),
    /** A fix run: the review run it fixes. */
    reviewRunId: z.uuid().nullable(),
    /** A fix run: `agent/fix-<pr>-<sha12>`. */
    fixBranch: z.string().regex(GITHUB_FIX_BRANCH_RE).nullable(),
    costUsd: z.number().nonnegative().nullable(),
    createdAt: isoDate,
    startedAt: isoDate.nullable(),
    finishedAt: isoDate.nullable(),
  })
  .refine(
    (r) =>
      r.reason === null ||
      (r.state in GITHUB_RUN_REASONS &&
        (GITHUB_RUN_REASONS[r.state as keyof typeof GITHUB_RUN_REASONS] as readonly string[]).includes(
          r.reason,
        )),
    { message: "That reason does not belong to that state.", path: ["reason"] },
  )
  .refine((r) => !(r.kind === "fix" && r.fromFork), {
    message: "PRs from forks are never fixed.",
    path: ["kind"],
  });
export type GithubRunDto = z.infer<typeof githubRunSchema>;

/** `GET /api/plugins/github/runs`: newest first. */
export const githubRunPageSchema = pageOf(githubRunSchema);

export const githubRunListQuery = z.object({
  repo: githubFullName.optional(),
  pr: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.string().max(200).optional(),
});
export type GithubRunListQuery = z.input<typeof githubRunListQuery>;

/**
 * `POST /api/plugins/github/runs`: run again by hand. A review re-runs even when this head was
 * reviewed (the new run counts against the caps). A fix needs Auto fix on and a same-repo PR.
 */
export const githubRerunInput = z.object({
  repo: githubFullName,
  prNumber: z.number().int().positive(),
  kind: githubRunKind.default("review"),
});
export type GithubRerunInput = z.input<typeof githubRerunInput>;

// --- limits --------------------------------------------------------------------------------------

export const githubRepoUsageSchema = z.object({
  repo: githubFullName,
  reviews: z.number().int().nonnegative(),
  reviewsPerDay: z.number().int().nonnegative(),
  fixes: z.number().int().nonnegative(),
  fixesPerDay: z.number().int().nonnegative(),
});
export type GithubRepoUsage = z.infer<typeof githubRepoUsageSchema>;

/** Plugin-wide caps (manifest settings, `PATCH /api/plugins/github` config). */
export const GITHUB_PLUGIN_CAP_DEFAULTS = {
  /** Reviews of one PR, over all its head commits. */
  reviewsPerPr: 10,
  /** Fix PRs opened into one PR. */
  fixPrsPerPr: 3,
  /** Review and fix runs going at once, in the space. */
  concurrentRuns: 2,
  /** A head commit must be this old before it is reviewed. */
  debounceMinutes: 3,
  /** After a wake-up: at most this many PRs per repo are queued from the backlog. */
  catchUpPerRepo: 5,
} as const;

/** `GET /api/plugins/github/limits`: today's counters against the caps. */
export const githubLimitsSchema = z.object({
  /** `YYYY-MM-DD` in the space's time zone. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  resetsAt: isoDate,
  repos: z.array(githubRepoUsageSchema),
  perPr: z.object({
    reviewsPerPr: z.number().int().positive(),
    fixPrsPerPr: z.number().int().positive(),
  }),
  concurrentRuns: z.number().int().positive(),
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
  /** Every repo is paused (`POST /api/plugins/github/pause`). */
  paused: z.boolean(),
});
export type GithubOverviewDto = z.infer<typeof githubOverviewSchema>;
