// The character in a call: the listening state, and the mouth driven by a voice's loudness.
import { describe, expect, it } from "vitest";

import {
  POLVO_EXPRESSIONS,
  POLVO_EXPRESSION_ORDER,
  advancePolvo,
  createPolvoState,
  levelPolvo,
  normalizePolvoSpec,
  polvoPace,
  polvoStillFrame,
} from "../src/index.js";

describe("listening", () => {
  const spec = normalizePolvoSpec();

  it("is a state of its own: attentive eyes, a quiet mouth, no glyph", () => {
    expect(POLVO_EXPRESSIONS.listening.label).toBe("Listening");
    expect(POLVO_EXPRESSION_ORDER).toContain("listening");
    for (const tier of ["full", "mid", "small"] as const) {
      const idle = polvoStillFrame(spec, tier, "idle");
      const listening = polvoStillFrame(spec, tier, "listening");
      const needs = polvoStillFrame(spec, tier, "needs");
      expect(listening.eyes[0].d).not.toBe(idle.eyes[0].d);
      expect(listening.eyes[0].sw).not.toBe(needs.eyes[0].sw);
      expect(listening.mouth?.d).not.toBe(idle.mouth?.d);
      expect(listening.glyph).toBeNull();
    }
  });

  it("holds the body nearly still", () => {
    expect(POLVO_EXPRESSIONS.listening.sway).toBeLessThan(POLVO_EXPRESSIONS.idle.sway / 2);
  });
});

describe("the mouth from a voice's loudness", () => {
  const spec = normalizePolvoSpec();
  const run = (state: ReturnType<typeof createPolvoState>, seconds: number) => {
    for (let t = 0; t < seconds; t += 1 / 60) advancePolvo(state, 1 / 60);
  };

  it("clamps the level, and anything that is not a number is silence", () => {
    const state = createPolvoState(spec, "full", "talking");
    levelPolvo(state, 3);
    expect(state.level).toBe(1);
    levelPolvo(state, -1);
    expect(state.level).toBe(0);
    levelPolvo(state, Number.NaN);
    expect(state.level).toBe(0);
    levelPolvo(state, null);
    expect(state.level).toBeNull();
  });

  it("opens with the level, smoothly, and closes when it falls to 0", () => {
    const state = createPolvoState(spec, "full", "talking");
    expect(state.talk).toBe(-1);
    levelPolvo(state, 0.8);
    advancePolvo(state, 1 / 60);
    expect(state.talk).toBeGreaterThan(0);
    expect(state.talk).toBeLessThan(0.8);
    run(state, 0.5);
    expect(state.talk).toBeCloseTo(0.8, 2);
    expect(polvoPace(state, { quietFor: 99, blendUntil: 0 })).toBe("busy");

    levelPolvo(state, 0);
    advancePolvo(state, 1 / 60);
    expect(state.talk).toBeGreaterThan(0.5);
    run(state, 1);
    /* shut, and the mouth is the expression's own again */
    expect(state.talk).toBe(-1);
  });

  it("closes the mouth when the voice is handed back (null)", () => {
    const state = createPolvoState(spec, "full", "idle");
    levelPolvo(state, 1);
    run(state, 0.3);
    expect(state.talk).toBeCloseTo(1, 1);
    levelPolvo(state, null);
    run(state, 1);
    expect(state.talk).toBe(-1);
  });
});
