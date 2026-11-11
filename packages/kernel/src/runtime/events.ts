import { KernelError, errorMessage } from "../errors.js";
import { guard, type PluginFailureSink } from "../guard.js";
import type { Disposable, EventBus, KernelEvents } from "../kernel.js";
import type { Logger } from "../types.js";

type Handler = (e: unknown) => void | Promise<void>;

/** An event bus that can also say how many handlers it holds (the conformance leak check). */
export interface CountingEventBus extends EventBus {
  listenerCount(): number;
}

/**
 * Typed events. `emit` returns at once; each handler runs on the next microtask in its own
 * try/catch, so a throwing or rejecting handler is logged and affects nobody else. There is no
 * ordering between handlers and nothing survives a restart.
 */
export function createEventBus(log: Logger): CountingEventBus {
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
    listenerCount() {
      let n = 0;
      for (const set of handlers.values()) n += set.size;
      return n;
    },
  };
}

export interface SpaceEventsOptions {
  pluginId: string;
  /** Joins every subscription to the scope. */
  track: (d: Disposable) => void;
  /** Where handler failures and timeouts go. */
  failures: PluginFailureSink;
  log: Logger;
  /** The keys `emit` accepts; null: any key (the host). */
  emits: readonly string[] | null;
  /** Overrides the `event` deadline (tests). */
  deadlineMs?: number;
}

/**
 * A view of the bus for one (space, plugin) (H-02, H-05): `on` only sees that space's events,
 * joins the scope, and runs each handler under the `event` deadline with its failures recorded
 * against the plugin; `emit` takes only declared keys and always carries this space's id.
 */
export function spaceEvents(bus: EventBus, spaceId: string, o: SpaceEventsOptions): EventBus {
  return {
    on(type, fn) {
      const d = bus.on(type, (e) => {
        if ((e as { spaceId?: string }).spaceId !== spaceId) return;
        return guard(o.pluginId, "event", () => fn(e), {
          ...(o.deadlineMs !== undefined ? { ms: o.deadlineMs } : {}),
        }).then(
          () => undefined,
          (err: unknown) => {
            o.failures.report(spaceId, o.pluginId, "event", err);
            o.log.error(
              { plugin: o.pluginId, space: spaceId, event: type, err: errorMessage(err) },
              "event handler failed",
            );
          },
        );
      });
      o.track(d);
      return d;
    },
    emit(type, e) {
      if (o.emits && !o.emits.includes(type))
        throw new KernelError(
          "invalid_registration",
          `plugin "${o.pluginId}" may not emit "${type}": declare it in manifest.uses.emits`,
        );
      bus.emit(type, { ...e, spaceId });
    },
  };
}
