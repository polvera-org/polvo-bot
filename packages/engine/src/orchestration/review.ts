// The owner's review queue (design 12.5). An item is a stacked child's merge that is past a limit
// (or that the lead or the owner sent here), or an independent child's pull request to tick off.
//
// Consent: `decide` is called only by the owner's route (`POST /api/review/:id/decision`), with
// the signed-in person's id. No host tool, extension hook or listener calls it, so an agent has
// no way to approve, reject or decide an item, its own or another's. `mergeApproved` merges only
// items in state `approved`, and only this service and the owner's merge button put one there.
import type { SpaceRef } from "@polvo/kernel";
import {
  countOpenReviewItems,
  ensureCurrentSegment,
  getAgent,
  getChild,
  getReviewItem,
  getThread,
  getWorkspace,
  listChildrenInStates,
  listReviewItems,
  setReviewState,
} from "@polvo/db";
import type { ChildKind, ChildState, ReviewItem, ReviewKind, ReviewState } from "@polvo/db";

import { inSpace } from "../core/context.js";
import { EngineError } from "../core/errors.js";
import { defuse } from "../sessions/writeup.js";
import { closeChild } from "./service.js";
import type { Ctx } from "./service.js";
import { mergeApprovedLocked, moveChild } from "./merge.js";
import type { MergeOutcome } from "./merge.js";
import { viewOf } from "./views.js";
import type { ChildView } from "./views.js";

/** The fields of the shared `ReviewItemDto`, with `Date` where the DTO has an ISO string. */
export interface ReviewView {
  id: string;
  kind: ReviewKind;
  state: ReviewState;
  reasons: string[];
  files: number;
  lines: number;
  note: string | null;
  child: {
    id: string;
    threadId: string;
    title: string;
    agentId: string;
    agentName: string;
    kind: ChildKind;
    state: ChildState;
    branch: string | null;
  };
  lead: { threadId: string; agentId: string; agentName: string; title: string };
  workspaceName: string | null;
  prUrl: string | null;
  createdAt: Date;
  decidedAt: Date | null;
}

export type ReviewDecision = "approve" | "reject" | "send_back" | "done";

/**
 * Why a child waits on the owner without a review item (design 2.9, the queue's `ready_child` and
 * `child_pr`). `merge`: stacked, ended with changes. `failed`: stacked, its run failed, but it
 * changed something (a merge still takes it). `pr`: independent, ended with changes, its folder
 * has a remote and no pull request was asked for yet. `unreadable`: ended, but its copy's status
 * could not be read, so nobody knows whether it changed anything.
 */
export type ChildWait = "merge" | "failed" | "pr" | "unreadable";

export interface WaitingChild {
  view: ChildView;
  why: ChildWait;
}

export interface ReviewService {
  /** State open or approved, oldest first. */
  list(space: SpaceRef): Promise<ReviewView[]>;
  /** Open items: the dock's badge counts these plus `ready`. */
  count(space: SpaceRef): Promise<number>;
  /**
   * Stacked children that finished with changes and wait for the owner's merge or close, across
   * every lead in the space (the chat's "ready to merge into this chat"). They have no review item:
   * nothing was past a limit, the owner just has not decided yet. Oldest first.
   */
  ready(space: SpaceRef): Promise<ChildView[]>;
  /**
   * Every open child that waits on the owner's merge, pull request or close, with why: `ready`'s
   * children (`merge`) and the ones it leaves out (`failed`, `pr`, `unreadable`). Oldest first.
   */
  waiting(space: SpaceRef): Promise<WaitingChild[]>;
  /**
   * Throws `not_found`, `not_open` (the item is not open, or someone else decided first) and
   * `wrong_kind` (`done` is for pull request items, the others for merge items).
   */
  decide(
    space: SpaceRef,
    itemId: string,
    o: { decision: ReviewDecision; note?: string; by: { userId: string } },
  ): Promise<{ item: ReviewView; outcome: MergeOutcome | null }>;
}

/** Ended runs whose work is still in the child's copy (failed is not offered a merge). */
const READY_STATES = ["reported", "stopped", "done"] as const satisfies readonly ChildState[];

/** The states `waiting` reads: the ended ones, failed included. */
const WAIT_STATES = [...READY_STATES, "failed"] as const satisfies readonly ChildState[];

