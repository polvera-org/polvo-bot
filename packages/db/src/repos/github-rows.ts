import { bool, json, nullable, ts } from "../codec.js";
import type { Codec } from "../codec.js";
import { int, table } from "./rows.js";

/**
 * Row types of the GitHub plugin's tables and how they cross the boundary: one table spec (`./rows.ts`) per
 * table maps each camelCase field to its snake_case column and codec. Queries are in `./github.ts`.
 */
// ── row types ───────────────────────────────────────────────────────────────

export interface GhRepo {
  fullName: string;
  paused: boolean;
  workspaceId: string | null;
  etag: string | null;
  lastPollAt: Date | null;
  lastPollOutcome: string | null;
  lastPollMessage: string | null;
  lastPollOpenPrs: number | null;
  nextPollAt: Date | null;
  updatedAt: Date;
}

export interface GhPr {
  fullName: string;
  number: number;
  headSha: string;
  headRef: string;
  baseRef: string;
  fromFork: boolean;
  draft: boolean;
  title: string;
  url: string;
  authorLogin: string;
  /** The names of the PR's labels as GitHub listed them (#235); `[]` when it has none. */
  labels: string[];
  event: string;
  firstSeenHeadAt: Date;
  headOwn: boolean | null;
  reviews: number;
  fixPrs: number;
  syncs: number;
  rerunSha: string | null;
  openQuestions: number;
  readySha: string | null;
  ciSha: string | null;
  ciState: string | null;
  ciCheckedAt: Date | null;
  ciNextAt: Date | null;
  ciReranSha: string | null;
  ciFiredSha: string | null;
  /** What the CI watch could not read on `ciSha` (the GitHub plugin's shape); null when all of it was read, or not recorded. */
  ciUnread: unknown;
  closedAt: Date | null;
  updatedAt: Date;
}

export interface GhRun {
  id: string;
  kind: string;
  state: string;
  reason: string | null;
  message: string | null;
  source: string;
  harness: string;
  fullName: string;
  prNumber: number;
  prTitle: string;
  prUrl: string;
  headSha: string;
  fromFork: boolean;
  minor: number;
  needsHuman: number;
  reviewUrl: string | null;
  fixPrUrl: string | null;
  fixBranch: string | null;
  sessionId: string | null;
  runId: string | null;
  approvalId: string | null;
  automationId: string | null;
  automationRunId: string | null;
  nodeId: string | null;
  reviewRunId: string | null;
  findings: unknown;
  attempts: number;
  attemptsMax: number | null;
  roundsMax: number | null;
  checks: unknown;
  delivered: string | null;
  costUsd: number | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  /** The owner dismissed it from the review queue (#153); null while it shows. */
  dismissedAt: Date | null;
}

type GhRunRequired =
  | "kind"
  | "state"
  | "source"
  | "harness"
  | "fullName"
  | "prNumber"
  | "prTitle"
  | "prUrl"
  | "headSha"
  | "fromFork";
export type GhNewRun = Pick<GhRun, GhRunRequired> & Partial<Omit<GhRun, GhRunRequired>>;

export interface GhDaily {
  fullName: string;
  day: string;
  /** Reviews of pull requests from the repository itself: the owner's daily cap. */
  reviews: number;
  fixes: number;
  /** Reviews of pull requests from forks: a cap of their own (#116). */
  forkReviews: number;
}

export interface GhIdentity {
  id: number;
  userId: number | null;
  login: string | null;
  avatarUrl: string | null;
  tokenKind: string | null;
  expiresAt: Date | null;
  scopes: unknown;
  status: string | null;
  message: string | null;
  checkedAt: Date | null;
}

export interface GhChecks {
  fullName: string;
  headSha: string;
  commandsHash: string;
  results: unknown;
  ranAt: Date;
}

export interface GhQuestion {
  id: string;
  fullName: string;
  prNumber: number;
  reviewRunId: string;
  findingIndex: number;
  threadId: string | null;
  commentId: number | null;
  state: string;
  answer: string | null;
  answeredBy: number | null;
  askedAt: Date;
  answeredAt: Date | null;
  firedAnswerAt: Date | null;
}

type GhQuestionRequired = "fullName" | "prNumber" | "reviewRunId" | "findingIndex";
export type GhNewQuestion = Pick<GhQuestion, GhQuestionRequired> &
  Partial<Omit<GhQuestion, GhQuestionRequired>>;

// ── column specs ────────────────────────────────────────────────────────────

