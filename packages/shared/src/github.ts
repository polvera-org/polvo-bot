import { z } from "zod";

import { isoDate, pageOf } from "./common.js";

/**
 * PROVISIONAL (step `contract` of `docs/plans/health-github.flow.yaml`; the full contract, with
 * routes, rules, graphs and kernel gaps, is `docs/plans/health-github.contract.md`).
 *
 * The GitHub plugin (`packages/plugins/github`, id `github`) provides building blocks, not
 * behaviour: the connection (a bot machine-user's token), automation nodes, tools, and a bundle
 * with the Reviewer agent and two ready-made automations. Reviewing and fixing PRs are
 * automations. The per-repo switches on the GitHub screen are a friendly view onto those
 * automations, installed once per repo. Every safety rule is enforced inside the nodes, so a
 * custom automation built from them is just as safe.
 *
 * This file holds the wire DTOs (`/api/plugins/github/…`) and the node schemas. It depends on
 * zod only, so the plugin imports the node schemas from here and the web and the API share them.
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
/**
 * A stacked fix branch on GitHub: `polvo/fix-<pr>-<first 12 of the head sha>`, the prefix chat
 * proposals use too. `agent/fix-…`, the name before, is still recognised as polvo's own, so the
 * fix pull requests already open are never reviewed or fixed again.
 */
export const GITHUB_FIX_BRANCH_RE = /^(?:polvo|agent)\/fix-[1-9][0-9]*-[0-9a-f]{12}$/;

export const githubFullName = z
  .string()
  .regex(GITHUB_FULL_NAME_RE)
  .refine((s) => !/\/\.{1,2}$/.test(s), "Not a repository name.");
export const gitSha = z.string().regex(GIT_SHA_RE);

const fixSlug = (prNumber: number, headSha: string) => `fix-${prNumber}-${headSha.slice(0, 12).toLowerCase()}`;

/** The fix branch for a PR and its pinned head, as GitHub has it: `polvo/fix-<pr>-<sha12>`. */
export const githubFixBranch = (prNumber: number, headSha: string): string => `polvo/${fixSlug(prNumber, headSha)}`;

/**
 * The fix's local branch in the edit checkout, `agent/fix-<pr>-<sha12>`: every local branch is
 * `agent/*` (the workspace guards). Publishing pushes it as `githubFixBranch`.
 */
export const githubFixCheckoutBranch = (prNumber: number, headSha: string): string => `agent/${fixSlug(prNumber, headSha)}`;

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
  /** Works, but lacks a permission an enabled automation needs (see `missing`). */
  "insufficient_scopes",
] as const;
export const githubTokenStatus = z.enum(GITHUB_TOKEN_STATUSES);
export type GithubTokenStatus = z.infer<typeof githubTokenStatus>;

export const GITHUB_EXPIRING_DAYS = 7;

/** Fine-grained token permissions the plugin uses. */
/**
 * The repository permissions the bot's token is checked for. `statuses` (Commit statuses) and
 * `actions` are wanted, not required: without them the Work strip's checks line says "not
 * readable" and an agent cannot read why CI failed. `actions` write is wanted too: it lets the
 * review loop re-run a failed CI job once per head.
 */
export const GITHUB_PERMISSIONS = [
  "metadata",
  "contents",
  "pull_requests",
  "issues",
  "statuses",
  "actions",
] as const;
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
  /** What an enabled automation needs and the token lacks (contents write once a fix is possible). */
  missing: z.array(githubScopeSchema),
  /** From `github-authentication-token-expiration`. Null: never expires, or not known. */
  expiresAt: isoDate.nullable(),
  /** GitHub's token page with the permissions prefilled where GitHub allows it. */
  tokenPageUrl: z.url(),
  checkedAt: isoDate.nullable(),
});
export type GithubConnectionDto = z.infer<typeof githubConnectionSchema>;

/** The two prefixes GitHub gives personal access tokens. */
export const GITHUB_TOKEN_PREFIXES = ["github_pat_", "ghp_"] as const;
/** What the token field says when the text is not a GitHub token (the same shape as a refusal). */
export const GITHUB_TOKEN_FORMAT_MESSAGE =
  "That doesn't look like a GitHub token. It starts with github_pat_ or ghp_.";

/**
 * `POST /api/plugins/github/connection`: checked against GitHub before it is saved. A token that
 * fails this check, or that GitHub refuses, is answered `400 validation_error` with
 * `details.issues: [{ key: "token", message }]` (see `githubTokenProblem`), never a bare 400.
 */
