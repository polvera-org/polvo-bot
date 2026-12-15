import { waitsOnOwner } from "@polvo/shared";

import type { QueueEntry, QueueKind } from "../../api";

/*
 * The queue's own logic, apart from the page: which entries a filter keeps, where one by one goes
 * after a decision or a skip, and how far this visit has come. Pure, so the tests read it directly.
 */

/** Waits on the owner (what `count` counts): something to decide, or to settle on GitHub. */
export const decidable = (e: QueueEntry) => waitsOnOwner(e);

/**
 * The entries in two parts, each in the server's order: `queue`, what waits on the owner (one by
 * one, Skip and the chips only ever see these), and `underWay`, the rest (decided and being
 * carried out, or with nothing to decide here), which the page lists after the queue.
 */
export function splitQueue(entries: readonly QueueEntry[]): {
  queue: QueueEntry[];
  underWay: QueueEntry[];
} {
  return { queue: entries.filter(decidable), underWay: entries.filter((e) => !decidable(e)) };
}

/** The filter chips above the queue. `null` (none picked) shows every entry. */
export type QueueFilter = "blocking" | "approvals" | "merges" | "pull_requests" | "changes" | "github";

const FILTER_KINDS: Record<Exclude<QueueFilter, "blocking">, readonly QueueKind[]> = {
  approvals: ["approval"],
  changes: ["change"],
  merges: ["merge"],
  // `proposal` stays until #650 removes the entries with the engine: an entry made now is
  // read-only, and this chip is the only place it can be found.
  pull_requests: ["proposal", "pr_tick"],
  github: ["github"],
};

/** The chips in the order they show, with their words. */
export const FILTERS: readonly { value: QueueFilter; label: string }[] = [
  { value: "blocking", label: "Holding a run" },
  { value: "approvals", label: "Approvals" },
  { value: "changes", label: "Changes" },
  { value: "merges", label: "Merges" },
  { value: "pull_requests", label: "Pull requests" },
  { value: "github", label: "On GitHub" },
];

/** Whether `filter` keeps `entry`. */
export function matches(entry: QueueEntry, filter: QueueFilter | null): boolean {
  if (filter === null) return true;
  if (filter === "blocking") return entry.blocking;
  return FILTER_KINDS[filter].includes(entry.kind);
}

/**
 * The chips worth showing: each with how many entries that wait on the owner it keeps; a chip
 * that keeps none is left out.
 */
export function filterCounts(
  entries: readonly QueueEntry[],
): { value: QueueFilter; label: string; count: number }[] {
  return FILTERS.map((f) => ({
    ...f,
    count: entries.filter((e) => decidable(e) && matches(e, f.value)).length,
  })).filter((f) => f.count > 0);
}

/**
 * After deciding `decided`: the next entry still waiting on the owner, the ones after it first,
 * then from the top. `undefined` when nothing else waits: an entry under way is never next.
 */
export function nextAfterDecision(
  entries: readonly QueueEntry[],
  decided: string,
): QueueEntry | undefined {
  const i = entries.findIndex((e) => e.id === decided);
  const rest = [...entries.slice(i + 1), ...entries.slice(0, Math.max(0, i))];
  return rest.find(decidable);
}

/** Skip: the entry after `at`, wrapping round to the first. `undefined` with one entry or none. */
export function skipTarget(entries: readonly QueueEntry[], at: number): QueueEntry | undefined {
  if (entries.length < 2) return undefined;
  return entries[(at + 1) % entries.length];
}

/**
 * How far this visit has come: what the owner decided on this page since it opened, out of that
 * plus what still waits. `pct` is whole percent; `complete` once something was decided and
 * nothing waits.
 */
export function progress(
  decided: number,
  waiting: number,
): { done: number; total: number; pct: number; complete: boolean } {
  const done = Math.max(0, decided);
  const total = done + Math.max(0, waiting);
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  return { done, total, pct, complete: done > 0 && waiting <= 0 };
}
