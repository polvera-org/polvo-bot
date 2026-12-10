import type { MessageDto, RunDto, RunEvent, ThreadItem, ThreadTranscript } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import {
  buildTimeline,
  mergeOlder,
  mergeTail,
  queuedMessages,
  scrollIds,
  type History,
} from "../src/routes/chat/history";
import { newRunView } from "../src/routes/chat/run";
import {
  AWAY_PX,
  bottomOf,
  isAtBottom,
  isAway,
  isNearTop,
  LOAD_PX,
  scrollTopAfter,
  STICK_PX,
  stillAtEnd,
  wasPrepended,
  wasReplaced,
} from "../src/routes/chat/scrollLogic";

const at = (minute: number, day = 1) =>
  new Date(2026, 0, day, 10, minute, 0).toISOString();

function message(n: number, over: Partial<MessageDto> = {}, when = at(n)): ThreadItem {
  return {
    kind: "message",
    id: `m${n}`,
    at: when,
    segmentIndex: 0,
    message: {
      id: `m${n}`,
      sessionId: "s",
      author: "owner",
      status: "sent",
      runId: null,
      text: `message ${n}`,
      attachments: [],
      createdAt: when,
      ...over,
    },
  };
}

type Page = Pick<ThreadTranscript, "items" | "runs" | "events" | "prevCursor" | "thread">;
const page = (items: ThreadItem[], prevCursor: string | null, clearedAt: string | null = null): Page => ({
  items,
  runs: [],
  events: [],
  prevCursor,
  thread: { clearedAt } as ThreadTranscript["thread"],
});

const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => message(from + i));
const idsOf = (h: History) => h.items.map((i) => i.id);

describe("thread history: pages into one scroll", () => {
  it("starts from the newest page and puts earlier pages above it, without repeats", () => {
    let h = mergeTail(null, page(range(60, 100), "c60"));
    expect(h.prevCursor).toBe("c60");
    h = mergeOlder(h, page(range(20, 60), "c20"));
    expect(idsOf(h)).toEqual(range(20, 100).map((i) => i.id));
    expect(h.prevCursor).toBe("c20");
    // A page that overlaps what is held adds only what is missing.
    h = mergeOlder(h, page(range(0, 25), null));
    expect(idsOf(h)).toEqual(range(0, 100).map((i) => i.id));
    expect(h.prevCursor).toBeNull();
  });

  it("a newer tail keeps everything read so far and adds what arrived", () => {
    let h = mergeTail(null, page(range(60, 100), "c60"));
    h = mergeOlder(h, page(range(20, 60), "c20"));
    // Two messages arrived: the newest page slid forward by two.
    h = mergeTail(h, page(range(62, 102), "c62"));
    expect(idsOf(h)).toEqual(range(20, 102).map((i) => i.id));
    // The cursor still points above the oldest message held, not above the tail.
    expect(h.prevCursor).toBe("c20");
  });

  it("a message that was taken back disappears with the next tail", () => {
    let h = mergeTail(null, page(range(0, 10), null));
    h = mergeTail(h, page(range(0, 9), null));
    expect(idsOf(h)).toEqual(range(0, 9).map((i) => i.id));
  });

  it("starts over when the tail no longer touches what is held, or the chat was cleared", () => {
    const held = mergeOlder(mergeTail(null, page(range(60, 100), "c60")), page(range(20, 60), "c20"));
    // More than a page arrived at once: there is a gap, so earlier messages are fetched again.
    const jumped = mergeTail(held, page(range(200, 240), "c200"));
    expect(idsOf(jumped)).toEqual(range(200, 240).map((i) => i.id));
    expect(jumped.prevCursor).toBe("c200");
    // `/clear`: nothing read before may show again.
    const cleared = mergeTail(held, page([], null, at(5)));
    expect(cleared.items).toEqual([]);
    expect(cleared.clearedAt).toBe(at(5));
    // And an earlier page that was still in flight when the chat was cleared is dropped.
    expect(mergeOlder(cleared, page(range(0, 20), null)).items).toEqual([]);
  });

  it("after a /clear, pages read since stay while clearedAt stays; the next /clear drops them (#157)", () => {
    // The API keeps clearedAt at the clear's time through later messages and runs.
    const once = at(5);
    let h = mergeTail(null, page(range(60, 100), "c60", once));
    h = mergeOlder(h, page(range(20, 60), "c20", once));
    h = mergeTail(h, page(range(61, 101), "c61", once));
    expect(idsOf(h)).toEqual(range(20, 101).map((i) => i.id));
    expect(h.prevCursor).toBe("c20");
    h = mergeOlder(h, page(range(10, 20), null, once));
    expect(idsOf(h)).toEqual(range(10, 101).map((i) => i.id));

    const twice = mergeTail(h, page(range(200, 210), null, at(50)));
    expect(idsOf(twice)).toEqual(range(200, 210).map((i) => i.id));
    expect(twice.clearedAt).toBe(at(50));
  });

  it("keeps a finished run's events as they were, so its turn is not replayed again", () => {
    const run = { id: "r1", status: "succeeded" } as RunDto;
    const events = [{ runId: "r1", seq: 1, at: at(1), type: "run.status", status: "succeeded" }] as RunEvent[];
    const items = [message(1, { runId: "r1" })];
    const first = mergeTail(null, { ...page(items, null), runs: [run], events });
    const second = mergeTail(first, { ...page(items, null), runs: [run], events: [...events] });
    expect(second.events.r1).toBe(first.events.r1);
    const a = buildTimeline({ history: first, live: null }).find((r) => r.kind === "turn");
    const b = buildTimeline({ history: second, live: null }).find((r) => r.kind === "turn");
    expect(a?.kind === "turn" && b?.kind === "turn" && a.run === b.run).toBe(true);
  });
});

