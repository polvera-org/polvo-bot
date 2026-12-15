// One feed per run (`followRun`, issue #64 helper rows review): every place that follows a run (a
// call hand-off's row, its opened run) shares one `subscribeRun`, closed when the last of them
// leaves; who joins late gets what came so far.
import type { RunEvent } from "@polvo/shared";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { subscribeRun, type RunStreamHandlers } from "../src/api";
import { useHelperRun } from "../src/routes/chat/Helper";
import { followRun } from "../src/routes/chat/runFeeds";

vi.mock("../src/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api")>()),
  subscribeRun: vi.fn(),
}));
vi.mock("../src/api/agents", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api/agents")>()),
  useAgents: () => ({ data: [] }),
}));

interface Feed {
  runId: string;
  handlers: RunStreamHandlers;
  stopped: boolean;
}
let feeds: Feed[] = [];
const open = (runId: string) => feeds.filter((f) => f.runId === runId && !f.stopped);

beforeEach(() => {
  feeds = [];
  vi.mocked(subscribeRun).mockImplementation((runId, handlers) => {
    const feed: Feed = { runId, handlers, stopped: false };
    feeds.push(feed);
    return () => {
      feed.stopped = true;
    };
  });
});
afterEach(() => vi.mocked(subscribeRun).mockReset());

let seq = 0;
const ev = (body: Record<string, unknown>) =>
  ({ runId: "r", seq: ++seq, at: "2026-11-28T10:00:00.000Z", ...body }) as unknown as RunEvent;
const handlers = () => ({ onEvent: vi.fn(), onEnd: vi.fn(), onConnection: vi.fn() });

describe("followRun", () => {
  it("opens one feed for many followers, and closes it when the last one leaves", () => {
    const a = handlers();
    const b = handlers();
    const stopA = followRun("r1", a);
    const stopB = followRun("r1", b);
    expect(feeds).toHaveLength(1);
    const e = ev({ type: "run.status", status: "running" });
    feeds[0]!.handlers.onEvent(e);
    expect(a.onEvent).toHaveBeenCalledWith(e);
    expect(b.onEvent).toHaveBeenCalledWith(e);
    stopA();
    expect(open("r1")).toHaveLength(1);
    stopB();
    expect(open("r1")).toHaveLength(0);
    // Followed again later: a new feed.
    const stopC = followRun("r1", handlers());
    expect(feeds).toHaveLength(2);
    stopC();
  });

  it("who joins late gets every event so far, then how the feed stands", () => {
    const stopA = followRun("r2", handlers());
    const first = ev({ type: "run.status", status: "running" });
    const last = ev({ type: "run.status", status: "succeeded" });
    feeds[0]!.handlers.onEvent(first);
    feeds[0]!.handlers.onConnection!("reconnecting");
    const late = handlers();
    const stopLate = followRun("r2", late);
    expect(late.onEvent.mock.calls.map(([e]) => e)).toEqual([first]);
    expect(late.onConnection).toHaveBeenCalledWith("reconnecting");
    feeds[0]!.handlers.onEvent(last);
    feeds[0]!.handlers.onEnd("terminal");
    const later = handlers();
    const stopLater = followRun("r2", later);
    expect(later.onEvent.mock.calls.map(([e]) => e)).toEqual([first, last]);
    expect(later.onEnd).toHaveBeenCalledWith("terminal");
    expect(feeds).toHaveLength(1);
    stopA();
    stopLate();
    stopLater();
  });

  it("a feed given up on is let go: the next follower opens a new one", () => {
    const a = handlers();
    const stopA = followRun("r3", a);
    feeds[0]!.stopped = true;
    feeds[0]!.handlers.onEnd("lost");
    expect(a.onEnd).toHaveBeenCalledWith("lost");
    const stopB = followRun("r3", handlers());
    expect(feeds).toHaveLength(2);
    stopA();
    expect(open("r3")).toHaveLength(1);
    stopB();
    expect(open("r3")).toHaveLength(0);
  });
});

describe("a running hand-off's run drawn twice (useHelperRun)", () => {
  it("follows its run over one feed; the feed closes once both are gone", () => {
    const a = renderHook(() => useHelperRun("child-1"));
    const b = renderHook(() => useHelperRun("child-1"));
    expect(feeds.filter((f) => f.runId === "child-1")).toHaveLength(1);
    a.unmount();
    expect(open("child-1")).toHaveLength(1);
    b.unmount();
    expect(open("child-1")).toHaveLength(0);
  });

  it("a hand-off that is done (no run to follow) follows nothing", () => {
    renderHook(() => useHelperRun(null));
    expect(feeds).toHaveLength(0);
  });
});
