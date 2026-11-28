import type { RunState } from "@polvo/shared";
import { useCallback, useEffect, useSyncExternalStore } from "react";

import { subscribeRun } from "../../api";
import { usePageVisible } from "../../lib/visible";
import type { CallView } from "./controller";

/**
 * Where a delegate is: `running` from `delegation.started`, then the `state` of its
 * `delegation.finished`; `stopped` when its hand-off's run ended (or stopped being followed) with
 * no `delegation.finished` for it.
 */
export type CallDelegateState = RunState | "stopped";

/**
 * Work a hand-off from the call handed on to another agent: one per `delegation.started` on the
 * hand-off's run, kept for the rest of the call. Read from the run's own feed, for the owner's
 * screen only: the talker never sees it, and it is not part of the call's transcript.
 */
export interface CallDelegate {
  /** The delegation's id. */
  id: string;
  /** The hand-off's run (the call task) that handed it on. */
  runId: string;
  agentId: string;
  childSessionId: string;
  childRunId: string;
  /** The delegation message as the run's log keeps it (cut by the server at 2,000 characters). */
  task: string;
  state: CallDelegateState;
  summary: string | null;
  /** The transcript line it came after (its place in the transcript); 0: before any line. */
  afterLine: number;
  /**
   * Still in the call screen's live area (under its hand-off); false once its time there is up, or
   * the call is over.
   */
  live: boolean;
}

/** Attempts in a row before a hand-off's feed is given up on; the call's own events go on. */
const MAX_RETRIES = 5;
/** The wait before a feed given up on is followed again; doubles each time in a row, up to a cap. */
export const LOST_RETRY_MS = 5_000;
const MAX_LOST_RETRY_MS = 60_000;
/**
 * How long a feed is still followed after its task stopped running: long enough for the run's last
 * events (a late `delegation.finished`, the run's end) to come in on their own stream.
 */
export const FINISH_GRACE_MS = 10_000;
/**
 * How long a finished delegate, or a finished hand-off, stays in the live area while the owner sees
 * it (the call screen in front, the tab visible). Time away does not count; a delegate then lives
 * on in the transcript.
 */
export const DELEGATE_SEEN_MS = 60_000;

/** What the tracker reads of the call: its view, and word of each change. */
export interface DelegatesCall {
  view: () => Pick<CallView, "tasks" | "lines" | "phase">;
  subscribe: (fn: () => void) => () => void;
}

const isOpen = (s: CallDelegateState) => s === "running" || s === "queued";

/** The id a hand-off's own row goes by for `hold` and its clock, apart from its delegates' ids. */
const HAND_OFF = "handoff:";
const handOffKey = (runId: string) => `${HAND_OFF}${runId}`;

/** A finished delegate's time in the live area: what is left of it, and since when it runs. */
interface Clock {
  left: number;
  since: number | null;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * The delegates of one call's hand-offs, for the whole call: it lives beside the call, not the
 * call screen, so leaving the screen and coming back loses nothing. Each running task's run is
 * followed over its event feed (`subscribeRun`, from its first event); a task that stops running is
 * followed for `FINISH_GRACE_MS` at most, and a task that no longer runs is never followed anew.
 * A run that ends, or stops being followed, marks what is still open `stopped`. A feed given up on
 * (`lost`: a server restart, a laptop asleep) keeps its rows and is followed again from the first
 * event after a wait, while its task still runs; the replay merges by delegation id. A finished
 * delegate leaves the live area after `DELEGATE_SEEN_MS` of being seen (`setSeen`), not while it is
 * held (`hold`: open, or focus inside). A hand-off's own row does the same once its task is done or
 * failed (`gone`; held by `handOffKey`). Everything stops when the call is over; the rows stay, in
 * the transcript only, and what was still open is stopped.
 */
export class CallDelegates {
  private readonly rows = new Map<string, Map<string, CallDelegate>>();
  private readonly subs = new Map<string, () => void>();
  private readonly waits = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly losses = new Map<string, number>();
  private readonly graces = new Map<string, ReturnType<typeof setTimeout>>();
  /** Runs done with: their run ended, or they stopped being followed. Never followed again. */
  private readonly over = new Set<string>();
  private readonly clocks = new Map<string, Clock>();
  /** Finished delegates whose time in the live area is up, and those held there. */
  private readonly due = new Set<string>();
  private readonly held = new Set<string>();
  /** Each hand-off's state as last seen, so a finish starts its row's clock once. */
  private readonly taskStates = new Map<string, string>();
  /** Hand-offs (by run id) whose row's time in the live area is up. */
  private goneTasks: ReadonlySet<string> = new Set();
  private readonly listeners = new Set<() => void>();
  private want = new Set<string>();
  private order = "";
  private seen = false;
  private ended = false;
  private list: readonly CallDelegate[] = [];
  private readonly unsubscribe: () => void;

