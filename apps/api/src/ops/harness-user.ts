// The agent user pool (architecture 14.2), moved out of the composition root (H-20).
import { getSpace, isUniqueViolation, listSpaces, updateSpace, withLandlordDb } from "@polvo/db";
import { uidHasProcesses } from "@polvo/engine";
import type { SpaceRef } from "@polvo/kernel";

import type { ApiConfig } from "../config.js";
import { heldUids } from "./held-uids.js";

/**
 * With `users` isolation a space needs its own harness uid. A space without one gets the lowest
 * free uid of `POLVO_AGENT_POOL` (gid = uid). A full pool refuses with a sentence that says how to
 * extend it. Race-safe: `harness_uid` is unique, so a lost race retries with the next free uid. A
 * uid a deleted space still has files under is not free (held-uids.ts), and neither is one that
 * still runs a process (foundation review M1: a daemon a deleted space's agent left with `setsid`
 * would become the new space's run user). `busy` asks that as the uid itself (the API may not see
 * other uids' processes); tests replace it. When it cannot tell, the space does not open.
 */
export async function ensureHarnessUser(
  config: Pick<ApiConfig, "isolation" | "agentPool" | "dataDir">,
  space: SpaceRef,
  o: { busy?: (uid: number) => Promise<boolean> } = {},
): Promise<void> {
  const busy = o.busy ?? uidHasProcesses;
  if (config.isolation !== "users") return;
  for (let attempt = 0; attempt < 8; attempt++) {
    const row = await withLandlordDb((db) => getSpace(db, space.id));
    if (!row) throw new Error(`The space ${space.slug} does not exist.`);
    if (row.harnessUid !== null && row.harnessGid !== null) return;
    if (!config.agentPool)
      throw new Error(`The space ${space.slug} has no harness user and POLVO_AGENT_POOL is not set: set it to a uid range like 61000-61099.`);
    const taken = await heldUids(config.dataDir);
    for (const s of await withLandlordDb((db) => listSpaces(db, { includeArchived: true })))
      if (s.harnessUid !== null) taken.add(s.harnessUid);
    let uid: number | null = null;
    for (let u = config.agentPool.first; u <= config.agentPool.last; u++) {
      if (taken.has(u)) continue;
      let running: boolean;
      try {
        running = await busy(u);
      } catch (err) {
        throw new Error(
          `Could not check whether pool user ${u} still runs a process, so the space ${space.slug} gets no harness user yet: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      }
      if (running) continue;
      uid = u;
      break;
    }
    if (uid === null)
      throw new Error(
        `The agent user pool (POLVO_AGENT_POOL=${config.agentPool.first}-${config.agentPool.last}) is full, so the space ${space.slug} cannot get a harness user. Widen the range and create the extra users with deploy/homelab.`,
      );
    try {
      await withLandlordDb((db) => updateSpace(db, space.id, { harnessUid: uid, harnessGid: uid }));
      return;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  throw new Error(`Could not assign a harness user to the space ${space.slug}.`);
}
