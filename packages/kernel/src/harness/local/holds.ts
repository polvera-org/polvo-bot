// Review N2: when a space's last run ends, the engine stops every process of the space's run user.
// polvo's own short tasks that run as that user (a git call in a chat's copy, a folder removed as
// the run user, a check command, an isolation probe) must never be stopped by that sweep. Each one
// holds the run user from before it spawns until it has exited: the sweep waits until nothing
// holds the user, and a hold taken while a sweep runs waits for the sweep to end first.
//
// The engine registers what a hold does (`addRunUserHold`); the local launcher's `exec` calls
// `holdRunUser` (and, until every spawn site goes through it, those sites do). With no engine
// registered, or without a run user, a hold does nothing.
import type { RunAs } from "../../points/harness.js";

/** Holds `runAs` until the returned function is called. Must never reject. */
export type RunUserHold = (runAs: RunAs) => Promise<() => void>;

const holders = new Set<RunUserHold>();

/** Registers a hold (one per engine). Returns its removal. */
export function addRunUserHold(fn: RunUserHold): () => void {
  holders.add(fn);
  return () => void holders.delete(fn);
}

/**
 * Holds the run user for one task. Call before the spawn; call the returned function once the
 * process has exited (more than once is safe). Without a run user, nothing is held.
 */
export async function holdRunUser(runAs: RunAs | null | undefined): Promise<() => void> {
  if (!runAs || holders.size === 0) return () => {};
  // ignore: a holder that fails holds nothing, so there is nothing to release
  const releases = await Promise.all([...holders].map((h) => h(runAs).catch(() => () => {})));
  let done = false;
  return () => {
    if (done) return;
    done = true;
    for (const r of releases) r();
  };
}

/** `fn` with `runAs` held from before it starts until it settles. */
export async function withRunUser<T>(
  runAs: RunAs | null | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const release = await holdRunUser(runAs);
  try {
    return await fn();
  } finally {
    release();
  }
}
