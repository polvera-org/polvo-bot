// The shared context of orchestration (design 11.1): the engine and its internals, the config, the
// three lock families, and what every tool and listener needs: who may lead, finding a child,
// loading the copies, the state changes that events apply (design 11.3), and stopping a child.
//
// Lock order (design 11.2): `flushLocks`, then `leadLocks`, then `eventLocks`. Code that holds one
// of them never waits for one earlier in that list.
import type { Disposable, Logger, SpaceRef } from "@polvo/kernel";
import {
  BUSY_CHILD_STATES,
  CHILD_STATES,
  ensureCurrentSegment,
  getActiveRun,
  getAgent,
  getChildByThread,
  getLiveReviewItem,
  getThread,
  listChildren,
  setChildState,
  setReviewState,
  updateSession,
} from "@polvo/db";
import type { Agent, Child, ChildState, Session, Thread } from "@polvo/db";
import { KeyedMutex, isWorkspaceError } from "@polvo/workspaces";
import type { CheckoutRef, Workspaces } from "@polvo/workspaces";

import type { Engine } from "../compose/index.js";
import { inSpace } from "../core/context.js";
import type { EngineDeps, SpaceRuntime, Spaces } from "../core/context.js";
import { EngineError, isEngineError } from "../core/errors.js";
import type { Tasks } from "../core/util.js";
import type { FinishedRun } from "../runs/index.js";
import type { SessionActions } from "../sessions/actions.js";
import { checkoutRefOf } from "../sessions/workdir.js";
import type { Workdirs } from "../sessions/workdir.js";
import { defuse } from "../sessions/writeup.js";
import type { RunScope } from "../tools/scope.js";
import { childList, refuse, sentences } from "./refusals.js";
import type { OrchestrationRefusal } from "./refusals.js";

export interface OrchestrationConfig {
  /** How long to wait for more reports before the lead is woken. Default 3000. */
  reportBatchMs: number;
  /** A stored report is cut to this many characters. Default 8000. */
  reportMaxChars: number;
  /** Starts a lead's batch timer. Default `setTimeout` (unref'd); a test passes a manual one. */
  timer?: (fn: () => void, ms: number) => { cancel(): void };
}

export const DEFAULT_ORCHESTRATION_CONFIG: OrchestrationConfig = {
  reportBatchMs: 3000,
  reportMaxChars: 8000,
};

/** How long `stop_child` waits for a stopped run's end (design 11.4). */
export const STOP_WAIT_MS = 15_000;

/** Storing reports and waking leads (`reports.ts`). */
export interface Reports {
  /** Rows 6 to 8: the child chat went idle after a run with this outcome. Call inside `eventLocks`. */
  stored(space: SpaceRef, child: Child, run: FinishedRun): Promise<void>;
  /** News for the lead outside the child's own report (appended to an unread one). */
  note(space: SpaceRef, child: Child, text: string): Promise<void>;
  /** Starts the lead's batch timer, unless it runs. */
  schedule(space: SpaceRef, leadThreadId: string): void;
  /** Delivers every undelivered report of the lead, when the lead is idle (design 11.5). */
  flush(space: SpaceRef, leadThreadId: string): Promise<void>;
  /** Resolves when no timer is pending and no delivery is in flight. */
  idle(): Promise<void>;
  dispose(): void;
}

export interface Ctx {
  engine: Engine;
  deps: EngineDeps;
  spaces: Spaces;
  workdirs: Workdirs;
  actions: SessionActions;
  workspaces: Workspaces;
  config: OrchestrationConfig;
  log: Logger;
  /** Keyed by the lead chat's id: every change a lead (or the owner) makes to its children. */
  leadLocks: KeyedMutex;
  /** Keyed by the child chat's id: the state events of one child, in the order they fired. */
  eventLocks: KeyedMutex;
  /** Keyed by the lead chat's id: one delivery at a time. */
  flushLocks: KeyedMutex;
  /** Background work of this extension. `idle()` waits for it. */
  tasks: Tasks;
  /**
   * Child chats whose run is being stopped by `stopChild`. Their end changes the state (row 7) but
   * stores no report: whoever stopped the child knows. Cleared by that end or by the next run.
   */
  stopping: Set<string>;
  reports: Reports;
  /** `merge-review` (stub here): merges the lead's approved review items. `flush` step 1. */
  mergeApproved(space: SpaceRef, leadThreadId: string): Promise<void>;
}

