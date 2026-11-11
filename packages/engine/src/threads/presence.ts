// A thread's entry in the chat list: its state (idle, working, waiting on the owner, error) kept
// current from what the rows say, and `thread.changed` emitted whenever it may have moved.
import type { EventBus, Logger, SpaceRef } from "@polvo/kernel";
import {
  getActiveRun,
  getCurrentSegment,
  getThread,
  listSessionRuns,
  setThreadState,
} from "@polvo/db";
import type { ThreadState } from "@polvo/db";

import type { EngineApprovals } from "../approvals/index.js";
import { inSpace } from "../core/context.js";

export interface Presence {
  /** Recomputes the thread's state from its rows, stores it, and emits `thread.changed`. */
  refresh(space: SpaceRef, threadId: string | null): Promise<ThreadState | null>;
  /** Emits `thread.changed` without touching the state. */
  changed(space: SpaceRef, threadId: string | null): void;
  /** A thread being compacted shows as `compacting` until it is done. */
  setBusy(threadId: string, busy: boolean): void;
}

export function createPresence(deps: {
  approvals: EngineApprovals;
  events: EventBus;
  log: Logger;
}): Presence {
  const busy = new Set<string>();
  const changed = (space: SpaceRef, threadId: string | null) => {
    if (threadId) deps.events.emit("thread.changed", { spaceId: space.id, threadId });
  };
  return {
    changed,
    setBusy(threadId, on) {
      if (on) busy.add(threadId);
      else busy.delete(threadId);
    },
    async refresh(space, threadId) {
      if (!threadId) return null;
      try {
        const waiting = await deps.approvals.list(space, { status: "pending", threadId });
        const state = await inSpace(space, async (db): Promise<ThreadState | null> => {
          const thread = await getThread(db, threadId);
          if (!thread) return null;
          let next: ThreadState = "idle";
          const segment = await getCurrentSegment(db, threadId);
          const active = segment ? await getActiveRun(db, segment.id) : null;
          if (waiting.length > 0) next = "waiting";
          else if (busy.has(threadId)) next = "compacting";
          else if (active) next = "working";
          else if (segment) {
            const last = (await listSessionRuns(db, segment.id)).at(-1);
            if (last && ["failed", "timed_out", "capped"].includes(last.status)) next = "error";
          }
          if (thread.state !== next) await setThreadState(db, threadId, next);
          return next;
        });
        changed(space, threadId);
        return state;
      } catch (err) {
        deps.log.error({ threadId, err: String(err) }, "could not refresh a thread's state");
        return null;
      }
    },
  };
}
