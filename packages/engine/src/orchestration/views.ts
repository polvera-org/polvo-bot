// What a child looks like from outside: `ChildView` for the API (the fields of the shared
// `ChildDto`, with `Date` for the ISO strings; the API maps it) and `ChildLine` for the lead's
// `children` tool (design 11.4).
import type { SpaceRef } from "@polvo/kernel";
import {
  childCost,
  getAgent,
  getLiveReviewItem,
  getThread,
  getWorkspace,
  listChildren,
} from "@polvo/db";
import type { CheckResult, Child, ChildKind, ChildState } from "@polvo/db";

import { formatMicrousd } from "../budget/index.js";
import { copiesOf, isClosed, isScratch, stateOf } from "./service.js";
import type { Ctx } from "./service.js";

export interface ChildView {
  id: string;
  leadThreadId: string;
  threadId: string;
  agentId: string;
  agentName: string;
  title: string;
  kind: ChildKind;
  state: ChildState;
  /** The copy is gone and the chat is archived. */
  closed: boolean;
  /** `agent/<slug>`. */
  branch: string | null;
  workspaceId: string | null;
  workspaceName: string | null;
  files: number;
  additions: number;
  deletions: number;
  /** Commits beyond where the child started. With `files` (uncommitted only) 0, nothing changed. */
  commits: number;
  /**
   * Its copy's status could not be read: `files`, `additions`, `deletions` and `commits` are 0
   * because nothing is known, not because nothing changed. The review queue says so.
   */
  statusError: boolean;
  /** The child's folder has a remote the app may push to: a pull request can be opened. */
  canOpenPr: boolean;
  /** Commits on the lead's branch (stacked) or the base branch (independent) that the child lacks. */
  behind: number;
  checks: CheckResult;
  /** True when `checks` was recorded for an older commit than the child's tip. */
  checksStale: boolean;
  costMicrousd: number;
  /** How many queued runs start before this child's run. Null when it is not queued. */
  queueAhead: number | null;
  prUrl: string | null;
  mergedSha: string | null;
  reviewItemId: string | null;
  reportedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** One row of the `children` tool's answer. */
export interface ChildLine {
  child: string;
  agent: string;
  title: string;
  kind: ChildKind;
  state: ChildState;
  closed: boolean;
  branch: string | null;
  files: number;
  lines: number;
  behind: number;
  checks: CheckResult;
  checksStale: boolean;
  cost: string;
  pr?: string;
  note?: string;
}

/** How many closed children the lists show, newest closed first among them. */
export const CLOSED_SHOWN = 10;

export async function viewOf(ctx: Ctx, space: SpaceRef, child: Child): Promise<ChildView> {
  const { engine, workspaces } = ctx;
  const closed = isClosed(child);
  const copies = await copiesOf(ctx, space, child);
  const { childSession, leadRef, childRef } = copies;
  const thread = await getThread(space, child.childThreadId);
  const agent = thread?.agentId ? await getAgent(space, thread.agentId) : null;
  const workspace = childSession.workspaceId
    ? await getWorkspace(space, childSession.workspaceId)
    : null;
  const facts = {
    agentId: thread?.agentId ?? "",
    agentName: agent?.name ?? "",
    workspace,
    cost: await childCost(space, child.childThreadId),
    item: await getLiveReviewItem(space, child.id),
  };

  let files = 0;
  let additions = 0;
  let deletions = 0;
  let commits = 0;
  let statusError = false;
  let tip = childSession.tipSha ?? childSession.baseSha ?? null;
  if (!closed && childRef) {
    try {
      const s = await engine.sessions.status(space, childSession.id);
      if (s.status) {
        files = s.status.stat.files.length;
        additions = s.status.stat.ins;
        deletions = s.status.stat.del;
        commits = s.status.appCommits;
        tip = s.status.tipSha;
      }
    } catch (err) {
      // The numbers the chat header shows; zeros when they cannot be read, and said so.
      ctx.log.debug({ err, childId: child.id }, "could not read a child's copy for its view");
      statusError = true;
    }
  }

  let behind = 0;
  const into =
    child.kind === "stacked" ? (leadRef?.branch ?? null) : (facts.workspace?.baseBranch ?? null);
  if (!closed && childRef && into) {
    try {
      behind = (
        await workspaces.divergence({
          mirrorPath: childRef.mirrorPath,
          from: childRef.branch,
          into,
        })
      ).behind;
    } catch (err) {
      ctx.log.debug({ err, childId: child.id }, "could not count how far a child is behind");
      behind = 0;
    }
  }

  return {
    id: child.id,
    leadThreadId: child.parentThreadId,
    threadId: child.childThreadId,
    agentId: facts.agentId,
    agentName: facts.agentName,
    title: child.title,
    kind: child.kind as ChildKind,
    state: stateOf(child),
    closed,
    branch: childSession.branch ?? null,
    workspaceId: childSession.workspaceId ?? null,
    workspaceName: facts.workspace?.name ?? null,
    files,
    additions,
    deletions,
    commits,
    statusError,
    // The same rule as the session's own pull request (`requestPr` refuses without a remote).
    canOpenPr: !isScratch(child) && !!facts.workspace?.remoteUrl,
    behind,
    checks: child.checks as CheckResult,
    checksStale: child.checks !== "not_run" && child.checksSha !== tip,
    costMicrousd: Math.max(0, Math.round(facts.cost)),
    queueAhead: child.lastRunId ? engine.runs.queueAhead(child.lastRunId) : null,
    prUrl: child.prUrl ?? null,
    mergedSha: child.mergedSha ?? null,
    reviewItemId: facts.item?.id ?? null,
    reportedAt: child.reportedAt ?? null,
    createdAt: child.createdAt,
    updatedAt: child.updatedAt,
  };
}

/** The lead chat's open children and its ten most recently closed ones, oldest first. */
export async function listViews(
  ctx: Ctx,
  space: SpaceRef,
  leadThreadId: string,
): Promise<ChildView[]> {
  const all = await listChildren(space, leadThreadId);
  const closed = all
    .filter(isClosed)
    .sort((a, b) => b.closedAt!.getTime() - a.closedAt!.getTime())
    .slice(0, CLOSED_SHOWN);
  const shown = all.filter((c) => !isClosed(c) || closed.includes(c));
  const views: ChildView[] = [];
  for (const c of shown) views.push(await viewOf(ctx, space, c));
  return views;
}

/** A word for the lead about what to do with this child now. */
function noteOf(v: ChildView): string | undefined {
  switch (v.state) {
    case "queued":
      return v.queueAhead !== null && v.queueAhead > 0
        ? `waiting for a free slot (${v.queueAhead} ahead)`
        : undefined;
    case "waiting":
      return "waiting for the owner's approval";
    case "in_review":
      return "the owner is reviewing it";
    case "conflicts":
      return "a merge or sync found conflicts: finish them and call merge_child or sync_child again";
    case "done":
      return "done: its report is the result, there is nothing to merge";
    case "reported":
      // A child that reported before an unchanged copy meant `done` (it changed nothing).
      return v.files === 0 && v.commits === 0
        ? "it changed nothing: its report is the result, there is nothing to merge"
        : undefined;
    default:
      return undefined;
  }
}

export function lineOf(v: ChildView): ChildLine {
  const note = noteOf(v);
  return {
    child: v.id,
    agent: v.agentName,
    title: v.title,
    kind: v.kind,
    state: v.state,
    closed: v.closed,
    branch: v.branch,
    files: v.files,
    lines: v.additions + v.deletions,
    behind: v.behind,
    checks: v.checks,
    checksStale: v.checksStale,
    cost: formatMicrousd(v.costMicrousd),
    ...(v.prUrl ? { pr: v.prUrl } : {}),
    ...(note ? { note } : {}),
  };
}