describe("the timeline", () => {
  const base = (items: ThreadItem[], over: Partial<History> = {}): History => ({
    items,
    runs: {},
    events: {},
    prevCursor: null,
    clearedAt: null,
    ...over,
  });

  it("draws a day line when the day changes and groups bubbles sent close together", () => {
    const rows = buildTimeline({
      history: base([
        message(1, {}, at(0, 1)),
        message(2, {}, at(2, 1)),
        message(3, {}, at(30, 1)),
        message(4, {}, at(0, 2)),
      ]),
      live: null,
    });
    expect(rows.map((r) => r.kind)).toEqual(["day", "message", "message", "message", "day", "message"]);
    const bubbles = rows.flatMap((r) => (r.kind === "message" ? [r] : []));
    expect(bubbles.map((b) => [b.first, b.last])).toEqual([
      [true, false],
      [false, true],
      [true, true],
      [true, true],
    ]);
  });

  it("draws the lead's answer under the children's note that woke it, between notes", () => {
    const note = (n: number, runId: string | null): ThreadItem => ({
      kind: "child_note",
      id: `n${n}`,
      at: at(n),
      segmentIndex: 0,
      text: `note ${n}`,
      note: { kind: "child_note", entries: [] },
      runId,
    });
    const rows = buildTimeline({
      history: base([message(1, { runId: "r1" }), note(2, "r2"), note(3, null), note(4, "r4")], {
        runs: {
          r1: { id: "r1", status: "succeeded", sessionId: "s" } as RunDto,
          r2: { id: "r2", status: "succeeded", sessionId: "s" } as RunDto,
          r4: { id: "r4", status: "running", sessionId: "s" } as RunDto,
        },
        events: { r2: [{ runId: "r2", seq: 1, at: at(2), type: "run.status", status: "succeeded" }] as RunEvent[] },
      }),
      live: { ...newRunView("r4", "running"), lastSeq: 1 },
    });
    expect(rows.map((r) => r.kind)).toEqual(["day", "message", "turn", "note", "turn", "note", "note", "turn"]);
    const turns = rows.flatMap((r) => (r.kind === "turn" ? [r] : []));
    expect(turns.map((t) => t.run.runId)).toEqual(["r1", "r2", "r4"]);
    expect(turns.map((t) => t.prompt?.id ?? null)).toEqual(["m1", null, null]);
    expect(turns.map((t) => t.sessionId)).toEqual(["s", "s", "s"]);
    expect(turns[2]?.live).toBe(true);
  });

  it("always draws the run in flight, even when no item claims it", () => {
    const live = { ...newRunView("r9", "running"), lastSeq: 1 };
    const rows = buildTimeline({ history: base([message(1)]), live });
    expect(rows.at(-1)).toMatchObject({ kind: "turn", live: true, prompt: null });
  });

  it("puts each run's turn right after its prompt; the live run is drawn from the stream", () => {
    const live = { ...newRunView("r2", "running"), lastSeq: 3 };
    const rows = buildTimeline({
      history: base([message(1, { runId: "r1" }), message(2, { runId: "r2" }), message(3, { status: "queued" })], {
        runs: { r1: { id: "r1", status: "succeeded" } as RunDto, r2: { id: "r2", status: "running" } as RunDto },
        events: { r1: [{ runId: "r1", seq: 1, at: at(1), type: "run.status", status: "succeeded" }] as RunEvent[] },
      }),
      live,
    });
    expect(rows.map((r) => r.kind)).toEqual(["day", "message", "turn", "message", "turn", "message"]);
    const turns = rows.flatMap((r) => (r.kind === "turn" ? [r] : []));
    expect(turns.map((t) => t.live)).toEqual([false, true]);
    expect(turns[1]?.run).toBe(live);
    expect(turns[0]?.prompt?.id).toBe("m1");
    // A message waiting its turn has no turn, and does not join the bubble before it.
    expect(rows.at(-1)).toMatchObject({ kind: "message", first: true, last: true });
    expect(queuedMessages(base([message(1), message(3, { status: "queued" })])).map((m) => m.id)).toEqual(["m3"]);
  });

  it("a run that has just started, with no events yet, still gets a turn", () => {
    const rows = buildTimeline({
      history: base([message(1, { runId: "r1" })], { runs: { r1: { id: "r1", status: "queued" } as RunDto } }),
      live: null,
    });
    expect(rows.at(-1)).toMatchObject({ kind: "turn", run: { status: "queued", parts: [] } });
  });

  it("shows dividers where conversations ended, and a marker where earlier messages were hidden", () => {
    const items: ThreadItem[] = [
      message(1),
      { kind: "divider", id: "d1", at: at(2), segmentIndex: 1, reason: "compact" },
      message(3),
    ];
    expect(buildTimeline({ history: base(items), live: null }).map((r) => r.kind)).toEqual([
      "day",
      "message",
      "divider",
      "message",
    ]);
    const cleared = base([message(3)], { clearedAt: at(0) });
    expect(buildTimeline({ history: cleared, live: null })[0]).toMatchObject({ kind: "hidden" });
    // While earlier pages are still above, the marker waits for the top.
    const partial = base([message(3)], { clearedAt: at(0), prevCursor: "c" });
    expect(buildTimeline({ history: partial, live: null }).some((r) => r.kind === "hidden")).toBe(false);
  });

  it("the scroll is anchored on what was said, not on the day line or the cleared marker", () => {
    const rows = (h: History) => buildTimeline({ history: h, live: null });
    const firstOf = (h: History) => scrollIds(rows(h))[0] ?? null;
    // Cleared a second time on another device, the same day: the marker and the day line are the
    // same rows as before, but what was said is all new.
    const once = base([message(3), message(4)], { clearedAt: at(0) });
    const twice = base([message(9)], { clearedAt: at(8) });
    expect(rows(once)[0]!.id).toBe(rows(twice)[0]!.id);
    expect(wasReplaced(firstOf(once), scrollIds(rows(twice)))).toBe(true);
    // An earlier page from the same day: the day line is first both times, the rows went above.
    const newest = base(range(5, 8), { prevCursor: "c" });
    const more = base(range(1, 8), { prevCursor: "c2" });
    expect(rows(newest)[0]!.id).toBe(rows(more)[0]!.id);
    expect(wasPrepended(firstOf(newest), scrollIds(rows(more)))).toBe(true);
    expect(wasReplaced(firstOf(newest), scrollIds(rows(more)))).toBe(false);
    expect(scrollIds(rows(more))).toEqual(range(1, 8).map((i) => i.id));
  });
});