  constructor(private readonly call: DelegatesCall) {
    this.unsubscribe = call.subscribe(() => this.sync());
    this.sync();
  }

  /** Every delegate, grouped by hand-off in the tasks' order, oldest first in each. */
  readonly snapshot = (): readonly CallDelegate[] => this.list;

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

  /** A row is open or has focus inside: it stays in the live area until let go. */
  hold(id: string, on: boolean): void {
    if (on) {
      this.held.add(id);
      return;
    }
    this.held.delete(id);
    if (this.due.has(id)) this.leave(id);
  }

  /**
   * Stops every feed, wait and clock. The rows stay, out of the live area (the transcript keeps
   * them); one still open is stopped, as no word on it will come any more.
   */
  dispose(): void {
    if (this.ended) return;
    this.ended = true;
    this.unsubscribe();
    for (const stop of this.subs.values()) stop();
    this.subs.clear();
    for (const t of [...this.waits.values(), ...this.graces.values()]) clearTimeout(t);
    this.waits.clear();
    this.graces.clear();
    for (const c of this.clocks.values()) if (c.timer) clearTimeout(c.timer);
    this.clocks.clear();
    let changed = false;
    for (const rows of this.rows.values())
      for (const d of [...rows.values()]) {
        if (!d.live && !isOpen(d.state)) continue;
        rows.set(d.id, { ...d, state: isOpen(d.state) ? "stopped" : d.state, live: false });
        changed = true;
      }
    if (changed) this.publish();
  }

  private publish(): void {
    const tasks = this.call.view().tasks.map((t) => t.id);
    const runs = [...tasks, ...[...this.rows.keys()].filter((r) => !tasks.includes(r))];
    this.list = runs.flatMap((r) => [...(this.rows.get(r)?.values() ?? [])]);
    for (const fn of this.listeners) fn();
  }

  private put(d: CallDelegate): void {
    const before = this.rows.get(d.runId)?.get(d.id);
    this.rows.get(d.runId)?.set(d.id, d);
    if (before && isOpen(before.state) && !isOpen(d.state)) this.startClock(d.id);
  }

  private startClock(id: string): void {
    this.clocks.set(id, { left: DELEGATE_SEEN_MS, since: null, timer: null });
    if (this.seen) this.runClock(id);
  }

  private runClock(id: string): void {
    const c = this.clocks.get(id);
    if (!c || c.since !== null) return;
    c.since = Date.now();
    c.timer = setTimeout(
      () => {
        this.clocks.delete(id);
        this.due.add(id);
        this.leave(id);
      },
      Math.max(0, c.left),
    );
  }

  private pauseClock(id: string): void {
    const c = this.clocks.get(id);
    if (!c || c.since === null) return;
    c.left -= Date.now() - c.since;
    c.since = null;
    if (c.timer) clearTimeout(c.timer);
    c.timer = null;
  }

  /** Its time in the live area is up: it goes, unless it is held. */
  private leave(id: string): void {
    if (this.held.has(id)) return;
    if (id.startsWith(HAND_OFF)) {
      const runId = id.slice(HAND_OFF.length);
      if (this.goneTasks.has(runId)) return;
      this.goneTasks = new Set([...this.goneTasks, runId]);
      this.publish();
      return;
    }
    for (const rows of this.rows.values()) {
      const d = rows.get(id);
      if (!d?.live) continue;
      rows.set(id, { ...d, live: false });
      this.publish();
    }
  }

  /** The run is over for this call: what is still open is stopped, and it is not followed again. */
  private settle(runId: string): void {
    this.over.add(runId);
    const grace = this.graces.get(runId);
    if (grace) clearTimeout(grace);
    this.graces.delete(runId);
    const rows = this.rows.get(runId);
    if (!rows) return;
    let changed = false;
    for (const d of [...rows.values()])
      if (isOpen(d.state)) {
        this.put({ ...d, state: "stopped" });
        changed = true;
      }
    if (changed) this.publish();
  }

