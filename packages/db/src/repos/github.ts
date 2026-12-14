import { randomUUID } from "node:crypto";

import { bool, ts } from "../codec.js";
import type { Db } from "../db.js";
import { sql } from "../sql.js";
import type { Sql } from "../sql.js";
import { CHECKS, DAILY, IDENTITY, PR, QUESTION, REPO, RUN } from "./github-rows.js";
import { assign, insertInto, now, setExcluded } from "./rows.js";
import type {
  GhChecks,
  GhDaily,
  GhIdentity,
  GhNewQuestion,
  GhNewRun,
  GhPr,
  GhQuestion,
  GhRepo,
  GhRun,
} from "./github-rows.js";
import { one } from "./util.js";

export type {
  GhChecks,
  GhDaily,
  GhIdentity,
  GhNewQuestion,
  GhNewRun,
  GhPr,
  GhQuestion,
  GhRepo,
  GhRun,
} from "./github-rows.js";

/**
 * Base repositories for the GitHub plugin's tables (contract G7), in raw SQL that runs on Postgres
 * and SQLite. Each is written as `(db, …)`; `@polvo/db/github` exports the public form, so
 * `packages/plugins/github` calls it with a `SpaceRef` and a connection is never held across a
 * network call. Rows cross through the column specs in `./github-rows.ts`.
 */

const TERMINAL = ["posted", "fixed", "escalated", "skipped", "failed"];

// ── identity ────────────────────────────────────────────────────────────────

export const getGhIdentity = (db: Db): Promise<GhIdentity | null> =>
  IDENTITY.one(db, sql`SELECT * FROM gh_identity WHERE id = 1`);

export const saveGhIdentity = async (
  db: Db,
  v: Omit<Partial<GhIdentity>, "id">,
): Promise<GhIdentity> => {
  const set = IDENTITY.columns(v);
  const upd = set.length ? setExcluded(set) : sql`id = excluded.id`;
  return one(
    await IDENTITY.all(
      db,
      sql`${insertInto(db, IDENTITY, { scopes: [], ...v, id: 1 })}
        ON CONFLICT (id) DO UPDATE SET ${upd} RETURNING *`,
    ),
    "upsert gh_identity",
  );
};

export const clearGhIdentity = async (db: Db): Promise<void> => {
  await db.run(sql`DELETE FROM gh_identity WHERE id = 1`);
};

// ── repos ───────────────────────────────────────────────────────────────────

/** One repository, matched in any letter case like `getGhPr`; an exact match wins. */
export const getGhRepo = (db: Db, fullName: string): Promise<GhRepo | null> =>
  REPO.one(
    db,
    sql`SELECT * FROM gh_repos WHERE lower(full_name) = ${fullName.toLowerCase()}
      ORDER BY CASE WHEN full_name = ${fullName} THEN 0 ELSE 1 END LIMIT 1`,
  );

export const listGhRepos = (db: Db): Promise<GhRepo[]> =>
  REPO.all(db, sql`SELECT * FROM gh_repos ORDER BY full_name`);

/** Creates the row if missing, then applies the patch (`undefined` fields untouched). */
export const upsertGhRepo = async (
  db: Db,
  fullName: string,
  patch: Partial<Omit<GhRepo, "fullName" | "updatedAt">> = {},
): Promise<GhRepo> => {
  const set = { ...patch, updatedAt: now() };
  const cols = REPO.columns(set);
  return one(
    await REPO.all(
      db,
      sql`${insertInto(db, REPO, { fullName, ...set })}
        ON CONFLICT (full_name) DO UPDATE SET ${setExcluded(cols)} RETURNING *`,
    ),
    "upsert gh_repos",
  );
};

// ── pull requests ───────────────────────────────────────────────────────────

/**
 * One PR. A repository's name is the same in any letter case (`ACME/app` is `acme/app`, #542): an
 * exact match is preferred when two rows of different case exist from before.
 */
