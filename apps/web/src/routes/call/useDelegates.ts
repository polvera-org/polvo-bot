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
/** The wait before a feed given up on is followed again; doubles each time in a row, up to a cap. */
export const LOST_RETRY_MS = 5_000;
const MAX_LOST_RETRY_MS = 60_000;

/**
 * The delegates of the call's running hand-offs, oldest first. Each running task's run is followed
 * over its event feed (`subscribeRun`, from its first event); a task that stops running, or whose
 * run ends, takes its delegates with it. A feed given up on (`lost`: a server restart, a laptop
 * asleep) takes its rows too, and is followed again from the first event after a wait, while its
 * task still runs.
 */
export function useCallDelegates(tasks: CallTask[]): CallDelegate[] {
  const key = tasks
    .filter((t) => t.state === "running")
    .map((t) => t.id)
    .join("\n");
  const [byRun, setByRun] = useState<Record<string, CallDelegate[]>>({});
  /** Bumped when a lost feed's wait is over, so the effect follows it again. */
  const [again, setAgain] = useState(0);
  const subs = useRef(new Map<string, () => void>());
  /** Lost feeds waiting to be followed again, and how many times in a row each was lost. */
  const waits = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const losses = useRef(new Map<string, number>());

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
    for (const [runId, wait] of waits.current) {
      if (want.has(runId)) continue;
      clearTimeout(wait);
      waits.current.delete(runId);
    }
    for (const runId of losses.current.keys()) if (!want.has(runId)) losses.current.delete(runId);
    for (const runId of want) {
      if (subs.current.has(runId) || waits.current.has(runId)) continue;
      const open = new Map<string, CallDelegate>();
      const publish = () => setByRun((now) => ({ ...now, [runId]: [...open.values()] }));
      const lost = () => {
        if (subs.current.get(runId) !== stop) return;
        subs.current.delete(runId);
        const n = (losses.current.get(runId) ?? 0) + 1;
        losses.current.set(runId, n);
        waits.current.set(
          runId,
          setTimeout(
            () => {
              waits.current.delete(runId);
              setAgain((k) => k + 1);
            },
            Math.min(LOST_RETRY_MS * 2 ** (n - 1), MAX_LOST_RETRY_MS),
          ),
        );
      };
      const stop = subscribeRun(
        runId,
        {
          onEvent: (e) => {
            losses.current.delete(runId);
            if (e.type === "delegation.started") {
              open.set(e.delegationId, { id: e.delegationId, runId, agentId: e.toAgentId, task: e.task });
              publish();
            } else if (e.type === "delegation.finished" && open.delete(e.delegationId)) publish();
          },
          onEnd: (reason) => {
            drop(runId);
            if (reason === "lost") lost();
          },
        },
        { maxRetries: MAX_RETRIES },
      );
      subs.current.set(runId, stop);
    }
  }, [key, again]);

  useEffect(() => {
    const live = subs.current;
    const waiting = waits.current;
    return () => {
      for (const stop of live.values()) stop();
      live.clear();
      for (const wait of waiting.values()) clearTimeout(wait);
      waiting.clear();
    };
  }, []);

  const order = key ? key.split("\n") : [];
  return order.flatMap((runId) => byRun[runId] ?? []);
}
