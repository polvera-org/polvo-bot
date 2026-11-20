// Per-run limits (workspace container design 9.1, step W12).
//
// Process limits: every harness run that has a run user gets `prlimit` caps on its child and
// everything the child starts (`RunRequest.processLimits`, applied by the kernel's
// `runHarnessProcess`). They are per process and per uid, not a cgroup: one runaway run in a space
// can still starve its siblings in the same space, but not the other spaces or the engine.

import type { ProcessLimits, RunAs } from "@polvo/kernel";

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
