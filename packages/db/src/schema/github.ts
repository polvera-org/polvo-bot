import { sql, type SQL } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

/**
 * The GitHub plugin's own tables (contract G7), per space, with a `gh_` prefix. Applied with the
 * tenant migrations (`drizzle-tenant.config.ts`, tenant 0005). The token itself is never here: it
 * lives in `credentials` (the plugin's `token` slot). Queries are in `../repos/github.ts`, exported
 * as `@polvo/db/github` for `packages/plugins/github`.
 *
 * The state and reason lists mirror `@polvo/shared`'s `GITHUB_RUN_*` (this package does not import
 * shared); `packages/plugins/github/test/store.test.ts` checks that they agree.
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });
const oneOf = (col: AnyPgColumn, values: readonly string[]): SQL =>
  sql`${col} in (${sql.raw(values.map((v) => `'${v}'`).join(", "))})`;

export const GH_RUN_KINDS = ["review", "fix", "sync"] as const;
export const GH_RUN_STATES = [
  "queued",
  "running",
  "posted",
  "fixed",
  "escalated",
  "skipped",
  "failed",
] as const;
/** `manual`: a re-run the owner asked for; shown as `automation`, exempt from the duplicate rule. */
export const GH_RUN_SOURCES = ["automation", "tool", "manual"] as const;
export const GH_RUN_REASONS = {
  skipped: [
    "own_commit",
    "fork",
    "duplicate",
    "stale_head",
    "paused",
    "daily_cap",
    "pr_cap",
    "budget",
    "draft",
    "too_large",
    "nothing_to_fix",
    "rounds_used",
    "sync_cap",
  ],
  failed: [
    "checkout_failed",
    "harness_error",
    "invalid_output",
    "post_failed",
    "push_failed",
    "token_problem",
  ],
  escalated: [
    "needs_human",
    "checks_failed",
    "fix_refused",
    "checks_baseline_red",
    "attempts_used",
    "base_conflict",
  ],
} as const;
/** How a fix reached GitHub: a stacked PR, a commit on the PR's own branch, or a draft PR. */
export const GH_FIX_DELIVERIES = ["stacked", "landed", "draft"] as const;
/** A `needs_human` finding posted as its own review thread (design §2.4). */
export const GH_QUESTION_STATES = ["asked", "answered", "dropped", "fixed", "stale"] as const;
export const GH_POLL_OUTCOMES = ["ok", "not_modified", "rate_limited", "error"] as const;

/** One row per repository a GitHub trigger watches, shared by every automation on it. */
export const ghRepos = pgTable(
  "gh_repos",
  {
    fullName: text("full_name").primaryKey(),
    /** The per-repo pause: every GitHub trigger and node on the repo does nothing while set. */
    paused: boolean("paused").notNull().default(false),
    /** The plugin-managed workspace, once a run needed it. */
    workspaceId: uuid("workspace_id"),
    /** Of the last `GET /pulls?state=open` answer. */
    etag: text("etag"),
    lastPollAt: ts("last_poll_at"),
    lastPollOutcome: text("last_poll_outcome"),
    lastPollMessage: text("last_poll_message"),
    lastPollOpenPrs: integer("last_poll_open_prs"),
    nextPollAt: ts("next_poll_at"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check(
      "gh_repos_outcome_check",
      sql`${t.lastPollOutcome} is null or ${oneOf(t.lastPollOutcome, GH_POLL_OUTCOMES)}`,
    ),
  ],
);

/** The open pull requests last seen, with the counters the caps read. */
export const ghPrs = pgTable(
  "gh_prs",
  {
    fullName: text("full_name").notNull(),
    number: integer("number").notNull(),
    headSha: text("head_sha").notNull(),
    headRef: text("head_ref").notNull(),
    baseRef: text("base_ref").notNull(),
    fromFork: boolean("from_fork").notNull(),
    draft: boolean("draft").notNull(),
    /** Untrusted text, as GitHub had it. */
    title: text("title").notNull(),
    url: text("url").notNull(),
    authorLogin: text("author_login").notNull(),
    /** What last changed: `opened`, `new_commit` or `ready_for_review`. */
    event: text("event").notNull(),
    /** When this head was first seen: the debounce counts from here. */
    firstSeenHeadAt: ts("first_seen_head_at").notNull(),
    /** The head commit is the bot's own (user id or trailer). Null: not checked for this head. */
    headOwn: boolean("head_own"),
    /** Reviews of this PR, all heads, all automations. */
    reviews: integer("reviews").notNull().default(0),
    fixPrs: integer("fix_prs").notNull().default(0),
    /** Base syncs of this PR (github-loop design §4.3), all heads, all automations. */
    syncs: integer("syncs").notNull().default(0),
    /** A manual re-run was asked for this head: the next review of it is not a duplicate. */
    rerunSha: text("rerun_sha"),
    /** Questions in state `asked`: the trigger reads review threads only while this is above 0. */
    openQuestions: integer("open_questions").notNull().default(0),
    /** The head a review found clean with no open question and green checks. */
    readySha: text("ready_sha"),
    /**
     * GitHub CI on the head (github-loop design §3.2): the head `ci_state` was read for, and its
     * state (`pending`, `green`, `red`, `none`, `unknown`). Read again at `ci_next_at` while pending.
     */
    ciSha: text("ci_sha"),
    ciState: text("ci_state"),
    ciCheckedAt: ts("ci_checked_at"),
    ciNextAt: ts("ci_next_at"),
    /** The head whose failed CI jobs were re-run (once per head). */
    ciReranSha: text("ci_reran_sha"),
    /** The head `ci_failed` fired for (once per head). */
    ciFiredSha: text("ci_fired_sha"),
    closedAt: ts("closed_at"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.fullName, t.number] }),
    check(
      "gh_prs_counts_check",
      sql`${t.reviews} >= 0 and ${t.fixPrs} >= 0 and ${t.openQuestions} >= 0 and ${t.syncs} >= 0`,
    ),
  ],
);

