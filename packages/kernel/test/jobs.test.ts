// ctx.jobs (contract G4, design K8): pollers and one-off jobs, on a fake clock.
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CHECK_MS,
  definePlugin,
  KernelError,
  type PollerSpec,
  type SpaceContext,
} from "../src/index.js";
import { realJobClock } from "../src/runtime/jobs.js";
import { createFakeJobClock, createTestHost, type TestHost } from "../src/testing/index.js";

const MIN = 60_000;
const hosts: TestHost[] = [];
afterEach(async () => {
  vi.useRealTimers();
  while (hosts.length) await hosts.pop()!.dispose();
});

/**
 * The tick and job deadlines (kernel `guard`, on the global timers) on a fake clock too: they pass
 * when the test moves it, not when a loaded machine is slow. The job clock stays its own.
 */
const fakeDeadlines = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

/** A plugin whose enable hands its context out; `setup` registers jobs. */
async function start(setup: (ctx: SpaceContext) => void = () => undefined) {
  const clock = createFakeJobClock();
  const contexts: SpaceContext[] = [];
  const plugin = definePlugin({
    manifest: {
      id: "poll",
      name: "Poll",
      version: "1.0.0",
      apiVersion: 1,
      summary: "s",
      description: "d",
      provides: [],
      uses: { services: [] },
    },
    enable(ctx) {
      contexts.push(ctx);
      setup(ctx);
    },
  });
  const host = await createTestHost({ plugins: [plugin], jobClock: clock });
  hosts.push(host);
  const status = (spaceId = host.space.id) =>
    host.kernel.status(spaceId).find((s) => s.pluginId === "poll")!;
  return { clock, host, contexts, status };
}

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

