// Read-only view of the owner's folder as it is on disk, for the Folders tab
// (docs/plans/folders-tab.plan.mdx, "Live disk"). List a directory, read one file, open one image.
// The folder is the owner's, never written; everything here is a defence against what it may hold.
//
//   - The root is `realpath(sourcePath)` (`diskRoot`): an existing, readable directory, never `/`.
//     A root that is itself a link to a real directory resolves; every path below it is walked
//     segment by segment with `lstat`.
//   - A path is parsed in one place (`parseDiskPath`, the rules of `tree.ts`, an own copy). A link
//     segment is refused (never followed), a segment on another device is refused (no crossing
//     mounts), `.git` is refused at any depth and never listed.
//   - A file is opened `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` (a FIFO swapped in cannot block), the
//     handle's `fstat` must be a regular file with the same dev/ino as the `lstat` (a swap between
//     check and open is refused), the real path must still be inside the root (second wall), and
//     at most cap + 1 bytes are read from the handle. A directory swapped for a link between the
//     walk and the open is caught by that second wall, not by the open itself.
//   - A FIFO, socket or device is listed as `other` and never opened; a link as `link` and never
//     followed; a sensitive path (`core.isHidden`) is listed and never opened.
//   - Refusals throw `WorkspaceError`: `confinement` (bad path, `.git`, root), `notfound`,
//     `refused` (`link`, `other_device`, `not_a_folder`, `not_a_file`, `changed`).
import { constants, type Stats } from "node:fs";
import { access, lstat, open, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";

import { WorkspaceError } from "./errors.js";
import type { WsCore } from "./core.js";
import { hasGitSegment, isGitName, isInside } from "./paths.js";
import { sniffImage } from "./attachments.js";

/** Longest path accepted. */
export const DISK_PATH_MAX = 4096;
/** Entries of one folder listed by default; the rest are counted. */
export const DISK_LIST_MAX_ENTRIES = 500;
/** A NUL within this many first bytes makes a file binary. */
export const DISK_SNIFF_BYTES = 8 * 1024;

export type DiskEntryKind = "folder" | "file" | "link" | "other";

export interface DiskEntry {
  name: string;
  /** Path from the root, `/`-separated. */
  path: string;
  kind: DiskEntryKind;
  /** A file's size; null for the other kinds. */
  bytes: number | null;
  /** The path matches the sensitive-file rules: listed, never read. */
  sensitive: boolean;
}

export interface DiskListing {
  path: string;
  entries: DiskEntry[];
  total: number;
  truncated: boolean;
}

export type DiskReadKind = "text" | "binary" | "too_large" | "hidden" | "link" | "other";

export interface DiskRead {
  kind: DiskReadKind;
  bytes: number;
  /** `text` and `binary` only. */
  data?: Buffer;
}

export type DiskImage =
  | { kind: "image"; mime: string; bytes: number; data: Buffer }
  | { kind: "not_image" | "too_large" | "hidden" | "link" | "other"; bytes: number };

/** The path as plain names, or a `confinement` error. `""` is the root when `allowRoot`. */
export function parseDiskPath(p: unknown, allowRoot: boolean): string[] {
  if (typeof p !== "string") throw new WorkspaceError("confinement", "invalid path");
  if (p === "") {
    if (allowRoot) return [];
    throw new WorkspaceError("confinement", "invalid path");
  }
  if (
    p.length > DISK_PATH_MAX ||
    p.includes("\0") ||
    p.includes("\\") ||
    p.startsWith("/") ||
    p.startsWith("-")
  )
    throw new WorkspaceError("confinement", "invalid path");
  const names = p.split("/");
  if (names.some((n) => n === "" || n === "." || n === ".." || isGitName(n)))
    throw new WorkspaceError("confinement", "invalid path");
  return names;
}

const isErr = (e: unknown, ...codes: string[]) =>
  typeof e === "object" && e !== null && codes.includes((e as { code?: string }).code ?? "");

/**
 * `sourcePath` as a real, readable directory that is not `/`. Throws `notfound` (missing, not a
 * directory, not readable) or `confinement` (`/`, relative).
 */
export async function diskRoot(sourcePath: string): Promise<string> {
  if (typeof sourcePath !== "string" || sourcePath.includes("\0") || !path.isAbsolute(sourcePath))
    throw new WorkspaceError("confinement", "the folder path must be absolute");
  let real: string;
  try {
    real = await realpath(sourcePath);
    if (!(await stat(real)).isDirectory()) throw new WorkspaceError("notfound", "the folder is not a directory");
    await access(real, constants.R_OK | constants.X_OK);
  } catch (err) {
    if (err instanceof WorkspaceError) throw err;
    throw new WorkspaceError("notfound", "the folder cannot be opened", { cause: err });
  }
  if (real === path.parse(real).root) throw new WorkspaceError("confinement", "the root of the machine is not a folder");
  return real;
}

export interface DiskWalk {
  root: string;
  rootDev: number;
  /** Absolute path of the last segment (the root for no names). */
  full: string;
  /** `lstat` of the last segment. */
  st: Stats;
}

/**
 * Walks `names` down from `root` with `lstat`: every segment but the last must be a real
 * directory on the root's device; the last is returned as it is (a link is not followed).
 */
export async function walkDisk(rootIn: string, names: string[]): Promise<DiskWalk> {
  const root = await diskRoot(rootIn);
  if (root !== rootIn) throw new WorkspaceError("confinement", "the folder root is not a real path");
  const rootSt = await lstat(root);
  let cur = root;
  let st: Stats = rootSt;
  for (let i = 0; i < names.length; i++) {
    const name = names[i]!;
    cur = path.join(cur, name);
    try {
      st = await lstat(cur);
    } catch (err) {
      if (isErr(err, "ENOENT", "ENOTDIR")) throw new WorkspaceError("notfound", "no such path");
      throw new WorkspaceError("notfound", "the path cannot be read", { cause: err });
    }
    if (st.isSymbolicLink()) {
      // The last segment is returned as a link; a link in the middle is never entered.
      if (i === names.length - 1) break;
      throw new WorkspaceError("refused", "link");
    }
    if (st.dev !== rootSt.dev) throw new WorkspaceError("refused", "other_device");
    if (i < names.length - 1 && !st.isDirectory()) throw new WorkspaceError("notfound", "no such path");
  }
  if (names.length > 0 && !st.isSymbolicLink()) await refuseGitAlias(root, cur);
  return { root, rootDev: rootSt.dev, full: cur, st };
}

/** The name the file system really holds must not be `.git` either, whatever spelling got here. */
async function refuseGitAlias(root: string, full: string): Promise<void> {
  let real: string;
  try {
    real = await realpath(full);
  } catch (err) {
    throw new WorkspaceError("notfound", "no such path", { cause: err });
  }
  if (!isInside(real, root)) throw new WorkspaceError("confinement", "the path leaves the folder");
  if (hasGitSegment(path.relative(root, real))) throw new WorkspaceError("confinement", "invalid path");
}

const kindOfStats = (st: Stats): DiskEntryKind =>
  st.isDirectory() ? "folder" : st.isSymbolicLink() ? "link" : st.isFile() ? "file" : "other";

/** Reads up to `cap + 1` bytes of the regular file at `w.full`, or answers why not. */
async function readFileSafe(
  w: DiskWalk,
  cap: number,
): Promise<{ kind: "ok"; data: Buffer } | { kind: "too_large"; bytes: number }> {
  let fh;
  try {
    fh = await open(w.full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (err) {
    if (isErr(err, "ELOOP")) throw new WorkspaceError("refused", "changed");
    if (isErr(err, "ENOENT", "ENOTDIR")) throw new WorkspaceError("notfound", "no such path");
    throw new WorkspaceError("notfound", "the file cannot be opened", { cause: err });
  }
  try {
    const fst = await fh.stat();
    if (!fst.isFile() || fst.dev !== w.st.dev || fst.ino !== w.st.ino)
      throw new WorkspaceError("refused", "changed");
    if (fst.dev !== w.rootDev) throw new WorkspaceError("refused", "other_device");
    let real: string;
    try {
      real = await realpath(w.full);
    } catch (err) {
      throw new WorkspaceError("notfound", "no such path", { cause: err });
    }
    if (!isInside(real, w.root) || real === w.root) throw new WorkspaceError("confinement", "the path leaves the folder");
    if (hasGitSegment(path.relative(w.root, real))) throw new WorkspaceError("confinement", "invalid path");
    const buf = Buffer.alloc(Math.min(cap, fst.size) + 1);
    let n = 0;
    while (n < buf.length) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
      if (bytesRead === 0) break;
      n += bytesRead;
    }
    if (n > cap) return { kind: "too_large", bytes: n };
    return { kind: "ok", data: buf.subarray(0, n) };
  } finally {
    // ignore: a failed close after the read changes nothing for the caller
    await fh.close().catch(() => undefined);
  }
}

export function createDiskOps(core: WsCore) {
  const { isHidden } = core;

  /** The non-listing half of a read: the walk and the answers that never open the file. */
  async function target(root: string, p: string) {
    const names = parseDiskPath(p, false);
    const w = await walkDisk(root, names);
    const rel = names.join("/");
    if (isHidden(rel)) return { w, early: { kind: "hidden" as const, bytes: 0 } };
    if (w.st.isSymbolicLink()) return { w, early: { kind: "link" as const, bytes: 0 } };
    if (w.st.isDirectory()) throw new WorkspaceError("refused", "not_a_file");
    if (!w.st.isFile()) return { w, early: { kind: "other" as const, bytes: 0 } };
    return { w, early: null };
  }

  return {
    /** The real, readable directory behind a folder's saved path, or `notfound` / `confinement`. */
    diskRoot,

    /**
     * The entries of directory `path` ("" = root) of `root` (from `diskRoot`): folders first, then
     * by name (code point), at most `max` (default 500) with `total` counting all. `.git` is never
     * listed. `notfound`, `refused("not_a_folder")`, `refused("link")`.
     */
    async listDisk(o: { root: string; path: string; max?: number }): Promise<DiskListing> {
      const names = parseDiskPath(o.path, true);
      const w = await walkDisk(o.root, names);
      if (w.st.isSymbolicLink()) throw new WorkspaceError("refused", "link");
      if (!w.st.isDirectory()) throw new WorkspaceError("refused", "not_a_folder");
      let dirents;
      try {
        dirents = await readdir(w.full, { withFileTypes: true });
      } catch (err) {
        throw new WorkspaceError("notfound", "the folder cannot be read", { cause: err });
      }
      const base = names.join("/");
      const all: Array<{ name: string; kind: DiskEntryKind }> = [];
      for (const d of dirents) {
        if (isGitName(d.name)) continue;
        let kind: DiskEntryKind = d.isDirectory() ? "folder" : d.isSymbolicLink() ? "link" : d.isFile() ? "file" : "other";
        if (kind === "other" && !d.isFIFO() && !d.isSocket() && !d.isCharacterDevice() && !d.isBlockDevice()) {
          // the file system gave no type: ask
          try {
            kind = kindOfStats(await lstat(path.join(w.full, d.name)));
          } catch {
            // ignore: gone since readdir
            continue;
          }
        }
        all.push({ name: d.name, kind });
      }
      all.sort((a, b) => {
        const fa = a.kind === "folder" ? 0 : 1;
        const fb = b.kind === "folder" ? 0 : 1;
        if (fa !== fb) return fa - fb;
        return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
      });
      const max = Math.max(0, Math.floor(o.max ?? DISK_LIST_MAX_ENTRIES));
      const entries: DiskEntry[] = [];
      for (const e of all.slice(0, max)) {
        const p = base ? `${base}/${e.name}` : e.name;
        let bytes: number | null = null;
        if (e.kind === "file") {
          try {
            bytes = (await lstat(path.join(w.full, e.name))).size;
          } catch {
            // ignore: gone since readdir
            continue;
          }
        }
        entries.push({ name: e.name, path: p, kind: e.kind, bytes, sensitive: isHidden(p) });
      }
      return { path: base, entries, total: all.length, truncated: all.length > max };
    },

    /**
     * One file. A link, a FIFO or other special file, a sensitive path and a file over `maxBytes`
     * answer their kind and are never opened (a too-large file is not read past cap + 1).
     * Otherwise the bytes: `binary` when a NUL is in the first `sniffBytes` (default 8 KiB), else
     * `text`. `notfound`, `refused("not_a_file")`, `refused("changed")` (swapped after the check).
     */
    async readDisk(o: { root: string; path: string; maxBytes: number; sniffBytes?: number }): Promise<DiskRead> {
      const { w, early } = await target(o.root, o.path);
      if (early) return early;
      if (w.st.size > o.maxBytes) return { kind: "too_large", bytes: w.st.size };
      const r = await readFileSafe(w, o.maxBytes);
      if (r.kind === "too_large") return { kind: "too_large", bytes: r.bytes };
      const sniff = Math.max(0, o.sniffBytes ?? DISK_SNIFF_BYTES);
      const binary = r.data.subarray(0, sniff).includes(0);
      return { kind: binary ? "binary" : "text", bytes: r.data.length, data: r.data };
    },

    /** As `readDisk` for an image: the bytes and mime when the magic bytes say PNG, JPEG, GIF or WebP (never SVG). */
    async openDiskImage(o: { root: string; path: string; maxBytes: number }): Promise<DiskImage> {
      const { w, early } = await target(o.root, o.path);
      if (early) return early;
      if (w.st.size > o.maxBytes) return { kind: "too_large", bytes: w.st.size };
      const r = await readFileSafe(w, o.maxBytes);
      if (r.kind === "too_large") return { kind: "too_large", bytes: r.bytes };
      const img = sniffImage(r.data);
      if (!img) return { kind: "not_image", bytes: r.data.length };
      return { kind: "image", mime: img.mime, bytes: r.data.length, data: r.data };
    },
  };
}
