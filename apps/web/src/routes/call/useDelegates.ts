import { useEffect, useRef, useState } from "react";

import { subscribeRun } from "../../api";
import type { CallTask } from "./controller";

/**
 * Work a hand-off from the call handed on to another agent, still going: one per
 * `delegation.started` on the hand-off's run with no `delegation.finished` yet. `task` is the
 * delegation message as the run's log keeps it (cut by the server at 2,000 characters). It is read
 * from the run's own feed, for the owner's screen only: the talker never sees it.
 */
export interface CallDelegate {
  /** The delegation's id. */
  id: string;
  /** The hand-off's run (the call task) that handed it on. */
  runId: string;
  agentId: string;
  task: string;
}

/** Attempts in a row before a hand-off's feed is given up on; the call's own events go on. */
const MAX_RETRIES = 5;

/**
 * The delegates of the call's running hand-offs, oldest first. Each running task's run is followed
 * over its event feed (`subscribeRun`, from its first event); a task that stops running, or whose
 * run ends, takes its delegates with it.
 */
export function useCallDelegates(tasks: CallTask[]): CallDelegate[] {
  const key = tasks
    .filter((t) => t.state === "running")
    .map((t) => t.id)
    .join("\n");
  const [byRun, setByRun] = useState<Record<string, CallDelegate[]>>({});
  const subs = useRef(new Map<string, () => void>());

  useEffect(() => {
    const want = new Set(key ? key.split("\n") : []);
    const drop = (runId: string) =>
      setByRun((now) => {
        if (!(runId in now)) return now;
        const next = { ...now };
        delete next[runId];
        return next;
      });
    for (const [runId, stop] of subs.current) {
      if (want.has(runId)) continue;
      stop();
      subs.current.delete(runId);
      drop(runId);
    }
    for (const runId of want) {
      if (subs.current.has(runId)) continue;
      const open = new Map<string, CallDelegate>();
      const publish = () => setByRun((now) => ({ ...now, [runId]: [...open.values()] }));
      subs.current.set(
        runId,
        subscribeRun(
          runId,
          {
            onEvent: (e) => {
              if (e.type === "delegation.started") {
                open.set(e.delegationId, { id: e.delegationId, runId, agentId: e.toAgentId, task: e.task });
                publish();
              } else if (e.type === "delegation.finished" && open.delete(e.delegationId)) publish();
            },
            onEnd: () => drop(runId),
          },
          { maxRetries: MAX_RETRIES },
        ),
      );
    }
  }, [key]);

  useEffect(() => {
    const live = subs.current;
    return () => {
      for (const stop of live.values()) stop();
      live.clear();
    };
  }, []);

  const order = key ? key.split("\n") : [];
  return order.flatMap((runId) => byRun[runId] ?? []);
}
