import { z } from "zod";

import { isoDate, pageOf } from "../common.js";
import { GITHUB_FIX_BRANCH_RE, githubFullName, gitSha } from "./names.js";
import { githubHarness } from "./params.js";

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
    /**
     * GitHub did not start CI on the head (`not_run`), or its workflow runs could not be read
     * (`unknown`), where GitHub CI checks the fixes: the fix or sync waits until CI runs and is
     * read. The row's message says which.
     */
    "ci_not_run",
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
 * the caps), else an enabled custom one that watches the repo. `automationId` (a review queue
 * entry's `retry`): that automation, the one whose run stopped, when it is enabled and is the
 * repo's managed one or a custom one that watches the repo; otherwise the same pick as without it.
 * Goes through the automation's trigger as a manual firing, so it shows up in the automation's
 * runs like any other. `409` when no automation is enabled for the repo.
 * `201` with the ledger rows the run wrote in its first seconds: a row `skipped` or `failed` says
 * the review did not start, and why (`message`); none means the run had not reached its review yet.
 */
export const githubRerunInput = z.object({ note: z.string().max(200).optional(), automationId: z.uuid().optional() });
export type GithubRerunInput = z.input<typeof githubRerunInput>;
