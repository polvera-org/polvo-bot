// One feed per run (`followRun`, issue #64 helper rows review): every place that follows a run (a
// helper's row in the call screen's live area and in its transcript, its opened run) shares one
// `subscribeRun`, closed when the last of them leaves; who joins late gets what came so far. A
// hand-off in an old chat whose run ended with no word from its helper (a restart) is stopped, and
// follows nothing.
import type { RunEvent, RunState } from "@polvo/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { subscribeRun, type RunStreamHandlers } from "../src/api";
import { UNKNOWN_AGENT } from "../src/lib/agents";
import { Conversation } from "../src/routes/chat/Conversation";
import { ChatEnvContext, type ChatEnv } from "../src/routes/chat/env";
import { Helper } from "../src/routes/chat/Helper";
import type { Row } from "../src/routes/chat/history";
import { newRunView } from "../src/routes/chat/run";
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

function row(testId: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <Helper
          agentId="agent-stock"
          childSessionId="s1"
          childRunId="child-1"
          state="working"
          summary={null}
          threadId="t1"
          testId={testId}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("a running helper drawn twice (the call screen's live row and its transcript row)", () => {
  it("follows its run over one feed while both are closed; the feed closes once both are gone", () => {
    const live = row("call-delegate");
    const aside = row("call-transcript-helper");
    expect(screen.getAllByTestId(/call-/)).toHaveLength(2);
    expect(feeds.filter((f) => f.runId === "child-1")).toHaveLength(1);
    expect(open("child-1")).toHaveLength(1);
    live.unmount();
    expect(open("child-1")).toHaveLength(1);
    aside.unmount();
    expect(open("child-1")).toHaveLength(0);
  });

  it("a helper that is done follows nothing", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <Helper
            agentId="agent-stock"
            childSessionId="s1"
            childRunId="child-2"
            state="done"
            summary="Done."
            threadId="t1"
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(feeds).toHaveLength(0);
  });
});

const env: ChatEnv = {
  threadId: "t1",
  agent: UNKNOWN_AGENT,
  asker: null,
  lookOf: () => UNKNOWN_AGENT,
  session: null,
  workspaceName: null,
  readOnly: false,
  thinksWith: (h, m) => `${h} ${m}`,
  openModel: null,
  say: null,
};

/** A chat with one turn, whose run (in `status`) handed work off and never heard how it went. */
function chatWithHandOff(status: RunState) {
  const row: Row = {
    kind: "turn",
    id: "turn:p1",
    at: "2026-11-28T10:00:00.000Z",
    run: {
      ...newRunView("p1", status),
      parts: [
        {
          kind: "delegation",
          id: "d1",
          seq: 1,
          toAgentId: "agent-stock",
          childSessionId: "s1",
          childRunId: "child-3",
          task: "Count the stock.",
          state: null,
          summary: null,
          at: "2026-11-28T10:00:00.000Z",
        },
      ],
    },
    live: false,
    prompt: null,
    sessionId: null,
    memory: null,
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ChatEnvContext.Provider value={env}>
          <Conversation
            rows={[row]}
            hasOlder={false}
            loadingOlder={false}
            olderFailed={false}
            onLoadOlder={() => undefined}
            onRemoveQueued={null}
          />
        </ChatEnvContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return screen.getByTestId("handoff-card");
}

describe("a hand-off in an old chat that never heard back (a restart cut it off)", () => {
  it("shows as stopped, as the call screen does, and opens no feed", () => {
    const row = chatWithHandOff("failed");
    expect(row.dataset.state).toBe("stopped");
    expect(row).toHaveTextContent("Stopped before it finished.");
    expect(row).not.toHaveTextContent("Working on it…");
    expect(feeds).toHaveLength(0);
  });

  it("while its run still goes, it is working, and its run is followed", () => {
    const row = chatWithHandOff("running");
    expect(row.dataset.state).toBe("working");
    expect(feeds.map((f) => f.runId)).toEqual(["child-3"]);
  });
});
