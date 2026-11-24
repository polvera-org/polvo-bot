import { bool, json, nullable, ts } from "../codec.js";
import type { Codec } from "../codec.js";
import type { Db } from "../db.js";
import { sql } from "../sql.js";
import type { Dialect, Sql } from "../sql.js";

/**
 * Row types of the GitHub plugin's tables and how they cross the boundary: one spec per table maps
 * each camelCase field to its snake_case column and codec. Queries are in `./github.ts`.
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
  reviews: number;
  fixes: number;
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

/** Field → `[column, codec]`; no codec: the driver's value as is. */
export type Spec<T> = { [K in keyof T]-?: readonly [string, Codec<T[K]>?] };

/** `bigint`, `count(*)`: Postgres answers a string. */
export const num: Codec<number> = { enc: (v) => v, dec: (v) => Number(v) };
const nnum = nullable(num);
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

export const REPO: Spec<GhRepo> = {
  fullName: ["full_name"],
  paused: ["paused", bool],
  workspaceId: ["workspace_id"],
  etag: ["etag"],
  lastPollAt: ["last_poll_at", nts],
  lastPollOutcome: ["last_poll_outcome"],
  lastPollMessage: ["last_poll_message"],
  lastPollOpenPrs: ["last_poll_open_prs"],
  nextPollAt: ["next_poll_at", nts],
  updatedAt: ["updated_at", ts],
};

export const PR: Spec<GhPr> = {
  fullName: ["full_name"],
  number: ["number"],
  headSha: ["head_sha"],
  headRef: ["head_ref"],
  baseRef: ["base_ref"],
  fromFork: ["from_fork", bool],
  draft: ["draft", bool],
  title: ["title"],
  url: ["url"],
  authorLogin: ["author_login"],
  event: ["event"],
  firstSeenHeadAt: ["first_seen_head_at", ts],
  headOwn: ["head_own", nullable(bool)],
  reviews: ["reviews"],
  fixPrs: ["fix_prs"],
  syncs: ["syncs"],
  rerunSha: ["rerun_sha"],
  openQuestions: ["open_questions"],
  readySha: ["ready_sha"],
  ciSha: ["ci_sha"],
  ciState: ["ci_state"],
  ciCheckedAt: ["ci_checked_at", nts],
  ciNextAt: ["ci_next_at", nts],
  ciReranSha: ["ci_reran_sha"],
  ciFiredSha: ["ci_fired_sha"],
  closedAt: ["closed_at", nts],
  updatedAt: ["updated_at", ts],
};

export const RUN: Spec<GhRun> = {
  id: ["id"],
  kind: ["kind"],
  state: ["state"],
  reason: ["reason"],
  message: ["message"],
  source: ["source"],
  harness: ["harness"],
  fullName: ["full_name"],
  prNumber: ["pr_number"],
  prTitle: ["pr_title"],
  prUrl: ["pr_url"],
  headSha: ["head_sha"],
  fromFork: ["from_fork", bool],
  minor: ["minor"],
  needsHuman: ["needs_human"],
  reviewUrl: ["review_url"],
  fixPrUrl: ["fix_pr_url"],
  fixBranch: ["fix_branch"],
  sessionId: ["session_id"],
  runId: ["run_id"],
  approvalId: ["approval_id"],
  automationId: ["automation_id"],
  automationRunId: ["automation_run_id"],
  nodeId: ["node_id"],
  reviewRunId: ["review_run_id"],
  findings: ["findings", anyJson],
  attempts: ["attempts"],
  attemptsMax: ["attempts_max"],
  roundsMax: ["rounds_max"],
  checks: ["checks", anyJson],
  delivered: ["delivered"],
  costUsd: ["cost_usd", nnum],
  createdAt: ["created_at", ts],
  startedAt: ["started_at", nts],
  finishedAt: ["finished_at", nts],
};