const nnum = nullable(int);
const nts = nullable(ts);
const anyJson = nullable(json<unknown>());
/** A `date` column: `pg` parses it to local midnight; SQLite keeps the text. */
const day: Codec<string> = {
  enc: (v) => v,
  dec: (v) => {
    if (!(v instanceof Date)) return v as string;
    const p = (n: number) => String(n).padStart(2, "0");
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
  },
};

export const REPO = table<GhRepo>("gh_repos", {
  fullName: "full_name",
  paused: ["paused", bool],
  workspaceId: "workspace_id",
  etag: "etag",
  lastPollAt: ["last_poll_at", nts],
  lastPollOutcome: "last_poll_outcome",
  lastPollMessage: "last_poll_message",
  lastPollOpenPrs: "last_poll_open_prs",
  nextPollAt: ["next_poll_at", nts],
  updatedAt: ["updated_at", ts],
});

export const PR = table<GhPr>("gh_prs", {
  fullName: "full_name",
  number: "number",
  headSha: "head_sha",
  headRef: "head_ref",
  baseRef: "base_ref",
  fromFork: ["from_fork", bool],
  draft: ["draft", bool],
  title: "title",
  url: "url",
  authorLogin: "author_login",
  labels: ["labels", json<string[]>()],
  event: "event",
  firstSeenHeadAt: ["first_seen_head_at", ts],
  headOwn: ["head_own", nullable(bool)],
  reviews: "reviews",
  fixPrs: "fix_prs",
  syncs: "syncs",
  rerunSha: "rerun_sha",
  openQuestions: "open_questions",
  readySha: "ready_sha",
  ciSha: "ci_sha",
  ciState: "ci_state",
  ciCheckedAt: ["ci_checked_at", nts],
  ciNextAt: ["ci_next_at", nts],
  ciReranSha: "ci_reran_sha",
  ciFiredSha: "ci_fired_sha",
  ciUnread: ["ci_unread", anyJson],
  closedAt: ["closed_at", nts],
  updatedAt: ["updated_at", ts],
});

export const RUN = table<GhRun>("gh_runs", {
  id: "id",
  kind: "kind",
  state: "state",
  reason: "reason",
  message: "message",
  source: "source",
  harness: "harness",
  fullName: "full_name",
  prNumber: "pr_number",
  prTitle: "pr_title",
  prUrl: "pr_url",
  headSha: "head_sha",
  fromFork: ["from_fork", bool],
  minor: "minor",
  needsHuman: "needs_human",
  reviewUrl: "review_url",
  fixPrUrl: "fix_pr_url",
  fixBranch: "fix_branch",
  sessionId: "session_id",
  runId: "run_id",
  approvalId: "approval_id",
  automationId: "automation_id",
  automationRunId: "automation_run_id",
  nodeId: "node_id",
  reviewRunId: "review_run_id",
  findings: ["findings", anyJson],
  attempts: "attempts",
  attemptsMax: "attempts_max",
  roundsMax: "rounds_max",
  checks: ["checks", anyJson],
  delivered: "delivered",
  costUsd: ["cost_usd", nnum],
  createdAt: ["created_at", ts],
  startedAt: ["started_at", nts],
  finishedAt: ["finished_at", nts],
  dismissedAt: ["dismissed_at", nts],
});

export const DAILY = table<GhDaily>("gh_daily", {
  fullName: "full_name",
  day: ["day", day],
  reviews: "reviews",
  fixes: "fixes",
  forkReviews: "fork_reviews",
});

export const IDENTITY = table<GhIdentity>("gh_identity", {
  id: ["id", int],
  userId: ["user_id", nnum],
  login: "login",
  avatarUrl: "avatar_url",
  tokenKind: "token_kind",
  expiresAt: ["expires_at", nts],
  scopes: ["scopes", json<unknown>()],
  status: "status",
  message: "message",
  checkedAt: ["checked_at", nts],
});

export const CHECKS = table<GhChecks>("gh_checks", {
  fullName: "full_name",
  headSha: "head_sha",
  commandsHash: "commands_hash",
  results: ["results", json<unknown>()],
  ranAt: ["ran_at", ts],
});

export const QUESTION = table<GhQuestion>("gh_questions", {
  id: "id",
  fullName: "full_name",
  prNumber: "pr_number",
  reviewRunId: "review_run_id",
  findingIndex: "finding_index",
  threadId: "thread_id",
  commentId: ["comment_id", nnum],
  state: "state",
  answer: "answer",
  answeredBy: ["answered_by", nnum],
  askedAt: ["asked_at", ts],
  answeredAt: ["answered_at", nts],
  firedAnswerAt: ["fired_answer_at", nts],
});
