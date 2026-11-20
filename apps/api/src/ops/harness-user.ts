// The agent user pool (architecture 14.2), moved out of the composition root (H-20).
import { getSpace, isUniqueViolation, listSpaces, updateSpace, withLandlordDb } from "@polvo/db";
import { killUidProcesses } from "@polvo/engine";
import type { SpaceRef } from "@polvo/kernel";

import type { ApiConfig } from "../config.js";
import { heldUids } from "./held-uids.js";

/**
 * With `users` isolation a space needs its own harness uid. A space without one gets the lowest
 * free uid of `POLVO_AGENT_POOL` (gid = uid). A full pool refuses with a sentence that says how to
 * extend it. A uid a deleted space still has files under is not free (held-uids.ts), and neither is
 * one that still runs a process (foundation review M1: a daemon a deleted space's agent left with
 * `setsid` would become the new space's run user). A pool uid no space owns has no legitimate
 * process, so `stop` kills every process of it, as the uid itself (`kill -9 -1`), rather than
 * looking: on the plain host /proc is hidepid (ProtectProc=invisible), and a non-dumpable process
 * is invisible even to its own uid, while the signal still reaches it (re-check R2).
 *
 * Claim first, then kill (dev-harness review m1): the uid is written to the space before `stop`,
 * and `harness_uid` is unique, so a concurrent open of another space that picked the same uid from
 * an older snapshot loses on the write and never signals a uid that is already a space's. A uid
 * `stop` reports as not cleared is given back (set to null) and skipped; when `stop` fails, it is
 * given back and the space does not open. Tests replace `stop`.
 */
export async function ensureHarnessUser(
  config: Pick<ApiConfig, "isolation" | "agentPool" | "dataDir">,
  space: SpaceRef,
  o: { stop?: (uid: number) => Promise<boolean> } = {},
): Promise<void> {
  const stop = o.stop ?? killUidProcesses;
  if (config.isolation !== "users") return;
  const skipped = new Set<number>();
  const release = () => withLandlordDb((db) => updateSpace(db, space.id, { harnessUid: null, harnessGid: null }));
  const poolSize = config.agentPool ? config.agentPool.last - config.agentPool.first + 1 : 0;
  for (let attempt = 0; attempt < poolSize + 8; attempt++) {
    const row = await withLandlordDb((db) => getSpace(db, space.id));
    if (!row) throw new Error(`The space ${space.slug} does not exist.`);
    if (row.harnessUid !== null && row.harnessGid !== null) return;
    if (!config.agentPool)
      throw new Error(`The space ${space.slug} has no harness user and POLVO_AGENT_POOL is not set: set it to a uid range like 61000-61099.`);
    const taken = await heldUids(config.dataDir);
    for (const s of await withLandlordDb((db) => listSpaces(db, { includeArchived: true })))
      if (s.harnessUid !== null) taken.add(s.harnessUid);
    const uid = lowestFree(config.agentPool, (u) => taken.has(u) || skipped.has(u));
    if (uid === null)
      throw new Error(
        `The agent user pool (POLVO_AGENT_POOL=${config.agentPool.first}-${config.agentPool.last}) is full, so the space ${space.slug} cannot get a harness user. Widen the range and create the extra users with deploy/homelab.`,
      );
    try {
      await withLandlordDb((db) => updateSpace(db, space.id, { harnessUid: uid, harnessGid: uid }));
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      continue; // another space claimed it first: never signal it
    }
    let cleared: boolean;
    try {
      cleared = await stop(uid);
    } catch (err) {
      await release();
      throw new Error(
        `Could not stop the processes of pool user ${uid}, so the space ${space.slug} gets no harness user yet: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
    if (cleared) return;
    await release();
    skipped.add(uid);
  }
  throw new Error(`Could not assign a harness user to the space ${space.slug}.`);
}

function lowestFree(pool: { first: number; last: number }, used: (uid: number) => boolean): number | null {
  for (let u = pool.first; u <= pool.last; u++) if (!used(u)) return u;
  return null;
}
