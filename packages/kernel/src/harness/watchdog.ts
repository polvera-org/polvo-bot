// Wall-clock and idle timeouts for a run. The engine owns the limits (architecture section 4,
// "Who enforces limits"); this is the timer it uses, and the conformance suite uses the same one.

import type { HarnessEvent } from "../points/harness.js";

export interface RunWatchdog {
  /**
   * Call on every harness event: restarts the idle timer. Given the event, it also keeps the tool
   * calls in flight: from a tool's `start` to its `end` the idle timer stands still (a long command
   * says nothing while it runs), and it starts again when the last one ends. A `result` closes
   * them all. Only `timeoutMs` bounds a call whose `end` never comes.
   */
  touch(event?: HarnessEvent): void;
  /** Stops the idle timer while the proxy holds a tool call for the run. Calls nest. */
  pause(): void;
  resume(): void;
  /** Stops both timers. Idempotent. */
  stop(): void;
  /** Which limit fired, if any. */
  readonly expired: "timeout" | "idle" | null;
}

/**
 * `onExpire` is called at most once, with `timeout` when the run outlived `timeoutMs` and `idle`
 * when no event arrived for `idleTimeoutMs` while no tool call was in flight. The caller cancels
 * the run handle and ends the run `timed_out` with that reason. A limit of 0 or less is off.
 */
export function createRunWatchdog(
  limits: { timeoutMs: number; idleTimeoutMs: number },
  onExpire: (reason: "timeout" | "idle") => void,
): RunWatchdog {
  let expired: "timeout" | "idle" | null = null;
  let stopped = false;
  let pauses = 0;
  const inFlight = new Set<string>();
  let idle: NodeJS.Timeout | null = null;

  const fire = (reason: "timeout" | "idle") => {
    if (stopped || expired) return;
    expired = reason;
    stop();
    onExpire(reason);
  };
  const clearIdle = () => {
    if (idle) clearTimeout(idle);
    idle = null;
  };
  const armIdle = () => {
    clearIdle();
    if (stopped || pauses > 0 || inFlight.size > 0 || limits.idleTimeoutMs <= 0) return;
    idle = setTimeout(() => fire("idle"), limits.idleTimeoutMs);
  };
  const wall = limits.timeoutMs > 0 ? setTimeout(() => fire("timeout"), limits.timeoutMs) : null;
  function stop() {
    stopped = true;
    clearIdle();
    if (wall) clearTimeout(wall);
  }
  armIdle();

  return {
    touch(event) {
      if (event?.kind === "tool") {
        if (event.phase === "start") inFlight.add(event.callId);
        else if (event.phase === "end") inFlight.delete(event.callId);
      } else if (event?.kind === "result") inFlight.clear();
      armIdle();
    },
    pause() {
      pauses += 1;
      clearIdle();
    },
    resume() {
      pauses = Math.max(0, pauses - 1);
      armIdle();
    },
    stop,
    get expired() {
      return expired;
    },
  };
}