/** States of a child that is not closed by its state alone (`merged` and `rejected` close it). */
export const OPEN_STATES: readonly ChildState[] = CHILD_STATES.filter(
  (s) => s !== "merged" && s !== "rejected",
);
export const BUSY: readonly ChildState[] = BUSY_CHILD_STATES;
export const stateOf = (c: Pick<Child, "state">): ChildState => c.state as ChildState;
export const isBusy = (c: Pick<Child, "state">): boolean => BUSY.includes(stateOf(c));
export const isClosed = (c: Pick<Child, "closedAt">): boolean => c.closedAt !== null;
/** A child with no folder: no copy, no branch, no merge. Its report is the result. */
export const isScratch = (c: Pick<Child, "kind">): boolean => c.kind === "scratch";

/** The refusal of a merge, a sync or checks for a scratch child, naming its agent. */
export async function noFolder(space: SpaceRef, child: Child): Promise<OrchestrationRefusal> {
  const name = await inSpace(space, async (d) => {
    const thread = await getThread(d, child.childThreadId);
    return thread?.agentId ? ((await getAgent(d, thread.agentId))?.name ?? null) : null;
  }).catch(() => null);
  return refuse("no_folder", sentences.noFolder(name || child.title));
}

/**
 * True when a child with a copy changed nothing in it: no unsaved files (none skipped either) and
 * no commits past where it started. False when there is no copy or it cannot be read, so such a
 * child reports as before and nothing is lost.
 */
export async function changedNothing(ctx: Ctx, space: SpaceRef, child: Child): Promise<boolean> {
  if (isScratch(child) || isClosed(child)) return false;
  try {
    const { childSession, childRef } = await copiesOf(ctx, space, child);
    if (!childRef) return false;
    const s = await ctx.engine.sessions.status(space, childSession.id);
    return !!s.status && s.status.clean && s.status.appCommits === 0;
  } catch {
    return false;
  }
}

// --- who may lead (design 11.2) ----------------------------------------------------------------

export interface Lead {
  thread: Thread;
  agent: Agent;
}

/**
 * The run may use the lead's tools: its own run (depth 0) in an agent chat that is not a child
 * chat, by an agent with `can_lead`. A child chat, a delegated helper and a routine never may.
 */
export async function leadOf(scope: RunScope): Promise<Lead | null> {
  if (scope.depth !== 0 || !scope.threadId) return null;
  const threadId = scope.threadId;
  const found = await inSpace(scope.space, async (d) => ({
    thread: await getThread(d, threadId),
    agent: await getAgent(d, scope.agentId),
  }));
  const { thread, agent } = found;
  if (!thread || thread.kind !== "agent" || thread.parentThreadId) return null;
  if (thread.agentId !== scope.agentId) return null;
  if (!agent || agent.deletedAt || !agent.canLead) return null;
  return { thread, agent };
}

/** The name the lead's chat goes by: its title, or its agent's name for a default chat. */
export const chatTitle = (thread: Thread, agentName: string): string =>
  thread.title.trim() || (thread.isDefault ? agentName : "New chat");

// --- naming a child (design 11.2) --------------------------------------------------------------

/**
 * The child `asked` names among the lead's children: its id, an id prefix of 8 or more
 * characters, or its title (any case). When a title fits several, the open one wins if only one
 * of them is open (a title is often reused after a child was dropped).
 */
export function pickChild(children: Child[], asked: string): Child | null {
  const wanted = asked.trim().toLowerCase();
  if (!wanted) return null;
  const byId = children.find((c) => c.id === wanted);
  if (byId) return byId;
  if (wanted.length >= 8 && /^[0-9a-f-]+$/.test(wanted)) {
    const prefixed = children.filter((c) => c.id.startsWith(wanted));
    if (prefixed.length === 1) return prefixed[0]!;
    if (prefixed.length > 1) return null;
  }
  const named = children.filter((c) => c.title.trim().toLowerCase() === wanted);
  if (named.length === 1) return named[0]!;
  const open = named.filter((c) => !isClosed(c));
  return open.length === 1 ? open[0]! : null;
}