export const githubConnectInput = z.object({
  token: z
    .string()
    .trim()
    .min(20)
    .max(255)
    .regex(/^[A-Za-z0-9_]+$/, "That does not look like a GitHub token."),
});
export type GithubConnectInput = z.input<typeof githubConnectInput>;

/**
 * Why a pasted token cannot be a GitHub token, or null when it might be. The API and the mock
 * both answer this as the `token` issue, so the field shows the same words either way.
 */
export function githubTokenProblem(token: unknown): string | null {
  const parsed = githubConnectInput.safeParse({ token });
  if (!parsed.success) return GITHUB_TOKEN_FORMAT_MESSAGE;
  return GITHUB_TOKEN_PREFIXES.some((p) => parsed.data.token.startsWith(p))
    ? null
    : GITHUB_TOKEN_FORMAT_MESSAGE;
}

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

// --- automation nodes ----------------------------------------------------------------------------
//
// Node types, all registered by the plugin in `enable(ctx)` (so they close over `ctx.secrets` and
// `ctx.jobs`). Config schemas follow `packages/kernel/src/points/node.ts` and the core nodes in
// `packages/automations/src/nodes`: strict objects, `.meta()` for the editor form. A node has no
// separate "input": it reads earlier results through `{{trigger.…}}` / `{{nodes.<id>.output.…}}`
// templates in its config. A whole-string template keeps its JSON type, so `prNumber:
// "{{trigger.prNumber}}"` arrives as a number. The `…Output` schemas are what templates may
// reference downstream; the trigger's output is its payload.

// --- answerers ----------------------------------------------------------------------------------

/** The most answerers a repo can list. */
export const GITHUB_MAX_ANSWERERS = 20;

/** A GitHub user login. Same shape as an owner's. */
export const githubLogin = z.string().regex(GITHUB_OWNER_RE);

/**
 * Someone whose resolved thread answers the bot's question. Matched by `id` (a login can be
 * renamed or re-registered); `login` is for display, as it was when saved.
 */
export const githubAnswererSchema = z.strictObject({
  id: z.number().int().positive(),
  login: githubLogin,
});
export type GithubAnswerer = z.infer<typeof githubAnswererSchema>;

/** Empty means anyone who can resolve a thread (GitHub's own gate: the author, write or triage). */
const answerersField = z.array(githubAnswererSchema).max(GITHUB_MAX_ANSWERERS);

export const GITHUB_NODE_TYPES = {
  pullRequest: "github.pull_request",
  review: "github.review",
  fix: "github.fix",
  sync: "github.sync",
  escalate: "github.escalate",
  comment: "github.comment",
  label: "github.label",
  listPrs: "github.list_prs",
} as const;

const repoField = githubFullName.meta({
  title: "Repository",
  description: "owner/name, as GitHub shows it.",
  examples: ["polvera-org/polvo-bot"],
});
const prNumberField = z.number().int().positive().meta({
  title: "Pull request",
  description: "Its number. Usually {{trigger.prNumber}}.",
});
const headShaField = gitSha.meta({
  title: "Head commit",
  description: "The commit this step is pinned to. Usually {{trigger.headSha}}.",
});
const reviewIdField = z.uuid().meta({
  title: "Review",
  description: "The review this step acts on. Usually {{nodes.review.output.reviewId}}.",
});
const harnessField = githubHarness.default("claude").meta({
  title: "Harness",
  description: "What the Reviewer runs on.",
  widget: "harness",
});

/** What happened to a PR's head. The trigger's default `events`. */
export const GITHUB_PR_HEAD_EVENTS = ["opened", "new_commit", "ready_for_review"] as const;
/**
 * Every event the trigger can fire. `answered`: an answerer resolved one or more of the bot's
 * question threads (`gh_questions`); only automations that list it get it. `ci_failed`: GitHub CI
 * on the PR's head finished red (after its one re-run, where the token may re-run jobs); fired
 * once per head, keyed `<repo>#<n>@<sha>:ci`. `base_sync` (github-loop design §4.2): a new head
 * is behind its base where branch protection wants it up to date, or conflicts with it; fired
 * instead of the review, keyed `<repo>#<n>@<sha>:base:<base sha>`.
 */
export const GITHUB_PR_EVENTS = [...GITHUB_PR_HEAD_EVENTS, "answered", "ci_failed", "base_sync"] as const;