const reasonCheck = (state: AnyPgColumn, reason: AnyPgColumn): SQL =>
  sql.join(
    [
      sql`${reason} is null`,
      ...Object.entries(GH_RUN_REASONS).map(
        ([s, list]) => sql`(${state} = ${sql.raw(`'${s}'`)} and ${oneOf(reason, list)})`,
      ),
    ],
    sql` or `,
  );

/** The ledger of reviews and fixes, from every source (contract §6). Terminal rows never change. */
export const ghRuns = pgTable(
  "gh_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    state: text("state").notNull(),
    reason: text("reason"),
    message: text("message"),
    source: text("source").notNull(),
    harness: text("harness").notNull(),
    fullName: text("full_name").notNull(),
    prNumber: integer("pr_number").notNull(),
    prTitle: text("pr_title").notNull(),
    prUrl: text("pr_url").notNull(),
    headSha: text("head_sha").notNull(),
    fromFork: boolean("from_fork").notNull(),
    minor: integer("minor").notNull().default(0),
    needsHuman: integer("needs_human").notNull().default(0),
    reviewUrl: text("review_url"),
    fixPrUrl: text("fix_pr_url"),
    fixBranch: text("fix_branch"),
    sessionId: uuid("session_id"),
    runId: uuid("run_id"),
    approvalId: uuid("approval_id"),
    automationId: uuid("automation_id"),
    automationRunId: uuid("automation_run_id"),
    nodeId: text("node_id"),
    reviewRunId: uuid("review_run_id"),
    /**
     * The parsed, validated findings of a review (`githubFindingsSchema`, version 1 or 2). A fix:
     * the findings of its review it acted on, in the same shape.
     */
    findings: jsonb("findings"),
    /** A fix: edit runs made so far (one per try after red checks). 0 for reviews. */
    attempts: integer("attempts").notNull().default(0),
    /** A fix or sync: the most edit runs it may make (`attempts` of its config), for "Try k of n". */
    attemptsMax: integer("attempts_max"),
    /** A fix: the fix rounds a PR gets (`fixPrsPerPr` of its config), for "Round k of n". */
    roundsMax: integer("rounds_max"),
    /** A fix: each check's baseline and fix result, `[{ command, baseline, fix, … }]`. */
    checks: jsonb("checks"),
    /** A fix that reached GitHub: how (`GH_FIX_DELIVERIES`). */
    delivered: text("delivered"),
    costUsd: real("cost_usd"),
    createdAt: ts("created_at").notNull().defaultNow(),
    startedAt: ts("started_at"),
    finishedAt: ts("finished_at"),
  },
  (t) => [
    check("gh_runs_kind_check", oneOf(t.kind, GH_RUN_KINDS)),
    check("gh_runs_state_check", oneOf(t.state, GH_RUN_STATES)),
    check("gh_runs_source_check", oneOf(t.source, GH_RUN_SOURCES)),
    check("gh_runs_reason_check", reasonCheck(t.state, t.reason)),
    check(
      "gh_runs_counts_check",
      sql`${t.minor} >= 0 and ${t.needsHuman} >= 0 and ${t.attempts} >= 0`,
    ),
    check(
      "gh_runs_delivered_check",
      sql`${t.delivered} is null or ${oneOf(t.delivered, GH_FIX_DELIVERIES)}`,
    ),
    /**
     * One review per head per automation; skipped and failed rows and manual re-runs aside (a
     * refused harness or a failed run must not block the next try). Fixes are not covered: one
     * review may get a fix of its minor findings and, later, one of the approved ones.
     */
    uniqueIndex("gh_runs_once_uq")
      .on(t.automationId, t.fullName, t.prNumber, t.headSha, t.kind)
      .where(
        sql`${t.source} = 'automation' and ${t.state} not in ('skipped', 'failed') and ${t.kind} = 'review'`,
      ),
    /** A node writes one row per automation run, however often it is retried or resumed. */
    uniqueIndex("gh_runs_node_uq")
      .on(t.automationRunId, t.nodeId, t.kind)
      .where(sql`${t.automationRunId} is not null`),
    index("gh_runs_created_idx").on(t.createdAt, t.id),
    index("gh_runs_pr_idx").on(t.fullName, t.prNumber),
  ],
);