/** The child of the lead chat, or the refusal `unknown_child` listing the children. */
export async function childOf(
  space: SpaceRef,
  leadThreadId: string,
  asked: string,
): Promise<Child | OrchestrationRefusal> {
  const all = await inSpace(space, (d) => listChildren(d, leadThreadId));
  const found = pickChild(all, asked);
  if (found) return found;
  return refuse("unknown_child", sentences.unknownChild(asked, childList(all)));
}

// --- the copies (design 11.2, "names") ---------------------------------------------------------

export interface Copies {
  rt: SpaceRuntime;
  leadSession: Session;
  leadRef: CheckoutRef | null;
  childSession: Session;
  /** Null for a closed child (its copy is gone). */
  childRef: CheckoutRef | null;
}

export async function copiesOf(ctx: Ctx, space: SpaceRef, child: Child): Promise<Copies> {
  const rt = await ctx.spaces.resolve(space);
  const { leadSession, childSession } = await inSpace(space, async (d) => ({
    leadSession: await ensureCurrentSegment(d, child.parentThreadId),
    childSession: await ensureCurrentSegment(d, child.childThreadId),
  }));
  return {
    rt,
    leadSession,
    leadRef: checkoutRefOf(ctx.spaces, rt, leadSession),
    childSession,
    childRef: isClosed(child) ? null : checkoutRefOf(ctx.spaces, rt, childSession),
  };
}

// --- state events (design 11.3, rows 2 to 8) ---------------------------------------------------

/**
 * Registers the listeners that move a child's state. Each takes `eventLocks` for the child chat
 * before its first `await`, so events of one child apply in the order they fired.
 *
 * Note on order: the runner tells `onSlot` listeners synchronously while the kernel delivers
 * `run.started` on a microtask, so for a run that gets a slot at once `onSlot` comes first. Both
 * rows therefore look at `last_run_id`: the first of the two to see a new run records it, and
 * `run.started` for a run already recorded changes nothing.
 */
export function listen(ctx: Ctx): Disposable[] {
  const { engine, deps, eventLocks, log } = ctx;
  const failed = (what: string) => (err: unknown) =>
    log.error({ err: deps.redactor.redactError(err) }, what);
  const spaceOf = (spaceId: string): SpaceRef | null => ctx.spaces.get(spaceId)?.space ?? null;
  const onChild = (
    space: SpaceRef,
    threadId: string,
    fn: (child: Child) => Promise<void>,
  ): Promise<void> =>
    eventLocks.run(threadId, async () => {
      const child = await inSpace(space, (d) => getChildByThread(d, threadId));
      if (!child || isClosed(child)) return;
      await fn(child);
    });

  const handles: Disposable[] = [];

  // Row 2: a run of the child chat exists.
  handles.push(
    deps.events.on("run.started", (e) => {
      const space = spaceOf(e.spaceId);
      if (!space || !e.threadId) return;
      ctx.tasks.spawn(
        () =>
          onChild(space, e.threadId!, async (child) => {
            ctx.stopping.delete(child.childThreadId);
            // Design 12.5: an approval holds only while the child stays as it was measured. A run
            // of the child (the owner wrote to it) withdraws its merge item. Before the check
            // below: `onSlot` may have recorded this run first.
            const item = await inSpace(space, (d) => getLiveReviewItem(d, child.id, "child_merge"));
            if (item) {
              const withdrawn = await inSpace(space, (d) =>
                setReviewState(d, item.id, "done", {
                  from: ["open", "approved"],
                  note: "The child changed after the request.",
                }),
              );
              if (withdrawn)
                await ctx.reports.note(
                  space,
                  child,
                  `The owner wrote to ${child.title} while its merge waited for review, so the review was withdrawn. Call merge_child again when it reports.`,
                );
            }
            if (child.lastRunId === e.runId) return;
            await inSpace(space, (d) =>
              setChildState(d, child.id, "queued", {
                from: OPEN_STATES,
                patch: { lastRunId: e.runId },
              }),
            );
          }),
        failed("orchestration: run.started"),
      );
    }),
  );

  // Row 3: the run got its slot.
  handles.push(
    engine.runs.onSlot((info) => {
      if (!info.threadId) return;
      const threadId = info.threadId;
      ctx.tasks.spawn(
        () =>
          onChild(info.space, threadId, async (child) => {
            await inSpace(info.space, (d) =>
              child.lastRunId === info.runId
                ? setChildState(d, child.id, "running", { from: ["queued"] })
                : setChildState(d, child.id, "running", {
                    from: OPEN_STATES,
                    patch: { lastRunId: info.runId },
                  }),
            );
          }),
        failed("orchestration: run slot"),
      );
    }),
  );

  // Row 4: the run waits for the owner.
  handles.push(
    engine.approvals.onRequested((space, approval) => {
      if (!approval.runId || !approval.threadId) return;
      return onChild(space, approval.threadId, async (child) => {
        await inSpace(space, (d) =>
          setChildState(d, child.id, "waiting", { from: ["queued", "running"] }),
        );
      }).catch(failed("orchestration: approval requested"));
    }),
  );

  // Row 5: the owner answered, and nothing else of the chat waits.
  handles.push(
    engine.approvals.onResolved((space, approval) => {
      if (!approval.threadId) return;
      const threadId = approval.threadId;
      return onChild(space, threadId, async (child) => {
        if (child.state !== "waiting") return;
        const pending = await engine.approvals.list(space, { status: "pending", threadId });
        if (pending.length > 0) return;
        await inSpace(space, (d) => setChildState(d, child.id, "running", { from: ["waiting"] }));
      }).catch(failed("orchestration: approval resolved"));
    }),
  );

  // Rows 6 to 8, and the lead's own idle (design 11.5: `flush` at once).
  handles.push(
    engine.threads.onIdle((run) => {
      const threadId = run.threadId;
      if (!threadId) return;
      const space = run.space;
      const asChild = onChild(space, threadId, (child) => ctx.reports.stored(space, child, run));
      return asChild.then(async () => {
        const leads = await inSpace(space, (d) => listChildren(d, threadId));
        if (leads.length > 0) await ctx.reports.flush(space, threadId);
      });
    }),
  );
  return handles;
}