describe("scroll: sticking, anchoring, loading", () => {
  const view = (scrollTop: number, scrollHeight = 3000, clientHeight = 600) => ({
    scrollTop,
    scrollHeight,
    clientHeight,
  });

  it("knows the end, far from the end, and near the top", () => {
    expect(bottomOf(view(0))).toBe(2400);
    expect(isAtBottom(view(2400))).toBe(true);
    expect(isAtBottom(view(2400 - STICK_PX))).toBe(true);
    expect(isAtBottom(view(2400 - STICK_PX - 1))).toBe(false);
    expect(isAway(view(2400 - AWAY_PX))).toBe(false);
    expect(isAway(view(2400 - AWAY_PX - 1))).toBe(true);
    expect(isNearTop(view(LOAD_PX))).toBe(true);
    expect(isNearTop(view(LOAD_PX + 1))).toBe(false);
    // Content shorter than the view: at the end, and nothing to scroll.
    expect(bottomOf(view(0, 300))).toBe(0);
    expect(isAtBottom(view(0, 300))).toBe(true);
  });

  it("earlier messages added above leave what you were reading exactly where it was", () => {
    const before = view(120);
    const top = scrollTopAfter({
      before,
      after: { scrollHeight: 3000 + 1840, clientHeight: 600 },
      prepended: true,
      stuck: false,
    });
    expect(top).toBe(120 + 1840);
    // The row that was 120px below the top of the content is now 1960px below it: same place on screen.
    expect(top! - 1840).toBe(before.scrollTop);
    // Also when you happened to be at the end: prepending never yanks you anywhere.
    expect(
      scrollTopAfter({ before: view(2400), after: { scrollHeight: 4000, clientHeight: 600 }, prepended: true, stuck: true }),
    ).toBe(3400);
  });

  it("follows new content only while you are reading the end", () => {
    const after = { scrollHeight: 3200, clientHeight: 600 };
    expect(scrollTopAfter({ before: view(2400), after, prepended: false, stuck: true })).toBe(2600);
    expect(scrollTopAfter({ before: view(900), after, prepended: false, stuck: false })).toBeNull();
  });

  it("leaves the end only when you scroll up, not when content grows under a scroll event", () => {
    // A picture loaded (+280) between the end being kept and the scroll event of keeping it: the
    // event finds the end further away, but nobody scrolled up.
    expect(stillAtEnd(view(1262, 1908, 646), view(1262, 2188, 646), true)).toBe(true);
    // Scrolling up past the margin leaves the end.
    expect(stillAtEnd(view(2400), view(2000), true)).toBe(false);
    // Within the margin it is still the end; at the end is the end, whatever came before.
    expect(stillAtEnd(view(2400), view(2400 - STICK_PX), true)).toBe(true);
    expect(stillAtEnd(view(900), view(2400), false)).toBe(true);
    // Reading something older: content growing does not bring you back to the end.
    expect(stillAtEnd(view(900), view(900, 3200), false)).toBe(false);
    // Nothing measured yet: only the place itself says.
    expect(stillAtEnd(null, view(900), true)).toBe(false);
  });

  it("tells rows added above from a different scroll altogether", () => {
    expect(wasPrepended("m40", ["m0", "m1", "m40", "m41"])).toBe(true);
    expect(wasPrepended("m40", ["m40", "m41", "m42"])).toBe(false);
    // The old first row is gone: a cleared chat, not a prepend.
    expect(wasPrepended("m40", ["m90", "m91"])).toBe(false);
    expect(wasPrepended(null, ["m1"])).toBe(false);
    expect(wasPrepended("m1", [])).toBe(false);
  });

  it("tells a scroll replaced altogether (a /clear from elsewhere) from one that grew", () => {
    expect(wasReplaced("m40", ["m90", "m91"])).toBe(true);
    // Cleared to nothing at all.
    expect(wasReplaced("m40", [])).toBe(true);
    // Rows added at the end or above keep the old first row: the same scroll.
    expect(wasReplaced("m40", ["m40", "m41", "m42"])).toBe(false);
    expect(wasReplaced("m40", ["m0", "m40", "m41"])).toBe(false);
    // Nothing was showing before: nothing to replace.
    expect(wasReplaced(null, ["m1"])).toBe(false);
    expect(wasReplaced(null, [])).toBe(false);
  });

  it("a replaced scroll opens at its end, whether you were reading the end or scrolled up", () => {
    const after = { scrollHeight: 900, clientHeight: 600 };
    // Scrolled up, far from the end: a scroll that is gone holds nothing to stay on.
    expect(scrollTopAfter({ before: view(300), after, prepended: false, stuck: false, replaced: true })).toBe(300);
    // At the end: still the end.
    expect(scrollTopAfter({ before: view(2400), after, prepended: false, stuck: true, replaced: true })).toBe(300);
    // Shorter than the view: the top, which is the end.
    expect(
      scrollTopAfter({ before: view(2400), after: { scrollHeight: 200, clientHeight: 600 }, prepended: false, stuck: false, replaced: true }),
    ).toBe(0);
  });
});
