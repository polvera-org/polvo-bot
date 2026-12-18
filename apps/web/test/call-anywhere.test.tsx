// The call goes on away from its screen (issue #64, round 2), on the mock with a fake call voice:
// the shell holds the call, the call bar shows it anywhere but on the call screen (the top of the
// chat list, or the top of the window on a phone), its mute, voice and hang-up controls, what waits
// back on the call screen, one call at a time, a call that ends on its own while the owner is
// elsewhere, the microphone let go on every way out, the composer's microphone while a call is
// going, and `useLiveCall()`. No network, no microphone.
import { ToastProvider } from "@polvo/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createQueryClient } from "../src/api/queryClient";
import { LiveCallProvider, useLiveCall, useLiveCallControl } from "../src/layout/LiveCall";
import {
  askMockCallApproval,
  setCallsMock,
  setDictationMock,
  setMockCallVoice,
} from "../src/mock/domains/calls";
import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { Composer, WRITE_UP_WAIT_MS } from "../src/routes/chat/Composer";
import { MIC_ON_CALL } from "../src/routes/chat/dictation";
import { setActiveSpaceId } from "../src/state/activeSpace";
import {
  CALL_PATH,
  THREAD,
  connect,
  ends,
  fakeVoice,
  openCall,
  sent,
} from "./call-helpers";
import { user } from "./chat-helpers";
import { renderApp, startMockServer } from "./helpers";

type App = Awaited<ReturnType<typeof openCall>>;

const bar = () => screen.queryByTestId("call-bar");
const path = (app: App) => app.router.state.location.pathname;

/** Leaves the call screen for somewhere else in the app. */
async function go(app: App, to: string) {
  await act(async () => {
    await app.router.navigate(to);
  });
}

/** A call, connected, with a line said (so its chat gets a card), and the owner gone elsewhere. */
async function callThenLeave(to = "/settings/general", o: { viewport?: "phone" } = {}) {
  const voice = fakeVoice();
  const app = await openCall(voice, CALL_PATH, SPACE.cobu, o.viewport);
  await connect(voice);
  act(() => voice.start!.events.onLine("owner", "Check the invoices, please."));
  await go(app, to);
  await waitFor(() => expect(bar()).not.toBeNull());
  return { voice, app };
}

/**
 * The hang-up's answer waits until `release()`, as it does while Polvo summarises the call: the
 * request is made (and recorded) at once, its 204 comes later.
 */
function holdEnds(app: App): () => void {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const through = app.server.fetch;
  app.server.fetch = (url, init) =>
    String(url).includes("/end")
      ? through(url, init).then(async (res) => {
          await gate;
          return res;
        })
      : through(url, init);
  return release;
}

/** The URLs the app asked for, in order. */
const urlsOf = (app: App) =>
  (app.requests.mock.calls as [string, RequestInit | undefined][]).map(([u]) => String(u));

beforeEach(() => {
  setCallsMock("on");
  setDictationMock("on");
});
afterEach(async () => {
  cleanup();
  await new Promise((r) => setTimeout(r, 10));
  setMockCallVoice(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the call goes on away from its screen", () => {
  it("across route changes: the voice stays, and back on the call screen everything is as it was", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    act(() => {
      voice.start!.events.onLine("owner", "What is on this week?");
      voice.start!.clientTools.show_page!({ title: "This week", markdown: "# Three things" });
    });
    await go(app, "/settings/general");
    await go(app, `/chat/${threadOf(AGENT.cobuCopy)}`);
    // Still on the call: nothing ended, and what happens keeps coming in.
    expect(voice.ended).toBe(0);
    expect(ends(app)).toEqual([]);
    act(() => voice.start!.events.onLine("agent", "Three things, on your screen."));

    await go(app, CALL_PATH);
    expect(screen.getByTestId("call-status")).toHaveTextContent("Listening");
    const lines = screen.getAllByTestId("call-line").map((l) => l.textContent);
    expect(lines).toEqual([
      expect.stringContaining("What is on this week?"),
      expect.stringContaining("Three things, on your screen."),
    ]);
    expect(screen.getByTestId("call-card")).toHaveTextContent("This week");
    // The same call: no second start.
    expect(voice.joins).toBe(1);
  });
});

