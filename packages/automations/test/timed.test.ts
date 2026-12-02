// A step's timeout counts work, not time queued (soak1 re-run: fixes waiting for the one sandbox
// slot hit the 60-minute step timeout before any check ran), and the deadline a node gets for
// waits it bounds itself. Pure, on vitest's fake clock.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { contextOf, timed, type StepCore } from "../src/runner/step.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const core = { services: {}, log: { child: () => ({}) } } as unknown as StepCore;
const job = { space: { id: "s" }, run: { id: "r", automationId: "a", triggerPayload: null }, automationName: "A", node: { id: "n" }, attempt: 1, startedAt: new Date(0), policy: { timeoutMs: 1000 }, config: {} };
const ctxOf = (c: AbortController) => contextOf(core, job as never, c);

describe("timed", () => {
  it("times out a step that works past its timeout", async () => {
    const c = new AbortController();
    const done = timed(() => new Promise(() => {}), 1000, c);
    await vi.advanceTimersByTimeAsync(1001);
    expect((await done).result).toMatchObject({ status: "failed", reason: "timeout" });
    expect(c.signal.aborted).toBe(true);
  });

  it("does not count time the step held its clock (queued for a slot)", async () => {
    const c = new AbortController();
    let end!: () => void;
    const done = timed(
      async () => {
        const ctx = ctxOf(c);
        await new Promise((r) => setTimeout(r, 600));
        const release = ctx.holdTimeout!();
        await new Promise((r) => setTimeout(r, 5000)); // queued: far past the timeout
        release();
        await new Promise<void>((r) => (end = r));
        return { status: "succeeded", port: "ok", output: {} } as never;
      },
      1000,
      c,
    );
    await vi.advanceTimersByTimeAsync(5600);
    expect(c.signal.aborted).toBe(false);
    // 600 ms were used before the wait: 400 left after it.
    await vi.advanceTimersByTimeAsync(300);
    expect(c.signal.aborted).toBe(false);
    end();
    expect((await done).result).toMatchObject({ status: "succeeded" });
  });

  it("the clock runs again after the hold, from what was left", async () => {
    const c = new AbortController();
    const done = timed(
      async () => {
        const release = ctxOf(c).holdTimeout!();
        await new Promise((r) => setTimeout(r, 5000));
        release();
        return new Promise(() => {});
      },
      1000,
      c,
    );
    await vi.advanceTimersByTimeAsync(5999);
    expect(c.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect((await done).result).toMatchObject({ reason: "timeout" });
  });

  it("hands the node its deadline: the attempt's start plus the step's timeout", () => {
    expect(ctxOf(new AbortController()).deadline).toEqual(new Date(1000));
  });
});
