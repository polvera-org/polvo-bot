// Approvals (architecture 7.3). The row is the truth: bound to the exact action, decided by one
// compare-and-set statement, consumed at most once. Everything in memory here is a wake-up for
// someone waiting on a row, never the decision itself.
import type {
  Approval,
  ApprovalDraft,
  ApprovalService,
  ApprovalStatus,
  Disposable,
  EventBus,
  Logger,
  Origin,
  SpaceRef,
} from "@polvo/kernel";
import {
  cancelApprovals,
  consumeApproval,
  createApproval,
  decideApproval,
  expireDueApprovals,
  getApproval,
  getAutomationRun,
  getRun,
  getSession,
  getThreadByAutomation,
  listApprovals,
} from "@polvo/db";
import type { ApprovalRow, TenantDb } from "@polvo/db";

import { inSpace } from "../core/context.js";
import type { Spaces } from "../core/context.js";
import { EngineError } from "../core/errors.js";
import { Tasks } from "../core/util.js";
import type { SecretRedactor } from "../redact/index.js";

/** An approval with where it shows up. */
export interface ApprovalView extends Approval {
  /** The run that asked, for an agent's tool call. */
  runId: string | null;
  /** The thread whose `waiting` state it drives, when it belongs to one. */
  threadId: string | null;
}

/** What the approval card's "always allow" passes along with an approve (the `permission` tool). */
export interface RememberChoice {
  /** `agent`: for this agent everywhere. `workspace`: for every agent in this workspace. */
  scope: "agent" | "workspace";
  /** Default: exactly what was approved. A trailing `*` allows what starts with the text before it. */
  pattern?: string;
}

export interface DecideOptions {
  remember?: RememberChoice;
}

export type ResolvedListener = (
  space: SpaceRef,
  approval: ApprovalView,
  opts: DecideOptions,
) => void | Promise<void>;

export interface EngineApprovals extends ApprovalService {
  /** An approval raised by a run's tool call. It is cancelled when the run ends. */
  requestForRun(
    space: SpaceRef,
    draft: ApprovalDraft,
    run: { runId: string; threadId: string | null },
  ): Promise<ApprovalView>;
  view(space: SpaceRef, approvalId: string): Promise<ApprovalView>;
  decide(
    space: SpaceRef,
    approvalId: string,
    decision: "approve" | "deny",
    by: { userId: string; via: "app" | "channel" },
    opts?: DecideOptions,
  ): Promise<Approval>;
  /** Pending first when `status` is `pending`, else newest first. `threadId` filters by where it shows. */
  list(
    space: SpaceRef,
    filter?: {
      status?: ApprovalStatus;
      threadId?: string;
      sessionId?: string;
      runId?: string;
      automationRunId?: string;
      limit?: number;
    },
  ): Promise<ApprovalView[]>;
  /**
   * Marks an approved approval used, in the statement that checks it. Null: not approved, already
   * used, or for something else. The caller refuses the action.
   */
  consume(
    space: SpaceRef,
    approvalId: string,
    match: {
      tool?: string;
      runId?: string;
      automationRunId?: string;
      nodeId?: string;
      sessionId?: string;
    },
  ): Promise<Approval | null>;
  /** Pending approvals of these runs become `cancelled`. Returns the ones that changed. */
  cancelForRuns(space: SpaceRef, runIds: string[]): Promise<ApprovalView[]>;
  cancel(space: SpaceRef, approvalIds: string[]): Promise<ApprovalView[]>;
  /** Expires what is past `expires_at`. The sweeper calls it every 30 s; `wait` calls it at a row's expiry. */
  sweep(space: SpaceRef): Promise<ApprovalView[]>;
  /** Called after any approval leaves `pending`, whoever caused it. */
  onResolved(fn: ResolvedListener): Disposable;
  /**
   * The one handler for "always allow" (`DecideOptions.remember`). It is awaited after the
   * decision is stored and before anyone waiting on the approval wakes, so the rule exists by the
   * time the agent asks again. `check` runs before the decision is stored: when it throws, the
   * decision is refused and the approval stays pending, so a bad rule is never half-applied.
   */
  setRememberer(
    fn: (space: SpaceRef, approval: ApprovalView, choice: RememberChoice) => Promise<void>,
    check?: (approval: ApprovalView, choice: RememberChoice) => void,
  ): void;
  /** Called after an approval was created. */
  onRequested(fn: (space: SpaceRef, approval: ApprovalView) => void | Promise<void>): Disposable;
  startSweeper(): void;
  stopSweeper(): void;
}

const iso = (d: Date | null): string | undefined => (d ? d.toISOString() : undefined);

