// Pull request proposals: what the owner and the agents see of them (the views), and the lists.
import type { SpaceRef } from "@polvo/kernel";
import {
  ensureCurrentSegment,
  getAgent,
  getLiveProposal,
  getProposal,
  getThread,
  getWorkspace,
  listProposals,
} from "@polvo/db";
import type { Proposal, ProposalState, Thread } from "@polvo/db";

import type { ProposalCtx } from "./ctx.js";
import { leadOfThread } from "./ctx.js";
import { stackOrder } from "./stack.js";
import { proposalTextVersion } from "./text.js";
import { ALL, LIVE, REMOTE_MOVED_NOTE } from "./types.js";
import type { ProposalDiff, ProposalView } from "./types.js";

export async function viewsOf(space: SpaceRef, rows: Proposal[]): Promise<ProposalView[]> {
  if (rows.length === 0) return [];
  const threads = new Map<string, Thread | null>();
  const agents = new Map<string, string | null>();
  const folders = new Map<string, string | null>();
  const out: ProposalView[] = [];
  for (const r of rows) {
    if (!threads.has(r.sourceThreadId))
      threads.set(r.sourceThreadId, await getThread(space, r.sourceThreadId));
    const thread = threads.get(r.sourceThreadId) ?? null;
    const agentId = thread?.agentId ?? null;
    if (agentId && !agents.has(agentId))
      agents.set(agentId, (await getAgent(space, agentId))?.name ?? null);
    if (!folders.has(r.workspaceId))
      folders.set(r.workspaceId, (await getWorkspace(space, r.workspaceId))?.name ?? null);
    const agentName = agentId ? (agents.get(agentId) ?? null) : null;
    out.push(viewOfRow(r, thread, agentName, folders.get(r.workspaceId) ?? null));
  }
  return out;
}

export async function viewOf(space: SpaceRef, row: Proposal): Promise<ProposalView> {
  return (await viewsOf(space, [row]))[0]!;
}

/** Live proposals, bottom of each stack first: of one lead chat, or of the space. */
export async function list(
  c: ProposalCtx,
  space: SpaceRef,
  o: { leadThreadId?: string; states?: readonly ProposalState[] } = {},
): Promise<ProposalView[]> {
  await c.ops.ready(space);
  const rows = await listProposals(space, {
    ...(o.leadThreadId ? { leadThreadId: o.leadThreadId } : {}),
    states: o.states ?? LIVE,
  });
  return viewsOf(space, stackOrder(rows));
}

/**
 * The stack a chat shows: its lead's proposals when it is a child, else its own. Live ones,
 * bottom-up, then the ten that ended last.
 */
export async function forThread(
  c: ProposalCtx,
  space: SpaceRef,
  threadId: string,
): Promise<ProposalView[]> {
  await c.ops.ready(space);
  const { leadThreadId } = await leadOfThread(space, threadId);
  const rows = await listProposals(space, { leadThreadId, states: ALL });
  const live = rows.filter((r) => LIVE.includes(r.state as ProposalState));
  const ended = rows
    .filter((r) => !LIVE.includes(r.state as ProposalState))
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
    .slice(0, 10)
    .reverse();
  return viewsOf(space, [...stackOrder(live), ...ended]);
}

/** What waits on the owner: `proposed`, `failed`, `blocked`, and `open` with unpushed commits. */
export async function waiting(c: ProposalCtx, space: SpaceRef): Promise<ProposalView[]> {
  return (await list(c, space)).filter(isWaiting);
}

/**
 * What the proposal changes, as the owner approves it: its pinned `baseSha..tipSha`, read from
 * the folder's mirror, patches redacted and capped (design 2.7, review M2). Null when it does not
 * exist.
 */
export async function diff(
  c: ProposalCtx,
  space: SpaceRef,
  id: string,
): Promise<{ proposal: ProposalView; diff: ProposalDiff } | null> {
  const row = await getProposal(space, id);
  if (!row) return null;
  const pin = await c.ops.pinOf(space, row).catch((err: unknown) => {
    c.log.debug(
      { err, proposalId: row.id },
      "could not read a proposal's copy: the diff reads the mirror",
    );
    return null;
  });
  const d = await c.session.rangeDiff(space, {
    workspaceId: row.workspaceId,
    base: row.baseSha,
    tip: row.tipSha,
    checkoutPath: pin?.ref?.checkoutPath ?? null,
  });
  return { proposal: await viewOf(space, row), diff: d };
}

export async function get(space: SpaceRef, id: string): Promise<ProposalView | null> {
  const row = await getProposal(space, id);
  return row ? viewOf(space, row) : null;
}

/** The live proposal of a chat's main folder, if any. */
export async function liveOf(
  c: ProposalCtx,
  space: SpaceRef,
  threadId: string,
): Promise<ProposalView | null> {
  const session = await ensureCurrentSegment(space, threadId).catch((err: unknown) => {
    c.log.warn({ err, threadId }, "could not read a chat's current segment: no live proposal");
    return null;
  });
  const row = session?.workspaceId
    ? await getLiveProposal(space, threadId, session.workspaceId)
    : null;
  return row ? viewOf(space, row) : null;
}

/** Waits on the owner (design 2.4). */
export const isWaiting = (p: Pick<ProposalView, "state" | "unpushed">): boolean =>
  p.state === "proposed" ||
  p.state === "failed" ||
  p.state === "blocked" ||
  (p.state === "open" && p.unpushed);

export function viewOfRow(
  r: Proposal,
  thread: Thread | null,
  agentName: string | null,
  workspaceName: string | null,
): ProposalView {
  const title = thread
    ? thread.title.trim() || (thread.isDefault ? (agentName ?? "") : "New chat")
    : "";
  return {
    id: r.id,
    leadThreadId: r.leadThreadId,
    source: {
      threadId: r.sourceThreadId,
      title,
      agentId: thread?.agentId ?? null,
      agentName,
    },
    childId: r.childId,
    parentId: r.parentId,
    workspaceId: r.workspaceId,
    workspaceName,
    branch: r.branch,
    remoteBranch: r.remoteBranch,
    baseKind: r.baseKind as "folder" | "stack",
    baseBranch: r.baseBranch,
    tipSha: r.tipSha,
    baseSha: r.baseSha,
    title: r.title,
    body: r.body,
    textVersion: proposalTextVersion(r),
    files: r.files,
    lines: r.lines,
    reasons: [...r.reasons],
    draft: r.draft,
    state: r.state as ProposalState,
    proposedBy: r.proposedBy as "agent" | "owner",
    textBy: r.textBy as "agent" | "owner",
    unpushed: r.state === "open" && r.pushedSha !== null && r.pushedSha !== r.tipSha,
    remoteAhead: r.state === "open" && r.note === REMOTE_MOVED_NOTE,
    prUrl: r.prUrl,
    prNumber: r.prNumber,
    error: r.error,
    note: r.note,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    decidedAt: r.decidedAt,
  };
}
