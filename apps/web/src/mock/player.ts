import {
  isTerminalRunState,
  type ApprovalDto,
  type ApprovalOutcome,
  type RunEvent,
  type RunEventBody,
} from "@polvo/shared";

import type { MockDb } from "./store";
import { T, type EventRow, type PlaybackRow, type RunRow, type SessionRow } from "./types";

/**
 * One scripted event. `delay` is ms after the previous step (scaled by `pace`). A step with
 * `branch` is an approval request: playback pauses until the owner decides (or the approval
 * expires), then continues with the chosen branch.
 */
export interface Step {
  delay: number;
  body: RunEventBody;
  branch?: { approve: Step[]; deny: Step[] };
  /** Approval steps: how long the card waits before it expires. Real ms, not paced. */
  expiresInMs?: number;
}

export type RunListener = (e: RunEvent) => void;

export interface RunPlayerOptions {
  /**
   * Delay multiplier: 1 = realistic pacing. 0 = no pacing (tests): a run plays in one tick after
   * it starts, pausing only where the script waits for an approval.
   */
  pace?: number;
  now?: () => string;
}

/** Approvals live in their own table (they are a resource of their own in the API). */
export const APPROVALS = "approvals";
export type ApprovalRow = ApprovalDto & { spaceId: string };

/** How long an approval waits when the script does not say (CHAT-20). */
export const APPROVAL_TTL_MS = 15 * 60_000;

/**
 * Plays scripted run-event streams into the store, as the real host would: each event is
 * numbered, stamped and appended to the run's log (so SSE can replay from any seq), run, session
 * and approval rows follow the events, and live subscribers get it. Pending steps are stored, so
 * a run interrupted by a reload resumes when the mock server starts again.
 */
export class RunPlayer {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly expiries = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly listeners = new Map<string, Set<RunListener>>();
  private readonly pace: number;
  private readonly now: () => string;
  /** Called after a run's terminal event. The chat domain uses it to send the next queued message. */
  onTerminal: ((run: RunRow) => void) | null = null;

  constructor(
    private readonly db: MockDb,
    opts: RunPlayerOptions = {},
  ) {
    this.pace = opts.pace ?? 1;
    this.now = opts.now ?? (() => new Date().toISOString());
  }

  /** Queue a run's script and start playing it. */
  start(spaceId: string, runId: string, steps: Step[]): void {
    this.db.table<PlaybackRow>(T.playback).insert({ id: runId, spaceId, steps, awaiting: null });
    this.schedule(runId);
  }

  /** Pick up runs left mid-way (after a reload). Paused approvals stay paused, with their clock. */
  resumeAll(): void {
    for (const p of this.db.table<PlaybackRow>(T.playback).all()) {
      if (!p.awaiting) this.schedule(p.id);
      else this.armExpiry(p.id, p.awaiting.approvalId);
    }
  }

  isAwaiting(runId: string, approvalId: string): boolean {
    return this.db.table<PlaybackRow>(T.playback).get(runId)?.awaiting?.approvalId === approvalId;
  }

  /** Owner answered an approval: resolve it and continue with the matching branch. */
  decide(runId: string, approvalId: string, decision: "approve" | "deny"): boolean {
    return this.resolve(runId, approvalId, decision === "approve" ? "approved" : "denied");
  }

  /** Nobody answered in time: the agent is told no, and carries on. */
  expire(runId: string, approvalId: string): boolean {
    return this.resolve(runId, approvalId, "expired");
  }

