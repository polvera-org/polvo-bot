// The queue and the slots (design 8.2): which run starts when, and how a run's end is decided. A
// run ends exactly once, through `end()`; `finalize` (finalize.ts) does the rest.
import type { Active, RunCtx, RunOps } from "./ctx.js";
import type { RunEnd, SlotInfo } from "./types.js";

export function createSchedulingOps(c: RunCtx): Pick<RunOps, "pump" | "launch" | "end"> {
  const { deps, log, state } = c;
  const { tasks } = c.r;
  const { config, redactor } = deps;
  const { queues, slots, slotListeners } = state;
  /**
   * Starts every queued run a slot is free for (design 8.2), then tells each run still queued how
   * many start before it, when that number changed.
   */
  function pump(): void {
    for (;;) {
      if (queues.first.length > 0) {
        const slot = slots.take("first");
        if (slot === null) break;
        launch(queues.first.shift()!, slot);
        continue;
      }
      if (queues.background.length > 0) {
        const slot = slots.take("background");
        if (slot === null) break;
        launch(queues.background.shift()!, slot);
        continue;
      }
      break;
    }
    const waiting = [...queues.first, ...queues.background];
    waiting.forEach((a, ahead) => {
      if (a.ahead === ahead || a.ending) return;
      a.ahead = ahead;
      a.log.append({ type: "run.queue", ahead });
    });
  }

  /** Runs `a` in `slot` (null: a helper, which holds none) and frees the slot at its end. */
  function launch(a: Active, slot: number | null): void {
    a.started = true;
    a.ahead = null;
    if (slot !== null) {
      a.slot = slot;
      const info: SlotInfo = {
        space: a.space,
        runId: a.run.id,
        sessionId: a.session.id,
        threadId: a.threadId,
        slot,
      };
      for (const fn of [...slotListeners]) {
        try {
          fn(info);
        } catch (err) {
          log.error({ spaceId: a.space.id, runId: a.run.id, err }, "a slot listener failed");
        }
      }
    }
    tasks.spawn(
      async () => {
        try {
          await c.ops.execute(a);
        } catch (err) {
          log.error({ spaceId: a.space.id, runId: a.run.id, err }, "run failed");
          end(a, { state: "failed", endReason: "error", error: redactor.redactError(err) });
        } finally {
          try {
            await c.ops.finalize(a);
          } finally {
            if (slot !== null) {
              slots.free(slot);
              pump();
            }
          }
        }
      },
      (err) => log.error({ spaceId: a.space.id, runId: a.run.id, err }, "run crashed"),
    );
  }

  // --- ending -------------------------------------------------------------------------------

  /** First caller wins. Stops the child; `finalize` does the rest. */
  function end(a: Active, e: RunEnd): void {
    if (a.ending) return;
    a.ending = e;
    a.abort.abort();
    a.watchdog?.stop();
    // ignore: the child is stopping or gone, and `finalize` waits for its exit
    if (a.handle) void a.handle.cancel(config.limits.killGraceMs).catch(() => undefined);
    if (!a.started) {
      // Still waiting for a slot: it never gets a harness.
      const list = queues[a.queueClass];
      const i = list.indexOf(a);
      if (i >= 0) list.splice(i, 1);
      a.started = true;
      a.ahead = null;
      tasks.spawn(
        () => c.ops.finalize(a),
        (err) => log.error({ spaceId: a.space.id, runId: a.run.id, err }, "run crashed"),
      );
      // The runs behind it moved up.
      pump();
    }
  }

  return { pump, launch, end };
}
