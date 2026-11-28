import type { RunEvent } from "@polvo/shared";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import { useInvalidateSpace, type RunDto } from "../../api";
import { applyRunEvent, isRunning, newRunView, type RunView } from "./run";
import { followRun } from "./runFeeds";

type Action =
  | { type: "attach"; runId: string; status: RunView["status"] }
  | { type: "event"; event: RunEvent }
  | { type: "clear"; runId: string };

function reducer(state: RunView | null, a: Action): RunView | null {
  switch (a.type) {
    case "attach":
      return state?.runId === a.runId ? state : newRunView(a.runId, a.status);
    case "event":
      return state ? applyRunEvent(state, a.event) : state;
    case "clear":
      return state?.runId === a.runId ? null : state;
  }
}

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
 * queued message starting), streams its events from the start through the same reducer history
 * uses, and calls `refresh` when it ends so the live turn folds into history. The feed is shared
 * with anything else following the same run (`followRun`).
 */
export function useLiveRun(
  activeRun: RunDto | null | undefined,
  refresh: () => Promise<void>,
): LiveRunState {
  const [live, dispatch] = useReducer(reducer, null);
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

  useEffect(() => {
    if (activeId && !runId) dispatch({ type: "attach", runId: activeId, status: activeStatus });
  }, [activeId, activeStatus, runId]);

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
        void refreshRef
          .current()
          .catch(() => undefined)
          .then(() => dispatch({ type: "clear", runId }));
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
