// The failure ledger (H-04): what went wrong in calls into each (space, plugin), fed by `guard`
// in the runtime, the event wrapper, the jobs runner, and through `PluginFailures` by the tool
// pipeline, the node runner and the intake. It never disables anything: it only says `degraded`.
import { errorMessage } from "../errors.js";
import type { PluginFailureSink, PluginOp } from "../guard.js";
import { HOST_PLUGIN_ID } from "../plugin.js";
import type { Logger, PluginStatus } from "../types.js";

/** Failures are counted over this window. */
export const FAILURE_WINDOW_MS = 10 * 60_000;
/** This many failures in a row, with no success between them, make the plugin `degraded`. */
export const DEGRADED_AFTER = 3;

interface Entry {
  /** Times of failures inside the window. */
  at: number[];
  consecutive: number;
  lastError: string;
  lastOp: PluginOp;
  lastAt: number;
  degradedSince: number | null;
}

export interface FailureLedger extends PluginFailureSink {
  /** The status block for one (space, plugin); undefined when nothing failed in the window. */
  of(spaceId: string, pluginId: string): PluginStatus["failures"];
  /** Forgets a (space, plugin), e.g. when it is switched off. */
  clear(spaceId: string, pluginId?: string): void;
}

export function createFailureLedger(o: { log: Logger; now?: () => number }): FailureLedger {
  const now = o.now ?? Date.now;
  const entries = new Map<string, Entry>();
  const key = (spaceId: string, pluginId: string) => `${spaceId}\u0000${pluginId}`;
  const prune = (e: Entry, t: number) => {
    while (e.at.length && t - e.at[0]! > FAILURE_WINDOW_MS) e.at.shift();
  };

  return {
    report(spaceId, pluginId, op, error) {
      try {
        if (pluginId === HOST_PLUGIN_ID) return;
        const t = now();
        const k = key(spaceId, pluginId);
        const e = entries.get(k) ?? {
          at: [],
          consecutive: 0,
          lastError: "",
          lastOp: op,
          lastAt: t,
          degradedSince: null,
        };
        prune(e, t);
        e.at.push(t);
        e.consecutive += 1;
        e.lastError = errorMessage(error).slice(0, 500);
        e.lastOp = op;
        e.lastAt = t;
        if (e.consecutive >= DEGRADED_AFTER && e.degradedSince === null) {
          e.degradedSince = t;
          o.log.warn(
            { plugin: pluginId, space: spaceId, op, err: error },
            "plugin degraded: repeated failures",
          );
        }
        entries.set(k, e);
      } catch {
        // ignore: a sink never throws, and a failure to record one has nowhere to go
      }
    },
    ok(spaceId, pluginId) {
      const e = entries.get(key(spaceId, pluginId));
      if (!e) return;
      e.consecutive = 0;
      e.degradedSince = null;
    },
    of(spaceId, pluginId) {
      const e = entries.get(key(spaceId, pluginId));
      if (!e) return undefined;
      prune(e, now());
      if (e.at.length === 0 && e.degradedSince === null) return undefined;
      return {
        count: e.at.length,
        windowMs: FAILURE_WINDOW_MS,
        lastError: e.lastError,
        lastOp: e.lastOp,
        lastAt: new Date(e.lastAt).toISOString(),
        degradedSince: e.degradedSince === null ? null : new Date(e.degradedSince).toISOString(),
      };
    },
    clear(spaceId, pluginId) {
      if (pluginId !== undefined) {
        entries.delete(key(spaceId, pluginId));
        return;
      }
      for (const k of [...entries.keys()]) if (k.startsWith(`${spaceId}\u0000`)) entries.delete(k);
    },
  };
}
