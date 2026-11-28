// The call screen's delegates (`CallDelegates`, issue #64) against a fake `subscribeRun` and a fake
// call: rows stay for the whole call, marked by how each delegate ended; a hand-off's run feed given
// up on ("lost") keeps its rows and is followed again after a wait, from its first event, while the
// task still runs, without duplicating them; a finished row leaves the live area after a minute of
// being seen, and only then; the call ending stops every feed and every wait.
import type { RunEvent } from "@polvo/shared";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { subscribeRun, type RunStreamHandlers } from "../src/api";
import type { CallTask, CallView } from "../src/routes/call/controller";
import {
  CallDelegates,
  DELEGATE_SEEN_MS,
  FINISH_GRACE_MS,
  LOST_RETRY_MS,
  useCallDelegates,
  type DelegatesCall,
} from "../src/routes/call/useDelegates";

vi.mock("../src/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api")>()),
  subscribeRun: vi.fn(),
}));

/** Each feed the tracker opened: its run, its handlers, and whether it was stopped. */
interface Feed {
  runId: string;
  handlers: RunStreamHandlers;
  stopped: boolean;
}
let feeds: Feed[] = [];
const live = (runId: string) => feeds.filter((f) => f.runId === runId && !f.stopped);
/** The run's live feed ends on its own, as `subscribeRun` does: stopped, then `onEnd`. */
const end = (runId: string, reason: "lost" | "terminal") => {
  const [feed] = live(runId);
  feed!.stopped = true;
  feed!.handlers.onEnd(reason);
};
const send = (runId: string, e: RunEvent) => live(runId)[0]!.handlers.onEvent(e);

