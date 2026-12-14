// What ends an independent child's pull request on GitHub (#499): merged or closed, whoever opened
// it. Before, a pull request Polvo opened waited for the owner's tick even after GitHub's merge
// queue merged it, so the child and its review item stayed "open" for good.
import type { SpaceRef } from "@polvo/kernel";
import { getLiveReviewItem, setChildState, setReviewState } from "@polvo/db";
import type { Child, ChildState } from "@polvo/db";

import { defuse } from "../sessions/writeup.js";
import { closeChild } from "./service.js";
import type { Ctx } from "./service.js";

/** How a pull request ended on GitHub. */
export type PullEnd = "merged" | "closed";

/**
 * States a child waits in while its pull request is out: `pr_open`, or `in_review` while new
 * commits (or a pull request that landed at once) wait on its proposal.
 */
export const PULL_OUT_STATES: readonly ChildState[] = ["pr_open", "in_review"];

/**
 * Ends the child's pull request: merged closes the child (its copy goes, its branch stays, as the
 * owner's tick did); closed without merging gives it back to its lead (`reported`, still open).
 * Either way its pull request item is resolved: nothing is left to tick off. Only from `from`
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
  let row: Child;
  if (end === "merged") {
    const rt = await ctx.spaces.resolve(space);
    const closed = await closeChild(ctx, space, child, {
      state: "pr_open",
      by: { userId: rt.owner.userId },
      message: `chore: save the work of ${defuse(child.title, { plain: true })}`,
    });
    if (!closed.ok) {
      ctx.log.warn(
        { childId: child.id, reason: closed.reason },
        "a child whose pull request is merged stays open",
      );
      return null;
    }
    row = closed.child;
  } else {
    const moved = await setChildState(space, child.id, "reported", { from });
    if (!moved) return null;
    row = moved;
  }
  const item = await getLiveReviewItem(space, child.id, "pull_request");
  if (item)
    await setReviewState(space, item.id, "done", {
      from: ["open"],
      note:
        end === "merged"
          ? "Its pull request is merged."
          : "Its pull request was closed without being merged.",
    });
  return row;
}