describe("ctx.jobs.poller", () => {
  it("staggers the first tick inside the jitter band, then ticks every interval ± jitter", async () => {
    const ticks: number[] = [];
    const { clock } = await start((ctx) => {
      ctx.jobs.poller({
        id: "prs",
        intervalMs: MIN,
        tick: () => {
          ticks.push(clock.now());
          return Promise.resolve();
        },
      });
    });
    const t0 = clock.now();
    clock.setRandom(0.5);
    // First tick: interval × jitter × random = 60 s × 0.2 × 0.5 = 6 s.
    await clock.advance(5_999);
    expect(ticks).toEqual([]);
    await clock.advance(1);
    expect(ticks).toEqual([t0 + 6_000]);
    // random 0.5 → no jitter: exactly one interval later.
    await clock.advance(MIN);
    expect(ticks).toHaveLength(2);
    // random 1 → +20 %; random 0 → −20 %.
    clock.setRandom(1);
    await clock.advance(MIN);
    expect(ticks).toHaveLength(3);
    const gap = ticks[2]! - ticks[1]!;
    expect(gap).toBe(MIN);
    clock.setRandom(0);
    await clock.advance(1.2 * MIN);
    expect(ticks[3]! - ticks[2]!).toBe(1.2 * MIN);
    await clock.advance(0.8 * MIN);
    expect(ticks[4]! - ticks[3]!).toBe(0.8 * MIN);
  });

  it("is single-flight: a slow tick is never overlapped, and the next one waits for it", async () => {
    let running = 0;
    let most = 0;
    let calls = 0;
    const gate = deferred();
    const { clock } = await start((ctx) => {
      ctx.jobs.poller({
        id: "slow",
        intervalMs: 15_000,
        jitter: 0,
        timeoutMs: 10 * MIN,
        tick: async () => {
          calls += 1;
          running += 1;
          most = Math.max(most, running);
          if (calls === 1) await gate.promise;
          running -= 1;
        },
      });
    });
    await clock.advance(0);
    expect(calls).toBe(1);
    await clock.advance(5 * MIN);
    expect(calls).toBe(1); // still the first one
    gate.resolve();
    await clock.advance(15_000);
    expect(calls).toBe(2);
    expect(most).toBe(1);
  });

  it("backs off exponentially on errors, resets on success, and reports degraded after 3 in a row", async () => {
    let fail = true;
    const at: number[] = [];
    const { clock, status } = await start((ctx) => {
      ctx.jobs.poller({
        id: "flaky",
        intervalMs: MIN,
        jitter: 0,
        backoff: { baseMs: 20_000, maxMs: 70_000, factor: 2 },
        tick: () => {
          at.push(clock.now());
          return fail ? Promise.reject(new Error("rate limited")) : Promise.resolve();
        },
      });
    });
    await clock.advance(0);
    await clock.advance(20_000); // backoff 1: 20 s
    await clock.advance(40_000); // backoff 2: 40 s
    expect(at).toHaveLength(3);
    expect(status().state).toBe("degraded");
    expect(status().failures).toMatchObject({ count: 3, lastOp: "job", lastError: "rate limited" });
    expect(status().jobs).toEqual([
      expect.objectContaining({ id: "flaky", lastOkAt: null, lastError: "rate limited" }),
    ]);
    await clock.advance(70_000); // backoff 3: 80 s capped at 70 s
    expect(at).toHaveLength(4);
    expect(at[3]! - at[2]!).toBe(70_000);
    fail = false;
    await clock.advance(70_000);
    expect(at).toHaveLength(5);
    expect(status().state).toBe("ok");
    expect(status().jobs?.[0]?.lastError).toBeNull();
    await clock.advance(MIN); // back on the interval
    expect(at).toHaveLength(6);
  });

  it("aborts a tick that hangs at timeoutMs and goes on", async () => {
    fakeDeadlines();
    const signals: AbortSignal[] = [];
    const { clock, status } = await start((ctx) => {
      ctx.jobs.poller({
        id: "hang",
        intervalMs: 15_000,
        jitter: 0,
        timeoutMs: 30,
        tick: (signal) => {
          signals.push(signal);
          // Hangs until aborted, like a fetch that honours its signal.
          return new Promise((_, reject) =>
            signal.addEventListener("abort", () => reject(new Error("aborted"))),
          );
        },
      });
    });
    await clock.advance(0);
    await vi.advanceTimersByTimeAsync(29);
    expect(signals[0]!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signals[0]!.aborted).toBe(true);
    expect(status().failures?.lastError).toMatch(/timed out/);
    await clock.advance(15_000);
    expect(signals).toHaveLength(2);
  });

  it("after a sleep: one catch-up tick with overdueBy, never a replay", async () => {
    const infos: { lastRunAt: Date | null; overdueBy: number }[] = [];
    const { clock } = await start((ctx) => {
      ctx.jobs.poller({
        id: "wake",
        intervalMs: MIN,
        jitter: 0,
        tick: (_s, info) => {
          infos.push(info);
          return Promise.resolve();
        },
      });
    });
    await clock.advance(0);
    await clock.advance(MIN);
    expect(infos).toHaveLength(2);
    expect(infos[1]!.overdueBy).toBe(0);
    // Asleep for 8 hours: 480 intervals missed.
    clock.sleep(8 * 60 * MIN);
    // Timers wake in steps of at most CHECK_MS, so the catch-up comes within that long.
    await clock.advance(CHECK_MS);
    expect(infos).toHaveLength(3);
    expect(infos[2]!.overdueBy).toBeGreaterThan(7 * 60 * MIN);
    expect(infos[2]!.lastRunAt).not.toBeNull();
    // Then back to the normal pace: no burst of missed ticks.
    await clock.advance(MIN - 1);
    expect(infos).toHaveLength(3);
    await clock.advance(1);
    expect(infos).toHaveLength(4);
    expect(infos[3]!.overdueBy).toBe(0);
  });

  it("honours nextInMs, with a 1 s floor", async () => {
    const at: number[] = [];
    const { clock } = await start((ctx) => {
      ctx.jobs.poller({
        id: "paced",
        intervalMs: MIN,
        jitter: 0,
        tick: () => {
          at.push(clock.now());
          return Promise.resolve({ nextInMs: at.length === 1 ? 5_000 : 0 });
        },
      });
    });
    await clock.advance(0);
    await clock.advance(5_000);
    await clock.advance(1_000);
    expect(at.map((t) => t - at[0]!)).toEqual([0, 5_000, 6_000]);
  });

  it("checks its spec and refuses a duplicate id", async () => {
    let ctx!: SpaceContext;
    await start((c) => (ctx = c));
    const tick = () => Promise.resolve();
    const codeOf = (spec: Partial<PollerSpec>) => {
      try {
        ctx.jobs.poller({ id: "a", intervalMs: MIN, tick, ...spec });
        return null;
      } catch (err) {
        return err instanceof KernelError ? err.code : String(err);
      }
    };
    expect(codeOf({ intervalMs: 1_000 })).toBe("invalid_registration");
    expect(codeOf({ jitter: 2 })).toBe("invalid_registration");
    expect(codeOf({ backoff: { baseMs: 10, maxMs: 1 } })).toBe("invalid_registration");
    expect(codeOf({ id: "" })).toBe("invalid_registration");
    expect(codeOf({})).toBeNull();
    expect(codeOf({})).toBe("duplicate_registration");
  });

  it("stops on its own disposer, on disable, on reconfigure and on closeSpace, leaving no timer", async () => {
    let ticks = 0;
    const spec = (id: string): PollerSpec => ({
      id,
      intervalMs: 15_000,
      jitter: 0,
      tick: () => {
        ticks += 1;
        return Promise.resolve();
      },
    });
    let own!: { dispose(): void | Promise<void> };
    const { clock, host } = await start((ctx) => {
      own = ctx.jobs.poller(spec("own"));
      ctx.jobs.poller(spec("kept"));
    });
    await clock.advance(0);
    expect(ticks).toBe(2);
    await own.dispose();
    await clock.advance(15_000);
    expect(ticks).toBe(3); // only "kept"

    await host.kernel.disable(host.space.id, "poll");
    expect(clock.pending()).toBe(0);
    await clock.advance(5 * MIN);
    expect(ticks).toBe(3);

    await host.kernel.enable(host.space.id, "poll");
    await clock.advance(0);
    expect(ticks).toBe(5);
    await host.kernel.reconfigure(host.space.id, "poll", {});
    // The old scope's pollers are gone; the new scope has its own two.
    await clock.advance(0);
    expect(ticks).toBe(7);
    expect(host.kernel.diagnostics().jobs).toBe(2);

    await host.kernel.closeSpace(host.space.id);
    expect(clock.pending()).toBe(0);
    expect(host.kernel.diagnostics().jobs).toBe(0);
  });

  it("aborts the tick in flight on disable and waits for it", async () => {
    let aborted = false;
    let finished = false;
    const { clock, host } = await start((ctx) => {
      ctx.jobs.poller({
        id: "busy",
        intervalMs: 15_000,
        jitter: 0,
        tick: (signal) =>
          new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => {
              aborted = true;
              setTimeout(() => {
                finished = true;
                resolve();
              }, 10);
            }),
          ),
      });
    });
    await clock.advance(0);
    await host.kernel.disable(host.space.id, "poll");
    expect(aborted).toBe(true);
    expect(finished).toBe(true);
  });

  it("keeps two spaces apart", async () => {
    const seen: string[] = [];
    const { clock, host } = await start((ctx) => {
      ctx.jobs.poller({
        id: "p",
        intervalMs: 15_000,
        jitter: 0,
        tick: () => {
          seen.push(ctx.space.id);
          return Promise.resolve();
        },
      });
    });
    const two = await host.openSpace();
    await clock.advance(0);
    expect(seen.sort()).toEqual([host.space.id, two.id].sort());
    await host.kernel.disable(host.space.id, "poll");
    await clock.advance(15_000);
    expect(seen.filter((s) => s === two.id)).toHaveLength(2);
    expect(seen.filter((s) => s === host.space.id)).toHaveLength(1);
  });
});