/** `github.pull_request` (trigger). Polls the repo's open PRs through the kernel poller. */
export const githubPullRequestTriggerConfig = z.strictObject({
  repo: repoField,
  events: z
    .array(z.enum(GITHUB_PR_EVENTS))
    .min(1)
    .default([...GITHUB_PR_HEAD_EVENTS])
    .meta({ title: "When", description: "Which changes start a run." }),
  /** Only PRs into this branch. Absent: any base. */
  baseBranch: z.string().min(1).max(200).optional().meta({
    title: "Into branch",
    description: "Only PRs that target this branch. Leave empty for any.",
    advanced: true,
  }),
  includeDrafts: z.boolean().default(false).meta({ title: "Include drafts", advanced: true }),
  /** A head commit must have been seen this long before it fires. */
  debounceMinutes: z.number().int().min(1).max(60).default(3).meta({
    title: "Wait for pushes to settle (minutes)",
    advanced: true,
  }),
  pollSeconds: z.number().int().min(30).max(3600).default(60).meta({
    title: "Check every (seconds)",
    advanced: true,
  }),
  /** After a wake-up, at most this many PRs fire from the backlog, newest head first. */
  catchUp: z.number().int().min(1).max(20).default(5).meta({ title: "Catch-up limit", advanced: true }),
  /**
   * `answered` only: whose resolved thread answers the bot's question, matched by id. Empty: anyone
   * who resolves it, and every comment in the thread after the question is read.
   */
  answerers: answerersField.default([]).meta({
    title: "Who may answer",
    description: "GitHub users whose resolved thread answers polvo's question. Empty: anyone who can resolve it.",
    advanced: true,
  }),
});
export type GithubPullRequestTriggerConfig = z.infer<typeof githubPullRequestTriggerConfig>;

/**
 * The trigger's payload, `{{trigger.…}}`. Fired with key `<repo>#<prNumber>@<headSha>`,
 * `<repo>#<prNumber>@answers:<hash of the answered question ids>` for `answered`, or
 * `<repo>#<prNumber>@<headSha>:ci` for `ci_failed`.
 */
export const githubPullRequestPayload = z.strictObject({
  repo: githubFullName,
  prNumber: z.number().int().positive(),
  /** Untrusted text. */
  prTitle: z.string(),
  prUrl: z.url(),
  headSha: gitSha,
  headRef: z.string(),
  baseRef: z.string(),
  fromFork: z.boolean(),
  draft: z.boolean(),
  authorLogin: z.string(),
  event: z.enum(GITHUB_PR_EVENTS),
  seenAt: isoDate,
  /** `answered` only: the `gh_questions` rows this firing answers. */
  questionIds: z.array(z.uuid()).min(1).max(50).optional(),
  /**
   * `answered`: the newest review those questions came from, for the fix step's `reviewId`.
   * `ci_failed`: the newest review of the PR, if any.
   */
  reviewId: z.uuid().optional(),
  /** `base_sync` only: the base commit to bring in, and how the head stands against it. */
  baseSha: gitSha.optional(),
  baseState: z.enum(["behind", "dirty"]).optional(),
});
export type GithubPullRequestPayload = z.infer<typeof githubPullRequestPayload>;

export const GITHUB_REVIEW_RUBRICS = ["standard", "autonomous"] as const;
export type GithubReviewRubric = (typeof GITHUB_REVIEW_RUBRICS)[number];

/** `github.review` (action). Ports: `reviewed`, `skipped`. */
export const githubReviewNodeConfig = z.strictObject({
  repo: repoField,
  prNumber: prNumberField,
  headSha: headShaField,
  /** A bundle key (`core/wren`) in the bundle; an agent id once installed. */
  agentId: z.string().min(1).meta({ title: "Reviewer", widget: "agent" }),
  harness: harnessField,
  model: z.string().min(1).optional().meta({ title: "Model", widget: "model", advanced: true }),
  reviewsPerDay: z
    .number()
    .int()
    .min(0)
    .max(GITHUB_MAX_CAPS.reviewsPerDay)
    .default(GITHUB_DEFAULT_CAPS.reviewsPerDay)
    .meta({ title: "Reviews a day for this repository" }),
  reviewsPerPr: z
    .number()
    .int()
    .min(1)
    .max(GITHUB_MAX_CAPS.reviewsPerPr)
    .default(GITHUB_DEFAULT_CAPS.reviewsPerPr)
    .meta({ title: "Reviews per pull request", advanced: true }),
  maxDiffLines: z.number().int().min(100).max(20_000).default(3000).meta({
    title: "Largest diff to review (changed lines)",
    advanced: true,
  }),
  /**
   * `standard`: findings version 1, anything unsure goes to the owner. `autonomous`: findings
   * version 2, `needs_human` only for architecture or product choices nothing in the repo settles.
   */
  rubric: z.enum(GITHUB_REVIEW_RUBRICS).default("standard").meta({
    title: "How strict about asking",
    description: "Standard asks about anything unsure. Autonomous asks only about architecture and product.",
    advanced: true,
  }),
});
export type GithubReviewNodeConfig = z.infer<typeof githubReviewNodeConfig>;