export const DAILY: Spec<GhDaily> = {
  fullName: ["full_name"],
  day: ["day", day],
  reviews: ["reviews"],
  fixes: ["fixes"],
};

export const IDENTITY: Spec<GhIdentity> = {
  id: ["id", num],
  userId: ["user_id", nnum],
  login: ["login"],
  avatarUrl: ["avatar_url"],
  tokenKind: ["token_kind"],
  expiresAt: ["expires_at", nts],
  scopes: ["scopes", json<unknown>()],
  status: ["status"],
  message: ["message"],
  checkedAt: ["checked_at", nts],
};

export const CHECKS: Spec<GhChecks> = {
  fullName: ["full_name"],
  headSha: ["head_sha"],
  commandsHash: ["commands_hash"],
  results: ["results", json<unknown>()],
  ranAt: ["ran_at", ts],
};

export const QUESTION: Spec<GhQuestion> = {
  id: ["id"],
  fullName: ["full_name"],
  prNumber: ["pr_number"],
  reviewRunId: ["review_run_id"],
  findingIndex: ["finding_index"],
  threadId: ["thread_id"],
  commentId: ["comment_id", nnum],
  state: ["state"],
  answer: ["answer"],
  answeredBy: ["answered_by", nnum],
  askedAt: ["asked_at", ts],
  answeredAt: ["answered_at", nts],
  firedAnswerAt: ["fired_answer_at", nts],
};

export function decode<T>(spec: Spec<T>, row: Record<string, unknown>, d: Dialect): T {
  const out: Record<string, unknown> = {};
  for (const [field, [col, codec]] of Object.entries<readonly [string, Codec<unknown>?]>(
    spec as Record<string, readonly [string, Codec<unknown>?]>,
  )) {
    const v = row[col];
    out[field] = codec ? codec.dec(v, d) : (v ?? null);
  }
  return out as T;
}

/** The defined fields of `v` as `[column, encoded value]`; `undefined` fields are left out. */
export function columns<T>(spec: Spec<T>, v: Partial<T>, d: Dialect): [string, unknown][] {
  const out: [string, unknown][] = [];
  for (const [field, value] of Object.entries(v)) {
    if (value === undefined) continue;
    const entry = (spec as Record<string, readonly [string, Codec<unknown>?] | undefined>)[field];
    if (!entry) continue;
    const [col, codec] = entry;
    out.push([col, codec && value !== null ? codec.enc(value, d) : value]);
  }
  return out;
}

/** `INSERT INTO table (cols) VALUES (vals)`, without a conflict clause. */
export function insertInto<T>(db: Db, table: string, spec: Spec<T>, v: Partial<T>): Sql {
  const cols = columns(spec, v, db.kind);
  return sql`INSERT INTO ${sql.id(table)} (${sql.join(cols.map(([c]) => sql`${sql.id(c)}`))})
    VALUES (${sql.join(cols.map(([, x]) => sql`${x}`))})`;
}

/** `col = val, …` for the defined fields of `patch`. Nothing to set: a no-op on `noop`. */
export function assign<T>(db: Db, spec: Spec<T>, patch: Partial<T>, noop: string): Sql {
  const cols = columns(spec, patch, db.kind);
  if (!cols.length) return sql`${sql.id(noop)} = ${sql.id(noop)}`;
  return sql.join(cols.map(([c, x]) => sql`${sql.id(c)} = ${x}`));
}

/** `col = excluded.col, …`. */
export const excluded = (cols: string[]): Sql =>
  sql.join(cols.map((c) => sql`${sql.id(c)} = excluded.${sql.id(c)}`));

export const rowsOf = async <T>(db: Db, spec: Spec<T>, q: Sql): Promise<T[]> =>
  (await db.all(q)).map((r) => decode(spec, r, db.kind));
export const rowOf = async <T>(db: Db, spec: Spec<T>, q: Sql): Promise<T | null> => {
  const r = await db.one(q);
  return r ? decode(spec, r, db.kind) : null;
};
