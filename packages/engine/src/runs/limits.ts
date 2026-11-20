// Per-run limits and the disk watermark (workspace container design 9.1 and 9.2, step W12).
//
// Process limits: every harness run that has a run user gets `prlimit` caps on its child and
// everything the child starts (`RunRequest.processLimits`, applied by the kernel's
// `runHarnessProcess`). They are per process and per uid, not a cgroup: one runaway run in a space
// can still starve its siblings in the same space, but not the other spaces or the engine.
//
// The watermark: before a run starts, the engine reads the free space on `POLVO_DATA_DIR` and
// refuses the run under `POLVO_MIN_FREE_GB`, with a sentence that says why. It stops new runs; it
// does not stop a run already filling the disk. Nothing latches: the next run after space is freed
// starts as usual.
import { statfs } from "node:fs/promises";

import type { Logger, ProcessLimits, RunAs } from "@polvo/kernel";

import { DEFAULT_MIN_FREE_GB } from "../core/context.js";
import type { EngineConfig } from "../core/context.js";
import type { AutonomyDecision } from "./autonomy.js";

const GIB = 1024 ** 3;

/**
 * The caps on a harness run. The sandbox slots' `SLOT_LIMITS` (`sandbox/slot.ts`) are the model,
 * with two differences: a space's runs share one uid, up to `POLVO_MAX_RUNS` of them at once, so
 * the process count is the space's total (half the container's `pids_limit`, so one space cannot
 * take every pid); and an agent builds and tests like a check batch, whose 4 GiB proved too small.
 * No `--as`, for the reason `SLOT_LIMITS` gives (Node and Bun reserve far more than they use).
 */
export const RUN_PROCESS_LIMITS: Readonly<ProcessLimits> = Object.freeze({
  processes: 1024,
  dataBytes: 8 * GIB,
  fileBytes: 1 * GIB,
  openFiles: 8192,
});

/** The limits for a run: every run with a run user (`users` isolation), none in development. */
export function processLimitsFor(
  config: Pick<EngineConfig, "isolation">,
  runAs: RunAs | null,
): ProcessLimits | null {
  if (config.isolation !== "users" || !runAs) return null;
  return { ...RUN_PROCESS_LIMITS };
}

/**
 * Work without asking only under the limits. The gate's conditions already imply a run user, so
 * this never says no in practice; it makes "an autonomous run without limits" unbuildable.
 */
export function autonomyUnderLimits(
  decision: AutonomyDecision,
  limits: ProcessLimits | null | undefined,
): AutonomyDecision {
  if (!decision.on || limits) return decision;
  return { on: false, reason: "This run would have no per-run limits, so it asks as usual." };
}

// --- the disk watermark ------------------------------------------------------------------------

const GB = 1e9;

/** Bytes an unprivileged process may still write on the filesystem that holds `dir`. */
export async function freeBytesOf(dir: string): Promise<number> {
  const s = await statfs(dir);
  return Number(s.bavail) * Number(s.bsize);
}

const gb = (bytes: number) => (Math.floor((bytes / GB) * 10) / 10).toFixed(1);

/** Why a run may not start with `freeBytes` free, in a sentence for the owner; null when it may. */
export function diskLowReason(freeBytes: number, minFreeGb: number): string | null {
  if (!(minFreeGb > 0) || freeBytes >= minFreeGb * GB) return null;
  return `Not started: polvo's data disk has ${gb(freeBytes)} GB free, under the ${minFreeGb} GB it keeps free (POLVO_MIN_FREE_GB). Free some space, then send it again; runs start as usual once there is room.`;
}

export interface DiskWatermark {
  /** Null: the run may start. Else the sentence it is refused with. Never throws. */
  check(): Promise<string | null>;
}

/**
 * Reads the free space at each check. Logs once when it falls under the floor and once when it is
 * back over it. A reading that fails lets the run start: the watermark is a guard against a full
 * disk, not a wall, and a broken reading must not stop every run on the server.
 */
export function createDiskWatermark(o: {
  dataDir: string;
  /** Absent: `DEFAULT_MIN_FREE_GB`. 0: off. */
  minFreeGb?: number;
  log: Logger;
  read?: (dir: string) => Promise<number>;
}): DiskWatermark {
  const read = o.read ?? freeBytesOf;
  const minFreeGb = o.minFreeGb ?? DEFAULT_MIN_FREE_GB;
  let low = false;
  return {
    async check() {
      if (!(minFreeGb > 0)) return null;
      let free: number;
      try {
        free = await read(o.dataDir);
      } catch (err) {
        o.log.warn(
          { err: err instanceof Error ? err.message : String(err) },
          "could not read the free space on POLVO_DATA_DIR; the run starts",
        );
        return null;
      }
      const why = diskLowReason(free, minFreeGb);
      if (why && !low)
        o.log.warn(
          { freeBytes: free, minFreeGb },
          "free space on POLVO_DATA_DIR is under POLVO_MIN_FREE_GB: new runs are refused",
        );
      else if (!why && low)
        o.log.info(
          { freeBytes: free, minFreeGb },
          "free space on POLVO_DATA_DIR is back over POLVO_MIN_FREE_GB: runs start again",
        );
      low = why !== null;
      return why;
    },
  };
}
