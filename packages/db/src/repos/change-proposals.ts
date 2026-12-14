import { randomUUID } from "node:crypto";
import { json, nullable, ts } from "../codec.js";
import type { Db } from "../db.js";
import { sql } from "../sql.js";
import type { ChangeProposalKind, ChangeProposalState } from "../types.js";
import { now, table, where } from "./rows.js";
import { one } from "./util.js";
import { writeAudit } from "./audit.js";

export interface ChangeProposal {
  id: string;
  kind: ChangeProposalKind;
  state: ChangeProposalState;
  title: string;
  reason: string;
  payload: unknown;
  beforeSnapshot: unknown;
  createdAt: Date;
  updatedAt: Date;
  decidedAt: Date | null;
  targetId: string | null;
  baseHash: string | null;
  proposerAgentId: string | null;
  proposerRunId: string | null;
  sourceThreadId: string | null;
  supersedesId: string | null;
  appliedVersion: string | null;
  decisionNote: string | null;
  decidedBy: string | null;
}

const T = table<ChangeProposal>("change_proposals", {
  id: "id",
  kind: "kind",
  state: "state",
  title: "title",
  reason: "reason",
  payload: ["payload", json()],
  beforeSnapshot: ["before_snapshot", nullable(json())],
  createdAt: ["created_at", ts],
  updatedAt: ["updated_at", ts],
  decidedAt: ["decided_at", nullable(ts)],
  targetId: "target_id",
  baseHash: "base_hash",
  proposerAgentId: "proposer_agent_id",
  proposerRunId: "proposer_run_id",
  sourceThreadId: "source_thread_id",
  supersedesId: "supersedes_id",
  appliedVersion: "applied_version",
  decisionNote: "decision_note",
  decidedBy: "decided_by",
});

type Create = Pick<ChangeProposal, "kind" | "title" | "reason" | "payload"> &
  Partial<
    Pick<
      ChangeProposal,
      | "targetId"
      | "baseHash"
      | "beforeSnapshot"
      | "proposerAgentId"
      | "proposerRunId"
      | "sourceThreadId"
      | "supersedesId"
    >
  >;

export async function createChangeProposal(db: Db, input: Create) {
  const values = T.values({ ...input, id: randomUUID() }, db.kind);
  return one(
    await T.all(db, sql`INSERT INTO ${T.ref} ${values} RETURNING *`),
    "create change proposal",
  );
}

export const getChangeProposal = (db: Db, id: string) =>
  T.one(db, sql`SELECT * FROM ${T.ref} WHERE id = ${id}`);

export async function listChangeProposals(
  db: Db,
  o: {
    states?: readonly ChangeProposalState[];
    kind?: ChangeProposalKind;
    targetId?: string;
    proposerAgentId?: string;
    limit?: number;
  } = {},
) {
  if (o.states?.length === 0) return [];
  return T.all(
    db,
    sql`SELECT * FROM ${T.ref} ${where(
      o.states && sql`state IN ${sql.in([...o.states])}`,
      o.kind && sql`kind = ${o.kind}`,
      o.targetId !== undefined ? sql`target_id = ${o.targetId}` : undefined,
      o.proposerAgentId !== undefined ? sql`proposer_agent_id = ${o.proposerAgentId}` : undefined,
    )} ORDER BY created_at DESC, id DESC ${o.limit === undefined ? sql`` : sql`LIMIT ${o.limit}`}`,
  );
}

/** Open proposals in the space, or of one kind. */
export async function countOpenChangeProposals(db: Db, kind?: ChangeProposalKind) {
  const row = await db.one<{ n: number }>(
    sql`SELECT count(*) AS n FROM ${T.ref} WHERE state = 'open'${kind ? sql` AND kind = ${kind}` : sql``}`,
  );
  return Number(row?.n ?? 0);
}

export async function setChangeProposalState(
  db: Db,
  id: string,
  from: readonly ChangeProposalState[],
  state: ChangeProposalState,
  patch: Partial<
    Pick<
      ChangeProposal,
      "targetId" | "beforeSnapshot" | "appliedVersion" | "decisionNote" | "decidedBy"
    >
  > = {},
) {
  if (!from.length) return null;
  const updatedAt = now();
  const set = T.set({ ...patch, state, decidedAt: updatedAt, updatedAt }, db.kind);
  return T.one(
    db,
    sql`UPDATE ${T.ref} SET ${sql.join(set)} WHERE id = ${id} AND state IN ${sql.in([...from])} RETURNING *`,
  );
}

/** Replaces an open proposal's payload (the owner edited it) and its content hash. */
export async function updateChangeProposalPayload(
  db: Db,
  id: string,
  patch: Pick<ChangeProposal, "payload" | "baseHash">,
) {
  const set = T.set({ ...patch, updatedAt: now() }, db.kind);
  return T.one(
    db,
    sql`UPDATE ${T.ref} SET ${sql.join(set)} WHERE id = ${id} AND state = 'open' RETURNING *`,
  );
}

/**
 * Called in a space transaction. Serialize submissions so concurrent creates share the cap.
 * `kindLimit` caps the open proposals of `input.kind` too (`kind_open_limit`); a revision of an
 * open one replaces it, so it counts once.
 */
export async function submitChangeProposal(
  db: Db,
  input: Create,
  limit: number,
  kindLimit?: number,
) {
  if (db.kind === "pg") await db.all(sql`LOCK TABLE change_proposals IN SHARE ROW EXCLUSIVE MODE`);
  const prior = input.supersedesId ? await getChangeProposal(db, input.supersedesId) : null;
  if (
    input.supersedesId &&
    (!input.proposerAgentId ||
      prior?.proposerAgentId !== input.proposerAgentId ||
      !["open", "changes_requested"].includes(prior.state))
  )
    return { refused: "invalid_supersedes" } as const;
  if ((await countOpenChangeProposals(db)) - Number(prior?.state === "open") >= limit)
    return { refused: "open_limit" } as const;
  if (
    kindLimit !== undefined &&
    (await countOpenChangeProposals(db, input.kind)) -
      Number(prior?.state === "open" && prior.kind === input.kind) >=
      kindLimit
  )
    return { refused: "kind_open_limit" } as const;
  const actor = { kind: "agent" as const, ref: input.proposerAgentId };
  if (prior?.state === "open") {
    const moved = await setChangeProposalState(db, prior.id, ["open"], "withdrawn");
    if (!moved) return { refused: "invalid_supersedes" } as const;
    await writeAudit(db, { actor, action: "change_proposal.withdrawn", target: prior.id });
  }
  const proposal = await createChangeProposal(db, input);
  await writeAudit(db, { actor, action: "change_proposal.proposed", target: proposal.id });
  return { proposal } as const;
}
