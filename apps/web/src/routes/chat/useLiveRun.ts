import { isTerminalRunState, type RunEvent, type RunState } from "@polvo/shared";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import { useInvalidateSpace, type RunDto } from "../../api";
import { applyRunEvent, isRunning, newRunView, type RunView } from "./run";
import { followRun } from "./runFeeds";

/** The run's stream ended: how, and when, so a page read after it can be told from one before. */
interface Ended {
  reason: "terminal" | "lost";
  at: number;
}

/** The run followed, and whether its stream ended (it stays on screen until history has it). */
interface Followed {
  view: RunView;
  ended: Ended | null;
}

type Action =
  | { type: "attach"; runId: string; status: RunView["status"] }
  | { type: "event"; event: RunEvent }
  | { type: "end"; runId: string; ended: Ended }
  | { type: "clear"; runId: string };

function reducer(state: Followed | null, a: Action): Followed | null {
  switch (a.type) {
    case "attach":
      return state?.view.runId === a.runId
        ? state
        : { view: newRunView(a.runId, a.status), ended: null };
    case "event":
      return state ? { ...state, view: applyRunEvent(state.view, a.event) } : state;
    case "end":
      return state?.view.runId === a.runId ? { ...state, ended: a.ended } : state;
    case "clear":
      return state?.view.runId === a.runId ? null : state;
  }
}

/**
 * How long after a run's stream ended to read its page once more when the read at its end still
 * had the run going (the server had not written its end yet). One read, not a poll.
 */
export const RE_READ_AFTER_END_MS = 1500;

/** Events after which the thread itself changed (its state, its changes, who is waiting). */
const TOUCHES_THREAD: ReadonlySet<RunEvent["type"]> = new Set([
  "approval.requested",
  "approval.resolved",
  "delegation.started",
  "report",
]);

/**
 * Events of a lead about its children: the children strip and the review queue (and the dock's
 * count) are read again at once instead of at their next poll.
 */
const TOUCHES_CHILDREN: ReadonlySet<RunEvent["type"]> = new Set([
  "child.started",
  "child.merged",
  "review.requested",
]);

/**
 * What the screen's history holds, so the live turn is let go only once history has caught up
 * with it. `at`: when the newest page was last read (`dataUpdatedAt`, 0 before any). `statusOf`:
 * the status history holds for a run, undefined when it holds none.
 */
export interface HeldRuns {
  at: number;
  statusOf: (runId: string) => RunState | undefined;
}

export interface LiveRunState {
  /** The run being streamed. It stays until history has it, so the turn never blinks. */
  live: RunView | null;
  running: boolean;
  /** The stream dropped and did not come back; what is on screen may be behind. */
  lost: boolean;
  /** The stream dropped and is being reconnected (server restarting, network gone for a bit). */
  reconnecting: boolean;
  /** Start following a run that was just started from here. */
  follow: (run: Pick<RunDto, "id" | "status">) => void;
}

/**
 * Follows the run in flight: attaches to `activeRun` (opening the thread, coming back to it, a
 * queued message starting, a run started elsewhere once the page shows it), streams its events
 * from the start through the same reducer history uses, and calls `refresh` when it ends so the
 * live turn folds into history. The feed is shared with anything else following the same run
 * (`followRun`).
 *
 * The live turn is let go only when a page read after the stream ended says where the run is
 * (`held`): finished, or not on the page at all. A refresh that fails, or a page that still has
 * the run where it was before, leaves the live turn as the stream left it, so the turn never goes
 * back to an older state; the next page that comes in (the screen reads it again when the chat
 * list says the chat moved) lets it go. When the page read after the end still has the run going
 * (the server lags behind the stream), the page is read once more `RE_READ_AFTER_END_MS` later,
 * so the turn is folded in even when the chat list does not move.
 */
export function useLiveRun(
  activeRun: RunDto | null | undefined,
  refresh: () => Promise<void>,
  held: HeldRuns,
): LiveRunState {
  const [followed, dispatch] = useReducer(reducer, null);
  const live = followed?.view ?? null;
  const [lost, setLost] = useState(false);
  /** The run whose stream is reconnecting, so a new run starts out connected. */
  const [reconnectingRun, setReconnectingRun] = useState<string | null>(null);
  const invalidate = useInvalidateSpace();
  const invalidateRef = useRef(invalidate);
  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);
  useEffect(() => {
    invalidateRef.current = invalidate;
  }, [invalidate]);
  const runId = live?.runId ?? null;
  const activeId = activeRun?.id ?? null;
  const activeStatus = activeRun?.status ?? "queued";
  const ended = followed?.ended ?? null;

  // Attach to the run in flight; one whose stream ended gives way to the next.
  useEffect(() => {
    if (activeId && activeId !== runId && (!runId || ended))
      dispatch({ type: "attach", runId: activeId, status: activeStatus });
  }, [activeId, activeStatus, runId, ended]);

  // Let the live turn go once a page read after its end has caught up with it.
  const heldStatus = runId ? held.statusOf(runId) : undefined;
  useEffect(() => {
    if (!runId || !ended || held.at < ended.at) return;
    // Lost: the run may still go on; the page says where it is, and attaching starts again.
    // Finished: only a page that has it finished (or not at all) may take over its turn.
    if (ended.reason === "terminal" && heldStatus && !isTerminalRunState(heldStatus)) return;
    dispatch({ type: "clear", runId });
  }, [runId, ended, held.at, heldStatus]);

  // The server still had the finished run going when its page was read: read it once more, later.
  const lagging =
    runId !== null &&
    ended?.reason === "terminal" &&
    held.at >= ended.at &&
    heldStatus !== undefined &&
    !isTerminalRunState(heldStatus);
  /** The run already read again after its end: once per run, never a poll. */
  const reReadFor = useRef<string | null>(null);
  useEffect(() => {
    if (!lagging || !runId || reReadFor.current === runId) return;
    const timer = setTimeout(() => {
      reReadFor.current = runId;
      // A failure is shown by the page's own read (the screen says it may be behind).
      void refreshRef.current().catch(() => undefined);
    }, RE_READ_AFTER_END_MS);
    return () => clearTimeout(timer);
  }, [lagging, runId]);

  useEffect(() => {
    if (!runId) return;
    return followRun(runId, {
      onConnection: (state) => {
        setReconnectingRun(state === "reconnecting" ? runId : null);
        if (state === "live") setLost(false);
      },
      onEvent: (event) => {
        dispatch({ type: "event", event });
        if (TOUCHES_THREAD.has(event.type)) void refreshRef.current().catch(() => undefined);
        if (TOUCHES_CHILDREN.has(event.type)) {
          void invalidateRef.current("children");
          if (event.type !== "child.started") void invalidateRef.current("review");
        }
      },
      onEnd: (reason) => {
        setReconnectingRun(null);
        if (reason === "lost") setLost(true);
        dispatch({ type: "end", runId, ended: { reason, at: Date.now() } });
        // A failure is shown by the page's own read (the screen says it may be behind).
        void refreshRef.current().catch(() => undefined);
      },
    });
  }, [runId]);

  const follow = useCallback((run: Pick<RunDto, "id" | "status">) => {
    setLost(false);
    dispatch({ type: "attach", runId: run.id, status: run.status });
  }, []);

  const reconnecting = runId !== null && reconnectingRun === runId;
  return { live, running: live !== null && isRunning(live), lost, reconnecting, follow };
}