export const GITHUB_REVIEW_PORTS = ["reviewed", "skipped"] as const;

export const githubReviewNodeOutput = z.strictObject({
  /** The `gh_runs` row; pass it to fix and escalate. */
  reviewId: z.uuid(),
  repo: githubFullName,
  prNumber: z.number().int().positive(),
  headSha: gitSha,
  fromFork: z.boolean(),
  /** `skipped` port only: why. */
  skipReason: z.string().nullable(),
  minor: z.number().int().nonnegative(),
  /** Findings version 2 only (the autonomous rubric): real problems the fixer decides on its own. */
  major: z.number().int().nonnegative(),
  /** `minor + major`: what a fix of scope `all` would act on. */
  fixable: z.number().int().nonnegative(),
  needsHuman: z.number().int().nonnegative(),
  reviewUrl: z.url().nullable(),
  sessionId: z.string().nullable(),
});
export type GithubReviewNodeOutput = z.infer<typeof githubReviewNodeOutput>;

/**
 * `minor`: the review's minor findings. `approved`: its needs-human findings, after an approval.
 * `all`: every finding that is not a question (minor and major). `answered`: the questions in
 * `questionIds`, with the owner's answers. `ci`: no finding; GitHub CI failed on the head, and its
 * failed jobs are what to fix (github-loop design §4.1).
 */
export const GITHUB_FIX_SCOPES = ["minor", "approved", "all", "answered", "ci"] as const;

/**
 * Where a green fix goes: onto the PR's own branch when Polvo opened it (`own_prs`), onto the
 * branch of any pull request from this repository (`same_repo`, people's branches too), or always
 * a stacked PR (`never`).
 */
export const GITHUB_LAND_FIXES = ["own_prs", "same_repo", "never"] as const;
export const githubLandFixes = z.enum(GITHUB_LAND_FIXES);
export type GithubLandFixes = z.infer<typeof githubLandFixes>;

/**
 * What gates a fix or a base merge before it lands (soak1 re-run, owner direction): `ci`: no
 * sandbox check, the change lands and GitHub CI on the pull request decides (a red CI is the next
 * round); `sandbox`: the repo's checks in Polvo's sandbox first. `ci` falls back to `sandbox` on a
 * repo whose CI was never seen to run (`ghRepoHasCi`), and applies only where a fix lands.
 */
export const GITHUB_CHECKS_MODES = ["ci", "sandbox"] as const;
export const githubChecksMode = z.enum(GITHUB_CHECKS_MODES);
export type GithubChecksMode = z.infer<typeof githubChecksMode>;

/** With no checks declared: open the fix PR as a draft that says so, or do not fix at all. */
export const GITHUB_NO_CHECKS = ["draft", "refuse"] as const;

/** Edit runs per fix: a fix the checks call broken is retried until this many were made. */
export const GITHUB_DEFAULT_FIX_ATTEMPTS = 2;
export const GITHUB_MAX_FIX_ATTEMPTS = 6;

