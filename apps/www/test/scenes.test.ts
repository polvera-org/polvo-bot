// The scene tests' clock: it moves the scripts, and never the characters' animation frames.
import { describe, expect, it, vi } from "vitest";

import { advance, fakeClock } from "./scenes";

describe("the scene clock", () => {
  it("moves timers, and draws no animation frame however far it goes", () => {
    fakeClock();
    const timer = vi.fn();
    const frame = vi.fn();
    window.setTimeout(timer, 500);
    const handle = window.requestAnimationFrame(frame);
    advance(1);
    expect(timer).toHaveBeenCalledTimes(1);
    expect(frame).not.toHaveBeenCalled();
    window.cancelAnimationFrame(handle);
  });

  it("gives the frames back afterwards", async () => {
    const frame = await new Promise<number>((resolve) => window.requestAnimationFrame(resolve));
    expect(frame).toBeGreaterThan(0);
  });
});
