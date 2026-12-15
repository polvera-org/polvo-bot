import { useEffect, useSyncExternalStore } from "react";

import { usePageVisible } from "../../lib/visible";
import type { CallView } from "./controller";

/**
 * How long a finished hand-off's own row stays in the live area while the owner sees it (the call
 * screen in front, the tab visible). Time away does not count.
 */
export const HAND_OFF_SEEN_MS = 60_000;

/** What the tracker reads of the call: its view, and word of each change. */
export interface HandOffsCall {
  view: () => Pick<CallView, "tasks" | "phase">;
  subscribe: (fn: () => void) => () => void;
}

/** A finished hand-off's time in the live area: what is left of it, and since when it runs. */
interface Clock {
  left: number;
  since: number | null;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Which of one call's hand-offs have left the call screen's live area, for the whole call: it
 * lives beside the call, not the call screen, so leaving the screen and coming back loses nothing.
 * A hand-off's row leaves `HAND_OFF_SEEN_MS` of being seen (`setSeen`) after its task is done or
 * failed. Everything stops when the call is over.
 */
export class CallHandOffs {
  private readonly clocks = new Map<string, Clock>();
  /** Each hand-off's state as last seen, so a finish starts its row's clock once. */
  private readonly taskStates = new Map<string, string>();
  /** Hand-offs (by run id) whose row's time in the live area is up. */
  private goneTasks: ReadonlySet<string> = new Set();
  private readonly listeners = new Set<() => void>();
  private seen = false;
  private ended = false;
  private readonly unsubscribe: () => void;

  constructor(private readonly call: HandOffsCall) {
    this.unsubscribe = call.subscribe(() => this.sync());
    this.sync();
  }

  /** The hand-offs (run ids) whose own row has left the live area. */
  readonly gone = (): ReadonlySet<string> => this.goneTasks;

  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  /** The owner sees the call screen (true) or not (false): a finished row's clock runs only then. */
  setSeen(on: boolean): void {
    if (on === this.seen || this.ended) return;
    this.seen = on;
    for (const id of this.clocks.keys()) {
      if (on) this.runClock(id);
      else this.pauseClock(id);
    }
  }

  /** Stops every clock. */
  dispose(): void {
    if (this.ended) return;
    this.ended = true;
    this.unsubscribe();
    for (const c of this.clocks.values()) if (c.timer) clearTimeout(c.timer);
    this.clocks.clear();
  }

  private startClock(runId: string): void {
    this.clocks.set(runId, { left: HAND_OFF_SEEN_MS, since: null, timer: null });
    if (this.seen) this.runClock(runId);
  }

  private runClock(runId: string): void {
    const c = this.clocks.get(runId);
    if (!c || c.since !== null) return;
    c.since = Date.now();
    c.timer = setTimeout(
      () => {
        this.clocks.delete(runId);
        this.leave(runId);
      },
      Math.max(0, c.left),
    );
  }

  private pauseClock(runId: string): void {
    const c = this.clocks.get(runId);
    if (!c || c.since === null) return;
    c.left -= Date.now() - c.since;
    c.since = null;
    if (c.timer) clearTimeout(c.timer);
    c.timer = null;
  }

  /** Its time in the live area is up: it goes. */
  private leave(runId: string): void {
    if (this.goneTasks.has(runId)) return;
    this.goneTasks = new Set([...this.goneTasks, runId]);
    for (const fn of this.listeners) fn();
  }

  private sync(): void {
    if (this.ended) return;
    const view = this.call.view();
    if (view.phase === "over") {
      this.dispose();
      return;
    }
    // A hand-off that finished (or is first seen finished): its own row's clock starts.
    for (const t of view.tasks) {
      const before = this.taskStates.get(t.id);
      this.taskStates.set(t.id, t.state);
      if (t.state !== "running" && (before === undefined || before === "running"))
        this.startClock(t.id);
    }
  }
}

const trackers = new WeakMap<HandOffsCall, CallHandOffs>();

/** The call's hand-offs tracker, made on first use and kept with the call. */
export function handOffsOf(call: HandOffsCall): CallHandOffs {
  let t = trackers.get(call);
  if (!t) {
    t = new CallHandOffs(call);
    trackers.set(call, t);
  }
  return t;
}

/**
 * Which hand-offs' own rows are gone, for the call screen, which counts as seen while it is
 * mounted and the tab is visible.
 */
export function useCallHandOffs(call: HandOffsCall): {
  /** Hand-offs (run ids) whose own row has left the live area. */
  gone: ReadonlySet<string>;
} {
  const tracker = handOffsOf(call);
  const visible = usePageVisible();
  useEffect(() => {
    tracker.setSeen(visible);
    return () => tracker.setSeen(false);
  }, [tracker, visible]);
  const gone = useSyncExternalStore(tracker.subscribe, tracker.gone);
  return { gone };
}