/** `github.fix` (action). Ports: `fixed`, `not_fixed`. */
export const githubFixNodeConfig = z.strictObject({
  reviewId: reviewIdField,
  findings: z.enum(GITHUB_FIX_SCOPES).default("minor").meta({ title: "Which findings" }),
  /** The head to fix. Absent: the review's head. `answered` fixes run on the PR's current head. */
  headSha: gitSha.optional().meta({
    title: "Head commit",
    description: "Leave empty to fix the reviewed head. Usually {{trigger.headSha}} for answers.",
    advanced: true,
  }),
  /** `answered` only: the questions whose answers this fix acts on. Usually {{trigger.questionIds}}. */
  questionIds: z.array(z.uuid()).min(1).max(50).optional().meta({
    title: "Answered questions",
    description: "Usually {{trigger.questionIds}}.",
    advanced: true,
  }),
  attempts: z
    .number()
    .int()
    .min(1)
    .max(GITHUB_MAX_FIX_ATTEMPTS)
    .default(GITHUB_DEFAULT_FIX_ATTEMPTS)
    .meta({ title: "Tries when the checks fail", advanced: true }),
  landFixes: githubLandFixes.default("never").meta({
    title: "Land fixes",
    description:
      "Push a checked fix onto the pull request's branch instead of a stacked PR: on pull requests Polvo opened, or on any pull request from this repository.",
    advanced: true,
  }),
  checksMode: githubChecksMode.default("ci").meta({
    title: "Checks before landing",
    description: "GitHub CI: land the fix and let CI on the pull request decide. Polvo sandbox: run the checks below first.",
    advanced: true,
  }),
  noChecks: z.enum(GITHUB_NO_CHECKS).default("draft").meta({
    title: "With no checks",
    description: "Open the fix PR as a draft, or do not fix.",
    advanced: true,
  }),
  agentId: z.string().min(1).meta({ title: "Fixer", widget: "agent" }),
  harness: harnessField,
  model: z.string().min(1).optional().meta({ title: "Model", widget: "model", advanced: true }),
  /**
   * Tries after the first whose failures are all type or lint errors run on this model (a
   * cheaper one is enough for those). Absent: every try runs on `model`.
   */
  retryModel: z.string().min(1).optional().meta({
    title: "Model for type and lint retries",
    description: "A later try that only has type or lint errors to fix runs on this model. Leave empty to use the Model above.",
    widget: "model",
    advanced: true,
  }),
  fixesPerDay: z
    .number()
    .int()
    .min(0)
    .max(GITHUB_MAX_CAPS.fixesPerDay)
    .default(GITHUB_DEFAULT_CAPS.fixesPerDay)
    .meta({ title: "Fix runs a day for this repository" }),
  fixPrsPerPr: z
    .number()
    .int()
    .min(1)
    .max(GITHUB_MAX_CAPS.fixPrsPerPr)
    .default(GITHUB_DEFAULT_CAPS.fixPrsPerPr)
    .meta({ title: "Fix PRs per pull request", advanced: true }),
  checks: z.array(githubCheckCommand).max(5).default([]).meta({
    title: "Checks",
    description:
      "Commands that must pass, with no network and no secrets, before the fix PR opens. One per line.",
    widget: "lines",
  }),
});
export type GithubFixNodeConfig = z.infer<typeof githubFixNodeConfig>;

export const GITHUB_FIX_PORTS = ["fixed", "not_fixed"] as const;

export const githubFixNodeOutput = z.strictObject({
  fixId: z.uuid(),
  state: z.enum(["fixed", "skipped", "escalated", "failed"]),
  reason: z.string().nullable(),
  fixPrUrl: z.url().nullable(),
  branch: z.string().nullable(),
});
export type GithubFixNodeOutput = z.infer<typeof githubFixNodeOutput>;

/** Base syncs per pull request: each is a merge of the base into it (github-loop design §4.3). */
export const GITHUB_DEFAULT_SYNCS_PER_PR = 3;

/**
 * `github.sync` (action, github-loop design §4.3). Brings a pull request up to date with its base:
 * GitHub's update-branch when it is only behind, else an edit run that resolves the conflicts of
 * the base merged in, checked and landed as a merge commit. Never a rebase, never forced. Ports:
 * `synced`, `not_synced`.
 */
export const githubSyncNodeConfig = z.strictObject({
  repo: repoField,
  prNumber: prNumberField,
  headSha: headShaField,
  /** The base commit to bring in. Usually {{trigger.baseSha}}. */
  baseSha: gitSha.meta({ title: "Base commit", description: "Usually {{trigger.baseSha}}.", advanced: true }),
  agentId: z.string().min(1).meta({ title: "Fixer", widget: "agent" }),
  harness: harnessField,
  model: z.string().min(1).optional().meta({ title: "Model", widget: "model", advanced: true }),
  landFixes: githubLandFixes.default("never").meta({
    title: "Land fixes",
    description: "A conflict is resolved only where fixes may land on the pull request's branch.",
    advanced: true,
  }),
  checksMode: githubChecksMode.default("ci").meta({
    title: "Checks before landing",
    description: "GitHub CI: land the merge and let CI on the pull request decide. Polvo sandbox: run the checks below first.",
    advanced: true,
  }),
  attempts: z
    .number()
    .int()
    .min(1)
    .max(GITHUB_MAX_FIX_ATTEMPTS)
    .default(GITHUB_DEFAULT_FIX_ATTEMPTS)
    .meta({ title: "Tries when the checks fail", advanced: true }),
  syncsPerPr: z.number().int().min(1).max(10).default(GITHUB_DEFAULT_SYNCS_PER_PR).meta({
    title: "Base syncs per pull request",
    advanced: true,
  }),
  fixesPerDay: z
    .number()
    .int()
    .min(0)
    .max(GITHUB_MAX_CAPS.fixesPerDay)
    .default(GITHUB_DEFAULT_CAPS.fixesPerDay)
    .meta({ title: "Fix runs a day for this repository" }),
  checks: z.array(githubCheckCommand).max(5).default([]).meta({
    title: "Checks",
    description: "Commands that must pass, with no network and no secrets, before a merge lands.",
    widget: "lines",
  }),
});
export type GithubSyncNodeConfig = z.infer<typeof githubSyncNodeConfig>;