  /** Stop a run: close what is open, cancel a pending approval, report, finish as cancelled. */
  cancel(runId: string): boolean {
    const run = this.db.table<RunRow>(T.runs).get(runId);
    if (!run || isTerminalRunState(run.status)) return false;
    this.clear(runId);
    const p = this.db.table<PlaybackRow>(T.playback).get(runId);
    this.db.table<PlaybackRow>(T.playback).remove(runId);
    if (p?.awaiting) {
      this.clearExpiry(p.awaiting.approvalId);
      this.emit(run.spaceId, runId, {
        type: "approval.resolved",
        approvalId: p.awaiting.approvalId,
        status: "cancelled",
      });
    }
    const events = this.eventsAfter(runId, 0);
    // Every tool that started gets its end before the run does.
    const open = new Map<string, string>();
    for (const e of events) {
      if (e.type === "tool.started") open.set(e.toolCallId, e.name);
      if (e.type === "tool.finished") open.delete(e.toolCallId);
    }
    for (const [toolCallId, name] of open)
      this.emit(run.spaceId, runId, {
        type: "tool.finished",
        toolCallId,
        name,
        ok: false,
        error: "Stopped",
      });
    const usage = [...events].reverse().find((e) => e.type === "usage");
    const started = run.startedAt ? Date.parse(run.startedAt) : Date.parse(this.now());
    this.emit(run.spaceId, runId, {
      type: "report",
      report: {
        state: "cancelled",
        endReason: "user",
        summary: "Stopped before it was done. What was changed so far is kept.",
        files: [],
        additions: 0,
        deletions: 0,
        costMicrousd: usage?.type === "usage" ? usage.costMicrousd : 0,
        estimated: usage?.type === "usage" ? usage.estimated : true,
        turns: usage?.type === "usage" ? usage.turns : 0,
        durationMs: Math.max(0, Date.parse(this.now()) - started),
      },
    });
    this.emit(run.spaceId, runId, { type: "run.status", status: "cancelled", endReason: "user" });
    return true;
  }

  subscribe(runId: string, fn: RunListener): () => void {
    let set = this.listeners.get(runId);
    if (!set) {
      set = new Set();
      this.listeners.set(runId, set);
    }
    set.add(fn);
    return () => set.delete(fn);
  }

  /** Events of a run with seq > after, in order. */
  eventsAfter(runId: string, after: number): RunEvent[] {
    return this.db
      .table<EventRow>(T.events)
      .where((r) => r.event.runId === runId && r.event.seq > after)
      .map((r) => r.event)
      .sort((a, b) => a.seq - b.seq);
  }

  /** Stop every timer (tests, server dispose, reset). */
  stopAll(): void {
    for (const id of [...this.timers.keys()]) this.clear(id);
    for (const id of [...this.expiries.keys()]) this.clearExpiry(id);
    this.listeners.clear();
  }

  /** Append one event and apply its side effects. Exposed for domains that emit directly. */
  emit(spaceId: string, runId: string, body: RunEventBody): RunEvent | undefined {
    const runs = this.db.table<RunRow>(T.runs);
    const run = runs.get(runId);
    if (!run) return undefined;
    const seq = run.lastSeq + 1;
    const now = this.now();
    const event: RunEvent = { runId, seq, at: now, ...body };
    this.db.table<EventRow>(T.events).insert({ id: `${runId}:${seq}`, spaceId, event });

    const patch: Partial<RunRow> = { lastSeq: seq };
    let sessionStatus: SessionRow["status"] | undefined;
    switch (body.type) {
      case "run.status":
        patch.status = body.status;
        if (body.status === "running" && !run.startedAt) patch.startedAt = now;
        if (isTerminalRunState(body.status)) {
          patch.finishedAt = now;
          patch.endReason = body.endReason ?? null;
          if (body.error) patch.error = body.error;
          sessionStatus = body.status === "failed" ? "error" : "idle";
        } else {
          sessionStatus = "running";
        }
        break;
      case "usage.request":
        break;
      case "usage":
        patch.costUsd = body.costMicrousd / 1_000_000;
        break;
      case "approval.requested":
        sessionStatus = "awaiting_approval";
        break;
      case "approval.resolved":
        sessionStatus = "running";
        break;
      default:
        break;
    }
    const updated = runs.update(runId, patch) ?? run;

    const sessions = this.db.table<SessionRow>(T.sessions);
    const session = sessions.get(run.sessionId);
    if (session) {
      const sPatch: Partial<SessionRow> = { updatedAt: now };
      if (sessionStatus && session.status !== "archived") sPatch.status = sessionStatus;
      if (body.type === "report" && body.report.files.length > 0) sPatch.changes = "uncommitted";
      sessions.update(session.id, sPatch);
    }

    const approvals = this.db.table<ApprovalRow>(APPROVALS);
    if (body.type === "approval.requested") {
      approvals.insert({
        id: body.approvalId,
        spaceId,
        kind: "tool",
        status: "pending",
        action: body.action,
        summary: body.summary,
        details: body.details ?? [],
        runId,
        sessionId: run.sessionId,
        threadId: session?.threadId ?? null,
        requestedAt: now,
        expiresAt: body.expiresAt,
        decidedAt: null,
      });
    }
    if (body.type === "approval.resolved") {
      approvals.update(body.approvalId, { status: body.status, decidedAt: now });
    }

    for (const fn of this.listeners.get(runId) ?? []) fn(event);
    if (body.type === "run.status" && isTerminalRunState(body.status)) this.onTerminal?.(updated);
    return event;
  }