/**
 * The state a finished run leaves a busy child in (rows 6 to 8). A child that answered and has
 * nothing to merge (a scratch child, or one that changed nothing in its copy: `unchanged`) is
 * `done`: its report is the result, and it frees its place under the limit. Only a child with
 * changes is `reported`.
 */
export function stateAfter(
  run: Pick<FinishedRun, "outcome">,
  child: Pick<Child, "kind">,
  o: { unchanged?: boolean } = {},
): ChildState {
  const { state, endReason } = run.outcome;
  if (state === "succeeded") return isScratch(child) || o.unchanged ? "done" : "reported";
  if (state === "cancelled" && (endReason === "user" || endReason === "parent")) return "stopped";
  return "failed";
}

// --- stopping a child (design 11.4, `stop_child`) ----------------------------------------------

export type StopResult = { ok: true; child: Child } | OrchestrationRefusal;

/**
 * Stops the child (its waiting messages first, then its run, waiting up to 15 s for the end) and,
 * with `discard`, closes it: its work is committed on its branch, the copy removed, the chat
 * archived, a live review item withdrawn. Call inside `leadLocks` of its lead.
 */
export async function stopChild(
  ctx: Ctx,
  space: SpaceRef,
  child: Child,
  o: { discard?: boolean; by: { userId: string } },
): Promise<StopResult> {
  const { engine } = ctx;
  if (isClosed(child)) return refuse("closed", sentences.closed(child.title));
  const threadId = child.childThreadId;

  // 1. Nothing waiting starts after the stop.
  for (const m of await engine.threads.queued(space, threadId))
    await engine.threads.removeQueued(space, threadId, m.id);

  // 2. The run, if any. Row 7 would set `stopped` when the chat goes idle; it is set here too, so
  // the answer is right at once (the listener then finds the child no longer busy).
  const { childSession } = await copiesOf(ctx, space, child);
  const runId = await activeRunOf(ctx, space, childSession);
  if (runId) {
    ctx.stopping.add(threadId);
    await engine.runs.stop(space, runId, o.by);
    await engine.runs.wait(space, runId, { timeoutMs: STOP_WAIT_MS });
    const ended = !engine.runs.isActive(childSession.id);
    if (ended)
      await ctx.eventLocks.run(threadId, () =>
        inSpace(space, (d) => setChildState(d, child.id, "stopped", { from: BUSY })),
      );
  } else if (isBusy(child)) {
    // Busy in the database with no run in this process: a run that never started (its send failed).
    await ctx.eventLocks.run(threadId, () =>
      inSpace(space, (d) => setChildState(d, child.id, "stopped", { from: BUSY })),
    );
  }
  let now = (await inSpace(space, (d) => getChildByThread(d, threadId))) ?? child;
  if (!o.discard) return { ok: true, child: now };

  // 3. Discard: only a child that is not working.
  if (isBusy(now) || engine.runs.isActive(childSession.id))
    return refuse("child_busy", sentences.childBusy(child.title));
  const closed = await closeChild(ctx, space, now, {
    state: "stopped",
    by: o.by,
    message: `chore: save the work of ${defuse(child.title, { plain: true })} before it was dropped`,
  });
  if (!closed.ok) return closed;
  now = closed.child;
  const item = await inSpace(space, (d) => getLiveReviewItem(d, child.id));
  if (item)
    await inSpace(space, (d) =>
      setReviewState(d, item.id, "done", {
        from: ["open", "approved"],
        note: "The child was dropped.",
      }),
    );
  return { ok: true, child: now };
}

