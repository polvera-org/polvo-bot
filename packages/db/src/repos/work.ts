import { bool, ts } from "../codec.js";
import type { Db } from "../db.js";
import { sql, type Sql } from "../sql.js";
import { ACTIVE_RUN_STATES } from "../types.js";
import {
  at,
  atN,
  flag,
  insertValues,
  keysOf,
  num,
  numN,
  setExcluded,
  stamp,
  strN,
} from "./rows.js";
import type { Raw } from "./rows.js";
import { one } from "./util.js";

/**
 * A chat folder's work as GitHub has it (agent's computer design 8.4): the branch, the pull
 * request and its checks, one row per chat and folder. The host's work watcher writes it from what
 * it read with the host's token; these functions only read and write rows.
 */

export interface SessionWork {
  sessionId: string;
  workspaceId: string;
  remoteBranch: string | null;
  remoteSha: string | null;
  tipSha: string | null;
  unpushed: number;
  prNumber: number | null;
  prUrl: string | null;
  prState: string | null;
  prDraft: boolean;
  prTitle: string | null;
  prBase: string | null;
  checksState: string;
  checksUrl: string | null;
  rewrittenAt: Date | null;
  /** The watcher's last read that worked. */
  seenAt: Date | null;
  /** The watcher's last try at a read, whether it worked or not (never before `seenAt`). */
  triedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Columns a write may set. `undefined` keys are left alone; `null` clears. */
export type SessionWorkPatch = Partial<
  Omit<SessionWork, "sessionId" | "workspaceId" | "createdAt" | "updatedAt">
>;

const toWork = (r: Raw): SessionWork => ({
  sessionId: r.session_id as string,
  workspaceId: r.workspace_id as string,
  remoteBranch: strN(r.remote_branch),
  remoteSha: strN(r.remote_sha),
  tipSha: strN(r.tip_sha),
  unpushed: num(r.unpushed),
  prNumber: numN(r.pr_number),
  prUrl: strN(r.pr_url),
  prState: strN(r.pr_state),
  prDraft: flag(r.pr_draft),
  prTitle: strN(r.pr_title),
  prBase: strN(r.pr_base),
  checksState: r.checks_state as string,
  checksUrl: strN(r.checks_url),
  rewrittenAt: atN(r.rewritten_at),
  seenAt: atN(r.seen_at),
  triedAt: atN(r.tried_at),
  createdAt: at(r.created_at),
  updatedAt: at(r.updated_at),
});

function workColumns(db: Db, p: SessionWorkPatch): Raw {
  const t = (v: Date | null | undefined) => (v ? ts.enc(v, db.kind) : v);
  // A read is also a try: `seenAt` without `triedAt` stamps both.
  const tried = p.triedAt !== undefined ? p.triedAt : (p.seenAt ?? undefined);
  return {
    remote_branch: p.remoteBranch,
    remote_sha: p.remoteSha,
    tip_sha: p.tipSha,
    unpushed: p.unpushed,
    pr_number: p.prNumber,
    pr_url: p.prUrl,
    pr_state: p.prState,
    pr_draft: p.prDraft === undefined ? undefined : bool.enc(p.prDraft, db.kind),
    pr_title: p.prTitle,
    pr_base: p.prBase,
    checks_state: p.checksState,
    checks_url: p.checksUrl,
    rewritten_at: t(p.rewrittenAt),
    seen_at: t(p.seenAt),
    tried_at: t(tried),
  };
}

/** Creates the row of this chat and folder, or updates the named columns of the one there. */
export async function upsertSessionWork(
  db: Db,
  sessionId: string,
  workspaceId: string,
  patch: SessionWorkPatch = {},
): Promise<SessionWork> {
  const cols = workColumns(db, patch);
  const now = stamp(db.kind);
  const values = insertValues({
    session_id: sessionId,
    workspace_id: workspaceId,
    ...cols,
    created_at: now,
    updated_at: now,
  });
  const set = setExcluded([...keysOf(cols), "updated_at"]);
  return toWork(
    one(
      await db.all(
        sql`INSERT INTO session_work ${values}
            ON CONFLICT (session_id, workspace_id) DO UPDATE SET ${set} RETURNING *`,
      ),
      "upsert session_work",
    ),
  );
}

export async function getSessionWork(
  db: Db,
  sessionId: string,
  workspaceId: string,
): Promise<SessionWork | null> {
  const row = await db.one(
    sql`SELECT * FROM session_work WHERE session_id = ${sessionId} AND workspace_id = ${workspaceId}`,
  );
  return row ? toWork(row) : null;
}

/** The rows of these chats (a lead and its children), oldest first. */
export async function listSessionWork(db: Db, sessionIds: string[]): Promise<SessionWork[]> {
  if (sessionIds.length === 0) return [];
  const rows = await db.all(
    sql`SELECT * FROM session_work WHERE session_id IN ${sql.in(sessionIds)}
        ORDER BY created_at, workspace_id`,
  );
  return rows.map(toWork);
}

/** Local evidence only. GitHub must confirm the merge and the head repository and ref. */
export interface ScorecardObservation {
  sessionId: string;
  threadId: string | null;
  /** A routine without an agent can supply evidence but cannot receive builder credit. */
  agentId: string | null;
  workspaceId: string;
  remoteUrl: string | null;
  branch: string | null;
  baseSha: string | null;
  remoteBranch: string | null;
  prNumber: number;
  prUrl: string;
  seenAt: Date;
  childId: string | null;
  /** The fix PR named at child launch, which does not establish contribution. */
  childPrNumber: number | null;
  childCreatedAt: Date | null;
}

const SCORECARD_OBSERVATION_LIMIT = 500;

/**
 * Keep every observation within the bound, including competing observations from other agents.
 * These are latest watcher observations, which can be replaced or disappear. Poll time is not
 * merge time, so keep older observations and stale PR states within the bound.
 * A truncated result cannot prove uniqueness: a conflicting observation could be beyond the cap.
 */
export async function listScorecardObservations(
  db: Db,
  limit = SCORECARD_OBSERVATION_LIMIT,
): Promise<{ rows: ScorecardObservation[]; truncated: boolean }> {
  const size = Number.isSafeInteger(limit)
    ? Math.max(1, Math.min(limit, SCORECARD_OBSERVATION_LIMIT))
    : SCORECARD_OBSERVATION_LIMIT;
  const rows = await scorecardObservations(db, sql``, sql`LIMIT ${size + 1}`);
  return { rows: rows.slice(0, size), truncated: rows.length > size };
}

/** Load every observation for the selected base PR keys, including older competitors. */
export async function listScorecardObservationsForPrs(
  db: Db,
  keys: readonly { repo: string; number: number }[],
): Promise<ScorecardObservation[]> {
  if (!keys.length) return [];
  const matches = keys.map(({ repo, number }) =>
    sql`(w.pr_number = ${number} AND lower(w.pr_url) = ${`https://github.com/${repo.toLowerCase()}/pull/${number}`})`,
  );
  return scorecardObservations(db, sql`AND (${sql.join(matches, sql` OR `)})`, sql``);
}

async function scorecardObservations(db: Db, filter: Sql, limit: Sql): Promise<ScorecardObservation[]> {
  const rows = await db.all(sql`
    SELECT w.session_id, w.workspace_id, w.remote_branch, w.pr_number, w.pr_url, w.seen_at,
           s.thread_id, s.agent_id, ws.remote_url,
           CASE WHEN s.workspace_id = w.workspace_id THEN s.branch ELSE extra.branch END AS branch,
           CASE WHEN s.workspace_id = w.workspace_id THEN s.base_sha ELSE extra.base_sha END AS base_sha,
           c.id AS child_id, c.pr_number AS child_pr_number, c.created_at AS child_created_at
      FROM session_work w
      JOIN sessions s ON s.id = w.session_id
      JOIN workspaces ws ON ws.id = w.workspace_id
      LEFT JOIN session_workspaces extra
        ON extra.session_id = w.session_id AND extra.workspace_id = w.workspace_id
      LEFT JOIN children c ON c.child_thread_id = s.thread_id
      WHERE w.pr_number > 0 AND w.pr_url IS NOT NULL AND w.seen_at IS NOT NULL ${filter}
      ORDER BY w.seen_at DESC, w.session_id, w.workspace_id
      ${limit}`);
  return rows.map((r) => ({
    sessionId: r.session_id as string,
    threadId: strN(r.thread_id),
    agentId: strN(r.agent_id),
    workspaceId: r.workspace_id as string,
    remoteUrl: strN(r.remote_url),
    branch: strN(r.branch),
    baseSha: strN(r.base_sha),
    remoteBranch: strN(r.remote_branch),
    prNumber: num(r.pr_number),
    prUrl: r.pr_url as string,
    seenAt: at(r.seen_at),
    childId: strN(r.child_id),
    childPrNumber: numN(r.child_pr_number),
    childCreatedAt: atN(r.child_created_at),
  }));
}

/**
 * `session_work w` rows of a folder its chat still has: the segment's default folder (with its
 * branch) or one of its other folders, the folders the work watcher reads (`foldersOf`). A row of
 * a folder removed from the chat is never read again.
 */
export const workFolderKept = sql`(
  EXISTS (SELECT 1 FROM sessions fs WHERE fs.id = w.session_id
    AND fs.workspace_id = w.workspace_id AND fs.branch IS NOT NULL)
  OR EXISTS (SELECT 1 FROM session_workspaces fw WHERE fw.session_id = w.session_id
    AND fw.workspace_id = w.workspace_id))`;

/**
 * Notes a try at reading the row of this chat and folder that did not write it (nothing to read,
 * or an error): `tried_at` only, so the row waits its turn again, while `seen_at` keeps saying
 * when it was last read. A chat and folder with no row get none.
 */
export async function markSessionWorkTried(
  db: Db,
  sessionId: string,
  workspaceId: string,
  at: Date,
): Promise<void> {
  await db.run(
    sql`UPDATE session_work SET tried_at = ${ts.enc(at, db.kind)}
        WHERE session_id = ${sessionId} AND workspace_id = ${workspaceId}`,
  );
}

/**
 * Rows the work watcher reads again on its own: pushed, with no pull request or an open one (or an
 * ended one while the row still counts commits not pushed, so a count taken against a stale
 * upstream heals without another run of the chat, #222), not tried since `triedBefore`, of a
 * folder the chat still has (any other row would come back every round, first, and fill the
 * batch); least recently tried first. Tried, not read: a row whose read keeps failing goes to the
 * back like any other, and never fills the batch.
 */
export async function listDueSessionWork(
  db: Db,
  o: { triedBefore: Date; limit: number },
): Promise<SessionWork[]> {
  const rows = await db.all(
    sql`SELECT w.* FROM session_work w
        WHERE w.remote_branch IS NOT NULL
          AND (w.pr_state IS NULL OR w.pr_state = 'open' OR w.unpushed > 0)
          AND (w.tried_at IS NULL OR w.tried_at <= ${ts.enc(o.triedBefore, db.kind)})
          AND ${workFolderKept}
        ORDER BY w.tried_at ASC NULLS FIRST, w.session_id LIMIT ${o.limit}`,
  );
  return rows.map(toWork);
}

/** A chat's work on a pull request or its branch, with a run of the chat that has not ended. */
export interface ActiveWorkOnPr {
  sessionId: string;
  workspaceId: string;
  runId: string;
}

const repoOfUrl = (url: string | null): string | null => {
  const m = url?.match(/^(?:https?:\/\/(?:[^/@]+@)?|ssh:\/\/git@|git@)github\.com[/:]([^/:]+\/[^/:]+?)(?:\.git)?\/?$/i);
  return m ? m[1]!.toLowerCase() : null;
};

/**
 * The chats working on this pull request now (#456): a `session_work` row of a folder of `repo`
 * (`owner/name`, its clone or remote URL) that names the pull request or its head branch, whose chat
 * has a run still `queued` or `running` (`ACTIVE_RUN_STATES`, as `activeRunOfSessions`). One run per
 * row at most, the oldest. Only github.com URLs match; a folder with no clone or remote URL (a local
 * path) is never matched. A chat that only has a finished run, or none, is not active.
 */
export async function listActiveSessionWorkOnPr(
  db: Db,
  o: { repo: string; prNumber: number; headRef: string },
): Promise<ActiveWorkOnPr[]> {
  const rows = await db.all(
    sql`SELECT w.session_id, w.workspace_id, ws.clone_url, ws.remote_url,
          (SELECT r.id FROM runs r WHERE r.session_id = w.session_id
             AND r.status IN ${sql.in([...ACTIVE_RUN_STATES])} ORDER BY r.created_at, r.id LIMIT 1) AS run_id
        FROM session_work w JOIN workspaces ws ON ws.id = w.workspace_id
        WHERE (w.pr_number = ${o.prNumber} OR w.remote_branch = ${o.headRef})
          AND (w.pr_state IS NULL OR w.pr_state = 'open')
          AND EXISTS (SELECT 1 FROM runs a WHERE a.session_id = w.session_id
            AND a.status IN ${sql.in([...ACTIVE_RUN_STATES])})
        ORDER BY w.created_at, w.workspace_id`,
  );
  const repo = o.repo.toLowerCase();
  return rows
    .filter((r) => repoOfUrl(strN(r.clone_url)) === repo || repoOfUrl(strN(r.remote_url)) === repo)
    .map((r) => ({
      sessionId: r.session_id as string,
      workspaceId: r.workspace_id as string,
      runId: r.run_id as string,
    }));
}
