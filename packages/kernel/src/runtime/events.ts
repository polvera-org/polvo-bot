import { errorMessage } from "../errors.js";
import type { Disposable, EventBus, KernelEvents } from "../kernel.js";
import type { Logger } from "../types.js";

type Handler = (e: unknown) => void | Promise<void>;

/**
 * Typed events. `emit` returns at once; each handler runs on the next microtask in its own
 * try/catch, so a throwing or rejecting handler is logged and affects nobody else. There is no
 * ordering between handlers and nothing survives a restart.
 */
export function createEventBus(log: Logger): EventBus {
  const handlers = new Map<string, Set<Handler>>();
  return {
    on<K extends keyof KernelEvents>(
      type: K,
      fn: (e: KernelEvents[K]) => void | Promise<void>,
    ): Disposable {
      let set = handlers.get(type);
      if (!set) handlers.set(type, (set = new Set()));
      // A wrapper per subscription: the same function may subscribe twice and dispose separately.
      const handler: Handler = (e) => fn(e as KernelEvents[K]);
      set.add(handler);
      return {
        dispose() {
          set.delete(handler);
        },
      };
    },
    emit<K extends keyof KernelEvents>(type: K, e: KernelEvents[K]): void {
      const set = handlers.get(type);
      if (!set || set.size === 0) return;
      for (const handler of [...set]) {
        queueMicrotask(() => {
          // A handler disposed between emit and delivery does not run.
          if (!set.has(handler)) return;
          const failed = (err: unknown) =>
            log.error({ event: type, err: errorMessage(err) }, "event handler failed");
          try {
            const result = handler(e);
            if (result && typeof result.then === "function") result.then(undefined, failed);
          } catch (err) {
            failed(err);
          }
        });
      }
    },
  };
}

/** A view of the bus for one space: `on` only sees that space's events and joins the scope. */
export function spaceEvents(
  bus: EventBus,
  spaceId: string,
  track: (d: Disposable) => void,
): EventBus {
  return {
    on(type, fn) {
      const d = bus.on(type, (e) => {
        if ((e as { spaceId?: string }).spaceId !== spaceId) return;
        return fn(e);
      });
      track(d);
      return d;
    },
    emit: (type, e) => bus.emit(type, e),
  };
}