export async function getGhPr(db: Db, fullName: string, number: number): Promise<GhPr | null> {
  return PR.one(
    db,
    sql`SELECT * FROM gh_prs WHERE lower(full_name) = ${fullName.toLowerCase()} AND number = ${number}
      ORDER BY CASE WHEN full_name = ${fullName} THEN 0 ELSE 1 END LIMIT 1`,
  );
}

/** Open PRs of a repo, newest head first. */
export const listOpenGhPrs = (db: Db, fullName: string): Promise<GhPr[]> =>
  PR.all(
    db,
    sql`SELECT * FROM gh_prs WHERE lower(full_name) = ${fullName.toLowerCase()} AND closed_at IS NULL
      ORDER BY first_seen_head_at DESC, number DESC`,
  );

/**
 * Every open PR the plugin knows, across repos, for the Review page: those whose questions wait,
 * whose head a review found ready, or that a fix or the loop's caps left something on.
 */
export const listOpenGhPrsAll = (db: Db): Promise<GhPr[]> =>
  PR.all(db, sql`SELECT * FROM gh_prs WHERE closed_at IS NULL ORDER BY full_name, number`);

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
  /** Label names; a change is not a new head and keeps the event and first-seen time. */
  labels: string[];
}

/**
 * Records a PR as seen at `at`. A new PR is `opened`; a new head is `new_commit` and restarts the
 * debounce; a draft that became ready is `ready_for_review`. Anything else keeps the row's event
 * and first-seen time. Reopened PRs count as seen again, and `reopened` says so: a poll that closed
 * the row stored its list's ETag, so a caller that read the PR itself clears it (#542) and the next
 * poll reads the list in full. A row of the same repository in another letter case is the same row,
 * updated and keeping its own spelling.
 */
export const seeGhPr = async (db: Db, pr: GhPrSeen, at: Date): Promise<GhPr & { reopened: boolean }> => {
  const prev = await getGhPr(db, pr.fullName, pr.number);
  if (!prev) {
    return {
      ...one(
        await PR.all(
          db,
          sql`${insertInto(db, PR, { ...pr, event: "opened", firstSeenHeadAt: at, updatedAt: at })}
            ON CONFLICT DO NOTHING RETURNING *`,
        ),
        "insert gh_prs",
      ),
      reopened: false,
    };
  }
  const newHead = prev.headSha !== pr.headSha;
  const ready = !newHead && prev.draft && !pr.draft;
  const event = newHead ? "new_commit" : ready ? "ready_for_review" : prev.event;
  const seen: Partial<GhPrSeen> = { ...pr };
  delete seen.fullName; // the row keeps its own spelling of the repository
  const patch: Partial<GhPr> = {
    ...seen,
    event,
    closedAt: null,
    updatedAt: at,
    ...(newHead || prev.closedAt ? { firstSeenHeadAt: at, headOwn: null } : {}),
  };
  const row = one(
    await PR.all(
      db,
      sql`UPDATE gh_prs SET ${assign(db, PR, patch, "full_name")}
        WHERE full_name = ${prev.fullName} AND number = ${pr.number} RETURNING *`,
    ),
    "update gh_prs",
  );
  return { ...row, reopened: prev.closedAt !== null };
};

/**
 * Marks the repo's PRs that are no longer open as closed. `fetchedAt` is when GitHub's list was
 * read: a PR seen after that (updated later than the fetch) is not in the list because the list is
 * older than the PR, not because the PR closed, so it stays open until the next poll. Returns the
 * numbers it left open that way: the next list may equal this one (the PR closed again before it),
 * so the caller must read that list in full rather than trust a 304 for it.
 */
export const closeGhPrsExcept = async (
  db: Db,
  fullName: string,
  open: number[],
  at: Date,
  fetchedAt: Date = at,
): Promise<number[]> => {
  const notOpen = open.length ? sql` AND number NOT IN ${sql.in(open)}` : sql``;
  const fetched = ts.enc(fetchedAt, db.kind);
  const name = fullName.toLowerCase();
  await db.run(sql`UPDATE gh_prs SET closed_at = ${ts.enc(at, db.kind)}
    WHERE lower(full_name) = ${name} AND closed_at IS NULL AND updated_at <= ${fetched}${notOpen}`);
  const deferred = await db.all<{ number: unknown }>(sql`SELECT number FROM gh_prs
    WHERE lower(full_name) = ${name} AND closed_at IS NULL AND updated_at > ${fetched}${notOpen}
    ORDER BY number`);
  return deferred.map((r) => Number(r.number));
};

