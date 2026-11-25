// A pull request's cache (github-loop design §2.1): lent to a slot for a batch, taken back by the
// host after it when the slot's own `find` finds nothing off (slot.ts has the reasons).
import path from "node:path";

import { sha256Hex } from "@polvo/base/node";

import { ensureHostDir, ensureSlotDir, housekeeping, wipe } from "./slot-dirs.js";
import type { SlotOps, SlotPaths } from "./slot.js";
import { run } from "./slot-procs.js";

/** Where pull requests' caches wait between batches: the host's, mode 0700. */
export const cacheRoot = (dataDir: string) => path.join(dataDir, "untrusted-cache");
/** A cache that grew past this is dropped after its batch, not kept (github-loop §2.1). */
export const CACHE_MAX_BYTES = 2 * 1024 ** 3;
/** A cache no batch used for this long is dropped. */
export const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

/** The folder of one cache: per space, plugin and the plugin's key (a pull request). */
export const cacheDirOf = (dataDir: string, q: { spaceId: string; pluginId: string; key: string }) =>
  path.join(cacheRoot(dataDir), sha256Hex(JSON.stringify([q.spaceId, q.pluginId, q.key])));

/**
 * As the slot, every process of it dead: `bad` when an entry of the cache ($1) belongs to neither
 * the slot ($2) nor the host ($3), or a file in it has a second link; else its size in KiB. `find`
 * and `du` never follow a link.
 */
const CACHE_CHECK_SCRIPT = [
  'd=$1; u=$2; h=$3',
  'if [ -L "$d" ] || [ ! -d "$d" ]; then exit 2; fi',
  'x=$(find "$d" ! -uid "$u" ! -uid "$h" -print -quit) || exit 1',
  'y=$(find "$d" ! -type d -links +1 -print -quit) || exit 1',
  'if [ -n "$x$y" ]; then echo bad; exit 0; fi',
  'du -sk "$d" | cut -f1',
].join("\n");

/** Chowns a tree the host owns to `uid`, children first, never following a link. */
async function chownTreeTo(ops: SlotOps, p: string, uid: number): Promise<void> {
  const st = await ops.lstat(p);
  if (!st) return;
  if (st.isDirectory() && !st.isSymbolicLink())
    for (const name of await ops.readdir(p)) await chownTreeTo(ops, path.join(p, name), uid);
  await ops.lchown(p, uid, uid);
}

/** Takes a tree the slot owns for the host: each folder chowned and opened before it is read. */
async function chownTreeToHost(ops: SlotOps, p: string): Promise<void> {
  const st = await ops.lstat(p);
  if (!st) return;
  await ops.lchown(p, ops.selfUid, ops.selfUid);
  if (!st.isDirectory() || st.isSymbolicLink()) return;
  await ops.chmod(p, 0o700);
  for (const name of await ops.readdir(p)) await chownTreeToHost(ops, path.join(p, name));
}

/** Drops caches no batch used for `CACHE_MAX_AGE_MS`. Best effort. */
export async function sweepCaches(ops: SlotOps, dataDir: string, now: Date): Promise<void> {
  const root = cacheRoot(dataDir);
  await ensureHostDir(ops, root, 0o700);
  for (const name of await ops.readdir(root)) {
    const p = path.join(root, name);
    const st = await ops.lstat(p);
    if (st && now.getTime() - st.mtimeMs > CACHE_MAX_AGE_MS) await ops.rmTree(p);
  }
}

/**
 * Lends the cache at `from` to the slot: into its (empty) cache folder, chowned to it. False when
 * there is none. Called after `prepareSlot`.
 */
export async function lendCache(ops: SlotOps, p: SlotPaths, uid: number, from: string): Promise<boolean> {
  await ensureHostDir(ops, path.dirname(from), 0o700);
  const st = await ops.lstat(from);
  if (!st) return false;
  if (st.isSymbolicLink() || !st.isDirectory() || st.uid !== ops.selfUid) {
    await ops.rmTree(from);
    return false;
  }
  await ops.rmdir(p.cache);
  await ops.rename(from, p.cache);
  await chownTreeTo(ops, p.cache, uid);
  return true;
}

export type StowResult = "kept" | "too_large" | "refused" | "not_clean";

/**
 * After a batch: the slot's cache folder goes back to `to` (see the header), or is left for the
 * wipe. The slot's processes are killed and its HOME and copy wiped first. The slot gets a new
 * empty cache folder either way.
 */
export async function stowCache(
  ops: SlotOps,
  p: SlotPaths,
  uid: number,
  to: string,
  o: { maxBytes?: number; now: Date },
): Promise<StowResult> {
  // ignore: "not_clean" is the answer, and the caller drops the cache
  if (!(await ops.killUid(uid).catch(() => false))) return "not_clean";
  if (!(await wipe(ops, p, uid, [p.home, p.work]))) return "not_clean";
  const checked = await run(
    ops.command(["/bin/sh", "-c", CACHE_CHECK_SCRIPT, "polvo-cache", p.cache, String(uid), String(ops.selfUid)], { uid, gid: uid }, false),
    housekeeping(p),
  );
  const answer = checked.output.trim();
  if (checked.code !== 0 || !/^(bad|\d+)$/.test(answer)) return "refused";
  if (answer === "bad") return "refused";
  if (Number(answer) * 1024 > (o.maxBytes ?? CACHE_MAX_BYTES)) return "too_large";
  await chownTreeToHost(ops, p.cache);
  try {
    await ops.rename(p.cache, to);
  } catch {
    // ignore: another batch of the same pull request put its cache back first: this one goes
    await ops.rmTree(p.cache);
  }
  await ops.touch(to, o.now).catch(() => undefined); // ignore: an old time only ages it out sooner
  await ensureSlotDir(ops, p.cache, uid);
  return "kept";
}
