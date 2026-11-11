// In-memory `Sandbox` (design §5.1, §6.9). Nothing is executed: `exec` records the call and
// answers from a handler, so a caller's check flow can be tested without running repository code.
import type { SpaceRef } from "../kernel.js";
import type { SandboxService } from "../services.js";

type ExecQuery = Parameters<SandboxService["exec"]>[1];
type ExecResult = Awaited<ReturnType<SandboxService["exec"]>>;

export interface FakeSandbox extends SandboxService {
  /** Every `exec`, in order. */
  calls: ({ spaceId: string } & Omit<ExecQuery, "signal">)[];
  /** Switches `available()`; a string makes it unavailable with that reason. */
  setAvailable(v: true | string): void;
  /** Replaces the answer for later calls. */
  onExec(fn: (space: SpaceRef, q: ExecQuery) => ExecResult | Promise<ExecResult>): void;
}

export function createFakeSandbox(
  o: {
    /** Default true. A string: unavailable, with that reason (like development mode). */
    available?: true | string;
    exec?: (space: SpaceRef, q: ExecQuery) => ExecResult | Promise<ExecResult>;
  } = {},
): FakeSandbox {
  let available: true | string = o.available ?? true;
  let handler = o.exec ?? ((): ExecResult => ({ exitCode: 0, timedOut: false, output: "" }));
  const calls: FakeSandbox["calls"] = [];
  return {
    calls,
    setAvailable(v) {
      available = v;
    },
    onExec(fn) {
      handler = fn;
    },
    available() {
      return available === true ? { ok: true } : { ok: false, reason: available };
    },
    async exec(space, q) {
      const { signal: _signal, ...rest } = q;
      calls.push({ spaceId: space.id, ...rest });
      return handler(space, q);
    },
  };
}
