import { and, asc, eq, inArray, isNotNull, ne, or, sql } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { LIVE_PROPOSAL_STATES, WAITING_PROPOSAL_STATES, prProposals } from "../schema/tenant.js";
import type { ProposalBaseKind, ProposalState, Proposer } from "../schema/tenant.js";
import { defined, one } from "./util.js";

/**
 * Pull request proposals: a chat's branch, pinned at a commit, that should become a pull request
 * once the owner approves it. At most one live row per chat and folder (`pr_proposals_live_uq`):
 * a second proposal for the same branch is an update of the first. Every state change is a
 * compare-and-set on the state. Who may move a row, and when, is the engine's
 * (`packages/engine/src/proposals`); these functions only read and write rows.
 */

export type Proposal = typeof prProposals.$inferSelect;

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
export async function isProposalPr(db: TenantDb, prUrl: string): Promise<boolean> {
  const [row] = await db
    .select({ id: prProposals.id })
    .from(prProposals)
    .where(sql`lower(${prProposals.prUrl}) = ${prUrl.toLowerCase()}`)
    .limit(1);
  return row !== undefined;
}

/**
 * Inserts a row in state `proposed`. A second live row for the same chat and folder is a unique
 * violation (`PROPOSAL_LIVE_UQ`); read `getLiveProposal` first and update that one instead.
 */
export async function createProposal(db: TenantDb, input: ProposalCreate): Promise<Proposal> {
  return one(
    await db
      .insert(prProposals)
      .values({ ...input, draft: input.draft ?? false, state: "proposed" })
      .returning(),
    "insert pr_proposals",
  );
}

export async function getProposal(db: TenantDb, id: string): Promise<Proposal | null> {
  const [row] = await db.select().from(prProposals).where(eq(prProposals.id, id));
  return row ?? null;
}

/** The live row of this chat and folder, if any. */
export async function getLiveProposal(
  db: TenantDb,
  sourceThreadId: string,
  workspaceId: string,
): Promise<Proposal | null> {
  const [row] = await db
    .select()
    .from(prProposals)
    .where(
      and(
        eq(prProposals.sourceThreadId, sourceThreadId),
        eq(prProposals.workspaceId, workspaceId),
        inArray(prProposals.state, [...LIVE_PROPOSAL_STATES]),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Rows in `states` (default: the live ones), oldest first. Filters combine: `leadThreadId` for a
 * lead chat's stack, `sourceThreadId` for one chat's rows, `parentId` for the rows stacked on one
 * proposal. Without a filter: the whole space.
 */
export function listProposals(
  db: TenantDb,
  o: {
    leadThreadId?: string;
    sourceThreadId?: string;
    parentId?: string;
    states?: readonly ProposalState[];
  } = {},
): Promise<Proposal[]> {
  const states = o.states ?? LIVE_PROPOSAL_STATES;
  if (states.length === 0) return Promise.resolve([]);
  return db
    .select()
    .from(prProposals)
    .where(
      and(
        inArray(prProposals.state, [...states]),
        o.leadThreadId ? eq(prProposals.leadThreadId, o.leadThreadId) : undefined,
        o.sourceThreadId ? eq(prProposals.sourceThreadId, o.sourceThreadId) : undefined,
        o.parentId ? eq(prProposals.parentId, o.parentId) : undefined,
      ),
    )
    .orderBy(asc(prProposals.createdAt), asc(prProposals.id));
}

/** Live rows, of one lead chat or of the whole space: the numbers the proposal limits count. */
export async function countLiveProposals(
  db: TenantDb,
  o: { leadThreadId?: string } = {},
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(prProposals)
    .where(
      and(
        inArray(prProposals.state, [...LIVE_PROPOSAL_STATES]),
        o.leadThreadId ? eq(prProposals.leadThreadId, o.leadThreadId) : undefined,
      ),
    );
  return row?.n ?? 0;
}

/**
 * Rows that wait on the owner: `proposed`, `failed`, `blocked`, and `open` with commits not pushed
 * yet (`pushed_sha` set and not `tip_sha`). Of one lead chat, or of the whole space.
 */
export async function countProposalsWaiting(
  db: TenantDb,
  o: { leadThreadId?: string } = {},
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(prProposals)
    .where(
      and(
        or(
          inArray(prProposals.state, [...WAITING_PROPOSAL_STATES]),
          and(
            eq(prProposals.state, "open"),
            isNotNull(prProposals.pushedSha),
            ne(prProposals.pushedSha, prProposals.tipSha),
          ),
        ),
        o.leadThreadId ? eq(prProposals.leadThreadId, o.leadThreadId) : undefined,
      ),
    );
  return row?.n ?? 0;
}

/**
 * Moves the row to `to` only when its state is one of `from`, and writes `patch` with it. `by`
 * sets `decided_by` and `decided_at`; `note` sets the note. `to` may equal the current state (an
 * update in place). Null when it did not move (or the row does not exist).
 */
export async function setProposalState(
  db: TenantDb,
  id: string,
  to: ProposalState,
  o: {
    from: readonly ProposalState[];
    patch?: ProposalPatch;
    note?: string | null;
    by?: string | null;
  },
): Promise<Proposal | null> {
  if (o.from.length === 0) return null;
  const [row] = await db
    .update(prProposals)
    .set({
      ...defined(o.patch ?? {}),
      state: to,
      ...(o.note !== undefined ? { note: o.note } : {}),
      ...(o.by !== undefined ? { decidedBy: o.by, decidedAt: sql`now()` } : {}),
      updatedAt: sql`now()`,
    })
    .where(and(eq(prProposals.id, id), inArray(prProposals.state, [...o.from])))
    .returning();
  return row ?? null;
}

/**
 * Writes `patch` without moving the state, only while the state is one of `states` (for example
 * an edit of the title while `proposed`, or `checked_at` on an `open` row). Null when it did not
 * happen.
 */
export async function updateProposal(
  db: TenantDb,
  id: string,
  patch: ProposalPatch,
  o: { states: readonly ProposalState[] },
): Promise<Proposal | null> {
  if (o.states.length === 0) return null;
  const [row] = await db
    .update(prProposals)
    .set({ ...defined(patch), updatedAt: sql`now()` })
    .where(and(eq(prProposals.id, id), inArray(prProposals.state, [...o.states])))
    .returning();
  return row ?? null;
}
