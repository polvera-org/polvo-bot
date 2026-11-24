import { randomUUID } from "node:crypto";

import { bool, json, nullable, ts } from "../codec.js";
import type { Codec } from "../codec.js";
import type { Db } from "../db.js";
import { spaceFn } from "../scope.js";
import { sql } from "../sql.js";
import type { Sql } from "../sql.js";
import type { Dialect } from "../sql.js";
import { one } from "./util.js";

/**
 * Base repositories for the GitHub plugin's tables (contract G7), in raw SQL that runs on Postgres
 * and SQLite. Each is written as `(db, …)` and exported through `spaceFn`, so `packages/plugins/github`
 * calls it with a `SpaceRef` (or, until s5, a handle it holds); a handle is never held across a
 * network call. Rows cross through the column specs below: snake_case columns, camelCase fields.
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
type Spec<T> = { [K in keyof T]-?: readonly [string, Codec<T[K]>?] };

/** `bigint`, `count(*)`: Postgres answers a string. */
const num: Codec<number> = { enc: (v) => v, dec: (v) => Number(v) };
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

const REPO: Spec<GhRepo> = {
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

const PR: Spec<GhPr> = {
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

const RUN: Spec<GhRun> = {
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

const DAILY: Spec<GhDaily> = {
  fullName: ["full_name"],
  day: ["day", day],
  reviews: ["reviews"],
  fixes: ["fixes"],
};

const IDENTITY: Spec<GhIdentity> = {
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

const CHECKS: Spec<GhChecks> = {
  fullName: ["full_name"],
  headSha: ["head_sha"],
  commandsHash: ["commands_hash"],
  results: ["results", json<unknown>()],
  ranAt: ["ran_at", ts],
};

const QUESTION: Spec<GhQuestion> = {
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

function decode<T>(spec: Spec<T>, row: Record<string, unknown>, d: Dialect): T {
  const out: Record<string, unknown> = {};
  for (const [field, [col, codec]] of Object.entries(spec) as [string, readonly [string, Codec<unknown>?]][]) {
    const v = row[col];
    out[field] = codec ? codec.dec(v, d) : (v ?? null);
  }
  return out as T;
}

/** The defined fields of `v` as `[column, encoded value]`; `undefined` fields are left out. */
function columns<T>(spec: Spec<T>, v: Partial<T>, d: Dialect): [string, unknown][] {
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
function insertInto<T>(db: Db, table: string, spec: Spec<T>, v: Partial<T>): Sql {
  const cols = columns(spec, v, db.kind);
  return sql`INSERT INTO ${sql.id(table)} (${sql.join(cols.map(([c]) => sql`${sql.id(c)}`))})
    VALUES (${sql.join(cols.map(([, x]) => sql`${x}`))})`;
}

/** `col = val, …` for the defined fields of `patch`. Nothing to set: a no-op on `noop`. */
function assign<T>(db: Db, spec: Spec<T>, patch: Partial<T>, noop: string): Sql {
  const cols = columns(spec, patch, db.kind);
  if (!cols.length) return sql`${sql.id(noop)} = ${sql.id(noop)}`;
  return sql.join(cols.map(([c, x]) => sql`${sql.id(c)} = ${x}`));
}

/** `col = excluded.col, …`. */
const excluded = (cols: string[]): Sql =>
  sql.join(cols.map((c) => sql`${sql.id(c)} = excluded.${sql.id(c)}`));

const rowsOf = async <T>(db: Db, spec: Spec<T>, q: Sql): Promise<T[]> =>
  (await db.all(q)).map((r) => decode(spec, r, db.kind));
const rowOf = async <T>(db: Db, spec: Spec<T>, q: Sql): Promise<T | null> => {
  const r = await db.one(q);
  return r ? decode(spec, r, db.kind) : null;
};

const TERMINAL = ["posted", "fixed", "escalated", "skipped", "failed"];

// ── identity ────────────────────────────────────────────────────────────────

export const getGhIdentity = spaceFn(
  (db: Db): Promise<GhIdentity | null> =>
    rowOf(db, IDENTITY, sql`SELECT * FROM gh_identity WHERE id = 1`),
);

export const saveGhIdentity = spaceFn(
  async (db: Db, v: Omit<Partial<GhIdentity>, "id">): Promise<GhIdentity> => {
    const set = columns(IDENTITY, v, db.kind).map(([c]) => c);
    const upd = set.length ? excluded(set) : sql`id = excluded.id`;
    return one(
      await rowsOf(
        db,
        IDENTITY,
        sql`${insertInto(db, "gh_identity", IDENTITY, { scopes: [], ...v, id: 1 })}
          ON CONFLICT (id) DO UPDATE SET ${upd} RETURNING *`,
      ),
      "upsert gh_identity",
    );
  },
);

export const clearGhIdentity = spaceFn(async (db: Db): Promise<void> => {
  await db.run(sql`DELETE FROM gh_identity WHERE id = 1`);
});

// ── repos ───────────────────────────────────────────────────────────────────

export const getGhRepo = spaceFn(
  (db: Db, fullName: string): Promise<GhRepo | null> =>
    rowOf(db, REPO, sql`SELECT * FROM gh_repos WHERE full_name = ${fullName}`),
);

export const listGhRepos = spaceFn(
  (db: Db): Promise<GhRepo[]> => rowsOf(db, REPO, sql`SELECT * FROM gh_repos ORDER BY full_name`),
);

/** Creates the row if missing, then applies the patch (`undefined` fields untouched). */
export const upsertGhRepo = spaceFn(
  async (
    db: Db,
    fullName: string,
    patch: Partial<Omit<GhRepo, "fullName" | "updatedAt">> = {},
  ): Promise<GhRepo> => {
    const set = { ...patch, updatedAt: new Date() };
    const cols = columns(REPO, set, db.kind).map(([c]) => c);
    return one(
      await rowsOf(
        db,
        REPO,
        sql`${insertInto(db, "gh_repos", REPO, { fullName, ...set })}
          ON CONFLICT (full_name) DO UPDATE SET ${excluded(cols)} RETURNING *`,
      ),
      "upsert gh_repos",
    );
  },
);

// ── pull requests ───────────────────────────────────────────────────────────

async function getGhPrImpl(db: Db, fullName: string, number: number): Promise<GhPr | null> {
  return rowOf(
    db,
    PR,
    sql`SELECT * FROM gh_prs WHERE full_name = ${fullName} AND number = ${number}`,
  );
}
export const getGhPr = spaceFn(getGhPrImpl);

/** Open PRs of a repo, newest head first. */
export const listOpenGhPrs = spaceFn(
  (db: Db, fullName: string): Promise<GhPr[]> =>
    rowsOf(
      db,
      PR,
      sql`SELECT * FROM gh_prs WHERE full_name = ${fullName} AND closed_at IS NULL
        ORDER BY first_seen_head_at DESC, number DESC`,
    ),
);

/**
 * Every open PR the plugin knows, across repos, for the Review page: those whose questions wait,
 * whose head a review found ready, or that a fix or the loop's caps left something on.
 */
export const listOpenGhPrsAll = spaceFn(
  (db: Db): Promise<GhPr[]> =>
    rowsOf(db, PR, sql`SELECT * FROM gh_prs WHERE closed_at IS NULL ORDER BY full_name, number`),
);

export interface GhPrSeen {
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
}

/**
 * Records a PR as seen at `at`. A new PR is `opened`; a new head is `new_commit` and restarts the
 * debounce; a draft that became ready is `ready_for_review`. Anything else keeps the row's event
 * and first-seen time. Reopened PRs count as seen again.
 */
export const seeGhPr = spaceFn(async (db: Db, pr: GhPrSeen, at: Date): Promise<GhPr> => {
  const prev = await getGhPrImpl(db, pr.fullName, pr.number);
  if (!prev) {
    return one(
      await rowsOf(
        db,
        PR,
        sql`${insertInto(db, "gh_prs", PR, { ...pr, event: "opened", firstSeenHeadAt: at, updatedAt: at })}
          ON CONFLICT DO NOTHING RETURNING *`,
      ),
      "insert gh_prs",
    );
  }
  const newHead = prev.headSha !== pr.headSha;
  const ready = !newHead && prev.draft && !pr.draft;
  const event = newHead ? "new_commit" : ready ? "ready_for_review" : prev.event;
  const patch: Partial<GhPr> = {
    ...pr,
    event,
    closedAt: null,
    updatedAt: at,
    ...(newHead || prev.closedAt ? { firstSeenHeadAt: at, headOwn: null } : {}),
  };
  return one(
    await rowsOf(
      db,
      PR,
      sql`UPDATE gh_prs SET ${assign(db, PR, patch, "full_name")}
        WHERE full_name = ${pr.fullName} AND number = ${pr.number} RETURNING *`,
    ),
    "update gh_prs",
  );
});

/** Marks the repo's PRs that are no longer open as closed. */
export const closeGhPrsExcept = spaceFn(
  async (db: Db, fullName: string, open: number[], at: Date): Promise<void> => {
    const notOpen = open.length ? sql` AND number NOT IN ${sql.in(open)}` : sql``;
    await db.run(sql`UPDATE gh_prs SET closed_at = ${ts.enc(at, db.kind)}
      WHERE full_name = ${fullName} AND closed_at IS NULL${notOpen}`);
  },
);

export const setGhPrHeadOwn = spaceFn(
  async (db: Db, fullName: string, number: number, headSha: string, own: boolean): Promise<void> => {
    await db.run(sql`UPDATE gh_prs SET head_own = ${bool.enc(own, db.kind)}
      WHERE full_name = ${fullName} AND number = ${number} AND head_sha = ${headSha}`);
  },
);

/**
 * Records that a review found `headSha` ready to merge (github-autofix design §2.6), only while the
 * PR is still at that head. A later head leaves it behind, so the Review entry closes by itself.
 */
export const setGhPrReady = spaceFn(
  async (db: Db, fullName: string, number: number, headSha: string): Promise<boolean> => {
    const { changes } = await db.run(sql`UPDATE gh_prs SET ready_sha = ${headSha}
      WHERE full_name = ${fullName} AND number = ${number} AND head_sha = ${headSha}`);
    return changes > 0;
  },
);

/** What `setGhPrCi` may change: the CI watch's columns (github-loop design §3.2). */
export type GhPrCiPatch = Partial<
  Pick<GhPr, "ciSha" | "ciState" | "ciCheckedAt" | "ciNextAt" | "ciReranSha" | "ciFiredSha">
>;

/**
 * Takes one base sync of a PR (github-loop design §4.3): `gh_prs.syncs` under `perPr` and, for a
 * sync that runs an agent (`daily`), one of the day's fix runs under `perDay`. Both or neither, in
 * the caller's transaction. A PR the trigger never saw has no row and is under its cap.
 */
export const takeGhSync = spaceFn(
  async (
    db: Db,
    q: { fullName: string; prNumber: number; perPr: number; daily?: { day: string; perDay: number } },
  ): Promise<"daily_cap" | "sync_cap" | null> => {
    if (q.perPr <= 0) return "sync_cap";
    if (q.daily) {
      if (q.daily.perDay <= 0) return "daily_cap";
      const daily = await db.all(sql`
        INSERT INTO gh_daily (full_name, day, fixes) VALUES (${q.fullName}, ${q.daily.day}, 1)
        ON CONFLICT (full_name, day) DO UPDATE SET fixes = gh_daily.fixes + 1
          WHERE gh_daily.fixes < ${q.daily.perDay}
        RETURNING fixes AS n`);
      if (daily.length === 0) return "daily_cap";
    }
    const pr = await db.all(sql`
      UPDATE gh_prs SET syncs = syncs + 1
       WHERE full_name = ${q.fullName} AND number = ${q.prNumber} AND syncs < ${q.perPr}
      RETURNING syncs AS n`);
    if (pr.length === 0 && (await getGhPrImpl(db, q.fullName, q.prNumber))) return "sync_cap";
    return null;
  },
);

/**
 * Records what the CI watch learned of a PR's head. Only while the PR is still at `headSha`: a
 * newer head is the next tick's business, so a slow read never lands on it.
 */
export const setGhPrCi = spaceFn(
  async (
    db: Db,
    fullName: string,
    number: number,
    headSha: string,
    patch: GhPrCiPatch,
  ): Promise<boolean> => {
    const { changes } = await db.run(sql`UPDATE gh_prs SET ${assign(db, PR, patch, "ci_sha")}
      WHERE full_name = ${fullName} AND number = ${number} AND head_sha = ${headSha}`);
    return changes > 0;
  },
);

/**
 * Open PRs whose CI is due a look at `now`, oldest look first: a head never read, or one whose
 * `ci_next_at` has come (the watch sets it while CI is pending, and while a red head waits to fire;
 * null when it is done with the head). Forks too: the caller decides what a fork gets.
 */
export const listGhPrsCiDue = spaceFn(
  (db: Db, fullName: string, now: Date): Promise<GhPr[]> =>
    rowsOf(
      db,
      PR,
      sql`SELECT * FROM gh_prs
        WHERE full_name = ${fullName} AND closed_at IS NULL
          AND (ci_sha IS NULL OR ci_sha <> head_sha OR ci_next_at <= ${ts.enc(now, db.kind)})
        ORDER BY ci_checked_at ASC NULLS FIRST, number DESC`,
    ),
);

/**
 * Whether some pull request of the repo, open or closed, had GitHub CI on its head (a state the CI
 * watch read that was neither `none` nor `unknown`): the repo has workflows that run on PRs.
 */
export const ghRepoHasCi = spaceFn(async (db: Db, fullName: string): Promise<boolean> => {
  const row = await db.one(sql`SELECT number FROM gh_prs
    WHERE full_name = ${fullName} AND ci_state IN ${sql.in(["pending", "green", "red"])} LIMIT 1`);
  return row !== undefined;
});

export const setGhPrRerun = spaceFn(
  async (db: Db, fullName: string, number: number, sha: string | null): Promise<void> => {
    await db.run(sql`UPDATE gh_prs SET rerun_sha = ${sha}
      WHERE full_name = ${fullName} AND number = ${number}`);
  },
);

// ── runs (the ledger) ───────────────────────────────────────────────────────

export const getGhRun = spaceFn(
  (db: Db, id: string): Promise<GhRun | null> =>
    rowOf(db, RUN, sql`SELECT * FROM gh_runs WHERE id = ${id}`),
);

/** The row a node already wrote in this automation run, if any. */
export const findGhRunOfNode = spaceFn(
  (db: Db, q: { automationRunId: string; nodeId: string; kind: string }): Promise<GhRun | null> =>
    rowOf(
      db,
      RUN,
      sql`SELECT * FROM gh_runs
        WHERE automation_run_id = ${q.automationRunId} AND node_id = ${q.nodeId} AND kind = ${q.kind}`,
    ),
);

/** A non-skipped automation row for this head: the duplicate rule (contract §2.2, gate 4). */
export const findGhRunForHead = spaceFn(
  (
    db: Db,
    q: { automationId: string; fullName: string; prNumber: number; headSha: string; kind: string },
  ): Promise<GhRun | null> =>
    rowOf(
      db,
      RUN,
      sql`SELECT * FROM gh_runs
        WHERE automation_id = ${q.automationId} AND full_name = ${q.fullName}
          AND pr_number = ${q.prNumber} AND head_sha = ${q.headSha} AND kind = ${q.kind}
          AND source = 'automation' AND state NOT IN ('skipped', 'failed')
        LIMIT 1`,
    ),
);

export const insertGhRun = spaceFn(
  async (db: Db, row: GhNewRun): Promise<GhRun> =>
    one(
      await rowsOf(
        db,
        RUN,
        sql`${insertInto(db, "gh_runs", RUN, { id: randomUUID(), createdAt: new Date(), ...row })}
          RETURNING *`,
      ),
      "insert gh_runs",
    ),
);

/** Updates a row that is not terminal yet. Null: it was terminal (or gone), nothing changed. */
export const updateGhRun = spaceFn(
  (db: Db, id: string, patch: Partial<Omit<GhRun, "id" | "createdAt">>): Promise<GhRun | null> =>
    rowOf(
      db,
      RUN,
      sql`UPDATE gh_runs SET ${assign(db, RUN, patch, "id")}
        WHERE id = ${id} AND state NOT IN ${sql.in(TERMINAL)} RETURNING *`,
    ),
);

/** Sets fields that may change after a row is terminal: the approval of an escalated review. */
export const setGhRunApproval = spaceFn(
  async (db: Db, id: string, approvalId: string): Promise<void> => {
    await db.run(sql`UPDATE gh_runs SET approval_id = ${approvalId} WHERE id = ${id}`);
  },
);

/** Newest first. `cursor` is `<createdAt ISO>|<id>` of the last row of the previous page. */
export const listGhRuns = spaceFn(
  (
    db: Db,
    q: { fullName?: string; prNumber?: number; limit: number; cursor?: { at: Date; id: string } },
  ): Promise<GhRun[]> => {
    const where: Sql[] = [];
    if (q.fullName) where.push(sql`full_name = ${q.fullName}`);
    if (q.prNumber) where.push(sql`pr_number = ${q.prNumber}`);
    if (q.cursor) {
      const at = ts.enc(q.cursor.at, db.kind);
      where.push(sql`(created_at < ${at} OR (created_at = ${at} AND id < ${q.cursor.id}))`);
    }
    const cond = where.length ? sql`WHERE ${sql.join(where, sql` AND `)}` : sql``;
    return rowsOf(
      db,
      RUN,
      sql`SELECT * FROM gh_runs ${cond} ORDER BY created_at DESC, id DESC LIMIT ${q.limit}`,
    );
  },
);

export const countGhRunsByState = spaceFn(
  async (db: Db, states: string[]): Promise<Record<string, number>> => {
    const rows = await db.all<{ state: string; n: unknown }>(sql`SELECT state, count(*) AS n
      FROM gh_runs WHERE state IN ${sql.in(states)} GROUP BY state`);
    return Object.fromEntries(rows.map((r) => [r.state, Number(r.n)]));
  },
);

/** True when a fix of this plugin opened the pull request at `prUrl` (a stacked fix PR). */
export const isGhFixPr = spaceFn(async (db: Db, fullName: string, prUrl: string): Promise<boolean> => {
  const row = await db.one(sql`SELECT id FROM gh_runs
    WHERE full_name = ${fullName} AND kind = 'fix' AND lower(fix_pr_url) = ${prUrl.toLowerCase()}
    LIMIT 1`);
  return row !== undefined;
});

// ── check results ───────────────────────────────────────────────────────────

/** The cached check results of a head for one command list, or null. */
export const getGhChecks = spaceFn(
  (db: Db, q: { fullName: string; headSha: string; commandsHash: string }): Promise<GhChecks | null> =>
    rowOf(
      db,
      CHECKS,
      sql`SELECT * FROM gh_checks
        WHERE full_name = ${q.fullName} AND head_sha = ${q.headSha} AND commands_hash = ${q.commandsHash}`,
    ),
);

/** The newest check results recorded for a head, for any command list, or null. */
export const latestGhChecksOfHead = spaceFn(
  (db: Db, fullName: string, headSha: string): Promise<GhChecks | null> =>
    rowOf(
      db,
      CHECKS,
      sql`SELECT * FROM gh_checks WHERE full_name = ${fullName} AND head_sha = ${headSha}
        ORDER BY ran_at DESC LIMIT 1`,
    ),
);

/** Records a head's check results; a later run of the same head and commands replaces them. */
export const saveGhChecks = spaceFn(
  async (
    db: Db,
    v: { fullName: string; headSha: string; commandsHash: string; results: unknown; ranAt?: Date },
  ): Promise<GhChecks> =>
    one(
      await rowsOf(
        db,
        CHECKS,
        sql`${insertInto(db, "gh_checks", CHECKS, { ...v, ranAt: v.ranAt ?? new Date() })}
          ON CONFLICT (full_name, head_sha, commands_hash)
          DO UPDATE SET ${excluded(["results", "ran_at"])} RETURNING *`,
      ),
      "upsert gh_checks",
    ),
);

// ── questions ───────────────────────────────────────────────────────────────

/**
 * Records a review's questions, one per finding; a finding already asked keeps its row. Answers
 * every row of those findings, new or not, by finding index.
 */
export const insertGhQuestions = spaceFn(
  async (db: Db, rows: GhNewQuestion[]): Promise<GhQuestion[]> => {
    if (!rows.length) return [];
    for (const r of rows)
      await db.run(sql`${insertInto(db, "gh_questions", QUESTION, {
        id: randomUUID(),
        state: "asked",
        askedAt: new Date(),
        ...r,
      })} ON CONFLICT DO NOTHING`);
    const reviews = [...new Set(rows.map((r) => r.reviewRunId))];
    return rowsOf(
      db,
      QUESTION,
      sql`SELECT * FROM gh_questions WHERE review_run_id IN ${sql.in(reviews)}
        ORDER BY review_run_id, finding_index`,
    );
  },
);

/** A PR's questions, oldest first; `states` narrows them. */
export const listGhQuestions = spaceFn(
  (db: Db, q: { fullName: string; prNumber: number; states?: string[] }): Promise<GhQuestion[]> =>
    rowsOf(
      db,
      QUESTION,
      sql`SELECT * FROM gh_questions
        WHERE full_name = ${q.fullName} AND pr_number = ${q.prNumber}
          ${q.states ? sql`AND state IN ${sql.in(q.states)}` : sql``}
        ORDER BY asked_at, finding_index`,
    ),
);

export const getGhQuestions = spaceFn(
  async (db: Db, ids: string[]): Promise<GhQuestion[]> =>
    ids.length
      ? rowsOf(
          db,
          QUESTION,
          sql`SELECT * FROM gh_questions WHERE id IN ${sql.in(ids)} ORDER BY asked_at, finding_index`,
        )
      : [],
);

/**
 * Updates a question. With `from`, only while its state is one of them (a state change happens
 * once). Null: nothing changed.
 */
export const updateGhQuestion = spaceFn(
  (
    db: Db,
    id: string,
    patch: Partial<Omit<GhQuestion, "id" | "fullName" | "prNumber" | "reviewRunId" | "findingIndex">>,
    from?: string[],
  ): Promise<GhQuestion | null> =>
    rowOf(
      db,
      QUESTION,
      sql`UPDATE gh_questions SET ${assign(db, QUESTION, patch, "id")}
        WHERE id = ${id} ${from ? sql`AND state IN ${sql.in(from)}` : sql``} RETURNING *`,
    ),
);

/**
 * Records that an answer fired a fix (review m1): `at` is the answer's time as the trigger read
 * it (`answered_at`, else `asked_at`). Only a newer answer, or a deferred one, fires again.
 */
export const markGhQuestionsFired = spaceFn(
  async (db: Db, fired: { id: string; at: Date }[]): Promise<void> => {
    for (const f of fired)
      await db.run(sql`UPDATE gh_questions SET fired_answer_at = ${ts.enc(f.at, db.kind)}
        WHERE id = ${f.id}`);
  },
);

/** Sets the PR's `open_questions` to its questions still `asked`, and answers that count. */
export const syncGhPrOpenQuestions = spaceFn(
  async (db: Db, fullName: string, prNumber: number): Promise<number> => {
    const row = await db.one<{ n: unknown }>(sql`SELECT count(*) AS n FROM gh_questions
      WHERE full_name = ${fullName} AND pr_number = ${prNumber} AND state = 'asked'`);
    const n = Number(row?.n ?? 0);
    await db.run(sql`UPDATE gh_prs SET open_questions = ${n}
      WHERE full_name = ${fullName} AND number = ${prNumber}`);
    return n;
  },
);

// ── counters ────────────────────────────────────────────────────────────────

export const listGhDaily = spaceFn(
  (db: Db, d: string): Promise<GhDaily[]> =>
    rowsOf(db, DAILY, sql`SELECT * FROM gh_daily WHERE day = ${d} ORDER BY full_name`),
);

export const getGhDaily = spaceFn(
  async (db: Db, fullName: string, d: string): Promise<GhDaily> =>
    (await rowOf(
      db,
      DAILY,
      sql`SELECT * FROM gh_daily WHERE full_name = ${fullName} AND day = ${d}`,
    )) ?? { fullName, day: d, reviews: 0, fixes: 0 },
);

/**
 * Takes one review (or fix) from the repo's daily counter and the PR's counter, each under its
 * cap. Returns which cap refused, or null when both were taken. Run it in a transaction and roll
 * back when it answers a cap: the daily count may already have gone up. Both rows are locked by
 * the writes, so two takers serialize.
 */
export const takeGhQuota = spaceFn(
  async (
    db: Db,
    q: {
      fullName: string;
      prNumber: number;
      day: string;
      kind: "review" | "fix";
      perDay: number;
      perPr: number;
    },
  ): Promise<"daily_cap" | "pr_cap" | null> => {
    const col = sql.id(q.kind === "review" ? "reviews" : "fixes");
    const prCol = sql.id(q.kind === "review" ? "reviews" : "fix_prs");
    if (q.perDay <= 0) return "daily_cap";
    if (q.perPr <= 0) return "pr_cap";
    const daily = await db.all(sql`
      INSERT INTO gh_daily (full_name, day, ${col}) VALUES (${q.fullName}, ${q.day}, 1)
      ON CONFLICT (full_name, day) DO UPDATE SET ${col} = gh_daily.${col} + 1
        WHERE gh_daily.${col} < ${q.perDay}
      RETURNING ${col} AS n`);
    if (daily.length === 0) return "daily_cap";
    const pr = await db.all(sql`
      UPDATE gh_prs SET ${prCol} = ${prCol} + 1
       WHERE full_name = ${q.fullName} AND number = ${q.prNumber} AND ${prCol} < ${q.perPr}
      RETURNING ${prCol} AS n`);
    if (pr.length === 0) {
      // A PR the trigger never saw (a tool call): it has no row yet, so it is under its cap.
      const exists = await getGhPrImpl(db, q.fullName, q.prNumber);
      if (exists) return "pr_cap";
    }
    return null;
  },
);
