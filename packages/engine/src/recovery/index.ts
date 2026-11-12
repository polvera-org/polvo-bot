// Recovery at startup (architecture 5.5, NFR-6). No harness process survives a restart, so every
// run the database still calls queued or running is an orphan. Each gets a well-formed end to its
// log, continuing at `last_seq + 1`:
//
//   notice(restart) -> approval.resolved(cancelled) for what it was waiting on -> tool.finished
//   for calls left open -> report (stored cost, fresh diff stat) -> run.status failed / restart
//
// A harness process the engine recorded for the run and that is still alive (the host crashed
// without its supervisor killing the tree) is stopped first, after checking it is that process
// (./processes.ts).
//
// Nothing else is touched: checkouts, conversation ids and HOMEs stay, so the owner's next
// message resumes the same conversation in the same folder. Queued messages stay queued; they do
// not start by themselves. Approvals of automations stay pending and answerable.
import type { EventBus, FinalReport, Logger, SpaceRef } from "@polvo/kernel";
import {
  appendRunEvents,
  finishRun,
  getSession,
  listActiveRuns,
  listRunEvents,
  listThreads,
  recordThreadActivity,
} from "@polvo/db";
import type { Run } from "@polvo/db";
import type { Workspaces } from "@polvo/workspaces";

import type { EngineApprovals } from "../approvals/index.js";
import { inSpace } from "../core/context.js";
import type { Spaces } from "../core/context.js";
import { RunLog } from "../events/index.js";
import type { SecretRedactor } from "../redact/index.js";
import { checkoutRefOf } from "../sessions/workdir.js";
import { stopOrphanProcess } from "./processes.js";
import type { Presence } from "../threads/presence.js";

export interface RecoveryReport {
  /** Runs that were ended as `failed` / `restart`. */
  runs: string[];
  /** Approvals of those runs, now `cancelled`. */
  approvals: string[];
  /** Approvals that expired while the app was down. */
  expired: string[];
  /** Runs whose harness process group was still alive and was stopped. Absent when none. */
  processes?: string[];
}

export interface RecoveryDeps {
  spaces: Spaces;
  approvals: EngineApprovals;
  workspaces: Workspaces;
  presence: Presence;
  redactor: SecretRedactor;
  events: EventBus;
  log: Logger;
  /** Runs this process is executing: never orphans. */
  isLive(runId: string): boolean;
  /** How long a leftover harness gets between SIGTERM and SIGKILL. Default 5 s. */
  killGraceMs?: number;
}

