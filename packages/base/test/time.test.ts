import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sleep } from "../src/index.js";

describe("sleep", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves after ms", async () => {
    let done = false;
    const p = sleep(100).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(99);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(done).toBe(true);
  });

  it("resolves early when the signal aborts, and at once when it already has", async () => {
    const ctrl = new AbortController();
    let done = false;
    const p = sleep(10_000, ctrl.signal).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(done).toBe(false);
    ctrl.abort();
    await p;
    expect(done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    await expect(sleep(10_000, ctrl.signal)).resolves.toBeUndefined();
  });
});