/**
 * The bot's questions on a PR (design §2.4), one per `needs_human` finding of a review, each its
 * own review thread. The answer is the answerers' comments in the thread, as untrusted text.
 */
export const ghQuestions = pgTable(
  "gh_questions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fullName: text("full_name").notNull(),
    prNumber: integer("pr_number").notNull(),
    /** The `gh_runs` review the finding came from. */
    reviewRunId: uuid("review_run_id").notNull(),
    /** The finding's index in that review's `findings`. */
    findingIndex: integer("finding_index").notNull(),
    /** GitHub's GraphQL node id of the review thread. Null until posted. */
    threadId: text("thread_id"),
    /** The bot's review comment that opened the thread. Null until posted. */
    commentId: bigint("comment_id", { mode: "number" }),
    state: text("state").notNull().default("asked"),
    /** The answerers' comments after the question, capped. Untrusted text. */
    answer: text("answer"),
    /** The numeric GitHub id of who resolved the thread. */
    answeredBy: bigint("answered_by", { mode: "number" }),
    askedAt: ts("asked_at").notNull().defaultNow(),
    answeredAt: ts("answered_at"),
    /**
     * The `answered_at` (or `asked_at`) of the answer that last fired a fix. Equal to the current
     * one: this answer fired already, so a restart does not fire it again (review m1).
     */
    firedAnswerAt: ts("fired_answer_at"),
  },
  (t) => [
    check("gh_questions_state_check", oneOf(t.state, GH_QUESTION_STATES)),
    check("gh_questions_finding_index_check", sql`${t.findingIndex} >= 0`),
    /** A finding is asked once. */
    uniqueIndex("gh_questions_finding_uq").on(t.reviewRunId, t.findingIndex),
    index("gh_questions_pr_idx").on(t.fullName, t.prNumber, t.state),
  ],
);

/**
 * Check results cached per head and command list (design §2.1), so the baseline runs once per
 * head. `results`: `[{ command, exit, timedOut, durationMs, tail }]`, `tail` already redacted.
 */
export const ghChecks = pgTable(
  "gh_checks",
  {
    fullName: text("full_name").notNull(),
    headSha: text("head_sha").notNull(),
    /** A hash of the ordered command list. */
    commandsHash: text("commands_hash").notNull(),
    results: jsonb("results").notNull(),
    ranAt: ts("ran_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.fullName, t.headSha, t.commandsHash] })],
);

/** Per-repo daily counters, shared by every automation and tool on the repo. */
export const ghDaily = pgTable(
  "gh_daily",
  {
    fullName: text("full_name").notNull(),
    /** In the space's time zone. */
    day: date("day", { mode: "string" }).notNull(),
    reviews: integer("reviews").notNull().default(0),
    fixes: integer("fixes").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.fullName, t.day] }),
    check("gh_daily_counts_check", sql`${t.reviews} >= 0 and ${t.fixes} >= 0`),
  ],
);

/** The bot account behind the token, as last checked. A singleton. Never the token. */
export const ghIdentity = pgTable(
  "gh_identity",
  {
    id: smallint("id").primaryKey().default(1),
    userId: bigint("user_id", { mode: "number" }),
    login: text("login"),
    avatarUrl: text("avatar_url"),
    tokenKind: text("token_kind"),
    expiresAt: ts("expires_at"),
    /** `[{ permission, access }]`, as learned from GitHub's answers. */
    scopes: jsonb("scopes")
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** The last check's token status and its sentence. */
    status: text("status"),
    message: text("message"),
    checkedAt: ts("checked_at"),
  },
  (t) => [check("gh_identity_singleton_check", sql`${t.id} = 1`)],
);
