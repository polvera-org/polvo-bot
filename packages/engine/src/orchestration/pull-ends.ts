// What ends an independent child's pull request on GitHub (#499): merged or closed, whoever opened
// it. Before, a pull request Polvo opened waited for the owner's tick even after GitHub's merge
// queue merged it, so the child and its review item stayed "open" for good.
import type { SpaceRef } from "@polvo/kernel";
import { getLiveReviewItem, setChildState, setReviewState } from "@polvo/db";
import type { Child, ChildState, ReviewItem } from "@polvo/db";

import { defuse } from "../sessions/writeup.js";
import { closeChild } from "./service.js";
import type { Ctx } from "./service.js";

/** How a pull request ended on GitHub. */
export type PullEnd = "merged" | "closed";

/**
 * States a child waits in while its pull request is out: `pr_open`, or `in_review` while new
 * commits (or a pull request that landed at once) wait on the owner's decision in the review queue.
 */
export const PULL_OUT_STATES: readonly ChildState[] = ["pr_open", "in_review"];

const ENDED_NOTE: Record<PullEnd, string> = {
  merged: "Its pull request is merged.",
  closed: "Its pull request was closed without being merged.",
};

/** Resolves the child's live pull request item, if any: nothing is left to tick off. */
async function resolvePullItem(
  space: SpaceRef,
  childId: string,
  end: PullEnd,
): Promise<ReviewItem | null> {
  const item = await getLiveReviewItem(space, childId, "pull_request");
  if (!item) return null;
  return setReviewState(space, item.id, "done", { from: ["open"], note: ENDED_NOTE[end] });
}

/** Puts back an item `resolvePullItem` resolved, when the child it was for did not end after all. */
async function reopen(space: SpaceRef, item: ReviewItem | null): Promise<void> {
  if (item) await setReviewState(space, item.id, "open", { from: ["done"], note: null });
}

/**
 * Ends the child's pull request: merged closes the child (its copy goes, its branch stays, as the
 * owner's tick did); closed without merging gives it back to its lead (`reported`, still open).
 * Its pull request item is resolved FIRST, so a closed child never shows a live item: when the
 * child then does not move (busy, or its state moved meanwhile), the item is put back, and when
 * resolving throws, the child is still open and the next read tries again. Only from `from`
 * (`pr_open` by default); anything else is left alone. Returns the child as it is now, or null
 * when nothing moved. Call inside `leadLocks`, then `eventLocks`, of the child.
 */
export async function endChildPull(
  ctx: Ctx,
  space: SpaceRef,
  child: Child,
  end: PullEnd,
  o: { from?: readonly ChildState[] } = {},
): Promise<Child | null> {
  const from = o.from ?? ["pr_open"];
  if (!from.includes(child.state as ChildState)) return null;
  const item = await resolvePullItem(space, child.id, end);
  if (end === "closed") {
    const moved = await setChildState(space, child.id, "reported", { from });
    if (!moved) await reopen(space, item);
    return moved;
  }
  const rt = await ctx.spaces.resolve(space);
  const closed = await closeChild(ctx, space, child, {
    state: "pr_open",
    by: { userId: rt.owner.userId },
    message: `chore: save the work of ${defuse(child.title, { plain: true })}`,
  });
  if (closed.ok) return closed.child;
  ctx.log.warn(
    { childId: child.id, reason: closed.reason },
    "a child whose pull request is merged stays open",
  );
  await reopen(space, item);
  return null;
}

/**
 * A closed child keeps no live pull request item: one left from before #499 (or by a crash between
 * two writes) is resolved on the next read of its pull request. Returns whether one was.
 */
export async function settleClosedChild(
  space: SpaceRef,
  child: Child,
  end: PullEnd,
): Promise<boolean> {
  return (await resolvePullItem(space, child.id, end)) !== null;
}
