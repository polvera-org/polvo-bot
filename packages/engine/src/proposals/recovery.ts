// Pull request proposals after a restart: what an earlier process left half done is settled, once
// per space, before the first call that reads or moves proposals.
import type { SpaceRef } from "@polvo/kernel";
import { getProposal, listProposals } from "@polvo/db";
import type { ProposalState } from "@polvo/db";

import type { ProposalCtx } from "./ctx.js";
import { move } from "./ctx.js";
import { lowerWontLand, parentReady } from "./stack.js";
import { BLOCKED_NOTE, INTERRUPTED } from "./types.js";

/**
 * After a crash (design 2.4): a row left in `publishing` by an earlier process is `failed` (the
 * owner retries; a branch that did reach the remote is updated, not duplicated, because its name
 * was recorded with the push), or back to `open` for an update of an open pull request. An
 * `approved` row whose base is ready goes out: the owner's approval stands. A waiting row whose
 * lower one merged but was not moved off it (the watcher was stopped between the two) moves now.
 */
export async function recover(
  c: ProposalCtx,
  space: SpaceRef,
): Promise<{ failed: number; resumed: number }> {
  const rows = await listProposals(space, {
    states: ["publishing", "approved", "proposed", "failed"],
  });
  let failed = 0;
  let resumed = 0;
  for (const row of rows) {
    if (c.state.inFlight.has(row.id)) continue;
    if (row.state === "proposed" || row.state === "failed") {
      if (row.baseKind !== "stack" || !row.parentId) continue;
      const lower = await getProposal(space, row.parentId);
      // Not under the lead's lock (recovery runs before the first call takes one): `move` is a
      // compare-and-set, so a change made meanwhile wins.
      await c.ops.unstrand(space, row, lower);
      continue;
    }
    if (row.state === "publishing") {
      const update = row.pushedSha !== null;
      const now = await move(c, space, row, update ? "open" : "failed", {
        from: ["publishing"],
        patch: { error: INTERRUPTED },
        actor: { kind: "system" },
        action: "proposal.recover",
      });
      if (now) failed++;
      continue;
    }
    const parent = row.parentId ? await getProposal(space, row.parentId) : null;
    if (await c.ops.unstrand(space, row, parent)) continue;
    if (row.baseKind === "stack" && parent && lowerWontLand(parent.state as ProposalState)) {
      await move(c, space, row, "blocked", {
        from: ["approved"],
        note: BLOCKED_NOTE,
        actor: { kind: "system" },
        action: "proposal.blocked",
      });
      continue;
    }
    if (!parentReady(row, parent)) continue;
    const next = await c.ops.toPublishing(space, row, parent);
    if (!next) continue;
    resumed++;
    await c.ops.startPublish(space, next, false);
  }
  return { failed, resumed };
}

/** Recovery runs once per space, before the first call that reads or moves proposals. */
export function ready(c: ProposalCtx, space: SpaceRef): Promise<void> {
  let p = c.state.recovered.get(space.id);
  if (!p) {
    p = recover(c, space).then(
      () => undefined,
      (err: unknown) => {
        c.state.recovered.delete(space.id);
        c.log.error(
          { spaceId: space.id, err: c.redactErr(err) },
          "proposals could not be recovered",
        );
      },
    );
    c.state.recovered.set(space.id, p);
  }
  return p;
}
