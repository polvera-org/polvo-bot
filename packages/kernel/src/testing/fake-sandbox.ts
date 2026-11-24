// In-memory `Sandbox` (design §5.1, §6.9). Nothing is executed: `exec` records each step and
// answers it from a handler, so a caller's check flow can be tested without running repository
// code. Like the real one, a batch stops after the first step that fails or times out, unless
// the step says `continueOnFailure`. Each step records the batch's `rev` (absent: HEAD), `base`,
// `baseRef` and `cache` key. `dropCache` only records the key.
import type { SpaceRef } from "../kernel.js";
import type { SandboxService, SandboxStep, SandboxUnavailable } from "../services.js";

type ExecQuery = Parameters<SandboxService["exec"]>[1];
/** One step, as the handler sees it. */
export type FakeSandboxStep = SandboxStep &
  Pick<ExecQuery, "pluginId" | "sessionId" | "signal" | "rev" | "base" | "baseRef"> & { cacheKey?: string };
/** `durationMs` defaults to 0. */
type StepAnswer = { exitCode: number | null; timedOut: boolean; output: string; durationMs?: number };
type Availability = true | string | Omit<SandboxUnavailable, "ok">;

export interface FakeSandbox extends SandboxService {
  /** Every step run, in order. */
  calls: ({ spaceId: string } & Omit<FakeSandboxStep, "signal">)[];
  /** Every `dropCache`, in order. */
  dropped: { spaceId: string; pluginId: string; key: string }[];
  /**
   * Switches `available()`. A string makes it unavailable with that reason, as in development
   * mode; `{ reason, kind }` picks the kind.
   */
  setAvailable(v: Availability): void;
  /** Replaces the answer for later steps. */
  onExec(fn: (space: SpaceRef, q: FakeSandboxStep) => StepAnswer | Promise<StepAnswer>): void;
}

export function createFakeSandbox(
  o: {
    /** Default true. A string: unavailable, with that reason (like development mode). */
    available?: Availability;
    exec?: (space: SpaceRef, q: FakeSandboxStep) => StepAnswer | Promise<StepAnswer>;
  } = {},
): FakeSandbox {
  let available: Availability = o.available ?? true;
  let handler = o.exec ?? ((): StepAnswer => ({ exitCode: 0, timedOut: false, output: "" }));
  const calls: FakeSandbox["calls"] = [];
  const dropped: FakeSandbox["dropped"] = [];
  return {
    calls,
    dropped,
    setAvailable(v) {
      available = v;
    },
    onExec(fn) {
      handler = fn;
    },
    available() {
      if (available === true) return { ok: true };
      if (typeof available === "string") return { ok: false, reason: available, kind: "development" };
      return { ok: false, ...available };
    },
    async exec(space, q) {
      const steps = [];
      for (const s of q.steps) {
        if (q.signal?.aborted) break;
        const step: FakeSandboxStep = {
          pluginId: q.pluginId,
          sessionId: q.sessionId,
          ...(q.rev ? { rev: q.rev } : {}),
          ...(q.base ? { base: q.base } : {}),
          ...(q.baseRef ? { baseRef: q.baseRef } : {}),
          ...(q.cache ? { cacheKey: q.cache.key } : {}),
          ...s,
        };
        calls.push({ spaceId: space.id, ...step });
        const r = await handler(space, { ...step, ...(q.signal ? { signal: q.signal } : {}) });
        steps.push({ command: s.command, durationMs: 0, ...r });
        if ((r.timedOut || r.exitCode !== 0) && !s.continueOnFailure) break;
      }
      return { steps };
    },
    dropCache(space, q) {
      dropped.push({ spaceId: space.id, pluginId: q.pluginId, key: q.key });
      return Promise.resolve();
    },
  };
}
