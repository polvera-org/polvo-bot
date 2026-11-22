// Where runs' network went (agent's computer design, section 10). The egress proxy calls
// `onDecision` for every CONNECT, with the run, host, port and verdict, never the token. This
// keeps a small count per (run, host, port, verdict) in memory and adds it to `run_egress` every
// 30 seconds and when the run ends. Host names only: the proxy sees no path, query or body.
//
// A write that fails keeps its counts for the next one; nothing here throws into the proxy.
import type { EgressRefusal as RowRefusal, RunEgressCount } from "@polvo/db";
import type { Logger, SpaceRef } from "@polvo/kernel";

import type { EgressDecision } from "../egress/index.js";

/** How often the counts are written. Design 10: every 30 seconds and at run end. */
export const EGRESS_FLUSH_MS = 30_000;
/** Distinct (host, port, verdict) kept per run between writes; past it, new ones are dropped. */
const MAX_KEYS_PER_RUN = 500;
const MAX_HOST = 253;

export interface EgressLog {
  /** One proxy decision. Ignored when `spaceOf` does not know the run. */
  record(d: EgressDecision): void;
  /** Writes one run's counts now (its end). */
  flushRun(runId: string): Promise<void>;
  /** Writes every run's counts. */
  flush(): Promise<void>;
  /** Starts the timer. */
  start(): void;
  /** Stops the timer and writes what is left. */
  stop(): Promise<void>;
  /** Runs with counts not yet written (tests). */
  readonly pending: number;
}

export interface EgressLogDeps {
  /** The space of a live run, or null for a run this process does not own. */
  spaceOf(runId: string): SpaceRef | null;
  /** `addRunEgress` in the run's space. */
  write(space: SpaceRef, counts: RunEgressCount[]): Promise<void>;
  log: Logger;
  now?: () => Date;
  everyMs?: number;
}

interface RunCounts {
  space: SpaceRef;
  rows: Map<string, RunEgressCount>;
}

export function createEgressLog(deps: EgressLogDeps): EgressLog {
  const now = deps.now ?? (() => new Date());
  const runs = new Map<string, RunCounts>();
  let timer: NodeJS.Timeout | null = null;

  async function flushOne(runId: string): Promise<void> {
    const r = runs.get(runId);
    if (!r || r.rows.size === 0) {
      runs.delete(runId);
      return;
    }
    runs.delete(runId);
    const counts = [...r.rows.values()];
    try {
      await deps.write(r.space, counts);
    } catch (err) {
      deps.log.warn(
        { runId, err: err instanceof Error ? err.message : String(err) },
        "egress counts could not be written; kept for the next try",
      );
      // Back in, merged with what came in meanwhile.
      const back = runs.get(runId) ?? { space: r.space, rows: new Map() };
      for (const c of counts) {
        const key = `${c.host}\t${c.port}\t${c.allowed}`;
        const had = back.rows.get(key);
        if (!had) back.rows.set(key, c);
        else {
          had.connects += c.connects;
          if (c.firstAt < had.firstAt) had.firstAt = c.firstAt;
        }
      }
      runs.set(runId, back);
    }
  }

  async function flushAll(): Promise<void> {
    for (const runId of [...runs.keys()]) await flushOne(runId);
  }

  return {
    record(d) {
      // A refusal always names its reason; one that does not cannot be stored (the row's check).
      if (!d.runId || !d.host || (!d.allowed && !d.reason)) return;
      const space = deps.spaceOf(d.runId);
      if (!space) return;
      const host = d.host.toLowerCase().slice(0, MAX_HOST);
      const key = `${host}\t${d.port}\t${d.allowed}`;
      const r = runs.get(d.runId) ?? { space, rows: new Map<string, RunEgressCount>() };
      runs.set(d.runId, r);
      const at = now();
      const had = r.rows.get(key);
      if (had) {
        had.connects += 1;
        had.lastAt = at;
        if (!d.allowed) had.reason = d.reason as RowRefusal;
        return;
      }
      if (r.rows.size >= MAX_KEYS_PER_RUN) return;
      r.rows.set(key, {
        runId: d.runId,
        host,
        port: d.port,
        allowed: d.allowed,
        reason: d.allowed ? null : (d.reason as RowRefusal),
        connects: 1,
        firstAt: at,
        lastAt: at,
      });
    },
    flushRun: flushOne,
    flush: flushAll,
    start() {
      if (timer) return;
      timer = setInterval(() => void flushAll(), deps.everyMs ?? EGRESS_FLUSH_MS);
      timer.unref();
    },
    async stop() {
      if (timer) clearInterval(timer);
      timer = null;
      await flushAll();
    },
    get pending() {
      return runs.size;
    },
  };
}