/**
 * Closes a child that is not working: commits its work on its branch (nothing is lost), removes
 * its copy (the branch stays), archives its chat, and sets `state` with `closed_at`. For
 * `merge-review` too (reject, a ticked-off pull request).
 */
export async function closeChild(
  ctx: Ctx,
  space: SpaceRef,
  child: Child,
  o: { state: ChildState; by: { userId: string }; message: string },
): Promise<StopResult> {
  const { rt, childSession, childRef } = await copiesOf(ctx, space, child);
  if (childRef) {
    try {
      await ctx.actions.commitRef(space, rt, childSession, childRef, {
        message: o.message,
        by: o.by,
      });
      await ctx.workspaces.removeChild(childRef, { keepBranch: true });
    } catch (err) {
      if (isBusyError(err)) return refuse("child_busy", sentences.childBusy(child.title));
      const why = ctx.deps.redactor.redact(err instanceof Error ? err.message : String(err));
      return refuse("unavailable", `${child.title} could not be closed: ${why}`);
    }
    await inSpace(space, (d) => updateSession(d, childSession.id, { checkoutPath: null }));
  } else if (isScratch(child) && childSession.checkoutPath && !childSession.workspaceId) {
    // A scratch child's folder holds no branch: its report is the result, so the files go (m4).
    if (ctx.workspaces.isRunning(childSession.checkoutPath))
      return refuse("child_busy", sentences.childBusy(child.title));
    try {
      await ctx.workspaces.removeDirectory({ path: childSession.checkoutPath, runAs: rt.runAs });
    } catch (err) {
      const why = ctx.deps.redactor.redact(err instanceof Error ? err.message : String(err));
      return refuse("unavailable", `${child.title} could not be closed: ${why}`);
    }
    await inSpace(space, (d) => updateSession(d, childSession.id, { checkoutPath: null }));
  }
  try {
    await ctx.engine.threads.archive(space, child.childThreadId, { host: true });
  } catch (err) {
    if (isBusyError(err)) return refuse("child_busy", sentences.childBusy(child.title));
    throw err;
  }
  const row = await inSpace(space, (d) =>
    setChildState(d, child.id, o.state, { from: OPEN_STATES, patch: { closedAt: new Date() } }),
  );
  return { ok: true, child: row ?? child };
}

const isBusyError = (err: unknown): boolean =>
  isEngineError(err, "busy") || isWorkspaceError(err, "busy");

/** The id of the active run of the segment (running or queued for a slot), or null. */
export async function activeRunOf(
  ctx: Ctx,
  space: SpaceRef,
  session: Session,
): Promise<string | null> {
  if (!ctx.engine.runs.isActive(session.id)) return null;
  const row = await inSpace(space, (d) => getActiveRun(d, session.id));
  if (row) return row.id;
  return null;
}

/** For the routes: a lookup that throws instead of refusing. */
export function orThrow(r: StopResult): Child {
  if (r.ok) return r.child;
  if (r.reason === "closed") throw new EngineError("closed", r.message);
  if (r.reason === "child_busy") throw new EngineError("child_busy", r.message);
  throw new EngineError("unavailable", r.message);
}
