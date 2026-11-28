// The call screen's delegate rows (`useCallDelegates`, issue #64) against a fake `subscribeRun`: a
// hand-off's run feed given up on ("lost") is followed again after a wait, from its first event,
// while the task still runs; the wait grows; unmounting stops every feed and every wait.
import type { RunEvent } from "@polvo/shared";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { subscribeRun, type RunStreamHandlers } from "../src/api";
import type { CallTask } from "../src/routes/call/controller";
import { LOST_RETRY_MS, useCallDelegates } from "../src/routes/call/useDelegates";

vi.mock("../src/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api")>()),
  subscribeRun: vi.fn(),
}));

/** Each feed the hook opened: its run, its handlers, and whether it was stopped. */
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

const running = (...ids: string[]): CallTask[] => ids.map((id) => ({ id, title: id, state: "running" }));
const started = (delegationId: string, seq: number) =>
  ({
    type: "delegation.started",
    seq,
    delegationId,
    toAgentId: "agent-stock",
    childSessionId: "s",
    childRunId: "r",
    task: `Task ${delegationId}`,
  }) as unknown as RunEvent;

describe("a hand-off's run feed given up on", () => {
  it("takes its rows, and is followed again after a wait: the rows come back", () => {
    const { result } = renderHook(({ tasks }) => useCallDelegates(tasks), { initialProps: { tasks: running("run-1") } });
    const [first] = live("run-1");
    act(() => first!.handlers.onEvent(started("d1", 1)));
    expect(result.current.map((d) => d.id)).toEqual(["d1"]);

    act(() => end("run-1", "lost"));
    expect(result.current).toEqual([]);
    // Not at once: a dead server is not asked again in a loop.
    expect(live("run-1")).toEqual([]);
    act(() => {
      vi.advanceTimersByTime(LOST_RETRY_MS - 1);
    });
    expect(feeds).toHaveLength(1);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    const [again] = live("run-1");
    expect(again).toBeDefined();
    expect(feeds).toHaveLength(2);
    // From the first event: the replay brings the row back, once.
    act(() => {
      again!.handlers.onEvent(started("d1", 1));
      again!.handlers.onEvent(started("d1", 1));
    });
    expect(result.current.map((d) => d.id)).toEqual(["d1"]);
  });

  it("waits longer each time it is lost in a row", () => {
    renderHook(() => useCallDelegates(running("run-1")));
    act(() => end("run-1", "lost"));
    act(() => {
      vi.advanceTimersByTime(LOST_RETRY_MS);
    });
    expect(feeds).toHaveLength(2);

    act(() => end("run-1", "lost"));
    act(() => {
      vi.advanceTimersByTime(LOST_RETRY_MS);
    });
    expect(feeds).toHaveLength(2);
    act(() => {
      vi.advanceTimersByTime(LOST_RETRY_MS);
    });
    expect(feeds).toHaveLength(3);
  });

  it("is not followed again once its task stopped running", () => {
    const { rerender } = renderHook(({ tasks }) => useCallDelegates(tasks), { initialProps: { tasks: running("run-1") } });
    act(() => end("run-1", "lost"));
    rerender({ tasks: [] });
    act(() => {
      vi.advanceTimersByTime(10 * LOST_RETRY_MS);
    });
    expect(feeds).toHaveLength(1);
  });

  it("a run that ended is not followed again", () => {
    renderHook(() => useCallDelegates(running("run-1")));
    act(() => end("run-1", "terminal"));
    act(() => {
      vi.advanceTimersByTime(10 * LOST_RETRY_MS);
    });
    expect(feeds).toHaveLength(1);
  });
});

describe("unmounting (the hang-up, or the call ending)", () => {
  it("stops every run feed, and no wait follows one again", () => {
    const { unmount } = renderHook(() => useCallDelegates(running("run-1", "run-2", "run-3")));
    expect(feeds.filter((f) => !f.stopped)).toHaveLength(3);
    act(() => end("run-3", "lost"));

    unmount();
    expect(feeds.filter((f) => !f.stopped)).toEqual([]);
    act(() => {
      vi.advanceTimersByTime(10 * LOST_RETRY_MS);
    });
    expect(feeds).toHaveLength(3);
  });
});