export const setGhPrHeadOwn = async (
  db: Db,
  fullName: string,
  number: number,
  headSha: string,
  own: boolean,
): Promise<void> => {
  await db.run(sql`UPDATE gh_prs SET head_own = ${bool.enc(own, db.kind)}
    WHERE full_name = ${fullName} AND number = ${number} AND head_sha = ${headSha}`);
};

/**
 * Records that a review found `headSha` ready to merge (github-autofix design §2.6), only while the
 * PR is still at that head. A later head leaves it behind, so the Review entry closes by itself.
 */
export const setGhPrReady = async (
  db: Db,
  fullName: string,
  number: number,
  headSha: string,
): Promise<boolean> => {
  const { changes } = await db.run(sql`UPDATE gh_prs SET ready_sha = ${headSha}
    WHERE full_name = ${fullName} AND number = ${number} AND head_sha = ${headSha}`);
  return changes > 0;
};

/** What `setGhPrCi` may change: the CI watch's columns (github-loop design §3.2). */
export type GhPrCiPatch = Partial<
  Pick<GhPr, "ciSha" | "ciState" | "ciCheckedAt" | "ciNextAt" | "ciReranSha" | "ciFiredSha" | "ciUnread">
>;

/**
 * Takes one base sync of a PR (github-loop design §4.3): `gh_prs.syncs` under `perPr` and, for a
 * sync that runs an agent (`daily`), one of the day's fix runs under `perDay`. Both or neither, in
 * the caller's transaction. A PR the trigger never saw has no row and is under its cap.
 */
export const takeGhSync = async (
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
  if (pr.length === 0 && (await getGhPr(db, q.fullName, q.prNumber))) return "sync_cap";
  return null;
};

/**
 * Records what the CI watch learned of a PR's head. Only while the PR is still at `headSha`: a
 * newer head is the next tick's business, so a slow read never lands on it.
 */
export const setGhPrCi = async (
  db: Db,
  fullName: string,
  number: number,
  headSha: string,
  patch: GhPrCiPatch,
): Promise<boolean> => {
  const { changes } = await db.run(sql`UPDATE gh_prs SET ${assign(db, PR, patch, "ci_sha")}
    WHERE full_name = ${fullName} AND number = ${number} AND head_sha = ${headSha}`);
  return changes > 0;
};

/**
 * Open PRs whose CI is due a look at `now`, oldest look first: a head never read, or one whose
 * `ci_next_at` has come (the watch sets it while CI is pending, and while a red head waits to fire;
 * null when it is done with the head). Forks too: the caller decides what a fork gets.
 */
export const listGhPrsCiDue = (db: Db, fullName: string, now: Date): Promise<GhPr[]> =>
  PR.all(
    db,
    sql`SELECT * FROM gh_prs
      WHERE full_name = ${fullName} AND closed_at IS NULL
        AND (ci_sha IS NULL OR ci_sha <> head_sha OR ci_next_at <= ${ts.enc(now, db.kind)})
      ORDER BY ci_checked_at ASC NULLS FIRST, number DESC`,
  );

/**
 * Whether some pull request of the repo, open or closed, had GitHub CI on its head (a state the CI
 * watch read that was neither `none` nor `unknown`): the repo has workflows that run on PRs. CI that
 * GitHub did not start (`not_run`: the account's Actions billing failed) counts: the workflows are there.
 */
export const ghRepoHasCi = async (db: Db, fullName: string): Promise<boolean> => {
  const row = await db.one(sql`SELECT number FROM gh_prs
    WHERE full_name = ${fullName} AND ci_state IN ${sql.in(["pending", "green", "red", "not_run"])} LIMIT 1`);
  return row !== undefined;
};

