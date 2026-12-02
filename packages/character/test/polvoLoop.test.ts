import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  POLVO_IDLE_FPS,
  POLVO_SLEEP_AFTER,
  advancePolvo,
  createPolvoLive,
  createPolvoState,
  normalizePolvoSpec,
  polvoPace,
  type PolvoLive,
} from "../src/index.js";

const spec = normalizePolvoSpec();
const awake = { quietFor: 0, blendUntil: 0 };

/** A state past its opening moments, with no blink coming soon. */
function resting(expression: Parameters<typeof createPolvoState>[2] = "idle") {
  const state = createPolvoState(spec, "full", expression);
  for (let i = 0; i < 120; i++) advancePolvo(state, 1 / 60);
  state.blinkT = -1;
  state.blink = 0;
  state.nextBlink = state.t + 10;
  return state;
}

describe("the loop's pace", () => {
  it("only breathes at rest, and sleeps after a while of only breathing", () => {
    const state = resting();
    expect(polvoPace(state, awake)).toBe("breathing");
    expect(polvoPace(state, { quietFor: POLVO_SLEEP_AFTER, blendUntil: 0 })).toBe("asleep");
  });

  it("needs every frame for a working state, an emote, a hop or a pointer, and stays awake", () => {
    const quiet = { quietFor: POLVO_SLEEP_AFTER + 1, blendUntil: 0 };
    expect(polvoPace(resting("working"), quiet)).toBe("busy");
    const emoting = resting();
    emoting.emoteUntil = emoting.t + 1;
    expect(polvoPace(emoting, quiet)).toBe("busy");
    const hopping = resting();
    hopping.hopT = 0;
    expect(polvoPace(hopping, quiet)).toBe("busy");
    const watching = resting();
    watching.pointer = { look: [1, 0], reach: [{ amount: 0, angle: 0 }, { amount: 0, angle: 0 }] };
    expect(polvoPace(watching, quiet)).toBe("busy");
  });

  it("draws a glance of its own at full rate without counting it as activity; an asked one keeps it awake", () => {
    const quiet = { quietFor: POLVO_SLEEP_AFTER + 1, blendUntil: 0 };
    const glance = (self: boolean) => {
      const state = resting();
      state.nextGlance = state.t + 60;
      state.glanceUntil = state.t + 1;
      state.selfGlance = self;
      return state;
    };
    // its own: every frame (`quick`), but quietFor still grows, so it still sleeps on time
    expect(polvoPace(glance(true), quiet)).toBe("quick");
    // asked for (glancePolvo from outside): every frame, and it counts as activity
    expect(polvoPace(glance(false), quiet)).toBe("busy");
    // over, with its 0.8 s tail: back to breathing
    const done = glance(true);
    done.glanceUntil = done.t - 1;
    expect(polvoPace(done, awake)).toBe("breathing");
  });

  it("draws a blink or a blend smoothly, and never falls asleep in the middle of one", () => {
    const quiet = { quietFor: POLVO_SLEEP_AFTER + 1, blendUntil: 0 };
    const blinking = resting();
    blinking.blinkT = 0.05;
    expect(polvoPace(blinking, quiet)).toBe("quick");
    const aboutToBlink = resting();
    aboutToBlink.nextBlink = aboutToBlink.t + 0.05;
    expect(polvoPace(aboutToBlink, quiet)).toBe("quick");
    const blending = resting();
    expect(polvoPace(blending, { ...quiet, blendUntil: blending.t + 0.5 })).toBe("quick");
  });
});

describe("the shared loop", () => {
  let live: PolvoLive | null = null;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance", "Date"] });
  });
  afterEach(() => {
    live?.destroy();
    live = null;
    vi.useRealTimers();
  });

  it("repaints a resting character a few times a second, then sleeps until asked to move", () => {
    const paint = vi.fn();
    live = createPolvoLive(null, paint, { spec, tier: "full", expression: "idle", opts: {}, animated: true });
    // Past the opening glance window and any first blink: from here on it only breathes.
    vi.advanceTimersByTime(5000);

    paint.mockClear();
    vi.advanceTimersByTime(1000);
    const perSecond = paint.mock.calls.length;
    // Breathing alone is POLVO_IDLE_FPS. A glance of its own (0.6 to 2.2 s, plus 0.8 s to settle)
    // is drawn at full rate: a second spent wholly inside one is ~60 frames. This window (5-6 s,
    // this spec's seed) holds part of one and draws 37 (measured); 45 is a bound for this window,
    // not a cap on any second. The cost stays bounded because a glance of its own does not count
    // as activity (`quick`, not `busy`: "the loop's pace" above), so after POLVO_SLEEP_AFTER of
    // no activity it holds still and the loop sleeps, which the next lines check.
    expect(perSecond).toBeGreaterThanOrEqual(POLVO_IDLE_FPS - 3);
    expect(perSecond).toBeLessThan(45);

    // Long enough of only breathing (blinks don't count as activity): it holds still.
    vi.advanceTimersByTime(POLVO_SLEEP_AFTER * 1000 + 2000);
    paint.mockClear();
    vi.advanceTimersByTime(3000);
    expect(paint).not.toHaveBeenCalled();
    expect(live.active).toBe(true);

    // The idle scheduler (or anything else) asks for an emote: it wakes, at full rate.
    live.emote("happy", 1);
    vi.advanceTimersByTime(500);
    expect(paint.mock.calls.length).toBeGreaterThan(20);
  });

  it("keeps a working character moving every frame", () => {
    const paint = vi.fn();
    live = createPolvoLive(null, paint, { spec, tier: "full", expression: "working", opts: {}, animated: true });
    vi.advanceTimersByTime(POLVO_SLEEP_AFTER * 1000 + 2000);
    paint.mockClear();
    vi.advanceTimersByTime(1000);
    expect(paint.mock.calls.length).toBeGreaterThan(50);
  });

  it("draws nothing for a still character", () => {
    const paint = vi.fn();
    live = createPolvoLive(null, paint, { spec, tier: "full", expression: "idle", opts: {}, animated: false });
    paint.mockClear();
    vi.advanceTimersByTime(2000);
    expect(paint).not.toHaveBeenCalled();
  });
});
