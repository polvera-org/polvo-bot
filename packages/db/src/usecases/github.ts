import type { Db, SpaceRef } from "../db.js";
import { closeGhPrsExcept, listOpenGhPrs, seeGhPr, setGhPrRerun, takeGhQuota, takeGhSync } from "../repos/github.js";
import type { GhPr, GhPrSeen } from "../repos/github.js";
import { inSpaceTx } from "../scope.js";

/**
 * Multi-statement and transactional operations for `packages/plugins/github`: one named function
 * per former handle-holding block, each in one transaction (`inSpaceTx`).
 */

/** Carries a refused cap out of the transaction so it rolls back. */
class Refused<R extends string> extends Error {
  constructor(readonly reason: R) {
    super(reason);
  }
}

async function refusing<R extends string>(space: SpaceRef, take: (db: Db) => Promise<R | null>): Promise<R | null> {
  try {
    return await inSpaceTx(space, async (db) => {
      const r = await take(db);
      if (r) throw new Refused(r);
      return null;
    });
  } catch (err) {
    if (err instanceof Refused) return err.reason as R;
    throw err;
  }
}

/**
 * Takes one review (or fix) from the repo's daily counter and the PR's counter, both or neither:
 * a refused cap rolls the transaction back. Returns which cap refused, or null when taken.
 */
export const claimGhQuota = (space: SpaceRef, q: Parameters<typeof takeGhQuota>[1]) =>
  refusing(space, (db) => takeGhQuota(db, q));

/** Takes one base sync of a PR (and, for a `daily` sync, a fix run), both or neither. */
export const claimGhSync = (space: SpaceRef, q: Parameters<typeof takeGhSync>[1]) =>
  refusing(space, (db) => takeGhSync(db, q));

/**
 * Records one poll of a repo's open PRs in one transaction: every PR seen at `at`, the rest
 * closed. `closed`: the numbers that were open before and are closed now. `fetchedAt` is when the
 * list was read from GitHub (default `at`): a PR seen after it, by a manual run, is not closed by a
 * list that is older than the PR. `deferred`: the numbers left open only for that reason; while there
 * are any, the next poll must read the list in full (its ETag may not change if the PR closed again).
 */
export async function recordGhPoll(
  space: SpaceRef,
  fullName: string,
  pulls: GhPrSeen[],
  at: Date,
  fetchedAt: Date = at,
): Promise<{ closed: number[]; deferred: number[] }> {
  return inSpaceTx(space, async (db) => {
    const before = await listOpenGhPrs(db, fullName);
    for (const p of pulls) await seeGhPr(db, p, at);
    const deferred = await closeGhPrsExcept(db, fullName, pulls.map((p) => p.number), at, fetchedAt);
    const still = new Set((await listOpenGhPrs(db, fullName)).map((p) => p.number));
    return { closed: before.filter((p) => !still.has(p.number)).map((p) => p.number), deferred };
  });
}

/** Sees a PR at `at` and marks its current head for a rerun, together. `reopened`: see `seeGhPr`. */
export async function markGhPrRerun(space: SpaceRef, pr: GhPrSeen, at: Date): Promise<GhPr & { reopened: boolean }> {
  return inSpaceTx(space, async (db) => {
    const row = await seeGhPr(db, pr, at);
    await setGhPrRerun(db, pr.fullName, pr.number, row.headSha);
    return row;
  });
}
