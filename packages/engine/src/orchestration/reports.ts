// Reports and delivery (design 2.3, 11.5). A child's news is stored on its row; the lead hears it
// only when its chat is idle, in one host message per batch, with an idempotency key made from
// the batch. A report or note stored while a delivery is under way stays undelivered and goes in
// the next message (review B2: `markChildrenDelivered` compares `reported_at`).
import { createHash } from "node:crypto";

import type { SpaceRef } from "@polvo/kernel";
import {
  getActiveRun,
  getAgent,
  getCurrentSegment,
  getThread,
  listUndeliveredChildren,
  markChildrenDelivered,
  setChildState,
  storeChildReport,
} from "@polvo/db";
import type { Child, Message } from "@polvo/db";

import { inSpace } from "../core/context.js";
import { clip, sleep } from "../core/util.js";
import { reportMessage, reportText } from "./prompts.js";
import type { ReportEntry } from "./prompts.js";
import { BUSY, changedNothing, stateAfter, stateOf } from "./service.js";
import type { Ctx, Reports } from "./service.js";

/** The longest report summary a `child_note` card entry carries. */
export const CARD_SUMMARY_CHARS = 600;

const REPORT_KEY_PREFIX = "orch:report:";

/** The idempotency key of one batch: the rows and the exact report each one was read with. */
export function batchKey(rows: Pick<Child, "id" | "reportedAt">[]): string {
  const flat = [...rows]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((r) => `${r.id}@${r.reportedAt?.toISOString() ?? ""}`)
    .join(",");
  return `${REPORT_KEY_PREFIX}${createHash("sha256").update(flat).digest("hex").slice(0, 32)}`;
}

/**
 * A waiting message this module wrote: a host message with a report batch's key or a `child_note`
 * card. Another host feature's waiting message does not start by itself after a restart (review m11).
 */
export function isReportMessage(
  m: Pick<Message, "authorKind" | "idempotencyKey" | "card">,
): boolean {
  if (m.authorKind !== "system") return false;
  if (m.idempotencyKey?.startsWith(`run:${REPORT_KEY_PREFIX}`)) return true;
  return (m.card as { kind?: unknown } | null)?.kind === "child_note";
}

function realTimer(fn: () => void, ms: number): { cancel(): void } {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return { cancel: () => clearTimeout(t) };
}

