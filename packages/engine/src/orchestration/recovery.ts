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

import { inSpace } from "../core/context.js";
import { checkoutRefOf } from "../sessions/workdir.js";
import { RESTART_BEFORE_TASK, RESTART_REPORT, RESTART_REPORT_SCRATCH } from "./prompts.js";
import { BUSY, isScratch } from "./service.js";
import type { Ctx } from "./service.js";

export interface OrchestrationRecovery {
  /** Children that were working: now `failed`, with a restart report for their lead. */
  failed: string[];
  /** Child chats a crash inside `spawn` left without a row: archived. */
  orphans: string[];
}

export async function recoverSpace(ctx: Ctx, space: SpaceRef): Promise<OrchestrationRecovery> {
  const { log, deps } = ctx;
  const failed: string[] = [];
  const orphans: string[] = [];

  // Busy children: the run that made them busy died with the process.
  const busy = await inSpace(space, (d) => listChildrenInStates(d, BUSY_CHILD_STATES));
  for (const child of busy) {
    const moved = await inSpace(space, (d) => setChildState(d, child.id, "failed", { from: BUSY }));
    if (!moved) continue;
    // A scratch child has no copy to look in: what it did so far is in its chat.
    const text = !child.lastRunId
      ? RESTART_BEFORE_TASK
      : isScratch(child)
        ? RESTART_REPORT_SCRATCH
        : RESTART_REPORT;
    await inSpace(space, (d) => storeChildReport(d, child.id, text, { append: true }));
    failed.push(child.id);
  }

  // Child chats with no row: `spawn` never returned, so no lead is told. A scratch one has no
  // copy (`checkoutRefOf` is null for a session with no folder): it is only archived.
  const rt = await ctx.spaces.resolve(space);
  for (const thread of await inSpace(space, (d) => listOrphanChildThreads(d))) {
    const segment = await inSpace(space, (d) => getCurrentSegment(d, thread.id));
    const ref = segment ? checkoutRefOf(ctx.spaces, rt, segment) : null;
    if (segment && ref) {
      try {
        await ctx.workspaces.removeChild(ref, { keepBranch: true });
        await inSpace(space, (d) => updateSession(d, segment.id, { checkoutPath: null }));
      } catch (err) {
        log.warn(
          { threadId: thread.id, err: deps.redactor.redactError(err) },
          "could not remove the copy of an orphan child chat",
        );
      }
    }
    // Directly: the engine's recovery has not ended the dead runs yet, so `threads.archive`
    // would still see one active.
    await inSpace(space, (d) => setThreadArchived(d, thread.id, true));
    orphans.push(thread.id);
  }
  if (failed.length || orphans.length)
    log.info(
      { spaceId: space.id, failed: failed.length, orphans: orphans.length },
      "children recovered",
    );
  return { failed, orphans };
}

/** Every lead gets what is waiting for it (reports, a report message left in its queue). */
export async function spaceOpened(ctx: Ctx, space: SpaceRef): Promise<void> {
  const leads = await inSpace(space, (d) => listLeadThreadIds(d));
  for (const leadThreadId of leads) {
    await ctx.reports
      .flush(space, leadThreadId)
      .catch((err: unknown) =>
        ctx.log.error(
          { leadThreadId, err: ctx.deps.redactor.redactError(err) },
          "could not deliver children's reports at start-up",
        ),
      );
  }
}