/**
 * The same rule as the web's `childNext(...).merge`: open, stacked, ended, and changed something
 * (unsaved files or commits of its own).
 */
export function waitsForMerge(
  v: Pick<ChildView, "closed" | "kind" | "state" | "files" | "commits">,
): boolean {
  return (
    !v.closed &&
    v.kind === "stacked" &&
    (READY_STATES as readonly ChildState[]).includes(v.state) &&
    (v.files > 0 || v.commits > 0)
  );
}

/**
 * Why the child waits on the owner, or null when it does not: closed, scratch, still working or
 * in review, changed nothing, or an independent child with nowhere to push.
 */
export function childWait(
  v: Pick<
    ChildView,
    "closed" | "kind" | "state" | "files" | "commits" | "statusError" | "canOpenPr" | "prUrl"
  >,
): ChildWait | null {
  if (v.closed || v.kind === "scratch") return null;
  // `done` is set when the run ended with an unchanged copy: nothing to merge, readable or not.
  if (!(WAIT_STATES as readonly ChildState[]).includes(v.state) || v.state === "done") return null;
  if (v.statusError) return "unreadable";
  if (v.files === 0 && v.commits === 0) return null;
  if (v.kind === "stacked") return v.state === "failed" ? "failed" : "merge";
  return v.canOpenPr && !v.prUrl ? "pr" : null;
}

const TARGET: Record<ReviewDecision, ReviewState> = {
  approve: "approved",
  reject: "rejected",
  send_back: "sent_back",
  done: "done",
};

/** The view of an item, with the names the review screen shows. */
export async function reviewViewOf(space: SpaceRef, item: ReviewItem): Promise<ReviewView> {
  return inSpace(space, async (d) => {
    const child = await getChild(d, item.childId);
    if (!child) throw new EngineError("not_found", "That review item's child is gone.");
    const childThread = await getThread(d, child.childThreadId);
    const childAgent = childThread?.agentId ? await getAgent(d, childThread.agentId) : null;
    const leadThread = await getThread(d, child.parentThreadId);
    const leadAgent = leadThread?.agentId ? await getAgent(d, leadThread.agentId) : null;
    const segment = await ensureCurrentSegment(d, child.childThreadId);
    const workspace = segment.workspaceId ? await getWorkspace(d, segment.workspaceId) : null;
    const leadName = leadAgent?.name ?? "";
    return {
      id: item.id,
      kind: item.kind as ReviewKind,
      state: item.state as ReviewState,
      reasons: [...item.reasons],
      files: item.files,
      lines: item.lines,
      note: item.note ?? null,
      child: {
        id: child.id,
        threadId: child.childThreadId,
        title: child.title,
        agentId: childThread?.agentId ?? "",
        agentName: childAgent?.name ?? "",
        kind: child.kind as ChildKind,
        state: child.state as ChildState,
        branch: segment.branch ?? null,
      },
      lead: {
        threadId: child.parentThreadId,
        agentId: leadThread?.agentId ?? "",
        agentName: leadName,
        title: leadThread
          ? leadThread.title.trim() || (leadThread.isDefault ? leadName : "New chat")
          : "",
      },
      workspaceName: workspace?.name ?? null,
      prUrl: child.prUrl ?? null,
      createdAt: item.createdAt,
      decidedAt: item.decidedAt ?? null,
    };
  });
}