export async function recoverSpace(d: RecoveryDeps, space: SpaceRef): Promise<RecoveryReport> {
  const rt = await d.spaces.resolve(space);
  const orphans = (await inSpace(space, (db) => listActiveRuns(db))).filter((r) => !d.isLive(r.id));
  const out: RecoveryReport = { runs: [], approvals: [], expired: [] };

  for (const run of orphans) {
    try {
      out.approvals.push(...(await endOrphan(run)));
      out.runs.push(run.id);
    } catch (err) {
      d.log.error({ runId: run.id, err: d.redactor.redactError(err) }, "could not recover a run");
    }
  }
  out.expired = (await d.approvals.sweep(space)).map((a) => a.id);

  // Presence is derived from rows, so it is recomputed rather than trusted.
  const threads = await inSpace(space, (db) =>
    listThreads(db, { limit: 500, includeArchived: true, all: true }),
  );
  for (const { thread } of threads) {
    if (thread.state !== "idle" || orphans.some((r) => r.threadId === thread.id))
      await d.presence.refresh(space, thread.id);
  }
  return out;

  /** A harness that outlived the crash is still spending: stop it, if it is certainly that one. */
  async function stopLeftover(run: Run): Promise<void> {
    if (!run.pid || !run.harnessCommand) return;
    const result = await stopOrphanProcess({
      pid: run.pid,
      command: run.harnessCommand,
      since: run.createdAt,
      graceMs: d.killGraceMs ?? 5000,
    });
    if (result === "stopped") (out.processes ??= []).push(run.id);
    if (result === "stopped" || result === "mismatch" || result === "unknown")
      d.log.warn({ runId: run.id, pid: run.pid, result }, "leftover harness process");
  }

  async function endOrphan(run: Run): Promise<string[]> {
    await stopLeftover(run).catch((err: unknown) =>
      d.log.error(
        { runId: run.id, err: d.redactor.redactError(err) },
        "could not stop a leftover harness",
      ),
    );
    const { session, stored } = await inSpace(space, async (db) => ({
      session: await getSession(db, run.sessionId),
      stored: await listRunEvents(db, run.id),
    }));
    const open = new Map<string, string>();
    for (const e of stored) {
      const data = e.data as { toolCallId?: unknown; name?: unknown };
      if (typeof data.toolCallId !== "string") continue;
      if (e.type === "tool.started")
        open.set(data.toolCallId, typeof data.name === "string" ? data.name : "tool");
      else if (e.type === "tool.finished") open.delete(data.toolCallId);
    }
    const lastSeq = Math.max(run.lastSeq, stored.at(-1)?.seq ?? 0);
    const log = new RunLog({
      runId: run.id,
      redactor: d.redactor,
      lastSeq,
      coalesceMs: 0,
      store: (rows) => inSpace(space, (db) => appendRunEvents(db, run.id, rows)),
      // Nobody is subscribed to a dead run's live feed; readers get the rows.
      publish: () => undefined,
    });
    log.adoptOpenTools(open);
    if (lastSeq === 0) log.append({ type: "run.status", status: "queued" });

    const branch = session?.branch ?? null;
    log.append({
      type: "notice",
      code: "restart",
      message: branch
        ? `The app restarted while this run was active. Your work is kept on branch ${branch}.`
        : "The app restarted while this run was active. Files in the working folder are kept.",
    });
    const cancelled = await d.approvals.cancelForRuns(space, [run.id]);
    for (const a of cancelled)
      log.append({ type: "approval.resolved", approvalId: a.id, status: "cancelled" });

    const files: FinalReport["files"] = [];
    let additions = 0;
    let deletions = 0;
    const ref = session ? checkoutRefOf(d.spaces, rt, session) : null;
    if (ref) {
      try {
        const st = await d.workspaces.status(ref);
        for (const f of st.stat.files)
          files.push({
            path: f.path,
            status: f.status === "A" ? "added" : f.status === "D" ? "deleted" : "modified",
            additions: f.ins,
            deletions: f.del,
            hidden: f.hidden,
          });
        additions = st.stat.ins;
        deletions = st.stat.del;
      } catch (err) {
        d.log.warn(
          { runId: run.id, err: d.redactor.redactError(err) },
          "no diff stat for a recovered run",
        );
      }
    }
    const error = "The app restarted while this run was active.";
    const report: FinalReport = {
      state: "failed",
      endReason: "restart",
      summary: error,
      files,
      additions,
      deletions,
      costMicrousd: run.costMicrousd + run.toolCostMicrousd + run.delegatedCostMicrousd,
      estimated: run.costEstimated,
      turns: run.turns,
      durationMs: run.startedAt ? Math.max(0, Date.now() - run.startedAt.getTime()) : 0,
    };
    log.finish(report, { type: "run.status", status: "failed", endReason: "restart", error });
    await log.flush();
    await inSpace(space, async (db) => {
      await finishRun(db, run.id, {
        status: "failed",
        endReason: "restart",
        errorMessage: error,
        report,
      });
      if (run.threadId)
        await recordThreadActivity(db, run.threadId, { preview: error, unread: true });
    });
    d.events.emit("run.finished", {
      spaceId: space.id,
      sessionId: run.sessionId,
      threadId: run.threadId,
      runId: run.id,
      state: "failed",
      endReason: "restart",
    });
    return cancelled.map((a) => a.id);
  }
}

export { inspectProcess, parseElapsed, stopOrphanProcess } from "./processes.js";
export type { OrphanProcessResult, ProcessInfo } from "./processes.js";
