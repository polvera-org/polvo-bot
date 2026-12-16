// What the owner sees, told to the live call's agent (issue #64, round 2): the reporter's timing
// rules on a fake clock (once at connect, a debounce, a rate cap under the server's, no repeats, a
// 404 stops it, a 429 waits, the network retried once), the trim to the schema's limits, the area
// of each path, and the whole app on the mock with a fake call voice: what it reports on connect,
// for cards shown, closed and picked, and for a chat, Settings, an agent's page and the call
// screen. No network, no microphone.
import {
  CALL_SCREEN_AREAS,
  CALL_SCREEN_REPORTS_PER_MINUTE,
  callScreenSchema,
  MAX_CALL_CARD_TITLE,
  MAX_CALL_SCREEN_CARDS,
  MAX_CALL_SCREEN_LABEL,
  type CallScreen,
} from "@polvo/shared";
import { act, cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../src/api/client";
import { AREA_NAMES, areaOf } from "../src/layout/places";
import {
  createScreenReporter,
  REPORT_DEBOUNCE_MS,
  REPORT_MIN_GAP_MS,
  REPORT_RETRY_MS,
  trimCallScreen,
} from "../src/layout/ScreenReport";
import {
  lastMockCallScreen,
  setCallsMock,
  setDictationMock,
  setMockCallVoice,
} from "../src/mock/domains/calls";
import { AGENT, SPACE } from "../src/mock/fixtures/ids";
import { START_CALL } from "../src/routes/call/state";
import {
  CALL_PATH,
  THREAD,
  connect,
  fakeVoice,
  openCall,
  sent,
  type CallApp,
} from "./call-helpers";
import { renderApp } from "./helpers";

const at = (o: Partial<CallScreen> = {}): CallScreen => ({
  onCallScreen: true,
  page: { area: "call", label: "Call with Shop Assistant" },
  cards: [],
  focusedCardId: null,
  ...o,
});
const card = (id: string, title = id) => ({ id, kind: "page" as const, title });

describe("the area of a path", () => {
  it.each([
    ["/", "home"],
    [`/chat/${THREAD}`, "chat"],
    [`/chat/${THREAD}/work/s1`, "chat"],
    [`/chats/${AGENT.cobuShop}`, "chat"],
    [`/chats/${AGENT.cobuShop}/calls`, "call"],
    [`/call/${AGENT.cobuShop}`, "call"],
    ["/calls/c1", "call"],
    ["/agents", "agents"],
    [`/agents/${AGENT.cobuCopy}`, "agents"],
    ["/team", "team"],
    ["/office", "office"],
    ["/review", "review"],
    ["/automations/a1/runs/r1", "automations"],
    ["/pages/my-page", "other"],
    ["/skills/s1", "skills"],
    ["/plugins/cursor", "plugins"],
    ["/plugins/catalog/core/juno", "market"],
    ["/plugins/catalog", "market"],
    ["/settings", "settings"],
    ["/settings/general/", "settings"],
    ["/welcome", "other"],
    ["/nowhere/at/all", "other"],
  ])("%s is %s", (path, area) => {
    expect(areaOf(path)).toBe(area);
  });

  it("every area has a plain name to fall back on", () => {
    for (const area of CALL_SCREEN_AREAS) expect(AREA_NAMES[area]).toMatch(/\S/);
  });
});

describe("the trim to the schema's limits", () => {
  it("keeps the 12 newest cards, cuts long titles and names, and drops a front card left out", () => {
    const long = "x".repeat(300);
    const cards = Array.from({ length: 15 }, (_, i) => card(`card-${i + 1}`, `${i + 1} ${long}`));
    const trimmed = trimCallScreen(
      at({ page: { area: "chat", label: long }, cards, focusedCardId: "card-2" }),
    );
    expect(trimmed.cards).toHaveLength(MAX_CALL_SCREEN_CARDS);
    expect(trimmed.cards[0]!.id).toBe("card-4");
    expect(trimmed.cards.at(-1)!.id).toBe("card-15");
    expect(trimmed.cards[0]!.title).toHaveLength(MAX_CALL_CARD_TITLE);
    expect(trimmed.cards[0]!.title.endsWith("…")).toBe(true);
    expect(trimmed.page.label).toHaveLength(MAX_CALL_SCREEN_LABEL);
    expect(trimmed.focusedCardId).toBeNull();
    expect(callScreenSchema.safeParse(trimmed).success).toBe(true);

    const kept = trimCallScreen(at({ cards: [card("a"), card("b")], focusedCardId: "a" }));
    expect(kept).toEqual(at({ cards: [card("a"), card("b")], focusedCardId: "a" }));
  });
});

describe("the reporter's timing", () => {
  let sends: CallScreen[];
  let answers: (() => Promise<void>)[];
  const send = (s: CallScreen) => {
    sends.push(s);
    return (answers.shift() ?? (() => Promise.resolve()))();
  };
  const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const fail = (err: ApiError) => () => Promise.reject(err);

  beforeEach(() => {
    vi.useFakeTimers();
    sends = [];
    answers = [];
  });
  afterEach(() => vi.useRealTimers());

  it("keeps under the server's limit", () => {
    expect(Math.floor(60_000 / REPORT_MIN_GAP_MS)).toBeLessThan(CALL_SCREEN_REPORTS_PER_MINUTE);
  });

  it("sends the first state at once, then waits for quiet, and the latest of a burst wins", async () => {
    const r = createScreenReporter(send);
    r.update(at());
    await tick(0);
    expect(sends).toEqual([at()]);

    await tick(REPORT_MIN_GAP_MS);
    r.update(at({ cards: [card("a")] }));
    await tick(100);
    r.update(at({ cards: [card("a"), card("b")] }));
    await tick(REPORT_DEBOUNCE_MS - 1);
    expect(sends).toHaveLength(1);
    await tick(1);
    expect(sends).toHaveLength(2);
    expect(sends[1]!.cards.map((c) => c.id)).toEqual(["a", "b"]);
    r.stop();
  });

  it(`never sends twice within ${REPORT_MIN_GAP_MS} ms, and the last state still goes`, async () => {
    const times: number[] = [];
    const base = Date.now();
    const timed = createScreenReporter((s) => {
      times.push(Date.now() - base);
      return send(s);
    });
    // A change every 500 ms for a minute.
    for (let i = 0; i < 120; i++) {
      timed.update(at({ cards: [card(`c${i}`)] }));
      await tick(500);
    }
    await tick(REPORT_MIN_GAP_MS);
    for (let i = 1; i < times.length; i++)
      expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(REPORT_MIN_GAP_MS);
    expect(times.filter((t) => t < 60_000).length).toBeLessThan(CALL_SCREEN_REPORTS_PER_MINUTE);
    expect(sends.at(-1)!.cards[0]!.id).toBe("c119");
    timed.stop();
  });

  it("does not send a state equal to the last one sent, and nothing on a timer", async () => {
    const r = createScreenReporter(send);
    r.update(at());
    await tick(0);
    r.update(at());
    r.update({ ...at(), cards: [] });
    await tick(60_000);
    expect(sends).toHaveLength(1);

    // Away and back within the quiet time: nothing changed, so nothing goes.
    r.update(at({ onCallScreen: false }));
    await tick(100);
    r.update(at());
    await tick(60_000);
    expect(sends).toHaveLength(1);
    r.stop();
  });

  it("stops for good on a 404: the call is over", async () => {
    const r = createScreenReporter(send);
    answers.push(fail(new ApiError(404, "not_found", "That call not found")));
    r.update(at());
    await tick(0);
    r.update(at({ cards: [card("a")] }));
    await tick(60_000);
    expect(sends).toHaveLength(1);
  });

  it("waits the 429's retry-after, then sends the latest state", async () => {
    const r = createScreenReporter(send);
    r.update(at());
    await tick(REPORT_MIN_GAP_MS);
    answers.push(
      fail(new ApiError(429, "rate_limited", "Too many", undefined, { retryAfterS: 7 })),
    );
    r.update(at({ cards: [card("a")] }));
    await tick(REPORT_DEBOUNCE_MS);
    expect(sends).toHaveLength(2);
    r.update(at({ cards: [card("a"), card("b")] }));
    await tick(7000 - 1);
    expect(sends).toHaveLength(2);
    await tick(1);
    expect(sends).toHaveLength(3);
    expect(sends[2]!.cards.map((c) => c.id)).toEqual(["a", "b"]);
    await tick(60_000);
    expect(sends).toHaveLength(3);
    r.stop();
  });

  it("sends again once after a network failure, then lets that state go until the next change", async () => {
    const r = createScreenReporter(send);
    const lost = () => fail(new ApiError(0, "network_error", "Cannot reach the server"));
    answers.push(lost());
    r.update(at());
    await tick(0);
    await tick(REPORT_RETRY_MS - 1);
    expect(sends).toHaveLength(1);
    await tick(1);
    expect(sends).toHaveLength(2);

    answers.push(lost(), lost());
    r.update(at({ cards: [card("a")] }));
    await tick(REPORT_MIN_GAP_MS);
    await tick(REPORT_RETRY_MS);
    expect(sends).toHaveLength(4);
    await tick(60_000);
    expect(sends).toHaveLength(4);

    r.update(at({ cards: [card("b")] }));
    await tick(REPORT_MIN_GAP_MS);
    expect(sends).toHaveLength(5);
    r.stop();
  });

  it("drops a state the server refused (400) without retrying it", async () => {
    const r = createScreenReporter(send);
    answers.push(fail(new ApiError(400, "validation_error", "Invalid request body")));
    r.update(at());
    await tick(60_000);
    expect(sends).toHaveLength(1);
    r.update(at({ cards: [card("a")] }));
    await tick(REPORT_DEBOUNCE_MS);
    expect(sends).toHaveLength(2);
    r.stop();
  });

  it("sends nothing once stopped", async () => {
    const r = createScreenReporter(send);
    r.update(at());
    await tick(0);
    r.update(at({ cards: [card("a")] }));
    r.stop();
    await tick(60_000);
    expect(sends).toHaveLength(1);
  });
});

describe("the app reports the screen of a live call", () => {
  beforeEach(() => {
    setCallsMock("on");
    setDictationMock("on");
    // Fake before the app mounts, so the reporter's timers are ones the test can move.
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(async () => {
    cleanup();
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 10));
    setMockCallVoice(null);
    vi.restoreAllMocks();
  });

  const user = () => userEvent.setup({ delay: null, advanceTimers: vi.advanceTimersByTime });
  const puts = (app: Pick<CallApp, "requests">) => sent(app.requests, "PUT", "/screen");
  const last = () => lastMockCallScreen()?.screen;
  const go = async (app: CallApp, to: string) => {
    await act(async () => {
      await app.router.navigate(to);
    });
  };
  /** Moves the clock a second at a time until `check` passes (the reporter's gap is 2.5 s). */
  async function until(check: () => void, seconds = 10) {
    for (let i = 0; ; i++) {
      await act(() => vi.advanceTimersByTimeAsync(1000));
      try {
        check();
        return;
      } catch (err) {
        if (i >= seconds) throw err;
      }
    }
  }

  it("sends nothing while no call is going, nor while one connects", async () => {
    const app = renderApp("/settings", { spaceId: SPACE.cobu });
    const requests = vi.spyOn(app.server, "fetch");
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(sent(requests, "PUT", "/screen")).toEqual([]);
    cleanup();

    const voice = fakeVoice();
    const call = await openCall(voice);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(puts(call)).toEqual([]);
    expect(last()).toBeUndefined();
  });

  it("sends the screen once when the call connects, and nothing more while nothing changes", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    await until(() => expect(puts(app)).toHaveLength(1));
    expect(lastMockCallScreen()?.callId).toBe(voice.start!.callId);
    expect(last()).toEqual({
      onCallScreen: true,
      page: { area: "call", label: "Call with Shop Assistant" },
      cards: [],
      focusedCardId: null,
    });
    // The status word moving is not part of the report.
    act(() => voice.start!.events.onMode("speaking"));
    act(() => voice.start!.events.onLine("agent", "Hello."));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(puts(app)).toHaveLength(1);
  });

  it("sends a card shown, the card in front changing, and a card closed", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    await until(() => expect(puts(app)).toHaveLength(1));
    const tools = voice.start!.clientTools;

    act(() => void tools.show_page!({ title: "Plan", markdown: "# Plan" }));
    await until(() => expect(last()?.cards.map((c) => c.title)).toEqual(["Plan"]));
    const plan = last()!.cards[0]!;
    expect(plan.kind).toBe("page");
    expect(last()!.focusedCardId).toBe(plan.id);

    act(
      () =>
        void tools.show_sources!({
          title: "Links",
          sources: [{ title: "Orders", url: "https://example.com/orders" }],
        }),
    );
    await until(() => expect(last()?.cards.map((c) => c.title)).toEqual(["Plan", "Links"]));
    const links = last()!.cards[1]!;
    expect(links.kind).toBe("sources");
    expect(last()!.focusedCardId).toBe(links.id);

    await user().click(screen.getByRole("tab", { name: "Plan" }));
    await until(() => expect(last()?.focusedCardId).toBe(plan.id));

    await user().click(screen.getByRole("button", { name: "Close Plan" }));
    await until(() => expect(last()?.cards.map((c) => c.title)).toEqual(["Links"]));
    expect(last()!.focusedCardId).toBe(links.id);
  });

  it("sends where the owner went: a chat, Settings, an agent's page, and back to the call", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    act(() => void voice.start!.clientTools.show_page!({ title: "Plan", markdown: "# Plan" }));
    await until(() => expect(last()?.cards).toHaveLength(1));

    await go(app, `/chat/${THREAD}`);
    await until(() =>
      expect(last()).toMatchObject({
        onCallScreen: false,
        page: { area: "chat", label: "Chat with Shop Assistant" },
      }),
    );
    // The cards are still on the call screen, away from it.
    expect(last()!.cards.map((c) => c.title)).toEqual(["Plan"]);

    await go(app, "/settings");
    await until(() =>
      expect(last()).toMatchObject({
        onCallScreen: false,
        page: { area: "settings", label: "Settings" },
      }),
    );

    await go(app, `/agents/${AGENT.cobuCopy}`);
    await until(() =>
      expect(last()).toMatchObject({
        onCallScreen: false,
        page: { area: "agents", label: "Copywriter" },
      }),
    );

    await go(app, CALL_PATH);
    await until(() =>
      expect(last()).toMatchObject({
        onCallScreen: true,
        page: { area: "call", label: "Call with Shop Assistant" },
      }),
    );
    // No page's address, nor anything a page holds, ever went out.
    for (const [, init] of puts(app)) {
      const body = typeof init?.body === "string" ? init.body : "";
      expect(body).toContain('"page"');
      expect(body).not.toContain(THREAD);
      expect(body).not.toContain(AGENT.cobuCopy);
      expect(body).not.toContain("# Plan");
    }
  });

  it("waits the server's retry-after when it answers 429, then sends the latest", async () => {
    const voice = fakeVoice();
    const app = renderApp(CALL_PATH, { spaceId: SPACE.cobu, state: START_CALL });
    const real = app.server.fetch.bind(app.server);
    let limited = false;
    const requests = vi.spyOn(app.server, "fetch").mockImplementation((url, init) => {
      if (!limited && init?.method === "PUT" && String(url).includes("/screen")) {
        limited = true;
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: { code: "rate_limited", message: "Too many screen updates" } }),
            { status: 429, headers: { "content-type": "application/json", "retry-after": "20" } },
          ),
        );
      }
      return real(url, init);
    });
    await until(() => expect(voice.start).not.toBeNull());
    await connect(voice);
    await until(() => expect(sent(requests, "PUT", "/screen")).toHaveLength(1));
    act(() => void voice.start!.clientTools.show_page!({ title: "Plan", markdown: "# Plan" }));
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(sent(requests, "PUT", "/screen")).toHaveLength(1);
    await until(() => expect(last()?.cards.map((c) => c.title)).toEqual(["Plan"]));
    expect(sent(requests, "PUT", "/screen")).toHaveLength(2);
  });
});
