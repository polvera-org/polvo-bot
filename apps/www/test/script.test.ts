import { describe, expect, it } from "vitest";

import { DEMO, DEMO_STEPS, ORG_STEPS, TEAM } from "../src/content";
import { SCRIPT_START, beatAt, reached, scriptNext } from "../src/lib/script";

describe("a script", () => {
  it("goes step by step and starts over, counting the rounds", () => {
    let at = SCRIPT_START;
    const seen: number[] = [];
    for (let i = 0; i < 7; i++) {
      seen.push(at.index);
      at = scriptNext(at, 3);
    }
    expect(seen).toEqual([0, 1, 2, 0, 1, 2, 0]);
    expect(at).toEqual({ index: 1, round: 2 });
    expect(scriptNext({ index: 4, round: 0 }, 0)).toEqual(SCRIPT_START);
  });

  it("knows what has been reached", () => {
    expect(reached(DEMO_STEPS, "plan", "sent")).toBe(true);
    expect(reached(DEMO_STEPS, "plan", "plan")).toBe(true);
    expect(reached(DEMO_STEPS, "plan", "handoff")).toBe(false);
    expect(beatAt(DEMO_STEPS, DEMO.beats, "rest")).toBe(-1);
    expect(beatAt(DEMO_STEPS, DEMO.beats, "typing")).toBe(0);
    expect(beatAt(DEMO_STEPS, DEMO.beats, "scout")).toBe(2);
    expect(beatAt(DEMO_STEPS, DEMO.beats, "result")).toBe(DEMO.beats.length - 1);
    expect(beatAt(ORG_STEPS, TEAM.beats, "hold")).toBe(TEAM.beats.length - 1);
  });
});
