// One fix or base sync at a time on a pull request's head (github-loop review #4). Both change the
// PR's branch from the same head: started side by side, the one that lands second only finds the
// head moved, and its run was spent for nothing. The claim is the ledger row itself (queued or
// running); this module makes "is the other kind live on this head?" and the row's insert one step,
// per head, in this process. One API process serves an install, on SQLite and Postgres alike.
import { listGhRuns, type GhRun } from "@polvo/db/github";

import type { Scope } from "./scope.js";

/** The last holder's turn per key: a FIFO async lock (as `@polvo/workspaces`' `KeyedMutex`). */
const tails = new Map<string, Promise<void>>();

async function alone<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const before = tails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = before.then(() => mine);
  tails.set(key, tail);
  await before;
  try {
    return await fn();
  } finally {
    release();
    if (tails.get(key) === tail) tails.delete(key);
  }
}

const live = (r: GhRun) => r.state === "queued" || r.state === "running";

/**
 * Inserts this run's row (`insert`) unless a run of the other kind (a sync for a fix, a fix for a
 * sync) is queued or running on the same head of the same PR: then that run, as `busy`.
 */
export function claimHead<T>(
  s: Scope,
  o: { repo: string; prNumber: number; headSha: string; kind: "fix" | "sync" },
  insert: () => Promise<T>,
): Promise<{ busy: GhRun } | { claimed: T }> {
  const head = o.headSha.toLowerCase();
  return alone(`${s.space.id}:${o.repo}#${o.prNumber}@${head}`, async () => {
    const other = o.kind === "fix" ? "sync" : "fix";
    const runs = await listGhRuns(s.space, { fullName: o.repo, prNumber: o.prNumber, limit: 50 });
    const busy = runs.find((r) => r.kind === other && r.headSha === head && live(r));
    return busy ? { busy } : { claimed: await insert() };
  });
}
