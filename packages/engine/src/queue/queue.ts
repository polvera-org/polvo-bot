// The one review queue (design 2.9): asks every source, orders what they give, and counts what
// waits on the owner. Read only: a decision goes to the route of the entry's kind.
import type { SpaceRef } from "@polvo/kernel";

import type { QueueEntry, QueueSource } from "./types.js";

export interface ReviewQueue {
  /** Blocking first, then the soonest `expiresAt` (none last), then the oldest `since`. */
  list(space: SpaceRef): Promise<QueueEntry[]>;
}

/** The order of the queue (see `ReviewQueue.list`). Ties keep the sources' order. */
export function compareEntries(a: QueueEntry, b: QueueEntry): number {
  if (a.blocking !== b.blocking) return a.blocking ? -1 : 1;
  const ae = a.expiresAt?.getTime() ?? Infinity;
  const be = b.expiresAt?.getTime() ?? Infinity;
  if (ae !== be) return ae < be ? -1 : 1;
  return a.since.getTime() - b.since.getTime();
}

/**
 * What the badge and the pill show: entries in state `waiting` that the owner can decide (an
 * action other than `open`).
 */
export function waitingCount(entries: readonly QueueEntry[]): number {
  return entries.filter((e) => e.state === "waiting" && e.actions.some((a) => a !== "open")).length;
}

export function createReviewQueue(sources: readonly QueueSource[]): ReviewQueue {
  return {
    async list(space) {
      const lists = await Promise.all(sources.map((s) => s.entries(space)));
      return lists.flat().sort(compareEntries);
    },
  };
}
