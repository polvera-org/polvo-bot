// STUB of the `spawn` step. `merge-review` fills it (design 12): `merge_child`, `sync_child` and
// `run_checks`, the owner's merge, and the merges the owner approved while the lead was running.
import type { SpaceRef } from "@polvo/kernel";

import { EngineError } from "../core/errors.js";
import type { HostTool } from "../extension/index.js";
import type { Ctx } from "./service.js";

/** What a merge did (the values of the shared `MERGE_OUTCOMES`). */
export type MergeOutcome = "merged" | "queued" | "conflicts" | "changed" | "waiting" | "in_review";

/** `merge_child`, `sync_child`, `run_checks`. None in this step. */
export const mergeTools = (_ctx: Ctx): HostTool[] => [];

/**
 * Merges the lead's children whose review item the owner approved (design 12.5). Called by
 * `flush` step 1, inside `flushLocks`. Does nothing in this step.
 */
export function mergeApproved(_ctx: Ctx, _space: SpaceRef, _leadThreadId: string): Promise<void> {
  return Promise.resolve();
}

/** The owner's merge button (design 12.5). Not available in this step. */
export function ownerMerge(
  _ctx: Ctx,
  _space: SpaceRef,
  _childId: string,
  _o: { by: { userId: string } },
): Promise<{ childId: string; outcome: MergeOutcome }> {
  return Promise.reject(new EngineError("unavailable", "Merging children is not available yet."));
}
