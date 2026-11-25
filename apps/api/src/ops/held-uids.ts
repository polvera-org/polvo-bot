// Pool uids a deleted space may still have files under (users isolation). A space's run user owns
// what it made (its HOME is 0700), and the host has no DAC override: when a delete leaves some of
// it behind, the uid must not go to the next space, which would then own those files. So a delete
// holds the space's uid before it releases it in the database, naming the space's folders; the
// uid stays taken while any of them is still on disk. Once they are all gone (the delete
// succeeded, or someone removed the leftovers by hand), the hold is spent and the uid is free.
// Processes are the other half (foundation review M1): the delete kills every process of the uid
// first (purge.ts, `stopRunUser`), and ensureHarnessUser kills any process of a uid before it hands
// the uid out, and skips one it cannot clear.
//
//   DATA/held-uids.jsonl   one line per deleted space: {"uid":61001,"paths":["agent-home/<hex>",…]}
//
// Append-only. Not an install file: deleting the whole install keeps it, as leftovers outlive that.
import { appendFile, lstat, readFile } from "node:fs/promises";
import path from "node:path";

import { isErrno } from "@polvo/base/node";

export const HELD_UIDS_FILE = "held-uids.jsonl";

const insideOf = (dataDir: string, rel: string): string | null => {
  const abs = path.resolve(dataDir, rel);
  const inside = path.relative(path.resolve(dataDir), abs);
  return !inside || inside.startsWith("..") || path.isAbsolute(inside) ? null : abs;
};

/** Holds `uid` while any of `rels` (relative to the data folder) exists. Throws when it cannot. */
export async function holdUid(dataDir: string, uid: number, rels: string[]): Promise<void> {
  if (!Number.isInteger(uid) || uid < 0) throw new Error(`invalid uid: ${uid}`);
  await appendFile(
    path.join(dataDir, HELD_UIDS_FILE),
    `${JSON.stringify({ uid, paths: rels })}\n`,
    { mode: 0o600 },
  );
}

/** The uids still held: some folder named with them is still there. A line it cannot read holds nothing. */
export async function heldUids(dataDir: string): Promise<Set<number>> {
  const held = new Set<number>();
  let text: string;
  try {
    text = await readFile(path.join(dataDir, HELD_UIDS_FILE), "utf8");
  } catch (err) {
    if (isErrno(err, "ENOENT")) return held;
    throw err;
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      // ignore: a torn line (a crash mid-append) holds nothing
      continue;
    }
    const { uid, paths } = (entry ?? {}) as { uid?: unknown; paths?: unknown };
    if (typeof uid !== "number" || !Number.isInteger(uid) || held.has(uid) || !Array.isArray(paths))
      continue;
    for (const rel of paths) {
      const abs = typeof rel === "string" ? insideOf(dataDir, rel) : null;
      if (abs && (await lstat(abs).catch(() => null))) { // ignore: absence probe
        held.add(uid);
        break;
      }
    }
  }
  return held;
}