export const setGhPrRerun = async (
  db: Db,
  fullName: string,
  number: number,
  sha: string | null,
): Promise<void> => {
  await db.run(sql`UPDATE gh_prs SET rerun_sha = ${sha}
    WHERE lower(full_name) = ${fullName.toLowerCase()} AND number = ${number}`);
};

// ── runs (the ledger) ───────────────────────────────────────────────────────

export const getGhRun = (db: Db, id: string): Promise<GhRun | null> =>
  RUN.one(db, sql`SELECT * FROM gh_runs WHERE id = ${id}`);

/** The row a node already wrote in this automation run, if any. */
export const findGhRunOfNode = (
  db: Db,
  q: { automationRunId: string; nodeId: string; kind: string },
): Promise<GhRun | null> =>
  RUN.one(
    db,
    sql`SELECT * FROM gh_runs
      WHERE automation_run_id = ${q.automationRunId} AND node_id = ${q.nodeId} AND kind = ${q.kind}`,
  );

/** A non-skipped automation row for this head: the duplicate rule (contract §2.2, gate 4). */
export const findGhRunForHead = (
  db: Db,
  q: { automationId: string; fullName: string; prNumber: number; headSha: string; kind: string },
): Promise<GhRun | null> =>
  RUN.one(
    db,
    sql`SELECT * FROM gh_runs
      WHERE automation_id = ${q.automationId} AND full_name = ${q.fullName}
        AND pr_number = ${q.prNumber} AND head_sha = ${q.headSha} AND kind = ${q.kind}
        AND source = 'automation' AND state NOT IN ('skipped', 'failed')
      LIMIT 1`,
  );

export const insertGhRun = async (db: Db, row: GhNewRun): Promise<GhRun> =>
  one(
    await RUN.all(
      db,
      sql`${insertInto(db, RUN, { id: randomUUID(), createdAt: now(), ...row })}
        RETURNING *`,
    ),
    "insert gh_runs",
  );

/** Updates a row that is not terminal yet. Null: it was terminal (or gone), nothing changed. */
export const updateGhRun = (
  db: Db,
  id: string,
  patch: Partial<Omit<GhRun, "id" | "createdAt">>,
): Promise<GhRun | null> =>
  RUN.one(
    db,
    sql`UPDATE gh_runs SET ${assign(db, RUN, patch, "id")}
      WHERE id = ${id} AND state NOT IN ${sql.in(TERMINAL)} RETURNING *`,
  );

/** Sets fields that may change after a row is terminal: the approval of an escalated review. */
export const setGhRunApproval = async (db: Db, id: string, approvalId: string): Promise<void> => {
  await db.run(sql`UPDATE gh_runs SET approval_id = ${approvalId} WHERE id = ${id}`);
};

/** Dismisses a run from the owner's review queue. Idempotent; null when the row is gone. */
export const dismissGhRun = (db: Db, id: string, at: Date): Promise<GhRun | null> =>
  RUN.one(
    db,
    sql`UPDATE gh_runs SET dismissed_at = COALESCE(dismissed_at, ${ts.enc(at, db.kind)})
      WHERE id = ${id} RETURNING *`,
  );

/** Newest first. `cursor` is `<createdAt ISO>|<id>` of the last row of the previous page. */
export const listGhRuns = (
  db: Db,
  q: { fullName?: string; prNumber?: number; limit: number; cursor?: { at: Date; id: string }; kind?: string; state?: string | string[]; since?: Date },
): Promise<GhRun[]> => {
  const where: Sql[] = [];
  if (q.fullName) where.push(sql`lower(full_name) = ${q.fullName.toLowerCase()}`);
  if (q.prNumber) where.push(sql`pr_number = ${q.prNumber}`);
  if (q.kind) where.push(sql`kind = ${q.kind}`);
  const states = typeof q.state === "string" ? [q.state] : q.state;
  if (states?.length) where.push(sql`state IN ${sql.in(states)}`);
  if (q.since) where.push(sql`created_at >= ${ts.enc(q.since, db.kind)}`);
  if (q.cursor) {
    const at = ts.enc(q.cursor.at, db.kind);
    where.push(sql`(created_at < ${at} OR (created_at = ${at} AND id < ${q.cursor.id}))`);
  }
  const cond = where.length ? sql`WHERE ${sql.join(where, sql` AND `)}` : sql``;
  return RUN.all(
    db,
    sql`SELECT * FROM gh_runs ${cond} ORDER BY created_at DESC, id DESC LIMIT ${q.limit}`,
  );
};

