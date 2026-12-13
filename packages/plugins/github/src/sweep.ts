// The one-off sweep of old cards (#542): a pull request row left open by an earlier fault (a row
// reopened behind a 304, or kept under another letter case of its repository) closes only when the
// poll reads the open list in full, which a stored ETag prevents. So on a repository's first poll
// after the upgrade the poll reads the list without its ETag (the read it makes anyway), and
// `recordGhPoll` closes every stored open row that GitHub no longer lists, in any letter case. The
// marker is kept in the plugin's own data, per repository, and set only once that poll has been
// recorded: a restart in between sweeps again. No migration. Rows of a repository no automation
// polls are not touched.
import { createHash } from "node:crypto";

import type { Scope } from "./scope.js";

/**
 * The marker's key in `ctx.data`: one per repository, by its lowercased name. The kernel accepts
 * only `[A-Za-z][A-Za-z0-9_.-]{0,63}` as a key, which a repository's `owner/name` can break (the
 * slash, and its length), so the name is hashed.
 */
export const sweepKey = (repo: string) => `sweep-542.${createHash("sha256").update(repo.toLowerCase()).digest("hex").slice(0, 32)}`;

/** True while the repository has not had its sweep: its next poll reads the list in full. */
export const sweepDue = (s: Scope, repo: string): boolean => s.ctx.data.get(sweepKey(repo)) !== true;

/** Sets the marker. Call it only after the poll's list was recorded; a failure is only logged (the sweep runs again). */
export async function markSwept(s: Scope, repo: string): Promise<void> {
  try {
    await s.ctx.data.set(sweepKey(repo), true);
  } catch (err) {
    s.ctx.log.warn({ err, repo }, "github: could not keep that the old pull request rows were swept; they are swept again next poll");
  }
}
