// After a restart (design 2.4, 11.6). `recoverSpace` runs before the engine's own recovery (the
// interrupted runs still look active then); `spaceOpened` runs after it, when they are ended.
import type { SpaceRef } from "@polvo/kernel";
import {
  BUSY_CHILD_STATES,
  getCurrentSegment,
  listChildrenInStates,
  listLeadThreadIds,
  listOrphanChildThreads,
  setChildState,
  setThreadArchived,
  storeChildReport,
  updateSession,
} from "@polvo/db";

import { checkoutRefOf } from "../sessions/workdir.js";
import { LINK_FROM, linkChildPull } from "./merge.js";
import { RESTART_BEFORE_TASK, RESTART_REPORT, RESTART_REPORT_SCRATCH } from "./prompts.js";
import { BUSY, isClosed, isScratch } from "./service.js";
import type { Ctx } from "./service.js";

export interface OrchestrationRecovery {
  /** Children that were working: now `failed`, with a restart report for their lead. */
  failed: string[];
  /** Child chats a crash inside `spawn` left without a row: archived. */
  orphans: string[];
}

export async function recoverSpace(ctx: Ctx, space: SpaceRef): Promise<OrchestrationRecovery> {
  const { log } = ctx;
  const failed: string[] = [];
  const orphans: string[] = [];

  // Busy children: the run that made them busy died with the process.
  const busy = await listChildrenInStates(space, BUSY_CHILD_STATES);
  for (const child of busy) {
    const moved = await setChildState(space, child.id, "failed", { from: BUSY });
    if (!moved) continue;
    // A scratch child has no copy to look in: what it did so far is in its chat.
    const text = !child.lastRunId
      ? RESTART_BEFORE_TASK
      : isScratch(child)
        ? RESTART_REPORT_SCRATCH
        : RESTART_REPORT;
    await storeChildReport(space, child.id, text, { append: true });
    failed.push(child.id);
  }

  // Child chats with no row: `spawn` never returned, so no lead is told. A scratch one has no
  // copy (`checkoutRefOf` is null for a session with no folder): it is only archived.
  const rt = await ctx.spaces.resolve(space);
  for (const thread of await listOrphanChildThreads(space)) {
    const segment = await getCurrentSegment(space, thread.id);
    const ref = segment ? checkoutRefOf(ctx.spaces, rt, segment) : null;
    if (segment && ref) {
      try {
        await ctx.workspaces.removeChild(ref, { keepBranch: true });
        await updateSession(space, segment.id, { checkoutPath: null });
      } catch (err) {
        log.warn({ threadId: thread.id, err }, "could not remove the copy of an orphan child chat");
      }
    }
    // Directly: the engine's recovery has not ended the dead runs yet, so `threads.archive`
    // would still see one active.
    await setThreadArchived(space, thread.id, true);
    orphans.push(thread.id);
  }
  if (failed.length || orphans.length)
    log.info(
      { spaceId: space.id, failed: failed.length, orphans: orphans.length },
      "children recovered",
    );
  return { failed, orphans };
}

/**
 * Independent children that opened their pull request themselves get it linked (and closed when
 * it is merged: the watcher never reads a merged row again), then every lead gets what is waiting
 * for it (reports, a report message left in its queue).
 */
export async function spaceOpened(ctx: Ctx, space: SpaceRef): Promise<void> {
  for (const child of await listChildrenInStates(space, [...LINK_FROM, "pr_open"])) {
    if (isClosed(child) || child.kind !== "independent") continue;
    await (async () => {
      const segment = await getCurrentSegment(space, child.childThreadId);
      if (segment) await linkChildPull(ctx, space, segment.id);
    })().catch((err: unknown) =>
      ctx.log.error(
        { childId: child.id, err },
        "could not link a child's pull request at start-up",
      ),
    );
  }
  const leads = await listLeadThreadIds(space);
  for (const leadThreadId of leads) {
    await ctx.reports
      .flush(space, leadThreadId)
      .catch((err: unknown) =>
        ctx.log.error({ leadThreadId, err }, "could not deliver children's reports at start-up"),
      );
  }
}