  private sync(): void {
    if (this.ended) return;
    const view = this.call.view();
    if (view.phase === "over") {
      this.dispose();
      return;
    }
    const order = view.tasks.map((t) => t.id).join("\n");
    // A hand-off that finished (or is first seen finished): its own row's clock starts.
    for (const t of view.tasks) {
      const before = this.taskStates.get(t.id);
      this.taskStates.set(t.id, t.state);
      if (t.state !== "running" && (before === undefined || before === "running"))
        this.startClock(handOffKey(t.id));
    }
    const want = new Set(view.tasks.filter((t) => t.state === "running").map((t) => t.id));
    this.want = want;
    for (const [runId, stop] of this.subs) {
      if (want.has(runId) || this.graces.has(runId)) continue;
      this.graces.set(
        runId,
        setTimeout(() => {
          this.graces.delete(runId);
          if (this.subs.get(runId) !== stop) return;
          stop();
          this.subs.delete(runId);
          this.settle(runId);
        }, FINISH_GRACE_MS),
      );
    }
    for (const [runId, wait] of this.waits) {
      if (want.has(runId)) continue;
      clearTimeout(wait);
      this.waits.delete(runId);
      this.settle(runId);
    }
    for (const runId of this.losses.keys()) if (!want.has(runId)) this.losses.delete(runId);
    for (const runId of want) {
      if (this.subs.has(runId) || this.waits.has(runId) || this.over.has(runId)) continue;
      this.follow(runId);
    }
    if (order !== this.order) {
      this.order = order;
      if (this.list.length) this.publish();
    }
  }

  private follow(runId: string): void {
    if (!this.rows.has(runId)) this.rows.set(runId, new Map());
    const rows = this.rows.get(runId)!;
    const lost = () => {
      if (!this.want.has(runId)) return this.settle(runId);
      const n = (this.losses.get(runId) ?? 0) + 1;
      this.losses.set(runId, n);
      this.waits.set(
        runId,
        setTimeout(
          () => {
            this.waits.delete(runId);
            this.sync();
          },
          Math.min(LOST_RETRY_MS * 2 ** (n - 1), MAX_LOST_RETRY_MS),
        ),
      );
    };
    const stop = subscribeRun(
      runId,
      {
        onEvent: (e) => {
          this.losses.delete(runId);
          if (e.type === "delegation.started") {
            // A replay after a lost feed brings it again: the row there is kept as it is.
            if (rows.has(e.delegationId)) return;
            rows.set(e.delegationId, {
              id: e.delegationId,
              runId,
              agentId: e.toAgentId,
              childSessionId: e.childSessionId,
              childRunId: e.childRunId,
              task: e.task,
              state: "running",
              summary: null,
              afterLine: this.call.view().lines.at(-1)?.id ?? 0,
              live: true,
            });
            this.publish();
          } else if (e.type === "delegation.finished") {
            const d = rows.get(e.delegationId);
            if (!d || (d.state === e.state && d.summary === e.summary)) return;
            this.put({ ...d, state: e.state, summary: e.summary });
            this.publish();
          }
        },
        onEnd: (reason) => {
          if (this.subs.get(runId) !== stop) return;
          this.subs.delete(runId);
          if (reason === "lost") lost();
          else this.settle(runId);
        },
      },
      { maxRetries: MAX_RETRIES },
    );
    this.subs.set(runId, stop);
  }
}

const trackers = new WeakMap<DelegatesCall, CallDelegates>();

/** The call's delegates tracker, made on first use and kept with the call. */
export function delegatesOf(call: DelegatesCall): CallDelegates {
  let t = trackers.get(call);
  if (!t) {
    t = new CallDelegates(call);
    trackers.set(call, t);
  }
  return t;
}

/**
 * The call's delegates and which hand-offs' own rows are gone, for the call screen, which counts as
 * seen while it is mounted and the tab is visible. `hold` keeps a row in the live area while it is
 * open or has focus (a hand-off's row by `handOffKey`).
 */
export function useCallDelegates(call: DelegatesCall): {
  delegates: readonly CallDelegate[];
  /** Hand-offs (run ids) whose own row has left the live area. */
  gone: ReadonlySet<string>;
  hold: (id: string, on: boolean) => void;
} {
  const tracker = delegatesOf(call);
  const visible = usePageVisible();
  useEffect(() => {
    tracker.setSeen(visible);
    return () => tracker.setSeen(false);
  }, [tracker, visible]);
  const delegates = useSyncExternalStore(tracker.subscribe, tracker.snapshot);
  const gone = useSyncExternalStore(tracker.subscribe, tracker.gone);
  const hold = useCallback((id: string, on: boolean) => tracker.hold(id, on), [tracker]);
  return { delegates, gone, hold };
}