  private resolve(runId: string, approvalId: string, status: ApprovalOutcome): boolean {
    const table = this.db.table<PlaybackRow>(T.playback);
    const p = table.get(runId);
    if (!p?.awaiting || p.awaiting.approvalId !== approvalId) return false;
    this.clearExpiry(approvalId);
    const next = p.awaiting.branch[status === "approved" ? "approve" : "deny"];
    table.update(runId, { awaiting: null, steps: [...next, ...p.steps] });
    this.emit(p.spaceId, runId, { type: "approval.resolved", approvalId, status, via: "app" });
    this.schedule(runId);
    return true;
  }

  private armExpiry(runId: string, approvalId: string): void {
    this.clearExpiry(approvalId);
    const approval = this.db.table<ApprovalRow>(APPROVALS).get(approvalId);
    if (!approval) return;
    const wait = Date.parse(approval.expiresAt) - Date.parse(this.now());
    // setTimeout tops out near 24 days; an approval never waits that long.
    const timer = setTimeout(
      () => {
        this.expiries.delete(approvalId);
        this.expire(runId, approvalId);
      },
      Math.max(0, Math.min(wait, 2 ** 31 - 1)),
    );
    // Under Node (tests) a waiting approval must not keep the process alive.
    (timer as { unref?: () => void }).unref?.();
    this.expiries.set(approvalId, timer);
  }

  private clearExpiry(approvalId: string): void {
    const t = this.expiries.get(approvalId);
    if (t) clearTimeout(t);
    this.expiries.delete(approvalId);
  }

  private schedule(runId: string): void {
    if (this.timers.has(runId)) return;
    const p = this.db.table<PlaybackRow>(T.playback).get(runId);
    const step = p?.steps[0];
    if (!p || !step) {
      if (p) this.db.table<PlaybackRow>(T.playback).remove(runId);
      return;
    }
    const timer = setTimeout(() => {
      this.timers.delete(runId);
      this.play(runId);
    }, step.delay * this.pace);
    this.timers.set(runId, timer);
  }

  private play(runId: string): void {
    const table = this.db.table<PlaybackRow>(T.playback);
    for (;;) {
      const p = table.get(runId);
      const step = p?.steps[0];
      if (!p || !step) return;
      const rest = p.steps.slice(1);
      if (step.branch && step.body.type === "approval.requested") {
        table.update(runId, {
          steps: rest,
          awaiting: { approvalId: step.body.approvalId, branch: step.branch },
        });
        const expiresAt = new Date(
          Date.parse(this.now()) + (step.expiresInMs ?? APPROVAL_TTL_MS),
        ).toISOString();
        this.emit(p.spaceId, runId, { ...step.body, expiresAt });
        this.armExpiry(runId, step.body.approvalId);
        return;
      }
      table.update(runId, { steps: rest });
      this.emit(p.spaceId, runId, step.body);
      if (step.body.type === "run.status" && isTerminalRunState(step.body.status)) {
        table.remove(runId);
        return;
      }
      if (this.pace !== 0) {
        this.schedule(runId);
        return;
      }
      // No pacing at all (tests): the script plays on in this same tick, until it ends or stops
      // at an approval. One timer per run instead of one per event, so a busy machine cannot
      // stretch a run, and whoever is watching redraws once instead of once per word.
    }
  }

  private clear(runId: string): void {
    const t = this.timers.get(runId);
    if (t) clearTimeout(t);
    this.timers.delete(runId);
  }
}