export function createReviewService(ctx: Ctx): ReviewService {
  async function list(space: SpaceRef): Promise<ReviewView[]> {
    const items = await inSpace(space, (d) => listReviewItems(d));
    const out: ReviewView[] = [];
    for (const item of items) {
      try {
        out.push(await reviewViewOf(space, item));
      } catch {
        // An item whose child row is gone (cascade in flight): not shown.
      }
    }
    return out;
  }

  async function ready(space: SpaceRef): Promise<ChildView[]> {
    const rows = await inSpace(space, (d) => listChildrenInStates(d, READY_STATES));
    const out: ChildView[] = [];
    for (const row of rows) {
      if (row.closedAt || row.kind !== "stacked") continue;
      try {
        const v = await viewOf(ctx, space, row);
        if (waitsForMerge(v)) out.push(v);
      } catch {
        // A child going away while it is read: not shown.
      }
    }
    return out;
  }

  async function waiting(space: SpaceRef): Promise<WaitingChild[]> {
    const rows = await inSpace(space, (d) => listChildrenInStates(d, WAIT_STATES));
    const out: WaitingChild[] = [];
    for (const row of rows) {
      if (row.closedAt || row.kind === "scratch" || row.state === "done") continue;
      try {
        const view = await viewOf(ctx, space, row);
        const why = childWait(view);
        if (why) out.push({ view, why });
      } catch {
        // A child going away while it is read: not shown.
      }
    }
    return out;
  }

  async function decide(
    space: SpaceRef,
    itemId: string,
    o: { decision: ReviewDecision; note?: string; by: { userId: string } },
  ): Promise<{ item: ReviewView; outcome: MergeOutcome | null }> {
    const found = await inSpace(space, (d) => getReviewItem(d, itemId));
    if (!found) throw new EngineError("not_found", "That review item does not exist.");
    const forPr = o.decision === "done";
    if (forPr !== (found.kind === "pull_request"))
      throw new EngineError(
        "wrong_kind",
        forPr
          ? "Only a pull request item is ticked off with done."
          : "A pull request item is only ticked off with done.",
      );
    if (o.decision === "send_back" && !o.note?.trim())
      throw new EngineError("invalid", "A note is required to send back.");
    const child = await inSpace(space, (d) => getChild(d, found.childId));
    if (!child) throw new EngineError("not_found", "That review item's child is gone.");
    const note = o.note?.trim() || null;

    // The decision first: whoever moves the item out of `open` decides it.
    const moved = await inSpace(space, (d) =>
      setReviewState(d, itemId, TARGET[o.decision], {
        from: ["open"],
        by: o.by.userId,
        ...(o.decision === "approve" ? {} : { note }),
      }),
    );
    if (!moved) throw new EngineError("not_open", "This review item was already decided.");

    const outcome = await ctx.leadLocks.run(child.parentThreadId, async () => {
      const now = (await inSpace(space, (d) => getChild(d, child.id))) ?? child;
      switch (o.decision) {
        case "approve":
          return mergeApprovedLocked(ctx, space, now.parentThreadId, moved);
        case "reject": {
          const closed = await closeChild(ctx, space, now, {
            state: "rejected",
            by: o.by,
            message: `chore: save the work of ${defuse(now.title, { plain: true })} before the owner rejected it`,
          });
          const row = closed.ok ? closed.child : now;
          if (!closed.ok)
            ctx.log.warn({ childId: now.id, reason: closed.reason }, "a rejected child stays open");
          await ctx.reports.note(
            space,
            row,
            [
              `The owner rejected the merge of ${now.title}.`,
              note ? `The owner's note: ${note}` : null,
            ]
              .filter(Boolean)
              .join(" "),
          );
          return null;
        }
        case "send_back": {
          const row = await moveChild(space, now, "reported", ["in_review"]);
          await ctx.engine.threads.send(space, now.childThreadId, {
            text: `The owner sent your work back with this note:\n\n${note ?? ""}\n\nFix it and report again.`,
            origin: {
              kind: "delegation",
              parentRunId: now.lastRunId ?? now.spawnedByRunId ?? "host",
            },
            idempotencyKey: `orch:sendback:${moved.id}`,
          });
          await ctx.reports.note(
            space,
            row,
            `The owner sent ${now.title} back to the child with a note. You are woken when it reports.`,
          );
          return null;
        }
        case "done": {
          const closed = await closeChild(ctx, space, now, {
            state: "pr_open",
            by: o.by,
            message: `chore: save the work of ${defuse(now.title, { plain: true })}`,
          });
          if (!closed.ok)
            ctx.log.warn(
              { childId: now.id, reason: closed.reason },
              "a ticked-off child stays open",
            );
          return null;
        }
      }
    });
    const fresh = (await inSpace(space, (d) => getReviewItem(d, itemId))) ?? moved;
    return { item: await reviewViewOf(space, fresh), outcome };
  }

  return {
    list,
    count: (space) => inSpace(space, (d) => countOpenReviewItems(d)),
    ready,
    waiting,
    decide,
  };
}
