/**
 * Symlink-refusing filesystem helpers, ported from ref-a `fsafe.ts`. Every path is `root` plus a
 * relative path whose segments are validated here; no helper follows a symlink below `root`:
 * existing components are `lstat`ed and must be real directories, files are opened with
 * `O_NOFOLLOW` (and `O_EXCL` on create), removal unlinks links instead of descending.
 * Node has no `openat`, so a component swapped for a link between the check and the open is
 * not excluded; the API is the only writer of the deploy store, which keeps that window closed.
 * `root` itself is trusted configuration.
 */
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, readlink, rename, rmdir, symlink, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { sha256Hex } from "@polvo/base/node";

export class FsafeError extends Error {
  readonly reason: "invalid_path" | "symlink" | "not_directory" | "not_file" | "too_large";
  constructor(reason: FsafeError["reason"], message: string) {
    super(message);
    this.name = "FsafeError";
    this.reason = reason;
  }
}

export interface FileDigest {
  sha256: string;
  size: number;
}

const NOFOLLOW = constants.O_NOFOLLOW;

export function errno(err: unknown): string | undefined {
  return typeof err === "object" && err !== null ? (err as { code?: string }).code : undefined;
}

export function safeSegments(rel: string): string[] {
  if (rel === "" || isAbsolute(rel)) throw new FsafeError("invalid_path", "path must be relative");
  const parts = rel.split("/");
  for (const p of parts) {
    // eslint-disable-next-line no-control-regex
    if (p === "" || p === "." || p === ".." || /[\u0000-\u001f\u007f\\]/.test(p)) {
      throw new FsafeError("invalid_path", "path has an invalid segment");
    }
  }
  return parts;
}

export function resolveUnder(root: string, rel: string): string {
  return join(root, ...safeSegments(rel));
}

/** Every existing directory component of `rel` (the last one too when `includeLast`) is a real directory. */
export async function assertNoSymlinks(root: string, rel: string, includeLast = false): Promise<void> {
  const parts = safeSegments(rel);
  const upto = includeLast ? parts.length : parts.length - 1;
  let cur = root;
  for (let i = 0; i < upto; i++) {
    cur = join(cur, parts[i]!);
    let st;
    try {
      st = await lstat(cur);
    } catch (err) {
      if (errno(err) === "ENOENT") return;
      throw err;
    }
    if (st.isSymbolicLink()) throw new FsafeError("symlink", "refusing to follow a symlink");
    if (!st.isDirectory()) throw new FsafeError("not_directory", "path component is not a directory");
  }
}

export async function mkdirSafe(root: string, rel: string, mode = 0o755): Promise<void> {
  let cur = root;
  for (const part of safeSegments(rel)) {
    cur = join(cur, part);
    try {
      await mkdir(cur, { mode });
    } catch (err) {
      if (errno(err) !== "EEXIST") throw err;
      const st = await lstat(cur);
      if (st.isSymbolicLink()) throw new FsafeError("symlink", "refusing to follow a symlink");
      if (!st.isDirectory()) throw new FsafeError("not_directory", "path component is not a directory");
    }
  }
}

/** Creates `rel` (must not exist; parents must) with `data`; returns its digest. */
export async function writeFileExclusive(root: string, rel: string, data: Uint8Array, mode = 0o644): Promise<FileDigest> {
  await assertNoSymlinks(root, rel);
  const abs = resolveUnder(root, rel);
  const fh = await open(abs, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, mode);
  let ok = false;
  try {
    await fh.writeFile(data);
    ok = true;
  } finally {
    await fh.close();
    if (!ok) await unlink(abs).catch(() => undefined); // ignore: the write failed and throws; this only tidies
  }
  return { sha256: sha256Hex(data), size: data.length };
}

/** Opens `rel` read-only without following a symlink anywhere under `root`. */
export async function openReadSafe(root: string, rel: string): Promise<FileHandle> {
  await assertNoSymlinks(root, rel);
  return open(resolveUnder(root, rel), constants.O_RDONLY | NOFOLLOW);
}