export const countGhRunsByState = async (
  db: Db,
  states: string[],
): Promise<Record<string, number>> => {
  const rows = await db.all<{ state: string; n: unknown }>(sql`SELECT state, count(*) AS n
    FROM gh_runs WHERE state IN ${sql.in(states)} GROUP BY state`);
  return Object.fromEntries(rows.map((r) => [r.state, Number(r.n)]));
};

/** True when a fix of this plugin opened the pull request at `prUrl` (a stacked fix PR). */
export const isGhFixPr = async (db: Db, fullName: string, prUrl: string): Promise<boolean> => {
  const row = await db.one(sql`SELECT id FROM gh_runs
    WHERE full_name = ${fullName} AND kind = 'fix' AND lower(fix_pr_url) = ${prUrl.toLowerCase()}
    LIMIT 1`);
  return row !== undefined;
};

// ── check results ───────────────────────────────────────────────────────────

/** The cached check results of a head for one command list, or null. */
export const getGhChecks = (
  db: Db,
  q: { fullName: string; headSha: string; commandsHash: string },
): Promise<GhChecks | null> =>
  CHECKS.one(
    db,
    sql`SELECT * FROM gh_checks
      WHERE full_name = ${q.fullName} AND head_sha = ${q.headSha} AND commands_hash = ${q.commandsHash}`,
  );

/** The newest check results recorded for a head, for any command list, or null. */
export const latestGhChecksOfHead = (
  db: Db,
  fullName: string,
  headSha: string,
): Promise<GhChecks | null> =>
  CHECKS.one(
    db,
    sql`SELECT * FROM gh_checks WHERE full_name = ${fullName} AND head_sha = ${headSha}
      ORDER BY ran_at DESC LIMIT 1`,
  );

/** Records a head's check results; a later run of the same head and commands replaces them. */
export const saveGhChecks = async (
  db: Db,
  v: { fullName: string; headSha: string; commandsHash: string; results: unknown; ranAt?: Date },
): Promise<GhChecks> =>
  one(
    await CHECKS.all(
      db,
      sql`${insertInto(db, CHECKS, { ...v, ranAt: v.ranAt ?? now() })}
        ON CONFLICT (full_name, head_sha, commands_hash)
        DO UPDATE SET ${setExcluded(["results", "ran_at"])} RETURNING *`,
    ),
    "upsert gh_checks",
  );

// ── questions ───────────────────────────────────────────────────────────────

/**
 * Records a review's questions, one per finding; a finding already asked keeps its row. Answers
 * every row of those findings, new or not, by finding index.
 */
export const insertGhQuestions = async (db: Db, rows: GhNewQuestion[]): Promise<GhQuestion[]> => {
  if (!rows.length) return [];
  for (const r of rows)
    await db.run(
      sql`${insertInto(db, QUESTION, {
        id: randomUUID(),
        state: "asked",
        askedAt: now(),
        ...r,
      })} ON CONFLICT DO NOTHING`,
    );
  const reviews = [...new Set(rows.map((r) => r.reviewRunId))];
  return QUESTION.all(
    db,
    sql`SELECT * FROM gh_questions WHERE review_run_id IN ${sql.in(reviews)}
      ORDER BY review_run_id, finding_index`,
  );
};

/** A PR's questions, oldest first; `states` narrows them. */
export const listGhQuestions = (
  db: Db,
  q: { fullName: string; prNumber: number; states?: string[] },
): Promise<GhQuestion[]> =>
  QUESTION.all(
    db,
    sql`SELECT * FROM gh_questions
      WHERE full_name = ${q.fullName} AND pr_number = ${q.prNumber}
        ${q.states ? sql`AND state IN ${sql.in(q.states)}` : sql``}
      ORDER BY asked_at, finding_index`,
  );