export function createApprovals(deps: {
  spaces: Spaces;
  events: EventBus;
  redactor: SecretRedactor;
  log: Logger;
  sweepMs: number;
  /**
   * The engine's background tasks, so shutdown and `idle()` wait for `onRequested` and
   * `onResolved` listeners (a listener that moves a row, then writes to it, is done only when both
   * are). Omitted: a set of its own.
   */
  tasks?: Tasks;
}): EngineApprovals {
  const { spaces, events, log } = deps;
  const tasks = deps.tasks ?? new Tasks();
  /** Runs a listener after the current tick, tracked, its failure logged. */
  const notify = (approvalId: string, fn: () => void | Promise<void>) =>
    tasks.spawn(
      async () => {
        await Promise.resolve();
        await fn();
      },
      (err: unknown) =>
        log.error({ approvalId, err: deps.redactor.redactError(err) }, "approval listener failed"),
    );
  const waiters = new Map<string, Set<() => void>>();
  const origins = new Map<string, Origin>(); // approvals raised in this process
  const threads = new Map<string, string | null>();
  const resolved = new Set<ResolvedListener>();
  const requested = new Set<(space: SpaceRef, a: ApprovalView) => void | Promise<void>>();
  let sweeper: NodeJS.Timeout | null = null;
  let rememberer:
    ((space: SpaceRef, approval: ApprovalView, choice: RememberChoice) => Promise<void>) | null =
    null;
  let checkRemember: ((approval: ApprovalView, choice: RememberChoice) => void) | null = null;

  async function threadOf(db: TenantDb, row: ApprovalRow): Promise<string | null> {
    if (threads.has(row.id)) return threads.get(row.id) ?? null;
    let threadId: string | null = null;
    if (row.sessionId) {
      const session = await getSession(db, row.sessionId);
      threadId = session?.threadId ?? null;
      if (!threadId && session?.rootSessionId)
        threadId = (await getSession(db, session.rootSessionId))?.threadId ?? null;
    }
    // A helper's run (delegation) has no thread of its own: it shows in its root run's thread.
    if (!threadId && row.runId) {
      const run = await getRun(db, row.runId);
      if (run?.threadId) threadId = run.threadId;
      else if (run?.rootRunId && run.rootRunId !== run.id)
        threadId = (await getRun(db, run.rootRunId))?.threadId ?? null;
    }
    if (!threadId && !row.sessionId && row.automationRunId) {
      const run = await getAutomationRun(db, row.automationRunId);
      if (run) threadId = (await getThreadByAutomation(db, run.automationId))?.id ?? null;
    }
    if (row.status === "pending") threads.set(row.id, threadId);
    return threadId;
  }

  async function originOf(
    space: SpaceRef,
    db: TenantDb,
    row: ApprovalRow,
  ): Promise<Approval["origin"]> {
    const known = origins.get(row.id);
    if (known) return known;
    if (row.originKind === "session_action")
      return {
        kind: "session_action",
        sessionId: row.sessionId ?? "",
        action: row.tool === "session:discard" ? "discard" : "pr",
      };
    if (row.originKind === "automation") {
      const run = row.automationRunId ? await getAutomationRun(db, row.automationRunId) : null;
      return {
        kind: "automation",
        automationId: run?.automationId ?? "",
        automationRunId: row.automationRunId ?? "",
        nodeId: row.nodeId ?? "",
      };
    }
    const session = row.sessionId ? await getSession(db, row.sessionId) : null;
    const ref = (session?.originRef ?? {}) as {
      channelId?: string;
      conversationKey?: string;
      parentRunId?: string;
    };
    if (session?.originKind === "channel" && ref.channelId)
      return {
        kind: "channel",
        channelId: ref.channelId,
        conversationKey: ref.conversationKey ?? "",
      };
    if (session?.originKind === "delegation" && ref.parentRunId)
      return { kind: "delegation", parentRunId: ref.parentRunId };
    return { kind: "owner", userId: spaces.get(space.id)?.owner.userId ?? "" };
  }

  async function toView(space: SpaceRef, db: TenantDb, row: ApprovalRow): Promise<ApprovalView> {
    const details = row.details as { label: string; value: string }[];
    return {
      id: row.id,
      origin: await originOf(space, db, row),
      ...(row.tool && !row.tool.startsWith("session:") ? { tool: row.tool } : {}),
      ...(row.toolCallId ? { toolCallId: row.toolCallId } : {}),
      ...(row.sessionId ? { sessionId: row.sessionId } : {}),
      ...(row.agentId ? { agentId: row.agentId } : {}),
      action: row.action,
      summary: row.summary,
      ...(details.length > 0 ? { details } : {}),
      binding: row.binding,
      status: row.status as ApprovalStatus,
      ...(row.decidedBy ? { decidedBy: row.decidedBy } : {}),
      ...(row.decidedVia ? { decidedVia: row.decidedVia as "app" | "channel" } : {}),
      ...(row.decidedAt ? { decidedAt: iso(row.decidedAt)! } : {}),
      ...(row.consumedAt ? { consumedAt: iso(row.consumedAt)! } : {}),
      expiresAt: row.expiresAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      runId: row.runId,
      threadId: await threadOf(db, row),
    };
  }

  /** One client runs one query at a time, so the rows are viewed one after another. */
  async function viewsOf(
    space: SpaceRef,
    db: TenantDb,
    rows: ApprovalRow[],
  ): Promise<ApprovalView[]> {
    const out: ApprovalView[] = [];
    for (const row of rows) out.push(await toView(space, db, row));
    return out;
  }

  // An approval leaves `pending` once, so it is announced once, whichever path saw it first (a
  // decision, the sweeper, a late decision that found it past its time).
  const announced = new Set<string>();
  const MAX_ANNOUNCED = 10_000;

  function settled(space: SpaceRef, views: ApprovalView[], opts: DecideOptions = {}): void {
    for (const view of views) {
      for (const wake of [...(waiters.get(view.id) ?? [])]) wake();
      if (announced.has(view.id)) continue;
      announced.add(view.id);
      if (announced.size > MAX_ANNOUNCED)
        for (const old of announced) {
          announced.delete(old);
          break;
        }
      events.emit("approval.resolved", {
        spaceId: space.id,
        approvalId: view.id,
        status: view.status,
      });
      for (const fn of [...resolved]) notify(view.id, () => fn(space, view, opts));
      origins.delete(view.id);
      threads.delete(view.id);
    }
  }

  async function create(
    space: SpaceRef,
    draft: ApprovalDraft,
    run: { runId: string; threadId: string | null } | null,
  ): Promise<ApprovalView> {
    const o = draft.origin;
    const clean = deps.redactor.redactJson({
      action: draft.action,
      summary: draft.summary,
      details: draft.details ?? [],
    });
    const view = await inSpace(space, async (db) => {
      const row = await createApproval(db, {
        originKind:
          o.kind === "automation"
            ? "automation"
            : o.kind === "session_action"
              ? "session_action"
              : "run",
        runId: run?.runId ?? null,
        toolCallId: draft.toolCallId ?? null,
        automationRunId: o.kind === "automation" ? o.automationRunId : null,
        nodeId: o.kind === "automation" ? o.nodeId : null,
        sessionId: draft.sessionId ?? (o.kind === "session_action" ? o.sessionId : null),
        agentId: draft.agentId ?? null,
        tool: o.kind === "session_action" ? `session:${o.action}` : (draft.tool ?? null),
        action: clean.action,
        summary: clean.summary,
        details: clean.details,
        binding: draft.binding ?? null,
        expiresInMs: draft.expiresInMs,
        origin: o.kind === "session_action" ? "owner" : o.kind,
      });
      if (o.kind !== "session_action") origins.set(row.id, o);
      // A helper's run has no thread of its own; `threadOf` finds its root's.
      if (run?.threadId) threads.set(row.id, run.threadId);
      return toView(space, db, row);
    });
    events.emit("approval.requested", { spaceId: space.id, approvalId: view.id });
    for (const fn of [...requested]) notify(view.id, () => fn(space, view));
    return view;
  }

  async function view(space: SpaceRef, approvalId: string): Promise<ApprovalView> {
    return inSpace(space, async (db) => {
      const row = await getApproval(db, approvalId);
      if (!row) throw new EngineError("not_found", "That approval does not exist.");
      return toView(space, db, row);
    });
  }

  async function sweep(space: SpaceRef): Promise<ApprovalView[]> {
    const views = await inSpace(space, async (db) => {
      const rows = await expireDueApprovals(db);
      return viewsOf(space, db, rows);
    });
    settled(space, views);
    return views;
  }

  const self: EngineApprovals = {
    async request(space, draft) {
      return { approvalId: (await create(space, draft, null)).id };
    },
    requestForRun: (space, draft, run) => create(space, draft, run),
    view,
    get: (space, approvalId) => view(space, approvalId),

    async decide(space, approvalId, decision, by, opts = {}) {
      if (opts.remember && decision === "approve" && checkRemember) {
        const current = await view(space, approvalId);
        if (current.status === "pending") {
          try {
            checkRemember(current, opts.remember);
          } catch (err) {
            throw new EngineError("invalid", err instanceof Error ? err.message : "Invalid rule.");
          }
        }
      }
      const result = await inSpace(space, async (db) => {
        const r = await decideApproval(db, approvalId, decision, by);
        if (!r) throw new EngineError("not_found", "That approval does not exist.");
        return {
          view: await toView(space, db, r.approval),
          changed: r.changed,
          expiredNow: r.expiredNow,
        };
      });
      // A late decision returns the earlier result; it wakes nobody (CHAT-19).
      if (result.changed) {
        if (opts.remember && result.view.status === "approved" && rememberer) {
          try {
            await rememberer(space, result.view, opts.remember);
          } catch (err) {
            log.error(
              { approvalId, err: deps.redactor.redactError(err) },
              "could not store the allow rule",
            );
          }
        }
        settled(space, [result.view], opts);
      }
      // The compare-and-set found the row past its expiry and expired it: this call announces it.
      else if (result.expiredNow) settled(space, [result.view]);
      return result.view;
    },

    async wait(space, approvalId, opts) {
      const deadline = Date.now() + Math.max(0, opts.timeoutMs);
      for (;;) {
        // Listen before reading: a decision settled between the read and the listen would wake
        // no one, and the wait would sleep to its timeout or the approval's expiry.
        let woken = false;
        let wake = () => {
          woken = true;
        };
        const set = waiters.get(approvalId) ?? new Set<() => void>();
        waiters.set(approvalId, set);
        const listener = () => wake();
        set.add(listener);
        const unlisten = () => {
          set.delete(listener);
          if (set.size === 0) waiters.delete(approvalId);
        };
        let current: ApprovalView;
        try {
          current = await view(space, approvalId);
        } catch (err) {
          unlisten();
          throw err;
        }
        const left = deadline - Date.now();
        if (current.status !== "pending" || left <= 0 || opts.signal?.aborted) {
          unlisten();
          return current.status !== "pending" ? current : null;
        }
        const untilExpiry = new Date(current.expiresAt).getTime() - Date.now();
        const woke = await new Promise<"woke" | "expiry" | "timeout" | "abort">((resolve) => {
          const finish = (why: "woke" | "expiry" | "timeout" | "abort") => {
            clearTimeout(timer);
            unlisten();
            opts.signal?.removeEventListener("abort", onAbort);
            resolve(why);
          };
          const onAbort = () => finish("abort");
          const expiresFirst = untilExpiry <= left;
          const timer = setTimeout(
            () => finish(expiresFirst ? "expiry" : "timeout"),
            Math.max(0, Math.min(left, untilExpiry + 5)),
          );
          opts.signal?.addEventListener("abort", onAbort);
          wake = () => finish("woke");
          if (woken) finish("woke");
        });
        if (woke === "abort") return null;
        if (woke === "expiry") await sweep(space);
      }
    },

    async list(space, filter = {}) {
      return inSpace(space, async (db) => {
        const rows = await listApprovals(db, {
          ...(filter.status ? { status: filter.status } : {}),
          ...(filter.runId ? { runId: filter.runId } : {}),
          ...(filter.sessionId ? { sessionId: filter.sessionId } : {}),
          ...(filter.automationRunId ? { automationRunId: filter.automationRunId } : {}),
          ...(filter.limit ? { limit: filter.limit } : {}),
        });
        const views = await viewsOf(space, db, rows);
        return filter.threadId ? views.filter((v) => v.threadId === filter.threadId) : views;
      });
    },

    async consume(space, approvalId, match) {
      return inSpace(space, async (db) => {
        const row = await consumeApproval(db, approvalId, match);
        return row ? toView(space, db, row) : null;
      });
    },

    async cancelForRuns(space, runIds) {
      const views = await inSpace(space, async (db) => {
        const rows = await cancelApprovals(db, { runIds });
        return viewsOf(space, db, rows);
      });
      settled(space, views);
      return views;
    },

    async cancel(space, approvalIds) {
      const views = await inSpace(space, async (db) => {
        const rows = await cancelApprovals(db, { ids: approvalIds });
        return viewsOf(space, db, rows);
      });
      settled(space, views);
      return views;
    },

    sweep,

    onResolved(fn) {
      resolved.add(fn);
      return { dispose: () => void resolved.delete(fn) };
    },
    setRememberer(fn, check) {
      rememberer = fn;
      checkRemember = check ?? null;
    },
    onRequested(fn) {
      requested.add(fn);
      return { dispose: () => void requested.delete(fn) };
    },

    startSweeper() {
      if (sweeper) return;
      sweeper = setInterval(() => {
        for (const rt of spaces.all()) {
          sweep(rt.space).catch((err: unknown) =>
            log.error(
              { spaceId: rt.space.id, err: deps.redactor.redactError(err) },
              "approval sweep failed",
            ),
          );
        }
      }, deps.sweepMs);
      sweeper.unref();
    },
    stopSweeper() {
      if (sweeper) clearInterval(sweeper);
      sweeper = null;
    },
  };
  return self;
}