export async function renameSafe(root: string, fromRel: string, toRel: string): Promise<void> {
  await assertNoSymlinks(root, fromRel);
  await assertNoSymlinks(root, toRel);
  await rename(resolveUnder(root, fromRel), resolveUnder(root, toRel));
}

/**
 * Points the link `linkRel` at `target` atomically: a new link under a temp name in the same
 * directory, then `rename()` over the old one. Readers see the old or the new target, never none.
 */
export async function symlinkSwap(root: string, linkRel: string, target: string): Promise<void> {
  const parts = safeSegments(linkRel);
  const tmpRel = [...parts.slice(0, -1), `.tmp-${randomBytes(6).toString("hex")}`].join("/");
  await assertNoSymlinks(root, linkRel);
  const tmpAbs = resolveUnder(root, tmpRel);
  await symlink(target, tmpAbs);
  try {
    await rename(tmpAbs, resolveUnder(root, linkRel));
  } catch (err) {
    await unlink(tmpAbs).catch(() => undefined); // ignore: the rename's error is thrown; this only tidies
    throw err;
  }
}

/**
 * On macOS (APFS), `readlink` racing a `rename()` over the link now and then answers EINVAL ("not
 * a link") although a link is there before and after: about 1 read in 100 in a tight swap loop
 * on this machine. A real non-link answers EINVAL every time, so a few retries tell them apart.
 */
const EINVAL_RETRIES = 5;

/** Target of the link at `rel`, or null when absent or not a link. */
export async function readLinkSafe(root: string, rel: string): Promise<string | null> {
  await assertNoSymlinks(root, rel);
  const abs = resolveUnder(root, rel);
  for (let attempt = 0; ; attempt++) {
    try {
      return await readlink(abs);
    } catch (err) {
      if (errno(err) === "ENOENT") return null;
      if (errno(err) === "EINVAL") {
        if (attempt < EINVAL_RETRIES) continue;
        return null;
      }
      throw err;
    }
  }
}

export async function unlinkSafe(root: string, rel: string): Promise<void> {
  await assertNoSymlinks(root, rel);
  try {
    await unlink(resolveUnder(root, rel));
  } catch (err) {
    if (errno(err) !== "ENOENT") throw err;
  }
}

/** `rm -rf` of an absolute path that also clears read-only deploy folders. Links are unlinked, not followed. */
export async function removeAbs(abs: string): Promise<void> {
  let st;
  try {
    st = await lstat(abs);
  } catch (err) {
    if (errno(err) === "ENOENT") return;
    throw err;
  }
  if (!st.isDirectory()) {
    await unlink(abs);
    return;
  }
  await chmod(abs, 0o700);
  for (const name of await readdir(abs)) await removeAbs(join(abs, name));
  await rmdir(abs);
}

/** `rm -rf rel` that unlinks symlinks instead of following them; read-only trees are fine. */
export async function removeTreeSafe(root: string, rel: string): Promise<void> {
  await assertNoSymlinks(root, rel);
  await removeAbs(resolveUnder(root, rel));
}

async function readOnlyAbs(abs: string): Promise<void> {
  const st = await lstat(abs);
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    for (const name of await readdir(abs)) await readOnlyAbs(join(abs, name));
    await chmod(abs, 0o555);
  } else {
    await chmod(abs, 0o444);
  }
}

/** Makes a tree immutable to its owner too: directories 0555, files 0444. */
export async function chmodTreeReadOnly(root: string, rel: string): Promise<void> {
  await assertNoSymlinks(root, rel, true);
  await readOnlyAbs(resolveUnder(root, rel));
}

/** Entries of directory `rel` (empty when missing). */
export async function readdirSafe(root: string, rel: string): Promise<string[]> {
  await assertNoSymlinks(root, rel, true);
  try {
    return await readdir(resolveUnder(root, rel));
  } catch (err) {
    if (errno(err) === "ENOENT") return [];
    throw err;
  }
}
