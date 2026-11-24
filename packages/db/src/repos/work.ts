import { bool, ts } from "../codec.js";
import type { Db } from "../db.js";
import { spaceFn } from "../scope.js";
import { sql } from "../sql.js";
import { at, atN, flag, insertValues, keysOf, num, numN, setExcluded, strN } from "./sql-write.js";
import type { Raw } from "./sql-write.js";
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
  seenAt: Date | null;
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
  createdAt: at(r.created_at),
  updatedAt: at(r.updated_at),
});

function workColumns(db: Db, p: SessionWorkPatch): Raw {
  const t = (v: Date | null | undefined) => (v ? ts.enc(v, db.kind) : v);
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
  };
}

/** Creates the row of this chat and folder, or updates the named columns of the one there. */
async function upsertSessionWorkImpl(
  db: Db,
  sessionId: string,
  workspaceId: string,
  patch: SessionWorkPatch = {},
): Promise<SessionWork> {
  const cols = workColumns(db, patch);
  const now = ts.enc(new Date(), db.kind);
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

async function getSessionWorkImpl(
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
async function listSessionWorkImpl(db: Db, sessionIds: string[]): Promise<SessionWork[]> {
  if (sessionIds.length === 0) return [];
  const rows = await db.all(
    sql`SELECT * FROM session_work WHERE session_id IN ${sql.in(sessionIds)}
        ORDER BY created_at, workspace_id`,
  );
  return rows.map(toWork);
}

/**
 * Rows the work watcher reads again on its own: pushed, with no pull request or an open one, not
 * read since `seenBefore`; least recently read first.
 */
async function listDueSessionWorkImpl(
  db: Db,
  o: { seenBefore: Date; limit: number },
): Promise<SessionWork[]> {
  const rows = await db.all(
    sql`SELECT * FROM session_work
        WHERE remote_branch IS NOT NULL
          AND (pr_state IS NULL OR pr_state = 'open')
          AND (seen_at IS NULL OR seen_at <= ${ts.enc(o.seenBefore, db.kind)})
        ORDER BY seen_at ASC NULLS FIRST, session_id LIMIT ${o.limit}`,
  );
  return rows.map(toWork);
}

export const upsertSessionWork = spaceFn(upsertSessionWorkImpl);
export const getSessionWork = spaceFn(getSessionWorkImpl);
export const listSessionWork = spaceFn(listSessionWorkImpl);
export const listDueSessionWork = spaceFn(listDueSessionWorkImpl);