export const GITHUB_SYNC_PORTS = ["synced", "not_synced"] as const;

export const githubSyncNodeOutput = z.strictObject({
  syncId: z.uuid(),
  state: z.enum(["fixed", "skipped", "escalated", "failed"]),
  reason: z.string().nullable(),
  /** The head after the sync, when it landed. */
  headSha: gitSha.nullable(),
});
export type GithubSyncNodeOutput = z.infer<typeof githubSyncNodeOutput>;

/** `github.escalate` (action). Posts, labels, asks the owner, waits. Ports: `approved`, `denied`. */
export const githubEscalateNodeConfig = z.strictObject({
  reviewId: reviewIdField,
  label: z
    .string()
    .min(1)
    .max(50)
    .regex(/^[A-Za-z0-9 ._:-]+$/)
    .default("needs-human")
    .meta({ title: "Label", advanced: true }),
  /** Ping the owner in Slack when the Slack plugin is on. */
  notifySlack: z.boolean().default(true).meta({ title: "Tell me in Slack" }),
  waitHours: z.number().int().min(1).max(720).default(168).meta({
    title: "Wait at most (hours)",
    description: "After this the approval expires and the path takes denied.",
    advanced: true,
  }),
});
export type GithubEscalateNodeConfig = z.infer<typeof githubEscalateNodeConfig>;

export const GITHUB_ESCALATE_PORTS = ["approved", "denied"] as const;

export const githubEscalateNodeOutput = z.strictObject({
  approvalId: z.uuid(),
  decision: z.enum(["approved", "denied", "expired"]),
  commentUrl: z.url().nullable(),
});
export type GithubEscalateNodeOutput = z.infer<typeof githubEscalateNodeOutput>;

/** `github.comment` and the `github_comment` tool (outward: asks the owner first). */
export const githubCommentInput = z.strictObject({
  repo: repoField,
  prNumber: prNumberField,
  /** Escaped before posting: no mentions, no markup. */
  text: z.string().min(1).max(4000).meta({ title: "Comment", widget: "textarea" }),
});
export const githubCommentOutput = z.strictObject({ commentUrl: z.url() });

/** `github.label` and the `github_label` tool (outward). */
export const githubLabelInput = z.strictObject({
  repo: repoField,
  prNumber: prNumberField,
  add: z.array(z.string().min(1).max(50)).max(5).default([]).meta({ title: "Add labels" }),
  remove: z.array(z.string().min(1).max(50)).max(5).default([]).meta({ title: "Remove labels" }),
});
export const githubLabelOutput = z.strictObject({ labels: z.array(z.string()) });

/** `github.list_prs` and the `github_list_prs` tool (read; output is untrusted). */
export const githubListPrsInput = z.strictObject({
  repo: repoField,
  state: z.enum(["open", "closed", "all"]).default("open").meta({ title: "Which" }),
  limit: z.number().int().min(1).max(50).default(20).meta({ title: "At most", advanced: true }),
});
export const githubListPrsOutput = z.strictObject({
  prs: z.array(
    z.strictObject({
      number: z.number().int().positive(),
      title: z.string(),
      url: z.url(),
      headSha: gitSha,
      draft: z.boolean(),
      fromFork: z.boolean(),
      authorLogin: z.string(),
      updatedAt: isoDate,
    }),
  ),
});

/** The `github_review_pr` tool: a chat agent asks the Reviewer to review one PR (outward). */
export const githubReviewPrToolInput = z.strictObject({
  repo: githubFullName,
  prNumber: z.number().int().positive(),
  harness: githubHarness.optional(),
});

// --- bundled automations -------------------------------------------------------------------------

export const GITHUB_BUNDLE_KEYS = {
  /** The roster's reviewer, Wren, from the core catalog: PR reviews use its rubric, model and caps. */
  reviewer: "core/wren",
  /** The roster's builder, Bram: fixes and base syncs, under its own model and caps. */
  fixer: "core/bram",
  reviewPrs: "github/review-prs",
  reviewFixPrs: "github/review-fix-prs",
  reviewResolvePrs: "github/review-resolve-prs",
} as const;