export const getGhQuestions = async (db: Db, ids: string[]): Promise<GhQuestion[]> =>
  ids.length
    ? QUESTION.all(
        db,
        sql`SELECT * FROM gh_questions WHERE id IN ${sql.in(ids)} ORDER BY asked_at, finding_index`,
      )
    : [];

/**
 * Updates a question. With `from`, only while its state is one of them (a state change happens
 * once). Null: nothing changed.
 */
export const updateGhQuestion = (
  db: Db,
  id: string,
  patch: Partial<Omit<GhQuestion, "id" | "fullName" | "prNumber" | "reviewRunId" | "findingIndex">>,
  from?: string[],
): Promise<GhQuestion | null> =>
  QUESTION.one(
    db,
    sql`UPDATE gh_questions SET ${assign(db, QUESTION, patch, "id")}
      WHERE id = ${id} ${from ? sql`AND state IN ${sql.in(from)}` : sql``} RETURNING *`,
  );

/**
 * Records that an answer fired a fix (review m1): `at` is the answer's time as the trigger read
 * it (`answered_at`, else `asked_at`). Only a newer answer, or a deferred one, fires again.
 */
export const markGhQuestionsFired = async (
  db: Db,
  fired: { id: string; at: Date }[],
): Promise<void> => {
  for (const f of fired)
    await db.run(sql`UPDATE gh_questions SET fired_answer_at = ${ts.enc(f.at, db.kind)}
      WHERE id = ${f.id}`);
};

/** Sets the PR's `open_questions` to its questions still `asked`, and answers that count. */
export const syncGhPrOpenQuestions = async (
  db: Db,
  fullName: string,
  prNumber: number,
): Promise<number> => {
  const row = await db.one<{ n: unknown }>(sql`SELECT count(*) AS n FROM gh_questions
    WHERE full_name = ${fullName} AND pr_number = ${prNumber} AND state = 'asked'`);
  const n = Number(row?.n ?? 0);
  await db.run(sql`UPDATE gh_prs SET open_questions = ${n}
    WHERE full_name = ${fullName} AND number = ${prNumber}`);
  return n;
};

// ── counters ────────────────────────────────────────────────────────────────

export const listGhDaily = (db: Db, d: string): Promise<GhDaily[]> =>
  DAILY.all(db, sql`SELECT * FROM gh_daily WHERE day = ${d} ORDER BY full_name`);

export const getGhDaily = async (db: Db, fullName: string, d: string): Promise<GhDaily> =>
  (await DAILY.one(
    db,
    sql`SELECT * FROM gh_daily WHERE full_name = ${fullName} AND day = ${d}`,
  )) ?? { fullName, day: d, reviews: 0, fixes: 0, forkReviews: 0 };

/**
 * Takes one review (or fix) from the repo's daily counter and the PR's counter, each under its
 * cap. A `fork_review` (a pull request from a fork) takes from the repo's daily count of fork
 * reviews, never the owner's `reviews`, and from the PR's reviews. Returns which cap refused, or
 * null when both were taken. Run it in a transaction and roll
 * back when it answers a cap: the daily count may already have gone up. Both rows are locked by
 * the writes, so two takers serialize.
 */
export const takeGhQuota = async (
  db: Db,
  q: {
    fullName: string;
    prNumber: number;
    day: string;
    kind: "review" | "fork_review" | "fix";
    perDay: number;
    perPr: number;
  },
): Promise<"daily_cap" | "pr_cap" | null> => {
  const col = sql.id(q.kind === "review" ? "reviews" : q.kind === "fork_review" ? "fork_reviews" : "fixes");
  const prCol = sql.id(q.kind === "fix" ? "fix_prs" : "reviews");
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
    const exists = await getGhPr(db, q.fullName, q.prNumber);
    if (exists) return "pr_cap";
  }
  return null;
};
