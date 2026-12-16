// The chat's card for delivered files (#717): published once per file, whatever fails or is
// retried. A file's row says whether its card is stored (`carded_at`); a delivery shows a card for
// the files of the call that have none yet, checked against the run's stored cards first, so a try
// that stored the card but not the mark adds no second card. The mark is written only once the
// card is read back from the run's log, so a card the log failed to store is published again on
// the next try. Calls of one run publish one at a time (`serialize`).
import { listRunEvents, markAttachmentsCarded } from "@polvo/db";
import type { RunScope } from "@polvo/engine";
import type { SpaceRef } from "@polvo/kernel";

import type { DeliveredFile } from "./deliver.js";

export interface PublishDeps {
  /** Attachment ids already on a stored files card of the run. Default: read from its events. */
  storedCardIds?: (space: SpaceRef, runId: string) => Promise<Set<string>>;
  /** Default: `markAttachmentsCarded` (tests make it fail). */
  markCarded?: typeof markAttachmentsCarded;
}

/** The ids on every files card stored in a run's log. */
export async function storedCardIds(space: SpaceRef, runId: string): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const e of await listRunEvents(space, runId, { types: ["card"] })) {
    const card = (e.data as { card?: { kind?: unknown; files?: unknown } } | null)?.card;
    if (card?.kind !== "files" || !Array.isArray(card.files)) continue;
    for (const f of card.files as { id?: unknown }[]) if (typeof f.id === "string") ids.add(f.id);
  }
  return ids;
}

/**
 * Shows `files` on one card of the calling run (those no stored card names yet) and marks them
 * carded. False when the card could not be confirmed stored or marked: the rows stay uncarded and
 * the next delivery of the same files publishes what is missing.
 */
export async function publishFilesCard(
  deps: PublishDeps,
  scope: RunScope,
  toolCallId: string,
  files: readonly DeliveredFile[],
): Promise<boolean> {
  if (!files.length) return true;
  const read = deps.storedCardIds ?? storedCardIds;
  const mark = deps.markCarded ?? markAttachmentsCarded;
  const already = await read(scope.space, scope.runId);
  const missing = files.filter((f) => !already.has(f.id));
  if (missing.length) {
    scope.log.append({ type: "card", toolCallId, card: { kind: "files", files: missing } });
    await scope.log.flush();
    const now = await read(scope.space, scope.runId);
    if (!missing.every((f) => now.has(f.id))) return false;
  }
  await mark(
    scope.space,
    files.map((f) => f.id),
  );
  return true;
}

const queues = new Map<string, Promise<unknown>>();

/** Runs `fn` after every earlier `serialize` of the same key has settled. */
export async function serialize<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const before = queues.get(key) ?? Promise.resolve();
  const mine = before.then(fn, fn);
  const tail = mine.catch(() => undefined); // ignore: the caller gets the failure from `mine`
  queues.set(key, tail);
  try {
    return await mine;
  } finally {
    if (queues.get(key) === tail) queues.delete(key);
  }
}
