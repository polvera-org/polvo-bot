// The call reaper (`modules/calls/live-calls.ts`): a call the page no longer follows ends after
// the grace time with no event stream AND the quiet time with no turn from ElevenLabs; a call the
// plugin no longer has live ends at the next pass. Fake timers drive the reaper's own interval.
import type { SpaceRef } from "@polvo/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLiveCalls, type LiveCallEntry, type ReapReason } from "../src/modules/calls/live-calls.js";

const SPACE: SpaceRef = { id: "11111111-1111-4111-8111-111111111111", schemaName: "space_1", slug: "s", timezone: "UTC" };
const TIMINGS = { graceMs: 30_000, quietMs: 60_000, everyMs: 10_000 };

describe("call reaper", () => {
  let reaped: { callId: string; why: ReapReason }[];
  let turns: Map<string, number | null | undefined>;

  const make = () => {
    const live = createLiveCalls({
      timings: TIMINGS,
      now: () => Date.now(),
      lastTurn: (e: LiveCallEntry) => (turns.has(e.callId) ? turns.get(e.callId) : null),
      reap(e, why) {
        live.remove(e.callId);
        reaped.push({ callId: e.callId, why });
        return Promise.resolve();
      },
    });
    live.start();
    return live;
  };
  const add = (live: ReturnType<typeof make>, callId: string) =>
    live.add({ space: SPACE, callId, conversationId: `conv_${callId}`, agentId: "a", userId: "u", threadId: null, startedAt: Date.now() });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-27T10:00:00Z"));
    reaped = [];
    turns = new Map();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ends a call nobody follows once both the grace and the quiet time are over", async () => {
    const live = make();
    add(live, "c1");
    await vi.advanceTimersByTimeAsync(50_000);
    expect(reaped).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reaped).toEqual([{ callId: "c1", why: "abandoned" }]);
    expect(live.get("c1")).toBeNull();
    live.stop();
  });

  it("never ends a call while a stream is open, however quiet", async () => {
    const live = make();
    add(live, "c1");
    const unwatch = live.watch("c1");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(reaped).toEqual([]);
    // Closed: the grace time counts from the close, not from the start.
    unwatch();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(reaped).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reaped).toEqual([{ callId: "c1", why: "abandoned" }]);
    live.stop();
  });

  it("keeps a call ElevenLabs is still talking on, with no page following it", async () => {
    const live = make();
    add(live, "c1");
    await vi.advanceTimersByTimeAsync(55_000);
    turns.set("c1", Date.now());
    await vi.advanceTimersByTimeAsync(55_000);
    expect(reaped).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reaped).toEqual([{ callId: "c1", why: "abandoned" }]);
    live.stop();
  });

  it("a second stream keeps it followed until both closed", async () => {
    const live = make();
    add(live, "c1");
    const a = live.watch("c1");
    const b = live.watch("c1");
    a();
    a();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(reaped).toEqual([]);
    b();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(reaped.map((r) => r.why)).toEqual(["abandoned"]);
    live.stop();
  });

  it("ends a call the plugin no longer has live at the next pass", async () => {
    const live = make();
    add(live, "c1");
    live.watch("c1");
    turns.set("c1", undefined);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reaped).toEqual([{ callId: "c1", why: "gone" }]);
    live.stop();
  });

  it("counts live calls per space, and a stopped reaper does nothing", async () => {
    const live = make();
    add(live, "c1");
    add(live, "c2");
    live.add({ space: { ...SPACE, id: "other" }, callId: "c3", conversationId: "x", agentId: "a", userId: "u", threadId: null, startedAt: Date.now() });
    expect(live.countIn(SPACE.id)).toBe(2);
    expect(live.remove("c2")).toBe(true);
    expect(live.remove("c2")).toBe(false);
    expect(live.countIn(SPACE.id)).toBe(1);
    live.stop();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(reaped).toEqual([]);
  });
});