/** Where the reviewer and fixer come from: the core catalog's plugin id, for `BundledAgents.ensure`. */
export const GITHUB_AGENT_SOURCE = "bundles";

/**
 * What the switches turn on for a repo. `none`: no managed automation is enabled. `review_fix`
 * is "Fix small things", `review_resolve` is "Review and fix issues".
 */
export const GITHUB_PRESETS = ["none", "review", "review_fix", "review_resolve"] as const;
export const githubPreset = z.enum(GITHUB_PRESETS);
export type GithubPreset = z.infer<typeof githubPreset>;

/**
 * The parameters of a managed automation, written into its graph at install (`{ "$param": … }`
 * slots, see the contract). The same names on every bundled automation. `answerers` and
 * `landFixes` have defaults so parameters stored before they existed still parse.
 */
export const githubAutomationParams = z.strictObject({
  repo: githubFullName,
  harness: githubHarness,
  reviewsPerDay: z.number().int().min(0).max(GITHUB_MAX_CAPS.reviewsPerDay),
  fixesPerDay: z.number().int().min(0).max(GITHUB_MAX_CAPS.fixesPerDay),
  checks: z.array(githubCheckCommand).max(5),
  answerers: answerersField.default([]),
  landFixes: githubLandFixes.default("never"),
  checksMode: githubChecksMode.default("ci"),
});
export type GithubAutomationParams = z.infer<typeof githubAutomationParams>;

// --- repos ---------------------------------------------------------------------------------------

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
  /** Who may answer the bot's questions. Empty: anyone who can resolve the thread. */
  answerers: answerersField,
  /**
   * Where a green fix of "Review and fix issues" goes. `same_repo`: onto the branch of any pull
   * request from this repository, people's too. Anything else: onto pull requests Polvo opened
   * (`own_prs`), the preset's behaviour. Other presets never land.
   */
  landFixes: githubLandFixes,
  /** "Everything it can": what gates a fix before it lands (`GITHUB_CHECKS_MODES`). */
  checksMode: githubChecksMode,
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
});

// --- findings ------------------------------------------------------------------------------------

/** Version 1 (the standard rubric) has no `major`. */
export const GITHUB_FINDING_SEVERITIES_V1 = ["minor", "needs_human"] as const;
/** Version 2 (the autonomous rubric): `major` is a real problem the fixer decides on its own. */
export const GITHUB_FINDING_SEVERITIES = ["minor", "major", "needs_human"] as const;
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
 * see the contract). Lengths are hard caps: the plugin trims over-long text before it parses a
 * finding, and stored findings must fit. Version 1.
 */
