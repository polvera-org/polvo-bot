import { randomUUID } from "node:crypto";

import { arr, bool, nullable, ts } from "../codec.js";
import type { Db } from "../db.js";
import { LIVE_PROPOSAL_STATES, WAITING_PROPOSAL_STATES } from "../schema/tenant.js";
import type { ProposalBaseKind, ProposalState, Proposer } from "../schema/tenant.js";
import { spaceFn } from "../scope.js";
import { sql } from "../sql.js";
import { now, num, table, where } from "./table.js";
import { one } from "./util.js";

/**
 * Pull request proposals: a chat's branch, pinned at a commit, that should become a pull request
 * once the owner approves it. At most one live row per chat and folder (`pr_proposals_live_uq`):
 * a second proposal for the same branch is an update of the first. Every state change is a
 * compare-and-set on the state. Who may move a row, and when, is the engine's
 * (`packages/engine/src/proposals`); these functions only read and write rows.
 */

export interface Proposal {
  id: string;
  leadThreadId: string;
  sourceThreadId: string;
  sessionId: string | null;
  workspaceId: string;
  childId: string | null;
  parentId: string | null;
  branch: string;
  remoteBranch: string | null;
  baseKind: string;
  baseBranch: string;
  tipSha: string;
  baseSha: string;
  pushedSha: string | null;
  title: string;
  body: string;
  files: number;
  lines: number;
  reasons: string[];
  draft: boolean;
  state: string;
  proposedBy: string;
  textBy: string;
  runId: string | null;
  prUrl: string | null;
  prNumber: number | null;
  error: string | null;
  note: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  checkedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const T = table<Proposal>("pr_proposals", {
  id: "id",
  leadThreadId: "lead_thread_id",
  sourceThreadId: "source_thread_id",
  sessionId: "session_id",
  workspaceId: "workspace_id",
  childId: "child_id",
  parentId: "parent_id",
  branch: "branch",
  remoteBranch: "remote_branch",
  baseKind: "base_kind",
  baseBranch: "base_branch",
  tipSha: "tip_sha",
  baseSha: "base_sha",
  pushedSha: "pushed_sha",
  title: "title",
  body: "body",
  files: "files",
  lines: "lines",
  reasons: ["reasons", arr],
  draft: ["draft", bool],
  state: "state",
  proposedBy: "proposed_by",
  textBy: "text_by",
  runId: "run_id",
  prUrl: "pr_url",
  prNumber: "pr_number",
  error: "error",
  note: "note",
  decidedBy: "decided_by",
  decidedAt: ["decided_at", nullable(ts)],
  checkedAt: ["checked_at", nullable(ts)],
  createdAt: ["created_at", ts],
  updatedAt: ["updated_at", ts],
});

/** The name of the live-row unique index, for `isUniqueViolation(err, PROPOSAL_LIVE_UQ)`. */
export const PROPOSAL_LIVE_UQ = "pr_proposals_live_uq";

export interface ProposalCreate {
  leadThreadId: string;
  sourceThreadId: string;
  sessionId: string | null;
  workspaceId: string;
  childId: string | null;
  parentId: string | null;
  branch: string;
  remoteBranch: string | null;
  baseKind: ProposalBaseKind;
  baseBranch: string;
  tipSha: string;
  baseSha: string;
  title: string;
  body: string;
  files: number;
  lines: number;
  reasons: string[];
  draft?: boolean;
  proposedBy: Proposer;
  /** Who wrote the title and body (`agent` when any of it came from an agent; the default). */
  textBy?: Proposer;
  runId: string | null;
}

/** Columns a later write may change beside the state. `undefined` keys are left alone. */
export type ProposalPatch = Partial<
  Pick<
    Proposal,
    | "sessionId"
    | "childId"
    | "parentId"
    | "remoteBranch"
    | "baseKind"
    | "baseBranch"
    | "tipSha"
    | "baseSha"
    | "pushedSha"
    | "title"
    | "body"
    | "files"
    | "lines"
    | "reasons"
    | "draft"
    | "textBy"
    | "runId"
    | "prUrl"
    | "prNumber"
    | "error"
    | "note"
    | "decidedBy"
    | "decidedAt"
    | "checkedAt"
  >
>;

/**
 * True when a proposal published the pull request at `prUrl` (its GitHub page): Polvo's own flow
 * opened it. Compared without case. Any state counts: a merged or closed one was Polvo's too.
 */
export const isProposalPr = spaceFn(async (db: Db, prUrl: string): Promise<boolean> => {
  const row = await db.one(
    sql`SELECT id FROM ${T.ref} WHERE lower(pr_url) = ${prUrl.toLowerCase()} LIMIT 1`,
  );
  return row !== undefined;
});

/**
 * Inserts a row in state `proposed`. A second live row for the same chat and folder is a unique
 * violation (`PROPOSAL_LIVE_UQ`); read `getLiveProposal` first and update that one instead.
 */
export const createProposal = spaceFn(async (db: Db, input: ProposalCreate): Promise<Proposal> => {
  const at = now();
  const values = T.values(
    {
      id: randomUUID(),
      ...input,
      draft: input.draft ?? false,
      state: "proposed",
      createdAt: at,
      updatedAt: at,
    },
    db.kind,
  );
  return one(await T.all(db, sql`INSERT INTO ${T.ref} ${values} RETURNING *`), "insert pr_proposals");
});

export const getProposal = spaceFn(
  (db: Db, id: string): Promise<Proposal | null> =>
    T.one(db, sql`SELECT * FROM ${T.ref} WHERE id = ${id}`),
);

/** The live row of this chat and folder, if any. */
export const getLiveProposal = spaceFn(
  (db: Db, sourceThreadId: string, workspaceId: string): Promise<Proposal | null> =>
    T.one(
      db,
      sql`SELECT * FROM ${T.ref}
        WHERE source_thread_id = ${sourceThreadId}
          AND workspace_id = ${workspaceId}
          AND state IN ${sql.in([...LIVE_PROPOSAL_STATES])}
        LIMIT 1`,
    ),
);

/**
 * Rows in `states` (default: the live ones), oldest first. Filters combine: `leadThreadId` for a
 * lead chat's stack, `sourceThreadId` for one chat's rows, `parentId` for the rows stacked on one
 * proposal. Without a filter: the whole space.
 */
export const listProposals = spaceFn(
  async (
    db: Db,
    o: {
      leadThreadId?: string;
      sourceThreadId?: string;
      parentId?: string;
      states?: readonly ProposalState[];
    } = {},
  ): Promise<Proposal[]> => {
    const states = o.states ?? LIVE_PROPOSAL_STATES;
    if (states.length === 0) return [];
    return T.all(
      db,
      sql`SELECT * FROM ${T.ref}
        ${where(
          sql`state IN ${sql.in([...states])}`,
          o.leadThreadId ? sql`lead_thread_id = ${o.leadThreadId}` : undefined,
          o.sourceThreadId ? sql`source_thread_id = ${o.sourceThreadId}` : undefined,
          o.parentId ? sql`parent_id = ${o.parentId}` : undefined,
        )}
        ORDER BY created_at ASC, id ASC`,
    );
  },
);

/** Live rows, of one lead chat or of the whole space: the numbers the proposal limits count. */
export const countLiveProposals = spaceFn(
  async (db: Db, o: { leadThreadId?: string } = {}): Promise<number> => {
    const row = await db.one<{ n: unknown }>(
      sql`SELECT count(*) AS n FROM ${T.ref}
        ${where(
          sql`state IN ${sql.in([...LIVE_PROPOSAL_STATES])}`,
          o.leadThreadId ? sql`lead_thread_id = ${o.leadThreadId}` : undefined,
        )}`,
    );
    return num.dec(row?.n ?? 0, db.kind);
  },
);

/**
 * Rows that wait on the owner: `proposed`, `failed`, `blocked`, and `open` with commits not pushed
 * yet (`pushed_sha` set and not `tip_sha`). Of one lead chat, or of the whole space.
 */
export const countProposalsWaiting = spaceFn(
  async (db: Db, o: { leadThreadId?: string } = {}): Promise<number> => {
    const row = await db.one<{ n: unknown }>(
      sql`SELECT count(*) AS n FROM ${T.ref}
        ${where(
          sql`(state IN ${sql.in([...WAITING_PROPOSAL_STATES])}
            OR (state = ${"open"} AND pushed_sha IS NOT NULL AND pushed_sha <> tip_sha))`,
          o.leadThreadId ? sql`lead_thread_id = ${o.leadThreadId}` : undefined,
        )}`,
    );
    return num.dec(row?.n ?? 0, db.kind);
  },
);

/**
 * Moves the row to `to` only when its state is one of `from`, and writes `patch` with it. `by`
 * sets `decided_by` and `decided_at`; `note` sets the note. `to` may equal the current state (an
 * update in place). Null when it did not move (or the row does not exist).
 */
export const setProposalState = spaceFn(
  async (
    db: Db,
    id: string,
    to: ProposalState,
    o: {
      from: readonly ProposalState[];
      patch?: ProposalPatch;
      note?: string | null;
      by?: string | null;
    },
  ): Promise<Proposal | null> => {
    if (o.from.length === 0) return null;
    const at = now();
    const set = T.set(
      {
        ...o.patch,
        state: to,
        ...(o.note !== undefined ? { note: o.note } : {}),
        ...(o.by !== undefined ? { decidedBy: o.by, decidedAt: at } : {}),
        updatedAt: at,
      },
      db.kind,
    );
    return T.one(
      db,
      sql`UPDATE ${T.ref} SET ${sql.join(set)}
        WHERE id = ${id} AND state IN ${sql.in([...o.from])} RETURNING *`,
    );
  },
);

/**
 * Writes `patch` without moving the state, only while the state is one of `states` (for example
 * an edit of the title while `proposed`, or `checked_at` on an `open` row). Null when it did not
 * happen.
 */
export const updateProposal = spaceFn(
  async (
    db: Db,
    id: string,
    patch: ProposalPatch,
    o: { states: readonly ProposalState[] },
  ): Promise<Proposal | null> => {
    if (o.states.length === 0) return null;
    const set = T.set({ ...patch, updatedAt: now() }, db.kind);
    return T.one(
      db,
      sql`UPDATE ${T.ref} SET ${sql.join(set)}
        WHERE id = ${id} AND state IN ${sql.in([...o.states])} RETURNING *`,
    );
  },
);