export function createReports(ctx: Ctx): Reports {
  const { engine, deps, flushLocks, log } = ctx;
  const timers = new Map<string, { cancel(): void }>();
  const startTimer = ctx.config.timer ?? realTimer;
  let delivering = 0;
  let disposed = false;

  const cut = (text: string) => clip(deps.redactor.redact(text), ctx.config.reportMaxChars);

  async function stored(space: SpaceRef, child: Child, run: Parameters<Reports["stored"]>[2]) {
    // A child that answered without changing its copy has nothing to merge: `done`, like a
    // scratch child. Read only when it matters (a busy child whose run succeeded).
    const unchanged =
      run.outcome.state === "succeeded" &&
      BUSY.includes(stateOf(child)) &&
      (await changedNothing(ctx, space, child));
    const to = stateAfter(run, child, { unchanged });
    // Only a busy child reports: one that was stopped by its lead, or closed, has nothing to say.
    const moved = await inSpace(space, (d) => setChildState(d, child.id, to, { from: BUSY }));
    const quiet = ctx.stopping.delete(child.childThreadId);
    if (!moved || quiet) return;
    await inSpace(space, (d) => storeChildReport(d, child.id, cut(reportText(run.outcome))));
    schedule(space, child.parentThreadId);
  }

  async function note(space: SpaceRef, child: Child, text: string) {
    await inSpace(space, (d) => storeChildReport(d, child.id, cut(text), { append: true }));
    schedule(space, child.parentThreadId);
  }

  function schedule(space: SpaceRef, leadThreadId: string): void {
    if (disposed || timers.has(leadThreadId)) return;
    const timer = startTimer(() => {
      timers.delete(leadThreadId);
      ctx.tasks.spawn(
        () => flush(space, leadThreadId),
        (err) => log.error({ err: deps.redactor.redactError(err) }, "a report delivery failed"),
      );
    }, ctx.config.reportBatchMs);
    timers.set(leadThreadId, timer);
  }

  function flush(space: SpaceRef, leadThreadId: string): Promise<void> {
    delivering += 1;
    return flushLocks
      .run(leadThreadId, () => deliver(space, leadThreadId))
      .finally(() => {
        delivering -= 1;
      });
  }

  async function deliver(space: SpaceRef, leadThreadId: string): Promise<void> {
    // 1. Approved merges first (`merge-review`).
    await ctx
      .mergeApproved(space, leadThreadId)
      .catch((err: unknown) =>
        log.error({ leadThreadId, err: deps.redactor.redactError(err) }, "approved merges failed"),
      );

    // 2. A lead chat that cannot take a message.
    const lead = await inSpace(space, async (d) => {
      const thread = await getThread(d, leadThreadId);
      const agent = thread?.agentId ? await getAgent(d, thread.agentId) : null;
      const segment = thread ? await getCurrentSegment(d, leadThreadId) : null;
      const active = segment ? await getActiveRun(d, segment.id) : null;
      return { thread, agent, segment, active };
    });
    if (!lead.thread || lead.thread.archivedAt || !lead.agent || lead.agent.deletedAt) return;

    // 3. Busy: the lead's own `onIdle` comes back here.
    if (lead.active || (lead.segment && engine.runs.isActive(lead.segment.id))) return;
    if (engine.threads.isCompacting(leadThreadId)) return;

    // 4. A report message that waited in the lead's queue when the process died. Only that one
    // starts: an owner's waiting message does not start by itself after a restart (design 2.4).
    const waiting = await engine.threads.queued(space, leadThreadId);
    const leftover = waiting.find(isReportMessage);
    if (leftover) {
      await engine.threads.sendQueued(space, leadThreadId, { messageId: leftover.id });
      return;
    }

    // 5. What is waiting for the lead.
    const rows = await inSpace(space, (d) => listUndeliveredChildren(d, leadThreadId));
    if (rows.length === 0) return;

    // 6. The text the lead's model reads, and the card the web draws.
    const named = await inSpace(space, async (d) => {
      const out: { row: Child; agentId: string; agentName: string }[] = [];
      for (const row of rows) {
        const thread = await getThread(d, row.childThreadId);
        const agent = thread?.agentId ? await getAgent(d, thread.agentId) : null;
        out.push({ row, agentId: thread?.agentId ?? "", agentName: agent?.name ?? "an agent" });
      }
      return out;
    });
    const entries: ReportEntry[] = named.map(({ row, agentName }) => ({
      id: row.id,
      title: row.title,
      agentName,
      state: stateOf(row),
      report: row.report ?? "",
    }));
    const card = {
      kind: "child_note",
      entries: named.map(({ row, agentId }) => ({
        childId: row.id,
        childThreadId: row.childThreadId,
        agentId,
        title: row.title,
        state: stateOf(row),
        summary: (row.report ?? "").slice(0, CARD_SUMMARY_CHARS),
      })),
    };
    const first = rows[0]!;

    // 7. One message for the batch. A repeat of the same batch (a crash before step 8) finds the
    // run or the waiting message of the first try instead of writing a second one.
    try {
      await engine.threads.send(space, leadThreadId, {
        text: reportMessage(entries),
        card,
        origin: {
          kind: "delegation",
          parentRunId: first.lastRunId ?? first.spawnedByRunId ?? "host",
        },
        idempotencyKey: batchKey(rows),
      });
    } catch (err) {
      log.warn(
        { leadThreadId, err: deps.redactor.redactError(err) },
        "children's reports could not be delivered yet",
      );
      return;
    }

    // 8. Marked delivered whether the message started a run or waits: it is stored either way. A
    // row whose report changed since step 5 is not marked, and goes in the next batch.
    const marked = await inSpace(space, (d) =>
      markChildrenDelivered(
        d,
        rows.map((r) => ({ id: r.id, reportedAt: r.reportedAt! })),
      ),
    );
    if (marked.length < rows.length) schedule(space, leadThreadId);
  }

  return {
    stored,
    note,
    schedule,
    flush,
    async idle() {
      while (timers.size > 0 || delivering > 0 || ctx.tasks.size > 0) {
        await ctx.tasks.idle();
        if (timers.size > 0 || delivering > 0) await sleep(10);
      }
    },
    dispose() {
      disposed = true;
      for (const t of timers.values()) t.cancel();
      timers.clear();
    },
  };
}
