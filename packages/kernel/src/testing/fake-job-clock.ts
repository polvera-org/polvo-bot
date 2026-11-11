// A clock for `ctx.jobs` tests (contract G4): timers run when the test advances time, and a
// laptop sleep is a wall-clock jump that pending timers do not see (like Node's monotonic timers).
import type { JobClock } from "../kernel.js";

export interface FakeJobClock extends JobClock {
  /** Moves both clocks forward, running every timer that falls due, in order. */
  advance(ms: number): Promise<void>;
  /**
   * The machine slept for `ms`: the wall clock jumps, pending timers keep their remaining time
   * (they are monotonic). Run `advance` after it to let them fire.
   */
  sleep(ms: number): void;
  /** Timers not yet run or cleared. */
  pending(): number;
  /** What `random()` answers next (default 0.5, the middle of a jitter band). */
  setRandom(value: number | (() => number)): void;
}

/** Lets promise callbacks queued by the timers run. */
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

export function createFakeJobClock(o: { start?: number } = {}): FakeJobClock {
  let wall = o.start ?? Date.UTC(2026, 10, 10, 9, 0, 0);
  let mono = 0;
  let seq = 0;
  let random: () => number = () => 0.5;
  const timers = new Map<number, { at: number; fn: () => void }>();

  return {
    now: () => wall,
    setTimeout(fn, ms) {
      const id = ++seq;
      timers.set(id, { at: mono + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
    random: () => random(),
    setRandom(value) {
      random = typeof value === "number" ? () => value : value;
    },
    async advance(ms) {
      const end = mono + ms;
      for (;;) {
        await flush();
        let next: [number, { at: number; fn: () => void }] | null = null;
        for (const entry of timers) if (entry[1].at <= end && (!next || entry[1].at < next[1].at)) next = entry;
        if (!next) break;
        timers.delete(next[0]);
        wall += next[1].at - mono;
        mono = next[1].at;
        next[1].fn();
      }
      wall += end - mono;
      mono = end;
      await flush();
    },
    sleep(ms) {
      wall += ms;
    },
    pending: () => timers.size,
  };
}