beforeEach(() => {
  vi.useFakeTimers();
  feeds = [];
  vi.mocked(subscribeRun).mockImplementation((runId, handlers) => {
    const feed: Feed = { runId, handlers, stopped: false };
    feeds.push(feed);
    return () => {
      feed.stopped = true;
    };
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.mocked(subscribeRun).mockReset();
});

/** A call whose tasks, lines and phase the test sets. */
function fakeCall(tasks: CallTask[] = []) {
  let view: Pick<CallView, "tasks" | "lines" | "phase"> = { tasks, lines: [], phase: "live" };
  const fns = new Set<() => void>();
  const call: DelegatesCall & { set: (v: Partial<typeof view>) => void } = {
    view: () => view,
    subscribe: (fn) => {
      fns.add(fn);
      return () => fns.delete(fn);
    },
    set: (v) => {
      view = { ...view, ...v };
      for (const fn of fns) fn();
    },
  };
  return call;
}

const running = (...ids: string[]): CallTask[] => ids.map((id) => ({ id, title: id, state: "running" }));
const done = (...ids: string[]): CallTask[] => ids.map((id) => ({ id, title: id, state: "done" }));
const started = (delegationId: string, seq: number) =>
  ({
    type: "delegation.started",
    seq,
    delegationId,
    toAgentId: "agent-stock",
    childSessionId: `s-${delegationId}`,
    childRunId: `r-${delegationId}`,
    task: `Task ${delegationId}`,
  }) as unknown as RunEvent;
const finished = (delegationId: string, seq: number, state = "succeeded") =>
  ({ type: "delegation.finished", seq, delegationId, state, summary: "Done.", costMicrousd: 0 }) as unknown as RunEvent;
const runEnded = (seq: number) => ({ type: "run.status", seq, status: "succeeded" }) as unknown as RunEvent;

describe("rows stay for the whole call", () => {
  it("a finished delegate stays, marked by how it ended; a failed one too", () => {
    const call = fakeCall(running("run-1"));
    const t = new CallDelegates(call);
    send("run-1", started("d1", 1));
    send("run-1", started("d2", 2));
    expect(t.snapshot().map((d) => [d.id, d.state])).toEqual([
      ["d1", "running"],
      ["d2", "running"],
    ]);
    send("run-1", finished("d1", 3));
    send("run-1", finished("d2", 4, "failed"));
    expect(t.snapshot().map((d) => [d.id, d.state, d.live])).toEqual([
      ["d1", "succeeded", true],
      ["d2", "failed", true],
    ]);
    expect(t.snapshot()[0]).toMatchObject({ childSessionId: "s-d1", childRunId: "r-d1", summary: "Done." });
  });

  it("they stay after the run ends; one still open then is stopped, not working", () => {
    const call = fakeCall(running("run-1"));
    const t = new CallDelegates(call);
    send("run-1", started("d1", 1));
    send("run-1", started("d2", 2));
    send("run-1", finished("d1", 3));
    act(() => {
      send("run-1", runEnded(4));
      end("run-1", "terminal");
    });
    expect(t.snapshot().map((d) => d.state)).toEqual(["succeeded", "stopped"]);
    // Not followed again.
    vi.advanceTimersByTime(10 * LOST_RETRY_MS);
    expect(feeds).toHaveLength(1);
  });

  it("they stay after the task stops running; its feed is let finish, for a while at most", () => {
    const call = fakeCall(running("run-1"));
    const t = new CallDelegates(call);
    send("run-1", started("d1", 1));
    call.set({ tasks: done("run-1") });
    // A late `delegation.finished` still lands.
    expect(live("run-1")).toHaveLength(1);
    send("run-1", finished("d1", 2));
    expect(t.snapshot().map((d) => d.state)).toEqual(["succeeded"]);
    send("run-1", started("d2", 3));
    vi.advanceTimersByTime(FINISH_GRACE_MS);
    expect(live("run-1")).toEqual([]);
    expect(t.snapshot().map((d) => [d.id, d.state])).toEqual([
      ["d1", "succeeded"],
      ["d2", "stopped"],
    ]);
  });

  it("each sits with its hand-off, in the tasks' order, and each knows the line it came after", () => {
    const call = fakeCall(running("run-1", "run-2"));
    const t = new CallDelegates(call);
    send("run-2", started("b1", 1));
    call.set({ lines: [{ id: 3, role: "agent", text: "On it." }] });
    send("run-1", started("a1", 1));
    expect(t.snapshot().map((d) => [d.id, d.runId, d.afterLine])).toEqual([
      ["a1", "run-1", 3],
      ["b1", "run-2", 0],
    ]);
  });
});

describe("a hand-off's run feed given up on", () => {
  it("keeps its rows, and is followed again after a wait: the replay does not duplicate them", () => {
    const call = fakeCall(running("run-1"));
    const t = new CallDelegates(call);
    send("run-1", started("d1", 1));
    send("run-1", finished("d1", 2));
    const before = t.snapshot();

    end("run-1", "lost");
    expect(t.snapshot()).toBe(before);
    // Not at once: a dead server is not asked again in a loop.
    expect(live("run-1")).toEqual([]);
    vi.advanceTimersByTime(LOST_RETRY_MS - 1);
    expect(feeds).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(feeds).toHaveLength(2);
    // From the first event: nothing new, nothing back to working, no flicker.
    send("run-1", started("d1", 1));
    expect(t.snapshot()).toBe(before);
    send("run-1", finished("d1", 2));
    expect(t.snapshot()).toBe(before);
    expect(t.snapshot().map((d) => [d.id, d.state])).toEqual([["d1", "succeeded"]]);
  });

  it("waits longer each time it is lost in a row", () => {
    new CallDelegates(fakeCall(running("run-1")));
    end("run-1", "lost");
    vi.advanceTimersByTime(LOST_RETRY_MS);
    expect(feeds).toHaveLength(2);

    end("run-1", "lost");
    vi.advanceTimersByTime(LOST_RETRY_MS);
    expect(feeds).toHaveLength(2);
    vi.advanceTimersByTime(LOST_RETRY_MS);
    expect(feeds).toHaveLength(3);
  });

  it("is not followed again once its task stopped running; what was open is stopped", () => {
    const call = fakeCall(running("run-1"));
    const t = new CallDelegates(call);
    send("run-1", started("d1", 1));
    end("run-1", "lost");
    call.set({ tasks: done("run-1") });
    vi.advanceTimersByTime(10 * LOST_RETRY_MS);
    expect(feeds).toHaveLength(1);
    expect(t.snapshot().map((d) => d.state)).toEqual(["stopped"]);
  });
});

describe("a finished row in the live area", () => {
  /** A tracker with one delegate that just finished. */
  function oneFinished() {
    const call = fakeCall(running("run-1"));
    const t = new CallDelegates(call);
    send("run-1", started("d1", 1));
    send("run-1", finished("d1", 2));
    const isLive = () => t.snapshot()[0]!.live;
    return { call, t, isLive };
  }

  it("leaves after a minute of being seen; a working one never does", () => {
    const call = fakeCall(running("run-1"));
    const t = new CallDelegates(call);
    t.setSeen(true);
    send("run-1", started("d1", 1));
    send("run-1", started("d2", 2));
    send("run-1", finished("d1", 3));
    vi.advanceTimersByTime(DELEGATE_SEEN_MS - 1);
    expect(t.snapshot().map((d) => d.live)).toEqual([true, true]);
    vi.advanceTimersByTime(1);
    expect(t.snapshot().map((d) => [d.id, d.live])).toEqual([
      ["d1", false],
      ["d2", true],
    ]);
    vi.advanceTimersByTime(10 * DELEGATE_SEEN_MS);
    expect(t.snapshot()[1]!.live).toBe(true);
  });

  it("time not seen does not count: finished while away, it shows a full minute once back", () => {
    const { t, isLive } = oneFinished();
    vi.advanceTimersByTime(5 * DELEGATE_SEEN_MS);
    expect(isLive()).toBe(true);
    t.setSeen(true);
    vi.advanceTimersByTime(20_000);
    // Away again (another page, or the tab hidden): the clock stops.
    t.setSeen(false);
    vi.advanceTimersByTime(5 * DELEGATE_SEEN_MS);
    expect(isLive()).toBe(true);
    t.setSeen(true);
    vi.advanceTimersByTime(DELEGATE_SEEN_MS - 20_000 - 1);
    expect(isLive()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isLive()).toBe(false);
  });

  it("is not taken away while it is held (open, or focus inside); it goes once let go", () => {
    const { t, isLive } = oneFinished();
    t.setSeen(true);
    t.hold("d1", true);
    vi.advanceTimersByTime(2 * DELEGATE_SEEN_MS);
    expect(isLive()).toBe(true);
    t.hold("d1", false);
    expect(isLive()).toBe(false);
  });

  it("the call screen counts as seen only while the tab is visible", () => {
    const call = fakeCall(running("run-1"));
    const { result, unmount } = renderHook(() => useCallDelegates(call));
    act(() => {
      send("run-1", started("d1", 1));
      send("run-1", finished("d1", 2));
    });
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    act(() => {
      vi.advanceTimersByTime(2 * DELEGATE_SEEN_MS);
    });
    expect(result.current.delegates[0]!.live).toBe(true);
    hidden.mockReturnValue("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    // Off the call screen (unmounted): the clock stops too.
    act(() => {
      vi.advanceTimersByTime(DELEGATE_SEEN_MS / 2);
    });
    unmount();
    vi.advanceTimersByTime(2 * DELEGATE_SEEN_MS);
    const back = renderHook(() => useCallDelegates(call));
    expect(back.result.current.delegates[0]!.live).toBe(true);
    act(() => {
      vi.advanceTimersByTime(DELEGATE_SEEN_MS / 2);
    });
    expect(back.result.current.delegates[0]!.live).toBe(false);
    back.unmount();
    hidden.mockRestore();
  });
});

describe("a finished hand-off's own row in the live area", () => {
  it("leaves after a minute of being seen once its task is done or failed; a running one never does", () => {
    const call = fakeCall(running("run-1", "run-2"));
    const t = new CallDelegates(call);
    t.setSeen(true);
    expect(t.gone().size).toBe(0);
    call.set({ tasks: [...done("run-1"), ...running("run-2")] });
    vi.advanceTimersByTime(DELEGATE_SEEN_MS - 1);
    expect([...t.gone()]).toEqual([]);
    vi.advanceTimersByTime(1);
    expect([...t.gone()]).toEqual(["run-1"]);
    vi.advanceTimersByTime(10 * DELEGATE_SEEN_MS);
    expect([...t.gone()]).toEqual(["run-1"]);
    // Failed counts as finished too; a second update of the same state starts no new clock.
    call.set({ tasks: [...done("run-1"), { id: "run-2", title: "run-2", state: "failed" }] });
    call.set({ tasks: [...done("run-1"), { id: "run-2", title: "run-2 again", state: "failed" }] });
    vi.advanceTimersByTime(DELEGATE_SEEN_MS);
    expect([...t.gone()].sort()).toEqual(["run-1", "run-2"]);
  });

  it("time not seen does not count, and a hand-off first seen finished gets its full minute", () => {
    const t = new CallDelegates(fakeCall(done("run-1")));
    vi.advanceTimersByTime(5 * DELEGATE_SEEN_MS);
    expect(t.gone().size).toBe(0);
    t.setSeen(true);
    vi.advanceTimersByTime(DELEGATE_SEEN_MS - 1);
    expect(t.gone().size).toBe(0);
    vi.advanceTimersByTime(1);
    expect(t.gone().has("run-1")).toBe(true);
  });

  it("the hook hands the screen which hand-offs' rows are gone", () => {
    const call = fakeCall(running("run-1"));
    const { result, unmount } = renderHook(() => useCallDelegates(call));
    act(() => call.set({ tasks: done("run-1") }));
    act(() => {
      vi.advanceTimersByTime(DELEGATE_SEEN_MS);
    });
    expect([...result.current.gone]).toEqual(["run-1"]);
    unmount();
  });
});

describe("the call ending", () => {
  it("stops every run feed, and no wait follows one again; the rows stay", () => {
    const call = fakeCall(running("run-1", "run-2", "run-3"));
    const t = new CallDelegates(call);
    send("run-1", started("d1", 1));
    expect(feeds.filter((f) => !f.stopped)).toHaveLength(3);
    end("run-3", "lost");

    call.set({ phase: "over" });
    expect(feeds.filter((f) => !f.stopped)).toEqual([]);
    vi.advanceTimersByTime(10 * LOST_RETRY_MS);
    expect(feeds).toHaveLength(3);
    expect(t.snapshot().map((d) => d.id)).toEqual(["d1"]);
  });

  it("what was still open is stopped, and every row leaves the live area for the transcript", () => {
    const call = fakeCall(running("run-1"));
    const t = new CallDelegates(call);
    t.setSeen(true);
    send("run-1", started("d1", 1));
    send("run-1", started("d2", 2));
    send("run-1", finished("d2", 3));
    expect(t.snapshot().map((d) => [d.id, d.state, d.live])).toEqual([
      ["d1", "running", true],
      ["d2", "succeeded", true],
    ]);

    call.set({ phase: "over" });
    expect(t.snapshot().map((d) => [d.id, d.state, d.live])).toEqual([
      ["d1", "stopped", false],
      ["d2", "succeeded", false],
    ]);
  });
});
