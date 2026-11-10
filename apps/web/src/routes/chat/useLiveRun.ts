import { useCallback, useEffect, useReducer, useState } from "react";

import type { RunEvent } from "@polvo/shared";

import { isTerminal, subscribeRun, type RunDto } from "../../api";
import { applyRunEvent, newLiveRun, type LiveRun } from "./liveRun";

type LiveAction =
  | { type: "attach"; runId: string; status?: LiveRun["status"] }
  | { type: "event"; event: RunEvent }
  | { type: "clear" };

function liveReducer(state: LiveRun | null, a: LiveAction): LiveRun | null {
  switch (a.type) {
    case "attach":
      return state?.runId === a.runId ? state : newLiveRun(a.runId, a.status);
    case "event":
      return state ? applyRunEvent(state, a.event) : state;
    case "clear":
      return null;
  }
}

export interface LiveRunState {
  /** The run being streamed, or null when nothing is in flight. */
  live: LiveRun | null;
  running: boolean;
  /** The stream dropped; what is on screen may be stale. */
  lost: boolean;
  /** Why the last run failed, kept after the live turn folds into history. */
  failure: string | null;
  /** Start following a run that was just started from here. */
  follow: (run: Pick<RunDto, "id" | "status">) => void;
}

/**
 * Follows the run in flight: attaches to `activeRun` (page load, coming back to the thread),
 * streams its events, and calls `refresh` when it ends so the live turn folds into history.
 */
export function useLiveRun(
  activeRun: RunDto | null | undefined,
  refresh: () => Promise<void>,
): LiveRunState {
  const [live, dispatch] = useReducer(liveReducer, null);
  const [lost, setLost] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const runId = live?.runId ?? null;

  useEffect(() => {
    if (activeRun && !live)
      dispatch({ type: "attach", runId: activeRun.id, status: activeRun.status });
  }, [activeRun, live]);

  // Stream the attached run from seq 0; the reducer dedupes by seq.
  useEffect(() => {
    if (!runId) return;
    return subscribeRun(runId, {
      onEvent: (event) => {
        dispatch({ type: "event", event });
        if (event.type === "run.status" && event.status === "failed") {
          setFailure(event.error?.message ?? "The agent couldn't finish that. Try again.");
        }
        if (event.type === "diff.summary" || event.type === "delegation.started") {
          void refresh().catch(() => undefined);
        }
      },
      onEnd: (reason) => {
        if (reason === "lost") setLost(true);
        void refresh()
          .catch(() => undefined)
          .then(() => dispatch({ type: "clear" }));
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  const follow = useCallback((run: Pick<RunDto, "id" | "status">) => {
    setLost(false);
    setFailure(null);
    dispatch({ type: "clear" });
    dispatch({ type: "attach", runId: run.id, status: run.status });
  }, []);

  return { live, running: live !== null && !isTerminal(live.status), lost, failure, follow };
}