describe("the call bar", () => {
  it("shows off the call screen, not on it, and leads back to the call", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    expect(bar()).toBeNull();

    await go(app, "/settings/general");
    const b = await screen.findByTestId("call-bar");
    // At the top of the sidebar on a wide screen (here Settings' own, in place of the chat list).
    expect(within(screen.getByRole("complementary", { name: "Settings" })).getByTestId("call-bar")).toBe(b);
    expect(b.dataset.place).toBe("side");
    expect(b).toHaveTextContent("On a call with Shop Assistant");
    expect(within(b).getByTestId("call-bar-status")).toHaveTextContent("Listening");
    expect(within(b).getByTestId("call-bar-time")).toHaveTextContent(/^\d+:\d\d$/);
    act(() => voice.start!.events.onMode("speaking"));
    expect(within(b).getByTestId("call-bar-status")).toHaveTextContent("Speaking");

    const link = within(b).getByTestId("call-bar-link");
    // Its name stays put: the clock and the notices are not read as part of it.
    expect(within(b).getByRole("link", { name: "On a call with Shop Assistant: back to the call" })).toBe(link);
    expect(within(b).getByTestId("call-bar-time")).toHaveAttribute("aria-hidden", "true");
    expect(link.getAttribute("href")).toBe(CALL_PATH);
    await user().click(link);
    await waitFor(() => expect(path(app)).toBe(`/call/${AGENT.cobuShop}`));
    expect(bar()).toBeNull();
    expect(voice.ended).toBe(0);
  });

  it("mute, the agent's voice and hang-up work from the bar as they do on the call screen", async () => {
    const { voice, app } = await callThenLeave(`/chat/${THREAD}`);
    const b = within(screen.getByTestId("call-bar"));
    const controls = within(b.getByRole("group", { name: "Call controls" }));
    expect(controls.getAllByRole("button").map((x) => x.getAttribute("aria-label"))).toEqual([
      "Mute your microphone",
      "Mute Shop Assistant's voice",
      "Hang up",
    ]);
    await user().click(controls.getByRole("button", { name: "Mute your microphone" }));
    expect(voice.muted).toEqual([true]);
    expect(controls.getByRole("button", { name: "Mute your microphone" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(b.getByTestId("call-bar-status")).toHaveTextContent("Muted");
    await user().click(controls.getByRole("button", { name: "Mute Shop Assistant's voice" }));
    expect(voice.volumes).toEqual([0]);

    // The screen shows the same: both pressed.
    await go(app, CALL_PATH);
    expect(screen.getByRole("button", { name: "Mute your microphone" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Mute Shop Assistant's voice" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Hang up from the bar, on the chat: the call ends where the owner is, and the chat gets its card.
    await go(app, `/chat/${THREAD}`);
    await user().click(
      within(await screen.findByTestId("call-bar")).getByRole("button", { name: "Hang up" }),
    );
    expect(voice.ended).toBe(1);
    await waitFor(() => expect(ends(app)).toHaveLength(1));
    expect(ends(app)[0]![0]).toContain(`/calls/${voice.start!.callId}/end`);
    expect(bar()).toBeNull();
    expect(path(app)).toBe(`/chat/${THREAD}`);
    expect(await screen.findByTestId("call-card")).toBeInTheDocument();
  });

  it("says when something waits back on the call screen: an approval, a new card", async () => {
    const { voice, app } = await callThenLeave();
    const notices = () => screen.getByTestId("call-bar-notices");
    expect(notices()).toHaveAttribute("aria-live", "polite");
    expect(notices()).toBeEmptyDOMElement();

    act(() => {
      askMockCallApproval(voice.start!.callId);
    });
    await waitFor(() => expect(notices()).toHaveTextContent("Needs your OK"));
    // Answered on the call screen, not in the bar.
    expect(within(screen.getByTestId("call-bar")).queryByRole("button", { name: "Allow" })).toBeNull();
    expect(screen.getByTestId("call-bar").dataset.asks).toBe("true");

    act(() => {
      voice.start!.clientTools.show_page!({ title: "Invoices", markdown: "Two overdue." });
    });
    expect(notices()).toHaveTextContent("New on the call screen");

    // Seen on the call screen: no longer new once the owner leaves again.
    await go(app, CALL_PATH);
    expect(screen.getByTestId("call-card")).toHaveTextContent("Invoices");
    await go(app, "/settings/general");
    await waitFor(() => expect(bar()).not.toBeNull());
    expect(notices()).not.toHaveTextContent("New on the call screen");
    expect(notices()).toHaveTextContent("Needs your OK");
  });

  it("on a phone it is at the top of the window, where the chat list is not shown", async () => {
    await callThenLeave("/settings/general", { viewport: "phone" });
    const b = screen.getByTestId("call-bar");
    expect(b.dataset.place).toBe("top");
    expect(b.parentElement).toHaveClass("shell", "shell--call-top");
    expect(screen.getByRole("complementary", { name: "Agents" })).not.toContainElement(b);
    expect(b).toHaveTextContent("On a call with Shop Assistant");
    expect(within(b).getByRole("button", { name: "Hang up" })).toBeInTheDocument();
  });
});

describe("one call at a time", () => {
  it("a call with another agent is refused while one is going, with the way to the live call", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    const other = `/call/${AGENT.cobuCopy}?thread=${threadOf(AGENT.cobuCopy)}`;
    await go(app, other);
    const busy = await screen.findByTestId("call-busy");
    expect(busy).toHaveTextContent("You are already on a call");
    expect(busy).toHaveTextContent("Shop Assistant");
    expect(voice.ended).toBe(0);
    // Only the first call was started.
    expect(voice.joins).toBe(1);
    // The bar shows here too: this is not the call's screen.
    expect(bar()).not.toBeNull();

    await user().click(within(busy).getByRole("button", { name: "Go to the call" }));
    await waitFor(() => expect(path(app)).toBe(`/call/${AGENT.cobuShop}`));
    expect(screen.getByTestId("call-status")).toHaveTextContent("Listening");
  });
});

describe("a call that ends on its own while the owner is elsewhere", () => {
  it("dropped: a toast in plain words with the way to the chat; the microphone let go", async () => {
    const { voice, app } = await callThenLeave();
    act(() => voice.start!.events.onDisconnect("error", "ICE failed"));
    expect(voice.ended).toBe(1);
    await waitFor(() => expect(bar()).toBeNull());
    expect(await screen.findByText("The call dropped")).toBeInTheDocument();
    await user().click(screen.getByRole("button", { name: "Open the chat" }));
    await waitFor(() => expect(path(app)).toBe(`/chat/${THREAD}`));
  });

  it("seen on the call screen: no toast once the owner leaves it", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    act(() => voice.start!.events.onDisconnect("agent"));
    await screen.findByTestId("call-over");
    await user().click(screen.getByRole("button", { name: "Back to the chat" }));
    await waitFor(() => expect(path(app)).toBe(`/chat/${THREAD}`));
    expect(screen.queryByText("The call ended")).toBeNull();
    expect(bar()).toBeNull();
  });
});

describe("the microphone is let go on every way out", () => {
  it("hang-up from the call screen", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    await user().click(screen.getByRole("button", { name: "Hang up" }));
    expect(voice.ended).toBe(1);
    await waitFor(() => expect(path(app)).toBe(`/chat/${THREAD}`));
    expect(bar()).toBeNull();
  });

  it("hang-up from the bar; focus lands on the main region, not the page's body", async () => {
    const { voice } = await callThenLeave();
    await user().click(within(screen.getByTestId("call-bar")).getByRole("button", { name: "Hang up" }));
    expect(voice.ended).toBe(1);
    await waitFor(() => expect(bar()).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  it("switching space: the call ends first, its hang-up still in its own space", async () => {
    const { voice, app } = await callThenLeave("/");
    await user().click(await screen.findByRole("button", { name: /^Space:/ }));
    await user().click(await screen.findByRole("menuitem", { name: "polvera" }));
    expect(voice.ended).toBe(1);
    await waitFor(() => expect(ends(app)).toHaveLength(1));
    const headers = ends(app)[0]![1]!.headers as Record<string, string>;
    expect(headers["x-space-id"]).toBe(SPACE.cobu);
    await waitFor(() => expect(bar()).toBeNull());
  });

  it("signing out waits at most 2 s for the call's write-up", async () => {
    const { voice, app } = await callThenLeave("/settings/account");
    // Polvo never answers the hang-up here.
    holdEnds(app);
    await user().click(await screen.findByRole("button", { name: /^Sign out/ }));
    await waitFor(() => expect(path(app)).toBe("/sign-in"), { timeout: 4_000 });
    expect(voice.ended).toBe(1);
    const urls = urlsOf(app);
    const end = urls.findIndex((u) => u.includes(`/calls/${voice.start!.callId}/end`));
    expect(end).toBeGreaterThanOrEqual(0);
    expect(urls.findIndex((u) => u.includes("/auth/sign-out"))).toBeGreaterThan(end);
  }, 10_000);

  it("signing out: the call ends before the session does", async () => {
    const { voice, app } = await callThenLeave("/settings/account");
    await user().click(await screen.findByRole("button", { name: /^Sign out/ }));
    await waitFor(() => expect(path(app)).toBe("/sign-in"));
    expect(voice.ended).toBe(1);
    const urls = (app.requests.mock.calls as [string, RequestInit | undefined][]).map(([u]) => u);
    const end = urls.findIndex((u) => u.includes(`/calls/${voice.start!.callId}/end`));
    const out = urls.findIndex((u) => u.includes("/auth/sign-out"));
    expect(end).toBeGreaterThanOrEqual(0);
    expect(out).toBeGreaterThan(end);
  });
});

describe("the composer's microphone while a call is going", () => {
  it("waits, and says why when pressed", async () => {
    await callThenLeave(`/chat/${THREAD}`);
    const mic = await screen.findByRole("button", { name: "Voice input" });
    expect(mic).toHaveAttribute("aria-disabled", "true");
    expect(mic).toHaveAttribute("title", MIC_ON_CALL);
    await user().click(mic);
    expect(await screen.findByText(MIC_ON_CALL)).toBeInTheDocument();
    expect(screen.queryByTestId("recording")).toBeNull();
  });
});

describe("a message sent while the call is written up", () => {
  it("waits in the call's chat until Polvo has the hang-up, then goes; typing goes on", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    act(() => voice.start!.events.onLine("owner", "Check the invoices, please."));
    const release = holdEnds(app);
    await user().click(screen.getByRole("button", { name: "Hang up" }));
    await waitFor(() => expect(path(app)).toBe(`/chat/${THREAD}`));

    const box = await screen.findByRole("textbox", { name: "Message" });
    await user().type(box, "Go ahead with what we said.");
    await user().click(screen.getByRole("button", { name: "Send" }));
    const held = await screen.findByTestId("writing-up");
    expect(held).toHaveTextContent("Go ahead with what we said.");
    expect(held).toHaveTextContent("Writing up the call…");
    await user().type(box, "And");
    expect(box).toHaveValue("And");
    expect(sent(app.requests, "POST", `/threads/${THREAD}/messages`)).toEqual([]);

    await act(async () => {
      release();
      await Promise.resolve();
    });
    await waitFor(() => expect(sent(app.requests, "POST", `/threads/${THREAD}/messages`)).toHaveLength(1));
    expect(screen.queryByTestId("writing-up")).toBeNull();
    const urls = urlsOf(app);
    expect(urls.findIndex((u) => u.includes(`/threads/${THREAD}/messages`))).toBeGreaterThan(
      urls.findIndex((u) => u.includes("/end")),
    );
  });

  it("while it waits, closing or reloading the tab asks first; once it goes, nothing asks", async () => {
    let done: () => void = () => undefined;
    const writingUp = new Promise<void>((r) => {
      done = r;
    });
    const onSend = vi.fn(() => Promise.resolve());
    /** Whether leaving the page now would be asked about (the browser's leave prompt). */
    const leaveAsks = () => {
      const e = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    render(
      <ToastProvider>
        <Composer
          threadId={THREAD}
          agentName="Shop Assistant"
          running={false}
          commands={{
            running: false,
            hasChanges: false,
            hasKept: false,
            canOpenPr: false,
            hasConversation: false,
            hasHistory: false,
          }}
          onSend={onSend}
          onCommand={vi.fn()}
          onStop={vi.fn()}
          upload={() => Promise.reject(new Error("not in this test"))}
          onUploadError={vi.fn()}
          voice={{ status: null, transcribe: () => Promise.resolve(""), openSettings: vi.fn() }}
          writingUp={writingUp}
        />
      </ToastProvider>,
    );
    expect(leaveAsks()).toBe(false);
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
      target: { value: "Go ahead." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByTestId("writing-up");
    expect(leaveAsks()).toBe(true);

    await act(async () => {
      done();
      await Promise.resolve();
    });
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("Go ahead.", []));
    expect(screen.queryByTestId("writing-up")).toBeNull();
    expect(leaveAsks()).toBe(false);
  });

  it("waits at most WRITE_UP_WAIT_MS, then sends anyway", async () => {
    vi.useFakeTimers();
    try {
      const onSend = vi.fn(() => Promise.resolve());
      /** Time passes, and the promises it settles run. */
      const pass = (ms: number) =>
        act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
          for (let i = 0; i < 10; i += 1) await Promise.resolve();
        });
      render(
        <ToastProvider>
          <Composer
            threadId={THREAD}
            agentName="Shop Assistant"
            running={false}
            commands={{
              running: false,
              hasChanges: false,
              hasKept: false,
              canOpenPr: false,
              hasConversation: false,
              hasHistory: false,
            }}
            onSend={onSend}
            onCommand={vi.fn()}
            onStop={vi.fn()}
            upload={() => Promise.reject(new Error("not in this test"))}
            onUploadError={vi.fn()}
            voice={{ status: null, transcribe: () => Promise.resolve(""), openSettings: vi.fn() }}
            writingUp={new Promise<void>(() => undefined)}
          />
        </ToastProvider>,
      );
      fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
        target: { value: "Go ahead." },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await pass(WRITE_UP_WAIT_MS - 1);
      expect(onSend).not.toHaveBeenCalled();
      expect(screen.getByTestId("writing-up")).toHaveTextContent("Writing up the call…");
      await pass(1);
      expect(onSend).toHaveBeenCalledWith("Go ahead.", []);
      expect(screen.queryByTestId("writing-up")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the call screen reached without a press on Call", () => {
  it("by its address: the agent and a Call button, nothing started until it is pressed", async () => {
    const voice = fakeVoice();
    renderApp(CALL_PATH, { spaceId: SPACE.cobu });
    const idle = await screen.findByTestId("call-idle");
    expect(
      await screen.findByRole("heading", { level: 1, name: "Call with Shop Assistant" }),
    ).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 20));
    expect(voice.joins).toBe(0);
    await user().click(within(idle).getByRole("button", { name: "Call" }));
    await waitFor(() => expect(voice.joins).toBe(1));
  });

  it("by Back, after the call ended from the bar: the Call button, no new call", async () => {
    const { voice, app } = await callThenLeave();
    await user().click(within(screen.getByTestId("call-bar")).getByRole("button", { name: "Hang up" }));
    await waitFor(() => expect(bar()).toBeNull());
    await act(async () => {
      await app.router.navigate(-1);
    });
    expect(await screen.findByTestId("call-idle")).toBeInTheDocument();
    expect(path(app)).toBe(`/call/${AGENT.cobuShop}`);
    await new Promise((r) => setTimeout(r, 20));
    expect(voice.joins).toBe(1);
  });
});

describe("useLiveCall()", () => {
  function Probe() {
    const { start } = useLiveCallControl();
    const live = useLiveCall();
    useEffect(() => {
      start(AGENT.cobuShop, THREAD);
    }, [start]);
    return <pre data-testid="live">{JSON.stringify(live)}</pre>;
  }

  it("is the call, read-only: its id, agent, state, mutes, cards and the card in front", async () => {
    const voice = fakeVoice();
    startMockServer();
    setActiveSpaceId(SPACE.cobu);
    const router = createMemoryRouter([
      {
        path: "*",
        element: (
          <LiveCallProvider>
            <Probe />
          </LiveCallProvider>
        ),
      },
    ]);
    render(
      <QueryClientProvider client={createQueryClient()}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    const live = () => JSON.parse(screen.getByTestId("live").textContent ?? "null") as unknown;
    await waitFor(() => expect(voice.start).not.toBeNull());
    await act(async () => {
      voice.start!.events.onConnect(voice.start!.conversationId);
      voice.start!.events.onMode("listening");
      await Promise.resolve();
    });
    expect(live()).toEqual({
      callId: voice.start!.callId,
      agentId: AGENT.cobuShop,
      state: "Listening",
      muted: false,
      voiceMuted: false,
      cards: [],
      focusedCardId: null,
      onCallScreen: false,
    });
    act(() => {
      voice.start!.clientTools.show_page!({ title: "Plan", markdown: "# Plan" });
      voice.start!.clientTools.show_sources!({
        title: "Links",
        sources: [{ title: "A", url: "https://example.com/a" }],
      });
    });
    expect(live()).toMatchObject({
      cards: [
        { id: "card-1", kind: "page", title: "Plan" },
        { id: "card-2", kind: "sources", title: "Links" },
      ],
      focusedCardId: "card-2",
    });
    // The agent closes the one in front: its neighbour comes to the front.
    act(() => {
      voice.start!.clientTools.close_card!({});
    });
    expect(live()).toMatchObject({ cards: [{ id: "card-1" }], focusedCardId: "card-1" });
    act(() => voice.start!.events.onDisconnect("agent"));
    expect(live()).toBeNull();
  });
});
