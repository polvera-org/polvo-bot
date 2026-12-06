import { z } from "zod";

import { isoDate } from "../common.js";
import { githubFullName, gitSha } from "./names.js";
import { GITHUB_DEFAULT_CAPS, GITHUB_MAX_CAPS, githubCheckCommand, githubHarness, githubOnlyLabel } from "./params.js";
import { answerersField } from "./answerers.js";

// --- automation nodes ----------------------------------------------------------------------------
//
// Node types, all registered by the plugin in `enable(ctx)` (so they close over `ctx.secrets` and
// `ctx.jobs`). Config schemas follow `packages/kernel/src/points/node.ts` and the core nodes in
// `packages/automations/src/nodes`: strict objects, `.meta()` for the editor form. A node has no
// separate "input": it reads earlier results through `{{trigger.…}}` / `{{nodes.<id>.output.…}}`
// templates in its config. A whole-string template keeps its JSON type, so `prNumber:
// "{{trigger.prNumber}}"` arrives as a number. The `…Output` schemas are what templates may
// reference downstream; the trigger's output is its payload.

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
 * instead of the review, keyed `<repo>#<n>@<sha>:base:<base sha>`. `ci_resumed`: the head's fix
 * waited for GitHub CI, which GitHub had not started or polvo could not read (skip reason
 * `ci_not_run`), and CI there has now run green (or the head has none); fired once per waiting fix, keyed
 * `<repo>#<n>@<sha>:resume:<the refused fix's ledger id>`, so the review's findings get their fix.
 */
export const GITHUB_PR_EVENTS = [...GITHUB_PR_HEAD_EVENTS, "answered", "ci_failed", "base_sync", "ci_resumed"] as const;

/**
 * Pull requests from forks: `skip` (the default) fires nothing for them; `review` fires their head
 * changes like any other, reviewed under a daily cap of their own (`forkReviewsPerDay` on the
 * review step). Fixes, syncs, CI reactions and question threads never act on a fork either way.
 */
export const GITHUB_FORK_PRS = ["skip", "review"] as const;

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
  /** Only PRs that carry this label, in any letter case (#235). `""`: every PR. */
  onlyLabel: githubOnlyLabel.default("").meta({
    title: "Only with label",
    description: "Only pull requests that carry this label. Leave empty for every pull request.",
    advanced: true,
  }),
  includeDrafts: z.boolean().default(false).meta({ title: "Include drafts", advanced: true }),
  /**
   * #116: absent in an automation saved before the setting existed, which then reads as `skip`
   * when it is armed, with no edit.
   */
  forks: z.enum(GITHUB_FORK_PRS).default("skip").meta({
    title: "Pull requests from forks",
    description:
      "Skip: anyone outside the repository can open one, so none is reviewed. Review: reviewed under their own daily cap, never fixed.",
    advanced: true,
  }),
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
   * `answered` only: whose resolved thread answers the bot's question, matched by id. Empty:
   * whoever GitHub let resolve it; only their comments in the thread after the question, the PR
   * author's, and those of the repository's owners, members and collaborators (GitHub's
   * `author_association`) are read (#116). The managed automations pass the same list to the
   * review step, whose prompt then reads those people's comments too.
   */
  answerers: answerersField.default([]).meta({
    title: "Who may answer",
    description:
      "GitHub users whose resolved thread answers polvo's question; the reviewer reads their comments too. Empty: whoever resolves the thread, and comments from the PR's author and the repository's owners, members and collaborators. A member whose organisation membership is private may not show as a member: list them, with everyone else who may answer.",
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
   * `ci_failed`: the newest review of the PR, if any. `ci_resumed`: the head's review whose fix
   * waited for CI.
   */
  reviewId: z.uuid().optional(),
  /** `base_sync` only: the base commit to bring in, and how the head stands against it. */
  baseSha: gitSha.optional(),
  baseState: z.enum(["behind", "dirty"]).optional(),
});
export type GithubPullRequestPayload = z.infer<typeof githubPullRequestPayload>;

/** What "Skip large pull requests" fills in when switched on. */
export const GITHUB_SUGGESTED_DIFF_LINES = 3000;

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
  /** Reviews a day of pull requests from forks: counted apart, never against `reviewsPerDay`. */
  forkReviewsPerDay: z
    .number()
    .int()
    .min(0)
    .max(GITHUB_MAX_CAPS.forkReviewsPerDay)
    .default(GITHUB_DEFAULT_CAPS.forkReviewsPerDay)
    .meta({
      title: "Reviews a day of pull requests from forks",
      description: "Only when the trigger reviews forks. Counted apart from the reviews above.",
      advanced: true,
    }),
  /**
   * Absent: no limit, every pull request is reviewed whatever its size. A number: a pull request
   * with more changed lines is skipped (`too_large`). Before the limit was optional, absent meant
   * 3000; an automation that stored a number keeps it.
   */
  maxDiffLines: z
    .number()
    .int()
    .min(100)
    .max(20_000)
    .optional()
    .meta({
      title: "Skip large pull requests",
      description: "Off: every pull request is reviewed, whatever its size.",
      widget: "limit",
      limitLabel: "Max changed lines",
      examples: [GITHUB_SUGGESTED_DIFF_LINES],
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
  /**
   * The trigger's "Who may answer" (#116): their comments on the PR reach the reviewer as well as
   * the author's and the repository's people's, matched by id. GitHub's `author_association`
   * depends on what the token can see, so a member whose organisation membership is private
   * reads as CONTRIBUTOR; listing them is how their words still count.
   */
  answerers: answerersField.default([]).meta({
    title: "Also read comments from",
    description:
      "GitHub users whose comments the reviewer reads besides the author's and the repository's owners, members and collaborators. The same list as Who may answer.",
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
