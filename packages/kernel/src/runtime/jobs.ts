// Kernel-owned background work (contract G4, design K8, H-11): `ctx.jobs.poller` and `ctx.jobs.run`.
//
// Guarantees, each proved in test/jobs.test.ts:
// - single-flight per (space, plugin, id): a tick never overlaps the previous one, including one
//   still running in a scope that was disposed (a reconfigure);
// - every timer is `unref`'d, and a timer never waits more than `CHECK_MS`, so a wall-clock jump
//   (the laptop slept) is noticed within that long;
// - after a sleep: one catch-up tick with `overdueBy` set; ticks are never replayed;
// - errors are caught, logged, reported to the failure ledger and backed off; a tick that hangs is
//   aborted at `timeoutMs`;
// - disposed with the plugin's scope (disable, reconfigure, closeSpace) or by its own disposer.
import { KernelError, errorMessage } from "../errors.js";
import { guard, type PluginFailureSink } from "../guard.js";
import type { JobClock } from "../kernel.js";
import type { JobRegistrar, PollerSpec } from "../plugin.js";
import type { Logger, PluginStatus } from "../types.js";

/** The real clock: `Date.now`, `unref`'d timers. */
export const realJobClock: JobClock = {
  now: () => Date.now(),
  setTimeout(fn, ms) {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  random: () => Math.random(),
};

export const MIN_POLL_INTERVAL_MS = 15_000;
/** The longest one timer waits before looking at the wall clock again. */
export const CHECK_MS = 15_000;
/** The soonest a tick may ask to run again (`nextInMs`), and the retry while an old tick still runs. */
export const MIN_NEXT_MS = 1_000;
/** Default deadline of `jobs.run`. */
export const RUN_TIMEOUT_MS = 10 * 60_000;
/** How long disposing waits for a tick that ignores its abort signal. */
export const DISPOSE_WAIT_MS = 5_000;

/** Runs in flight, by `${space}:${plugin}:${kind}:${id}`, shared by every scope of a kernel. */
export type InflightMap = Map<string, Promise<void>>;

export interface JobScope {
  jobs: JobRegistrar;
  status(): NonNullable<PluginStatus["jobs"]>;
  /** Stops every poller, aborts what runs and waits for it (bounded). */
  dispose(): Promise<void>;
}

interface PollerState {
  spec: PollerSpec;
  jitter: number;
  timeoutMs: number;
  timer: unknown;
  /** Wall-clock time the next tick is due. */
  dueAt: number | null;
  lastRunAt: number | null;
  lastOkAt: number | null;
  lastError: string | null;
  failures: number;
  stopped: boolean;
  /** The plugin's own tick promise while one runs. */
  running: Promise<void> | null;
}

const fail = (why: string): never => {
  throw new KernelError("invalid_registration", why);
};

function checkSpec(spec: PollerSpec): void {
  if (!spec || typeof spec !== "object") fail("poller: a spec is required");
  if (typeof spec.id !== "string" || !/^[a-z0-9][a-z0-9:._/-]{0,127}$/i.test(spec.id))
    fail(`poller: invalid id ${JSON.stringify(spec.id)}`);
  if (typeof spec.tick !== "function") fail(`poller "${spec.id}": tick() is required`);
  if (!Number.isFinite(spec.intervalMs) || spec.intervalMs < MIN_POLL_INTERVAL_MS)
    fail(`poller "${spec.id}": intervalMs must be at least ${MIN_POLL_INTERVAL_MS}`);
  if (spec.jitter !== undefined && !(spec.jitter >= 0 && spec.jitter <= 1))
    fail(`poller "${spec.id}": jitter is a fraction between 0 and 1`);
  if (spec.timeoutMs !== undefined && !(spec.timeoutMs > 0))
    fail(`poller "${spec.id}": timeoutMs must be positive`);
  const b = spec.backoff;
  if (b && !(b.baseMs > 0 && b.maxMs >= b.baseMs && (b.factor ?? 2) >= 1))
    fail(`poller "${spec.id}": backoff needs baseMs > 0, maxMs >= baseMs and factor >= 1`);
}

export function createJobScope(o: {
  spaceId: string;
  pluginId: string;
  clock: JobClock;
  log: Logger;
  failures: PluginFailureSink;
  inflight: InflightMap;
}): JobScope {
  const { spaceId, pluginId, clock, log, failures, inflight } = o;
  const scopeCtl = new AbortController();
  const pollers = new Map<string, PollerState>();
  const runs = new Set<Promise<void>>();
  let disposed = false;

  const keyOf = (kind: "poll" | "run", id: string) => `${spaceId}:${pluginId}:${kind}:${id}`;

  /** Settles when `p` settles or after `ms`, whichever is first. Never rejects. */
  const settledWithin = (p: Promise<unknown>, ms: number) =>
    new Promise<void>((resolve) => {
      const h = clock.setTimeout(resolve, ms);
      p.then(
        () => {
          clock.clearTimeout(h);
          resolve();
        },
        () => {
          // ignore: only the settling matters here; the caller handles the rejection
          clock.clearTimeout(h);
          resolve();
        },
      );
    });

  const jittered = (ms: number, jitter: number) =>
    Math.max(MIN_NEXT_MS, Math.round(ms * (1 + jitter * (2 * clock.random() - 1))));

  function backoffMs(s: PollerState): number {
    const b = s.spec.backoff;
    if (!b) return jittered(s.spec.intervalMs, s.jitter);
    const raw = b.baseMs * Math.pow(b.factor ?? 2, Math.max(0, s.failures - 1));
    return jittered(Math.min(b.maxMs, raw), s.jitter);
  }

  function schedule(s: PollerState, delayMs: number) {
    if (s.stopped) return;
    s.dueAt = clock.now() + Math.max(0, delayMs);
    wait(s);
  }

  /** Sleeps in steps of at most CHECK_MS, so a wall-clock jump is seen soon after a wake-up. */
  function wait(s: PollerState) {
    if (s.stopped || s.dueAt === null) return;
    const left = Math.max(0, s.dueAt - clock.now());
    // Always through a timer, never inline: a tick never runs inside the call that registered it.
    s.timer = clock.setTimeout(() => {
      s.timer = null;
      if (s.stopped || s.dueAt === null) return;
      if (s.dueAt - clock.now() <= 0) void fire(s);
      else wait(s);
    }, Math.min(left, CHECK_MS));
  }

  async function fire(s: PollerState): Promise<void> {
    if (s.stopped) return;
    const key = keyOf("poll", s.spec.id);
    if (inflight.has(key)) {
      // An earlier scope's tick is still running (it ignored its abort): never overlap it.
      schedule(s, MIN_NEXT_MS);
      return;
    }
    const t = clock.now();
    const plannedAt = s.dueAt ?? t;
    const overdueBy =
      s.lastRunAt !== null && t - s.lastRunAt > 2 * s.spec.intervalMs
        ? Math.max(0, t - plannedAt)
        : 0;
    const lastRunAt = s.lastRunAt === null ? null : new Date(s.lastRunAt);
    s.dueAt = null;
    s.lastRunAt = t;

    let raw: Promise<void | { nextInMs?: number }> = Promise.resolve();
    const tracked = new Promise<void>((resolve) => {
      raw = guard(
        pluginId,
        "job",
        (signal) => {
          const p = Promise.resolve(s.spec.tick(signal, { lastRunAt, overdueBy }));
          // ignore: tracks the flight only; the failure is handled where `raw` is awaited
          s.running = p.then(
            () => undefined,
            () => undefined,
          );
          // The flight lasts as long as the plugin's own promise, not the guard's.
          void s.running.then(resolve);
          return p;
        },
        { ms: s.timeoutMs, signal: scopeCtl.signal },
      );
      raw.catch(() => {
        // ignore: settles the flight only; the failure is handled where `raw` is awaited
        if (!s.running) resolve();
      });
    });
    inflight.set(key, tracked);
    void tracked.then(() => {
      if (inflight.get(key) === tracked) inflight.delete(key);
      s.running = null;
    });

    let next: number;
    try {
      const result = await raw;
      s.failures = 0;
      s.lastOkAt = clock.now();
      s.lastError = null;
      failures.ok(spaceId, pluginId, "job");
      const asked = result && typeof result === "object" ? result.nextInMs : undefined;
      next =
        typeof asked === "number" && Number.isFinite(asked)
          ? Math.max(MIN_NEXT_MS, asked)
          : jittered(s.spec.intervalMs, s.jitter);
    } catch (err) {
      if (s.stopped) return;
      s.failures += 1;
      s.lastError = errorMessage(err);
      failures.report(spaceId, pluginId, "job", err);
      log.warn(
        { plugin: pluginId, space: spaceId, job: s.spec.id, failures: s.failures, err },
        "job tick failed",
      );
      next = backoffMs(s);
    }
    schedule(s, next);
  }

  async function stop(s: PollerState): Promise<void> {
    if (s.stopped) return;
    s.stopped = true;
    if (s.timer !== null) clock.clearTimeout(s.timer);
    s.timer = null;
    s.dueAt = null;
    if (pollers.get(s.spec.id) === s) pollers.delete(s.spec.id);
    if (s.running) await settledWithin(s.running, DISPOSE_WAIT_MS);
  }

  const jobs: JobRegistrar = {
    poller(spec) {
      if (disposed)
        throw new KernelError(
          "scope_disposed",
          `plugin "${pluginId}" is not enabled in space "${spaceId}" any more`,
        );
      checkSpec(spec);
      if (pollers.has(spec.id))
        throw new KernelError(
          "duplicate_registration",
          `poller "${spec.id}" is already registered by plugin "${pluginId}" in this space`,
        );
      const jitter = spec.jitter ?? 0.2;
      const s: PollerState = {
        spec,
        jitter,
        timeoutMs: spec.timeoutMs ?? spec.intervalMs,
        timer: null,
        dueAt: null,
        lastRunAt: null,
        lastOkAt: null,
        lastError: null,
        failures: 0,
        stopped: false,
        running: null,
      };
      pollers.set(spec.id, s);
      // The first tick is staggered inside the jitter band, so pollers armed together spread out.
      schedule(s, Math.round(spec.intervalMs * jitter * clock.random()));
      return { dispose: () => stop(s) };
    },

    run(key, fn, opts = {}) {
      if (disposed)
        throw new KernelError(
          "scope_disposed",
          `plugin "${pluginId}" is not enabled in space "${spaceId}" any more`,
        );
      if (typeof key !== "string" || !key) throw new KernelError("invalid_registration", "run: a key is required");
      const k = keyOf("run", key);
      if (inflight.has(k)) {
        log.debug({ plugin: pluginId, space: spaceId, job: key }, "job already running: skipped");
        return;
      }
      let settle!: () => void;
      const tracked = new Promise<void>((r) => (settle = r));
      inflight.set(k, tracked);
      runs.add(tracked);
      let own: Promise<void> | null = null;
      guard(
        pluginId,
        "job",
        (signal) => {
          own = Promise.resolve(fn(signal));
          own.then(settle, settle);
          return own;
        },
        { ms: opts.timeoutMs ?? RUN_TIMEOUT_MS, signal: scopeCtl.signal },
      ).then(
        () => failures.ok(spaceId, pluginId, "job"),
        (err: unknown) => {
          if (!own) settle();
          if (scopeCtl.signal.aborted) return;
          failures.report(spaceId, pluginId, "job", err);
          log.warn({ plugin: pluginId, space: spaceId, job: key, err }, "job failed");
        },
      );
      void tracked.then(() => {
        if (inflight.get(k) === tracked) inflight.delete(k);
        runs.delete(tracked);
      });
    },
  };

  return {
    jobs,
    status() {
      return [...pollers.values()].map((s) => ({
        id: s.spec.id,
        lastOkAt: s.lastOkAt === null ? null : new Date(s.lastOkAt).toISOString(),
        lastError: s.lastError,
        nextAt: s.dueAt === null ? null : new Date(s.dueAt).toISOString(),
      }));
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      scopeCtl.abort(new KernelError("scope_disposed", `plugin "${pluginId}" was stopped`));
      const stopping = [...pollers.values()].map((s) => stop(s));
      await Promise.all([
        ...stopping,
        ...[...runs].map((r) => settledWithin(r, DISPOSE_WAIT_MS)),
      ]);
    },
  };
}