describe("ctx.jobs.run", () => {
  it("runs once per key at a time, records failures, and times out", async () => {
    fakeDeadlines();
    let ctx!: SpaceContext;
    const { status } = await start((c) => (ctx = c));
    const gate = deferred();
    let runs = 0;
    ctx.jobs.run("sync", async () => {
      runs += 1;
      await gate.promise;
    });
    ctx.jobs.run("sync", () => {
      runs += 1;
      return Promise.resolve();
    });
    expect(runs).toBe(1);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    ctx.jobs.run("sync", () => {
      runs += 1;
      return Promise.resolve();
    });
    expect(runs).toBe(2);

    ctx.jobs.run("bad", () => Promise.reject(new Error("nope")));
    ctx.jobs.run(
      "slow",
      (signal) =>
        new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(new Error("aborted"))),
        ),
      { timeoutMs: 20 },
    );
    await vi.advanceTimersByTimeAsync(20);
    expect(status().failures).toMatchObject({ count: 2, lastOp: "job" });
    expect(status().failures?.lastError).toMatch(/timed out/);
  });

  it("refuses new work after the scope is gone", async () => {
    let ctx!: SpaceContext;
    const { host } = await start((c) => (ctx = c));
    await host.kernel.disable(host.space.id, "poll");
    expect(() => ctx.jobs.run("x", () => Promise.resolve())).toThrow(/not enabled/);
    expect(() =>
      ctx.jobs.poller({ id: "x", intervalMs: MIN, tick: () => Promise.resolve() }),
    ).toThrow(/not enabled/);
  });
});

describe("the real clock", () => {
  it("unrefs its timers, so a poller never keeps the process alive", () => {
    const handle = realJobClock.setTimeout(() => undefined, 60_000) as ReturnType<typeof setTimeout>;
    expect(handle.hasRef()).toBe(false);
    realJobClock.clearTimeout(handle);
  });
});