export const githubFindingV1Schema = z.strictObject({
  severity: z.enum(GITHUB_FINDING_SEVERITIES_V1),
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
export type GithubFindingV1 = z.infer<typeof githubFindingV1Schema>;

/**
 * A finding of version 2 (design §2.5). A `needs_human` finding is a question: it must carry
 * `question` (one sentence ending in a question mark), 2 to 4 `options` and the `recommended`
 * one of them. A `major` finding must carry `decision`: "Chose X over Y because Z". The new
 * fields may be left out where they do not apply; they read as null.
 */
export const githubFindingV2Schema = githubFindingV1Schema
  .extend({
    severity: githubFindingSeverity,
    question: z
      .string()
      .min(2)
      .max(300)
      .regex(/^[^\n\r]*\?$/, "One sentence ending in a question mark.")
      .nullable()
      .default(null),
    options: z.array(z.string().min(1).max(200)).min(2).max(4).nullable().default(null),
    recommended: z.string().min(1).max(200).nullable().default(null),
    decision: z.string().min(1).max(500).nullable().default(null),
  })
  .superRefine((f, ctx) => {
    if (f.severity === "needs_human") {
      for (const key of ["question", "options", "recommended"] as const)
        if (f[key] === null) ctx.addIssue({ code: "custom", path: [key], message: "A question needs this." });
      if (f.options && f.recommended !== null && !f.options.includes(f.recommended))
        ctx.addIssue({ code: "custom", path: ["recommended"], message: "Must be one of the options." });
    }
    if (f.severity === "major" && f.decision === null)
      ctx.addIssue({ code: "custom", path: ["decision"], message: "A major finding needs its decision." });
  });
export type GithubFindingV2 = z.infer<typeof githubFindingV2Schema>;

export type GithubFinding = GithubFindingV1 | GithubFindingV2;

/** A short overall verdict, plain text. */
const findingsSummary = z.string().max(1500);

export const githubFindingsV1Schema = z.strictObject({
  version: z.literal(1),
  summary: findingsSummary,
  findings: z.array(githubFindingV1Schema).max(50),
});
export const githubFindingsV2Schema = z.strictObject({
  version: z.literal(2),
  summary: findingsSummary,
  findings: z.array(githubFindingV2Schema).max(50),
});

/** Both versions parse: rows stored as version 1 stay readable (design §2.8). */
export const githubFindingsSchema = z.discriminatedUnion("version", [
  githubFindingsV1Schema,
  githubFindingsV2Schema,
]);
export type GithubFindings = z.infer<typeof githubFindingsSchema>;

// --- runs (the plugin's ledger of reviews and fixes) ---------------------------------------------

/** `sync`: a base sync (github-loop design §4.3), GitHub's update-branch or a resolved merge. */
export const GITHUB_RUN_KINDS = ["review", "fix", "sync"] as const;
export const githubRunKind = z.enum(GITHUB_RUN_KINDS);
export type GithubRunKind = z.infer<typeof githubRunKind>;

export const GITHUB_RUN_STATES = [
  /** Waiting for the engine's run queue. */
  "queued",
  "running",
  /** Review posted on GitHub with no finding that needs a human. */
  "posted",
  /** Fix PR opened. */
  "fixed",
  /** A finding needs the owner: a `needs-human` comment is on the PR (and an approval, if escalated). */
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
    /** This head commit already has a review from this automation. */
    "duplicate",
    /** The PR moved on (new head, closed, merged) before or while the run went. */
    "stale_head",
    "paused",
    "daily_cap",
    "pr_cap",
    /** The kernel budget refused the run. */
    "budget",
    "draft",
    /** Diff over `maxDiffLines`. */
    "too_large",
    /** No finding of the kind the fix was asked for. */
    "nothing_to_fix",
    /** The PR used its fix rounds (`fixPrsPerPr`) with findings left. */
    "rounds_used",
    /** The PR used its base syncs (`syncsPerPr`). */
    "sync_cap",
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
    /** The checks were already red on the reviewed head and the fix did not make them green. */
    "checks_baseline_red",
    /** Every attempt left a check red that was green before; nothing was pushed. */
    "attempts_used",
    /** The base conflicts in a way polvo leaves to a person (a lockfile, CI, or markers left). */
    "base_conflict",
  ],
} as const;
export const GITHUB_RUN_REASON_LIST = [
  ...GITHUB_RUN_REASONS.skipped,
  ...GITHUB_RUN_REASONS.failed,
  ...GITHUB_RUN_REASONS.escalated,
] as const;
export const githubRunReason = z.enum(GITHUB_RUN_REASON_LIST);
export type GithubRunReason = z.infer<typeof githubRunReason>;

/** What started it: a node in an automation, or a tool a chat agent called. */
export const GITHUB_RUN_SOURCES = ["automation", "tool"] as const;

export const githubRunSchema = z
  .object({
    id: z.uuid(),
    repo: githubFullName,
    prNumber: z.number().int().positive(),
    /** As GitHub had it. Untrusted text: render as plain text only. */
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
    source: z.enum(GITHUB_RUN_SOURCES),
    harness: githubHarness,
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
      /** The escalation's approval. */
      approvalId: z.uuid().nullable(),
      /** The automation and its run, when `source` is `automation`. */
      automationId: z.uuid().nullable(),
      automationRunId: z.uuid().nullable(),
    }),
    /** A fix run: the review it fixes. */
    reviewRunId: z.uuid().nullable(),
    /** A fix run: `polvo/fix-<pr>-<sha12>` (`agent/fix-…` on rows from before the rename). */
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
  // A fix row on a fork PR exists only to say it was refused: `skipped` with reason `fork`.
  .refine((r) => !(r.kind === "fix" && r.fromFork) || (r.state === "skipped" && r.reason === "fork"), {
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
 * `POST /api/plugins/github/repos/:owner/:repo/pulls/:number/run`: run the repo's managed
 * automation now for this PR's current head, even if that head was reviewed (it counts against
 * the caps). Goes through the automation's trigger as a manual firing, so it shows up in the
 * automation's runs like any other. `409` when no managed automation is enabled for the repo.
 */
export const githubRerunInput = z.object({ note: z.string().max(200).optional() });
export type GithubRerunInput = z.input<typeof githubRerunInput>;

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
