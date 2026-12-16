// File access to an agent's knowledge folders: its own memory folder and the space's shared folder
// (agent memory design 2.5, 3.1), named roots the caller passes in. List a folder, read a file's
// head, search text (a voice call's talker, the Folders tab); save over a text file and delete a
// file or a folder (the Folders tab's owner). Every path rule is here, and nowhere else:
//
//   - A path is `<root>/<relative path>`: one of the given root names, then plain names. `..`, an
//     absolute path, a backslash, a NUL or an empty name is refused, and so is any name starting
//     with `.` (dotfiles and dot-folders) and any path the sensitive-file rules match (`.env*`,
//     keys, credentials: `isHidden`, the one list of paths.ts plus the host's own rule).
//   - The roots are real directories inside the data directory, never links (`realDir`).
//   - What exists is learned from a walk that never follows a link and never leaves the root's file
//     system, skipping dot-entries at any depth: as the run user with GNU `find -P -xdev`, or by
//     the host with `lstat` when there is no run user (development). An entry on another device than
//     its root (a mount point inside it) counts as neither file nor folder. Only a regular file the walk
//     saw is read, and only a folder it saw is listed or searched. A link, a FIFO or a device is
//     never read, and a folder reached through a link is never entered.
//   - Reads go as the run user (`head`, `grep`), never as the host, so even a file swapped in after
//     the walk yields only what that user could read itself; without a run user the host opens
//     the file with O_NOFOLLOW and reads only a regular file.
//   - Caps: a file is read up to MEMORY_FILE_MAX_BYTES (256 KB); a file with a NUL in its first
//     8 KB is binary and not read; a walk visits at most MEMORY_FILES_MAX_ENTRIES entries; every
//     process and walk stops at MEMORY_FILES_TIMEOUT_MS (10 s); a search returns at most
//     MEMORY_SEARCH_MAX_HITS hits, each line cut at MEMORY_SEARCH_LINE_CHARS.
//   - A save replaces a regular file the walk saw, never makes one: only when the bytes on disk
//     still hash to the version the edit started from (sha256 hex) and are exactly its text (UTF-8,
//     no carriage return), through a new file in the same folder renamed over it, keeping its mode
//     (a hard link keeps the old content); at most MEMORY_WRITE_MAX_BYTES, never a NUL. A delete removes a
//     file, or a folder and everything in it, never a root, a link or anything on another file
//     system, and never a folder holding anything the owner is not shown (a dot-name, a sensitive
//     path, a link, a FIFO or device) or in a walk a bound stopped. Both go as the run user, so they can touch only what that user could itself.
//
// Refusals are answers (`{ ok: false, reason }`), not errors: the caller words them.
import { constants as fsc } from "node:fs";
import { randomBytes } from "node:crypto";
import { lstat, open, readdir, realpath, rename, rm, stat, unlink } from "node:fs/promises";
import path from "node:path";

import { isErrno, sha256Hex } from "@polvo/base/node";

import type { WsCore } from "./core.js";
import { WorkspaceError } from "./errors.js";
import { realDir } from "./paths.js";
import { exec, SAFE_PATH, util, type RunAs } from "./proc.js";

/** The most bytes of one file read. */
export const MEMORY_FILE_MAX_BYTES = 256 * 1024;
/** The most bytes (UTF-8) one save writes: what a read shows. */
export const MEMORY_WRITE_MAX_BYTES = MEMORY_FILE_MAX_BYTES;
/** A NUL within this many first bytes makes a file binary. */
const BINARY_SNIFF_BYTES = 8 * 1024;
/** Entries one walk of a root visits at most (files and folders); past it the walk stops. */
export const MEMORY_FILES_MAX_ENTRIES = 20_000;
/** The longest a walk, a read or a search may take. */
export const MEMORY_FILES_TIMEOUT_MS = 10_000;
/** Entries of one folder listed at most; the rest are counted. */
export const MEMORY_LIST_MAX_ENTRIES = 200;
/** Search hits answered at most. */
export const MEMORY_SEARCH_MAX_HITS = 50;
/** Hits taken from one file at most. */
const SEARCH_HITS_PER_FILE = 10;
/** The longest line of a hit; the rest is cut. */
export const MEMORY_SEARCH_LINE_CHARS = 300;
/** The longest search text. */
export const MEMORY_SEARCH_MAX_QUERY = 200;
/** What a search's `grep` may print. */
const SEARCH_MAX_OUTPUT = 512 * 1024;
/** Bytes a search without a run user reads at most, across files. */
const SEARCH_MAX_BYTES = 16 * 1024 * 1024;
/** What a walk's `find` may print. */
const WALK_MAX_OUTPUT = 8 * 1024 * 1024;

/** A folder a caller may read, by the name its paths start with. */
export interface MemoryFilesRoot {
  /** The first part of every path in it: `memory`, `shared`. A plain name, no `/`. */
  name: string;
  /** The folder (from `ensureMemory`); must exist, be a real directory, inside the data directory. */
  dir: string;
}

export interface MemoryFilesInput {
  roots: readonly MemoryFilesRoot[];
  /** The space's run user, who reads; null without isolation (development). */
  runAs: RunAs | null;
}

export type MemoryFilesRefusal =
  /** No such file or folder (or its root does not exist). */
  | "not_found"
  /** A path the rules refuse: `..`, absolute, a dot-name, a sensitive file, a link, no such root. */
  | "not_allowed"
  | "not_a_folder"
  | "not_a_file"
  | "binary"
  /** The run user could not read it, or the read failed or timed out. */
  | "unreadable";

/** A save's or a delete's refusals: a read's, and these. */
export type MemoryFilesChangeRefusal =
  | MemoryFilesRefusal
  /** A save over a file whose bytes are no longer the version the edit started from. */
  | "conflict"
  /** A save of more than MEMORY_WRITE_MAX_BYTES, or over a file larger than a read shows. */
  | "too_large"
  /** A save over a file that is not valid UTF-8: its text as read is not its bytes. */
  | "encoding"
  /** A save over a file with a carriage return (CRLF line endings): an editor would drop them all. */
  | "line_endings"
  /** A save or delete of a root itself. */
  | "is_root"
  /** A folder delete where something under it is not shown: a dot-name, a sensitive path, a link, a FIFO or device. */
  | "has_hidden"
  /** A folder delete in a root with more entries than one walk visits. */
  | "too_many"
  /** The run user could not write or remove it, or the command failed or timed out. */
  | "unwritable";

export type Refused<R extends string = MemoryFilesRefusal> = { ok: false; reason: R; path: string };

export interface MemoryFilesEntry {
  /** `<root>/<relative path>`, `/`-separated; a folder's ends without `/`. */
  path: string;
  kind: "file" | "folder";
  /** A file's size; null for a folder. */
  bytes: number | null;
  modifiedAt: Date;
}

export type MemoryFilesListing =
  | { ok: true; path: string; entries: MemoryFilesEntry[]; total: number; truncated: boolean }
  | Refused;

/**
 * Why a file read whole may not be saved over: `too_large` (a read shows it cut), `encoding` (not
 * valid UTF-8, so its text is not its bytes and a save would change bytes the owner never saw),
 * `line_endings` (it holds a carriage return: a browser's text box turns CRLF into LF, so a save
 * would rewrite every line ending).
 */
export type MemoryFileReadOnly = "too_large" | "encoding" | "line_endings";

export type MemoryFileHead =
  /**
   * `text`: the file's first bytes, at most MEMORY_FILE_MAX_BYTES; `truncated`: it goes on.
   * `version`: sha256 hex of the bytes read when a save may replace them (the whole file, its text
   * exactly its bytes), else null, and `readOnly` says why. `raw`: the bytes as read, at most
   * MEMORY_FILE_MAX_BYTES and one (for a caller that needs them, not the text decoded from them).
   */
  | {
      ok: true;
      path: string;
      text: string;
      raw: Buffer;
      truncated: boolean;
      bytes: number;
      version: string | null;
      readOnly: MemoryFileReadOnly | null;
    }
  | Refused;

/** A save: the file's new size and version (sha256 hex of the bytes written). */
export type MemoryFileWrite = { ok: true; path: string; bytes: number; version: string } | Refused<MemoryFilesChangeRefusal>;

/** A delete: what went. */
export type MemoryFileDelete = { ok: true; path: string; kind: "file" | "folder" } | Refused<MemoryFilesChangeRefusal>;

export interface MemoryFilesHit {
  path: string;
  /** 1-based. */
  line: number;
  text: string;
}

export type MemoryFilesHits = { ok: true; hits: MemoryFilesHit[]; truncated: boolean } | Refused;

export interface MemorySearchOptions {
  /**
   * Masks a file's whole text before its hit lines are taken from it (the engine's redactor), so a
   * secret that spans lines is found whatever line is hit, and before a line is cut, so a cut
   * cannot leave a token's head unmatched. It must keep every line break. A hit past the part of
   * the file read (MEMORY_FILE_MAX_BYTES), or in a file that cannot be read again, is masked as a
   * line of its own.
   */
  mask?: (text: string) => string;
}

/** One entry of a walk, relative to its root. */
export interface Seen {
  rel: string;
  /** f: regular file, d: folder, l: link, o: anything else (a FIFO, a device, anything on another file system). */
  type: "f" | "d" | "l" | "o";
  bytes: number;
  modifiedAt: Date;
}

const refused = <R extends string = MemoryFilesRefusal>(reason: R, p: string): Refused<R> => ({ ok: false, reason, path: p });

/**
 * A caller's path as its root and the plain names under it, or the reason it is refused. Empty
 * (or `/`) is no root: the list of roots. A trailing `/` is fine; `./` in front is dropped.
 */
function parsePath(
  core: WsCore,
  roots: readonly MemoryFilesRoot[],
  raw: string,
): { root: MemoryFilesRoot | null; names: string[] } | Refused {
  const given = String(raw ?? "").trim();
  if (given.includes("\0") || given.includes("\\")) return refused("not_allowed", given);
  if (given.startsWith("/") && given !== "/") return refused("not_allowed", given);
  const parts = given.replace(/^(\.\/)+/, "").split("/");
  while (parts.length && parts.at(-1) === "") parts.pop();
  if (!parts.length || (parts.length === 1 && parts[0] === "")) return { root: null, names: [] };
  if (parts.some((p) => p === "" || p === "." || p === ".." || p.startsWith(".")))
    return refused("not_allowed", given);
  const root = roots.find((r) => r.name === parts[0]);
  if (!root) return refused("not_allowed", given);
  const names = parts.slice(1);
  if (names.length && core.isHidden(names.join("/"))) return refused("not_allowed", given);
  return { root, names };
}

/** Whether a walked entry may be shown: no dot-name anywhere (the walk skips them too), not sensitive. */
export const shown = (core: WsCore, rel: string) =>
  !rel.split("/").some((p) => p.startsWith(".")) && !core.isHidden(rel);

/** The root's real directory, or null when it does not exist yet. A link or a folder outside the data directory throws. */
async function rootDir(core: WsCore, root: MemoryFilesRoot): Promise<string | null> {
  try {
    return await realDir(root.dir, await core.dataDir(), "memory folder");
  } catch (err) {
    if (err instanceof WorkspaceError && err.code === "notfound") return null;
    throw err;
  }
}

/** What one walk found, and why it may have missed some. */
export interface Found {
  seen: Seen[];
  /** A bound stopped it: the entry cap, the output cap or the time limit. */
  capped: boolean;
  /** Some folder could not be read; the rest was walked. */
  unreadable: boolean;
}

/** A root's walk: its entries, whether it missed some (`partial`) and why, and the root's device. */
export interface Walk extends Found {
  partial: boolean;
  /** The root's device (`st_dev`): an entry on another one is another file system's. */
  dev: number;
}

/**
 * Every entry under `dir`, never following a link, dot-entries skipped. `partial`: a bound stopped
 * it. An entry on another device than the root (a mount point inside it) is type `o`, never
 * entered: not shown, not read, written or deleted, and it keeps its folder from being deleted.
 */
export async function walk(core: WsCore, dir: string, runAs: RunAs | null): Promise<Walk> {
  const dev = (await lstat(dir)).dev;
  const got = runAs ? await walkAs(core, dir, dev, runAs) : await walkDirect(dir, dev);
  return { ...got, partial: got.capped || got.unreadable, dev };
}

/**
 * `find -printf '%y\0%P\0%s\0%T@\0%D\0'` output as entries, at most MEMORY_FILES_MAX_ENTRIES
 * (`capped`: there were more). An entry whose device is not `dev` is type `o`.
 */
export function parseWalk(stdout: string, dev: number): { seen: Seen[]; capped: boolean } {
  const parts = stdout.split("\0");
  const records = Math.floor((parts.length - 1) / 5);
  const seen: Seen[] = [];
  for (let k = 0; k < records; k++) {
    if (seen.length >= MEMORY_FILES_MAX_ENTRIES) return { seen, capped: true };
    const [y, rel] = [parts[5 * k]!, parts[5 * k + 1]!];
    const [size, time, on] = [Number(parts[5 * k + 2]), Number(parts[5 * k + 3]), Number(parts[5 * k + 4])];
    if (!rel || !Number.isFinite(size) || !Number.isFinite(time) || !/^\d+$/.test(parts[5 * k + 4]!)) continue;
    const type = on !== dev ? "o" : y === "f" ? "f" : y === "d" ? "d" : y === "l" ? "l" : "o";
    seen.push({ rel, type, bytes: size, modifiedAt: new Date(Math.round(time * 1000)) });
  }
  return { seen, capped: false };
}

/** The walk as the run user: GNU `find -P -xdev`, dot-names pruned, type, path, size, time and device per entry. */
async function walkAs(core: WsCore, dir: string, dev: number, runAs: RunAs): Promise<Found> {
  const res = await exec(
    "/usr/bin/find",
    ["-P", dir, "-xdev", "-mindepth", "1", "-name", ".*", "-prune", "-o", "-printf", "%y\\0%P\\0%s\\0%T@\\0%D\\0"],
    {
      // From /: the child never starts in a folder of the host's.
      cwd: "/",
      env: { PATH: SAFE_PATH, LC_ALL: "C", HOME: "/nonexistent" },
      runAs,
      launcher: core.launcher,
      timeoutMs: MEMORY_FILES_TIMEOUT_MS,
      maxOutputBytes: WALK_MAX_OUTPUT,
    },
  );
  // 1: some folder could not be read; what could is listed. Anything else but an overflow failed.
  // A failure or the time limit (-1) counts as a bound: nothing says what was missed.
  if (res.code !== 0 && res.code !== 1 && !res.overflow) return { seen: [], capped: true, unreadable: false };
  const { seen, capped } = parseWalk(res.stdout, dev);
  return { seen, capped: capped || res.overflow, unreadable: res.code === 1 };
}

/** The walk by the host with `lstat`: links reported, never followed; one file system; dot-names skipped. */
async function walkDirect(dir: string, dev: number): Promise<Found> {
  const deadline = Date.now() + MEMORY_FILES_TIMEOUT_MS;
  const seen: Seen[] = [];
  let unreadable = false;
  const queue = [""];
  while (queue.length) {
    const rel = queue.shift()!;
    // A folder that went away is left out; one that cannot be read too, and said (as find's exit 1).
    const names = await readdir(path.join(dir, rel)).catch((err: unknown) => {
      if (isErrno(err, "EACCES")) unreadable = true;
      if (isErrno(err, "ENOENT", "ENOTDIR", "EACCES")) return [] as string[];
      throw err;
    });
    for (const name of names.sort()) {
      if (name.startsWith(".")) continue;
      if (seen.length >= MEMORY_FILES_MAX_ENTRIES || Date.now() > deadline) return { seen, capped: true, unreadable };
      const child = rel ? `${rel}/${name}` : name;
      // ignore: gone since the readdir
      const st = await lstat(path.join(dir, child)).catch(() => null);
      if (!st) continue;
      const type = st.dev !== dev ? "o" : st.isSymbolicLink() ? "l" : st.isDirectory() ? "d" : st.isFile() ? "f" : "o";
      seen.push({ rel: child, type, bytes: st.size, modifiedAt: st.mtime });
      if (type === "d") queue.push(child);
    }
  }
  return { seen, capped: false, unreadable };
}

/** What a path names in its root's walk: the root itself, an entry, or nothing. */
function lookup(seen: Seen[], rel: string): Seen | "root" | null {
  if (!rel) return "root";
  return seen.find((s) => s.rel === rel) ?? null;
}

/** Up to `bound` bytes of `file` as the run user; null when that user cannot read it. */
async function headAs(core: WsCore, file: string, bound: number, runAs: RunAs): Promise<Buffer | null> {
  const res = await exec("/usr/bin/head", ["-c", String(bound), "--", file], {
    cwd: "/",
    env: { PATH: SAFE_PATH, LC_ALL: "C", HOME: "/nonexistent" },
    runAs,
    launcher: core.launcher,
    // A file swapped for a FIFO after the walk would hold the read open.
    timeoutMs: MEMORY_FILES_TIMEOUT_MS,
    maxOutputBytes: bound,
  });
  return res.code === 0 ? res.raw : null;
}

/**
 * Up to `bound` bytes of `file` as the host: no link, regular file only; null otherwise. `file` is
 * a real root joined with a walked path, so it is its own real path.
 */
async function headDirect(file: string, bound: number): Promise<Buffer | null> {
  let fh;
  try {
    fh = await open(file, fsc.O_RDONLY | fsc.O_NOFOLLOW | fsc.O_NONBLOCK);
  } catch (err) {
    if (isErrno(err, "ENOENT", "ENOTDIR", "ELOOP", "EACCES")) return null;
    throw err;
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) return null;
    // Development only (no run user): O_NOFOLLOW guards the last name alone, so a folder swapped
    // for a link since the walk would be followed. The file opened must still be the one found at
    // its own real path, with no link on the way. A race narrowed, not closed: without a run user
    // the agent already runs as the host, so it gains nothing by winning it.
    // ignore: a path that went away since the open is not read
    const real = await realpath(file).catch(() => null);
    // ignore: gone since the realpath
    const now = real === file ? await stat(file).catch(() => null) : null;
    if (!now || now.ino !== st.ino || now.dev !== st.dev) return null;
    const buf = Buffer.alloc(bound);
    let n = 0;
    while (n < bound) {
      const { bytesRead } = await fh.read(buf, n, bound - n, n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    return buf.subarray(0, n);
  } finally {
    await fh.close();
  }
}

/** A save's new file beside the one it replaces: this prefix, then 12 letters or digits. */
const EDIT_TEMP_PREFIX = ".polvo-edit-";
/** A save's new file by name: EDIT_TEMP_PREFIX and 12 letters or digits, as mktemp fills them. */
const EDIT_TEMP_RE = /^\.polvo-edit-[A-Za-z0-9]{12}$/;
/** A save's new file older than this was left by a save that was killed: the next save removes it. */
const STALE_EDIT_MINUTES = 10;

/**
 * Removes what killed saves left in `folder`: regular files right in it named as a save's new file
 * (EDIT_TEMP_RE) and older than STALE_EDIT_MINUTES, so they stop keeping the folder from being
 * deleted (`has_hidden`). Best effort, as the same user as the save: `find -P` (`-delete` unlinks a
 * name, never what a link points to), or `lstat` and `unlink` by the host.
 */
async function sweepStaleEdits(core: WsCore, folder: string, runAs: RunAs | null): Promise<void> {
  if (runAs) {
    // ignore: best effort; what is left is only a dot-named file
    await exec(
      "/usr/bin/find",
      [
        "-P",
        folder,
        "-mindepth",
        "1",
        "-maxdepth",
        "1",
        "-type",
        "f",
        "-regextype",
        "posix-extended",
        "-regex",
        ".*/\\.polvo-edit-[A-Za-z0-9]{12}",
        "-mmin",
        `+${STALE_EDIT_MINUTES}`,
        "-delete",
      ],
      {
        cwd: "/",
        env: { PATH: SAFE_PATH, LC_ALL: "C", HOME: "/nonexistent" },
        runAs,
        launcher: core.launcher,
        timeoutMs: MEMORY_FILES_TIMEOUT_MS,
        maxOutputBytes: 64 * 1024,
      },
    ).catch(() => undefined);
    return;
  }
  const before = Date.now() - STALE_EDIT_MINUTES * 60_000;
  // ignore: best effort, as above
  const names = await readdir(folder).catch(() => [] as string[]);
  for (const name of names) {
    if (!EDIT_TEMP_RE.test(name)) continue;
    const at = path.join(folder, name);
    // ignore: gone since the readdir
    const st = await lstat(at).catch(() => null);
    // ignore: best effort, as above
    if (st?.isFile() && st.mtimeMs < before) await unlink(at).catch(() => undefined);
  }
}

/**
 * `bytes` over `file` as the run user: `mktemp` makes a new dot-named file beside it (exclusively,
 * mode 0600, so nobody else can read it while it fills), `tee` fills it, `chmod` gives it `mode`,
 * `mv -T` puts it over the file (never into a folder swapped in since). False when a step failed;
 * the new file is removed then.
 */
async function replaceAs(core: WsCore, file: string, bytes: Buffer, mode: number, runAs: RunAs): Promise<boolean> {
  const asUser = (bin: string, args: string[], input?: Buffer) =>
    util(bin, args, { runAs, launcher: core.launcher, ...(input ? { input } : {}) });
  const template = path.join(path.dirname(file), `${EDIT_TEMP_PREFIX}XXXXXXXXXXXX`);
  let tmp: string | null = null;
  try {
    const made = (await asUser("/bin/mktemp", ["--", template])).stdout.replace(/\n$/, "");
    // The name mktemp chose: the template's folder and prefix, then its own letters.
    if (path.dirname(made) !== path.dirname(file) || !EDIT_TEMP_RE.test(path.basename(made))) return false;
    tmp = made;
    await asUser("/usr/bin/tee", ["--", tmp], bytes);
    await asUser("/bin/chmod", [mode.toString(8), "--", tmp]);
    await asUser("/bin/mv", ["-f", "-T", "--", tmp, file]);
    return true;
  } catch (err) {
    // ignore: best effort; a dot-named file left behind is never listed
    if (tmp) await asUser("/bin/rm", ["-f", "--", tmp]).catch(() => undefined);
    if (err instanceof WorkspaceError) return false;
    throw err;
  }
}

/**
 * `bytes` over `file` as the host (development, no run user): a new file made exclusively beside
 * it (mode 0600 while it fills, then `mode`, whatever the umask), renamed over it. `file` must
 * still be its own real path (no link on the way).
 */
async function replaceDirect(file: string, bytes: Buffer, mode: number): Promise<boolean> {
  // ignore: a path that went away is not written
  if ((await realpath(file).catch(() => null)) !== file) return false;
  const tmp = path.join(path.dirname(file), `${EDIT_TEMP_PREFIX}${randomBytes(9).toString("base64url").replace(/[-_]/g, "0")}`);
  try {
    const fh = await open(tmp, fsc.O_WRONLY | fsc.O_CREAT | fsc.O_EXCL | fsc.O_NOFOLLOW, 0o600);
    try {
      await fh.writeFile(bytes);
      await fh.chmod(mode);
    } finally {
      await fh.close();
    }
    await rename(tmp, file);
    return true;
  } catch (err) {
    // ignore: best effort; a dot-named file left behind is never listed
    await unlink(tmp).catch(() => undefined);
    if (isErrno(err, "EACCES", "EPERM", "ENOENT", "EISDIR", "ENOTDIR", "EEXIST")) return false;
    throw err;
  }
}

/** Removes `target` as the run user: `rm -f`, or for a folder `rm -rf --one-file-system`. */
async function removeAs(core: WsCore, target: string, kind: "file" | "folder", runAs: RunAs): Promise<boolean> {
  const args = kind === "folder" ? ["-rf", "--one-file-system", "--", target] : ["-f", "--", target];
  try {
    await util("/bin/rm", args, { runAs, launcher: core.launcher });
    return true;
  } catch (err) {
    if (err instanceof WorkspaceError) return false;
    throw err;
  }
}

/**
 * Removes `target` as the host (development): still its own real path and still what the walk
 * saw, then unlinked or removed whole (rm never follows a link inside a folder).
 */
async function removeDirect(target: string, kind: "file" | "folder"): Promise<boolean | "gone" | "link"> {
  // ignore: gone since the walk
  const st = await lstat(target).catch(() => null);
  if (!st) return "gone";
  if (st.isSymbolicLink() || (kind === "folder" ? !st.isDirectory() : !st.isFile())) return "link";
  // ignore: gone since the lstat
  if ((await realpath(target).catch(() => null)) !== target) return "link";
  try {
    if (kind === "folder") await rm(target, { recursive: true });
    else await unlink(target);
    return true;
  } catch (err) {
    if (isErrno(err, "ENOENT")) return "gone";
    if (isErrno(err, "EACCES", "EPERM", "ENOTEMPTY", "EBUSY")) return false;
    throw err;
  }
}

export const isBinary = (buf: Buffer) => buf.subarray(0, BINARY_SNIFF_BYTES).includes(0);

/**
 * Why a whole file's bytes may not be replaced by an edit of its text, or null: not valid UTF-8
 * (decoding swaps a bad byte for U+FFFD, so the text shown is not what is on disk), or a carriage
 * return in it (an editor's text box normalises CRLF to LF).
 */
function readOnlyOf(buf: Buffer): Exclude<MemoryFileReadOnly, "too_large"> | null {
  if (!Buffer.from(buf.toString("utf8"), "utf8").equals(buf)) return "encoding";
  if (buf.includes(0x0d)) return "line_endings";
  return null;
}

/** `buf` as text, cut back to a whole UTF-8 character when it was cut at a byte bound. */
function textOf(buf: Buffer, cut: boolean): string {
  let end = buf.length;
  if (cut) {
    // Step back over continuation bytes to the start of the last character, and leave it out
    // when it may be incomplete.
    let i = end - 1;
    while (i > 0 && ((buf[i] ?? 0) & 0xc0) === 0x80) i--;
    end = i;
  }
  return buf.subarray(0, end).toString("utf8");
}

const clipLine = (s: string) =>
  s.length > MEMORY_SEARCH_LINE_CHARS ? `${s.slice(0, MEMORY_SEARCH_LINE_CHARS - 1)}…` : s;

/**
 * The lines of `file` after `mask` saw its whole text, as the same reader as the search; null when
 * it cannot be read again or is binary now. A cut last line is left out: it is masked on its own.
 */
async function maskedLines(
  file: string,
  runAs: RunAs | null,
  core: WsCore,
  mask: (text: string) => string,
): Promise<string[] | null> {
  const bound = MEMORY_FILE_MAX_BYTES + 1;
  const buf = runAs ? await headAs(core, file, bound, runAs) : await headDirect(file, bound);
  if (!buf || isBinary(buf)) return null;
  const cut = buf.length > MEMORY_FILE_MAX_BYTES;
  const lines = mask(textOf(cut ? buf.subarray(0, MEMORY_FILE_MAX_BYTES) : buf, cut)).split("\n");
  if (cut) lines.pop();
  return lines;
}

/**
 * A place's raw hits as answered, at most `room`: only regular files the walk listed (grep's output
 * names nothing the walk did not see) and may show; with `mask`, each line taken from its file's
 * masked text (a key's body line is masked with its BEGIN line), and a hit whose masked line no
 * longer holds `q` left out, so repeated searches cannot spell out what a mask hides; then cut.
 * `more`: some were left.
 */
async function answerHits(
  core: WsCore,
  place: Place,
  raw: readonly RawHit[],
  q: string,
  room: number,
  runAs: RunAs | null,
  mask: ((text: string) => string) | undefined,
): Promise<{ hits: MemoryFilesHit[]; more: boolean }> {
  const listed = new Set(place.seen.filter((s) => s.type === "f").map((s) => s.rel));
  const ok = raw.filter((h) => listed.has(h.rel) && shown(core, h.rel));
  const masked = new Map<string, string[] | null>();
  const needle = q.toLowerCase();
  const lineOf = async (h: RawHit) => {
    if (!mask) return h.text;
    if (!masked.has(h.rel)) masked.set(h.rel, await maskedLines(path.join(place.dir, h.rel), runAs, core, mask));
    const lines = masked.get(h.rel);
    return lines && h.line <= lines.length ? lines[h.line - 1]!.replace(/\r$/, "") : mask(h.text);
  };
  const hits: MemoryFilesHit[] = [];
  let hidden = false;
  let i = 0;
  for (; i < ok.length && hits.length < room; i++) {
    const h = ok[i]!;
    const text = await lineOf(h);
    // Matched as the search matches (plain text, any case): what is left after the mask.
    if (mask && !text.toLowerCase().includes(needle)) {
      hidden = true;
      continue;
    }
    hits.push({ path: `${place.name}/${h.rel}`, line: h.line, text: clipLine(text) });
  }
  return { hits, more: hidden || i < ok.length };
}

/** The root and walk a parsed path is in, or a refusal; also the root's real directory. */
async function resolveIn(
  core: WsCore,
  o: MemoryFilesInput,
  root: MemoryFilesRoot,
  rel: string,
  given: string,
): Promise<(Walk & { dir: string; at: Seen | "root" }) | Refused> {
  const dir = await rootDir(core, root);
  if (!dir) return refused("not_found", given);
  const w = await walk(core, dir, o.runAs);
  const at = lookup(w.seen, rel);
  if (!at) return refused("not_found", given);
  if (at !== "root" && (at.type === "l" || at.type === "o")) return refused("not_allowed", given);
  return { ...w, dir, at };
}

/**
 * Why a save from `expectedVersion` may not replace `now` (a file's bytes, up to one past the read
 * cap; null when unreadable), or null: unreadable, too large, binary, not exactly its text, changed.
 */
function whyNotReplace(now: Buffer | null, expectedVersion: string): MemoryFilesChangeRefusal | null {
  if (!now) return "unreadable";
  if (now.length > MEMORY_FILE_MAX_BYTES) return "too_large";
  if (isBinary(now)) return "binary";
  return readOnlyOf(now) ?? (sha256Hex(now) !== String(expectedVersion) ? "conflict" : null);
}

/** writeMemoryFile: see there. */
async function writeFileIn(
  core: WsCore,
  o: MemoryFilesInput,
  rawPath: string,
  text: string,
  expectedVersion: string,
): Promise<MemoryFileWrite> {
  const p = parsePath(core, o.roots, rawPath);
  if ("ok" in p) return p;
  if (!p.root) return refused("not_a_file", String(rawPath ?? "").trim());
  if (!p.names.length) return refused("is_root", p.root.name);
  const rel = p.names.join("/");
  const label = `${p.root.name}/${rel}`;
  const bytes = Buffer.from(String(text), "utf8");
  if (bytes.length > MEMORY_WRITE_MAX_BYTES) return refused("too_large", label);
  // A NUL makes a file binary: it would never be read or edited again.
  if (bytes.includes(0)) return refused("binary", label);
  const r = await resolveIn(core, o, p.root, rel, label);
  if ("ok" in r) return r;
  if (r.at === "root" || r.at.type !== "f") return refused("not_a_file", label);
  const file = path.join(r.dir, rel);
  const bound = MEMORY_FILE_MAX_BYTES + 1;
  const now = o.runAs ? await headAs(core, file, bound, o.runAs) : await headDirect(file, bound);
  const stop = whyNotReplace(now, expectedVersion);
  if (stop) return refused(stop, label);
  // ignore: gone since the read; the rename below then makes nothing either way
  const st = await lstat(file).catch(() => null);
  if (!st?.isFile()) return refused("not_found", label);
  // A file system mounted there since the walk is not the root's.
  if (st.dev !== r.dev) return refused("not_allowed", label);
  const mode = st.mode & 0o777;
  await sweepStaleEdits(core, path.dirname(file), o.runAs);
  const done = o.runAs ? await replaceAs(core, file, bytes, mode, o.runAs) : await replaceDirect(file, bytes, mode);
  if (!done) return refused("unwritable", label);
  return { ok: true, path: label, bytes: bytes.length, version: sha256Hex(bytes) };
}

/** deleteMemoryPath: see there. */
async function deletePathIn(core: WsCore, o: MemoryFilesInput, rawPath: string): Promise<MemoryFileDelete> {
  const p = parsePath(core, o.roots, rawPath);
  if ("ok" in p) return p;
  if (!p.root || !p.names.length) return refused("is_root", p.root?.name ?? String(rawPath ?? "").trim());
  const rel = p.names.join("/");
  const label = `${p.root.name}/${rel}`;
  const r = await resolveIn(core, o, p.root, rel, label);
  if ("ok" in r) return r;
  if (r.at === "root") return refused("is_root", label);
  const kind = r.at.type === "d" ? "folder" : "file";
  const target = path.join(r.dir, rel);
  if (kind === "folder") {
    const hidden = await holdsHidden(core, r, rel, target, o.runAs);
    if (hidden) return refused(hidden, label);
  }
  // A file system mounted there since the walk: never emptied from here.
  // ignore: gone since the walk; the remove below then answers not found
  const st = await lstat(target).catch(() => null);
  if (st && st.dev !== r.dev) return refused("not_allowed", label);
  const done = o.runAs ? await removeAs(core, target, kind, o.runAs) : await removeDirect(target, kind);
  if (done === "gone") return refused("not_found", label);
  if (done === "link") return refused("not_allowed", label);
  if (!done) return refused("unwritable", label);
  return { ok: true, path: label, kind };
}

/**
 * Why the folder `target` (`rel` in the root's walk) must not be deleted whole, or null: a bound
 * stopped the walk (`too_many`), or something under it is not shown to the owner (`has_hidden`): a
 * link, a FIFO or device, a mount point, a sensitive path, a dot-name or a folder that cannot be
 * read. The walk skips dot-names and may have missed an unreadable folder, so a second look at
 * `target` alone finds those (as the run user, `find -P -xdev`, links never followed); a folder
 * the walk could not read elsewhere in the root does not matter.
 */
async function holdsHidden(
  core: WsCore,
  r: { seen: Seen[]; capped: boolean },
  rel: string,
  target: string,
  runAs: RunAs | null,
): Promise<"has_hidden" | "too_many" | null> {
  if (r.capped) return "too_many";
  const prefix = `${rel}/`;
  const under = r.seen.filter((s) => s.rel.startsWith(prefix));
  if (under.some((s) => s.type === "l" || s.type === "o" || !shown(core, s.rel))) return "has_hidden";
  const unseen = runAs ? await unseenAs(core, target, runAs) : await unseenDirect(target);
  return unseen ? "has_hidden" : null;
}

/** Whether `dir` holds a dot-name, or anything but a regular file or folder, at any depth; as the run user. A failed look is a yes. */
async function unseenAs(core: WsCore, dir: string, runAs: RunAs): Promise<boolean> {
  const res = await exec(
    "/usr/bin/find",
    ["-P", dir, "-xdev", "-mindepth", "1", "(", "-name", ".*", "-o", "!", "(", "-type", "f", "-o", "-type", "d", ")", ")", "-print", "-quit"],
    {
      cwd: "/",
      env: { PATH: SAFE_PATH, LC_ALL: "C", HOME: "/nonexistent" },
      runAs,
      launcher: core.launcher,
      timeoutMs: MEMORY_FILES_TIMEOUT_MS,
      maxOutputBytes: 64 * 1024,
    },
  );
  return res.code !== 0 || res.stdout.length > 0;
}

/** The same look by the host with `lstat` (development): never follows a link, one file system, bounded. */
async function unseenDirect(dir: string): Promise<boolean> {
  const deadline = Date.now() + MEMORY_FILES_TIMEOUT_MS;
  const dev = (await lstat(dir)).dev;
  const queue = [dir];
  let count = 0;
  while (queue.length) {
    const at = queue.shift()!;
    let names: string[];
    try {
      names = await readdir(at);
    } catch {
      // ignore: a folder that cannot be read may hold anything, so it counts as hidden
      return true;
    }
    for (const name of names) {
      if (name.startsWith(".") || ++count > MEMORY_FILES_MAX_ENTRIES || Date.now() > deadline) return true;
      // ignore: gone since the readdir
      const st = await lstat(path.join(at, name)).catch(() => null);
      if (!st) continue;
      if (st.dev !== dev) return true;
      if (st.isDirectory()) {
        queue.push(path.join(at, name));
      } else if (!st.isFile()) return true;
    }
  }
  return false;
}

export function createMemoryFiles(core: WsCore) {
  const resolve = (o: MemoryFilesInput, root: MemoryFilesRoot, rel: string, given: string) =>
    resolveIn(core, o, root, rel, given);

  /** Where a search looks, with its walk: one folder of one root, or every root; or a refusal. */
  async function placesOf(
    o: MemoryFilesInput,
    p: { root: MemoryFilesRoot | null; names: string[] },
  ): Promise<Place[] | Refused> {
    if (!p.root) {
      const places: Place[] = [];
      for (const root of o.roots) {
        const dir = await rootDir(core, root);
        if (dir) places.push({ name: root.name, rel: "", dir, ...(await walk(core, dir, o.runAs)) });
      }
      return places;
    }
    const rel = p.names.join("/");
    const label = [p.root.name, ...p.names].join("/");
    const r = await resolve(o, p.root, rel, label);
    if ("ok" in r) return r;
    if (r.at !== "root" && r.at.type !== "d") return refused("not_a_folder", label);
    return [{ name: p.root.name, rel, dir: r.dir, seen: r.seen, partial: r.partial }];
  }

  return {
    /**
     * A folder's entries, folders first then files, by name; at most MEMORY_LIST_MAX_ENTRIES (the
     * rest counted). Empty path: the roots that exist, as folders.
     */
    async listMemoryFiles(o: MemoryFilesInput, rawPath: string): Promise<MemoryFilesListing> {
      const p = parsePath(core, o.roots, rawPath);
      if ("ok" in p) return p;
      if (!p.root) {
        const entries: MemoryFilesEntry[] = [];
        for (const r of o.roots) {
          const dir = await rootDir(core, r);
          if (!dir) continue;
          const st = await lstat(dir);
          entries.push({ path: r.name, kind: "folder", bytes: null, modifiedAt: st.mtime });
        }
        return { ok: true, path: "", entries, total: entries.length, truncated: false };
      }
      const rel = p.names.join("/");
      const label = [p.root.name, ...p.names].join("/");
      const r = await resolve(o, p.root, rel, label);
      if ("ok" in r) return r;
      if (r.at !== "root" && r.at.type !== "d") return refused("not_a_folder", label);
      const prefix = rel ? `${rel}/` : "";
      const children = r.seen
        .filter((s) => s.rel.startsWith(prefix) && !s.rel.slice(prefix.length).includes("/"))
        .filter((s) => (s.type === "f" || s.type === "d") && shown(core, s.rel))
        .sort((a, b) => Number(b.type === "d") - Number(a.type === "d") || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
      return {
        ok: true,
        path: label,
        entries: children.slice(0, MEMORY_LIST_MAX_ENTRIES).map((s) => ({
          path: `${p.root!.name}/${s.rel}`,
          kind: s.type === "d" ? "folder" : "file",
          bytes: s.type === "d" ? null : s.bytes,
          modifiedAt: s.modifiedAt,
        })),
        total: children.length,
        truncated: children.length > MEMORY_LIST_MAX_ENTRIES || r.partial,
      };
    },

    /** The head of a text file: at most MEMORY_FILE_MAX_BYTES, cut back to a whole character. */
    async readMemoryFile(o: MemoryFilesInput, rawPath: string): Promise<MemoryFileHead> {
      const p = parsePath(core, o.roots, rawPath);
      if ("ok" in p) return p;
      if (!p.root || !p.names.length) return refused("not_a_file", String(rawPath ?? "").trim());
      const rel = p.names.join("/");
      const label = `${p.root.name}/${rel}`;
      const r = await resolve(o, p.root, rel, label);
      if ("ok" in r) return r;
      if (r.at === "root" || r.at.type !== "f") return refused("not_a_file", label);
      const file = path.join(r.dir, rel);
      const bound = MEMORY_FILE_MAX_BYTES + 1;
      const buf = o.runAs ? await headAs(core, file, bound, o.runAs) : await headDirect(file, bound);
      if (!buf) return refused("unreadable", label);
      if (isBinary(buf)) return refused("binary", label);
      const truncated = buf.length > MEMORY_FILE_MAX_BYTES;
      const head = truncated ? buf.subarray(0, MEMORY_FILE_MAX_BYTES) : buf;
      const readOnly = truncated ? "too_large" : readOnlyOf(buf);
      return {
        ok: true,
        path: label,
        text: textOf(head, truncated),
        raw: buf,
        truncated,
        bytes: Math.max(r.at.bytes, buf.length),
        version: readOnly ? null : sha256Hex(buf),
        readOnly,
      };
    },

    /**
     * Replaces a text file the walk saw with `text`, only while its bytes still hash to
     * `expectedVersion`: a new file in the same folder, with the old one's mode, renamed over it.
     * Never makes a file, never writes a root, a folder, a link, a binary or too large file.
     */
    writeMemoryFile: (o: MemoryFilesInput, rawPath: string, text: string, expectedVersion: string): Promise<MemoryFileWrite> =>
      writeFileIn(core, o, rawPath, text, expectedVersion),

    /**
     * Removes a file, or a folder and everything in it, the walk saw inside a root; never the root,
     * and never a folder holding anything the owner is not shown (`has_hidden`) or more than one
     * walk sees (`too_many`).
     */
    deleteMemoryPath: (o: MemoryFilesInput, rawPath: string): Promise<MemoryFileDelete> => deletePathIn(core, o, rawPath),

    /**
     * Lines that contain `query` (plain text, any case) in the text files under `rawPath` (empty:
     * every root), each with its path and line number; at most `maxHits` (MEMORY_SEARCH_MAX_HITS).
     * With `mask`, each hit's line is taken from its file's masked text, then cut; a hit whose
     * masked line no longer holds the query is left out and counted in `truncated`.
     */
    async searchMemoryFiles(
      o: MemoryFilesInput,
      query: string,
      rawPath = "",
      maxHits = MEMORY_SEARCH_MAX_HITS,
      opts: MemorySearchOptions = {},
    ): Promise<MemoryFilesHits> {
      const q = String(query ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, MEMORY_SEARCH_MAX_QUERY);
      const cap = Math.max(1, Math.min(MEMORY_SEARCH_MAX_HITS, Math.floor(maxHits)));
      if (!q) return { ok: true, hits: [], truncated: false };
      const p = parsePath(core, o.roots, rawPath);
      if ("ok" in p) return p;
      const places = await placesOf(o, p);
      if (!Array.isArray(places)) return places;
      const hits: MemoryFilesHit[] = [];
      let truncated = false;
      for (const place of places) {
        const found = o.runAs
          ? await grepAs(core, place, q, cap - hits.length + 1, o.runAs)
          : await grepDirect(core, place, q, cap - hits.length + 1);
        const got = await answerHits(core, place, found.hits, q, cap - hits.length, o.runAs, opts.mask);
        hits.push(...got.hits);
        truncated ||= found.partial || got.more;
        if (hits.length >= cap) break;
      }
      return { ok: true, hits, truncated };
    },
  };
}

interface RawHit {
  rel: string;
  line: number;
  text: string;
}

/** Where a search looks: a folder (`rel`, "" for the root) of a root's real directory, and the root's walk. */
interface Place {
  /** The root's name, the first part of its paths. */
  name: string;
  dir: string;
  rel: string;
  seen: Seen[];
  partial: boolean;
}

/** Argument bytes of one `grep`; past it the names go to the next one, far below the kernel's limit. */
const GREP_ARG_BYTES = 64 * 1024;

/**
 * The search as the run user: GNU `grep -r` (links met on the way are not followed), plain text,
 * any case (ASCII letters: the C locale), binary files skipped, dot-names left out, file names NUL-ended.
 *
 * It runs in the folder searched and is given the plain names the walk found right under it (its
 * files and folders, never a link), not the folder's path: grep matches `--exclude-dir=.*` against
 * every suffix of a path named on the command line, so a data directory under a dot-folder
 * (`~/.polvo/...`) would exclude the folder itself and find nothing; `.` is excluded the same way.
 */
async function grepAs(core: WsCore, place: Place, q: string, want: number, runAs: RunAs): Promise<{ hits: RawHit[]; partial: boolean }> {
  const { dir, rel, seen } = place;
  const start = rel ? path.join(dir, rel) : dir;
  const prefix = rel ? `${rel}/` : "";
  const names = seen
    .filter((s) => (s.type === "f" || s.type === "d") && s.rel.startsWith(prefix) && !s.rel.slice(prefix.length).includes("/"))
    .map((s) => s.rel.slice(prefix.length))
    .filter((n) => n && !n.startsWith("."))
    .sort();
  // Batches of names, each well inside the argument limit.
  const batches: string[][] = [];
  let bytes = Infinity;
  for (const n of names) {
    const b = Buffer.byteLength(n) + 1;
    if (bytes + b > GREP_ARG_BYTES) {
      batches.push([]);
      bytes = 0;
    }
    batches.at(-1)!.push(n);
    bytes += b;
  }
  const deadline = Date.now() + MEMORY_FILES_TIMEOUT_MS;
  const hits: RawHit[] = [];
  // A walk a bound stopped may not have named every file.
  let partial = place.partial;
  for (const batch of batches) {
    const timeoutMs = deadline - Date.now();
    if (timeoutMs <= 0) return { hits, partial: true };
    const res = await exec(
      "/usr/bin/grep",
      [
        "-r",
        // With one name given, grep would print no file name.
        "-H",
        "-n",
        "-I",
        "-F",
        "-i",
        "-Z",
        "--no-messages",
        `--max-count=${SEARCH_HITS_PER_FILE}`,
        "--exclude=.*",
        "--exclude-dir=.*",
        "-e",
        q,
        "--",
        ...batch,
      ],
      {
        // In the folder searched, which the walk found inside the root; the names are relative to it.
        cwd: start,
        env: { PATH: SAFE_PATH, LC_ALL: "C", HOME: "/nonexistent" },
        runAs,
        launcher: core.launcher,
        timeoutMs,
        maxOutputBytes: SEARCH_MAX_OUTPUT,
      },
    );
    // 0: hits, 1: none, 2: an error somewhere (an unreadable file); what was found still counts.
    partial ||= res.overflow || res.code === 2 || res.code === -1;
    // Record by record: a name runs to its NUL (it may hold a newline), its line to the next newline.
    const out = res.stdout;
    for (let pos = 0; pos < out.length; ) {
      const nul = out.indexOf("\0", pos);
      const end = nul < 0 ? -1 : out.indexOf("\n", nul);
      // None left, or the last one cut by the output cap.
      if (end < 0) break;
      const file = out.slice(pos, nul);
      const rest = out.slice(nul + 1, end);
      pos = end + 1;
      const colon = rest.indexOf(":");
      const line = Number(rest.slice(0, colon));
      if (colon < 0 || !Number.isInteger(line) || !file || file.startsWith("/")) continue;
      hits.push({ rel: `${prefix}${file}`, line, text: rest.slice(colon + 1) });
      if (hits.length >= want) return { hits, partial };
    }
  }
  return { hits, partial };
}

/** The search by the host: the walk's regular files under `rel`, each read with O_NOFOLLOW. */
async function grepDirect(core: WsCore, place: Place, q: string, want: number): Promise<{ hits: RawHit[]; partial: boolean }> {
  const { dir, rel, seen, partial } = place;
  const deadline = Date.now() + MEMORY_FILES_TIMEOUT_MS;
  const prefix = rel ? `${rel}/` : "";
  const needle = q.toLowerCase();
  const hits: RawHit[] = [];
  let bytes = 0;
  for (const s of seen) {
    if (s.type !== "f" || !s.rel.startsWith(prefix) || !shown(core, s.rel)) continue;
    if (Date.now() > deadline || bytes > SEARCH_MAX_BYTES) return { hits, partial: true };
    const buf = await headDirect(path.join(dir, s.rel), MEMORY_FILE_MAX_BYTES);
    if (!buf || isBinary(buf)) continue;
    bytes += buf.length;
    let inFile = 0;
    const lines = buf.toString("utf8").split("\n");
    for (let n = 0; n < lines.length && inFile < SEARCH_HITS_PER_FILE; n++) {
      if (!lines[n]!.toLowerCase().includes(needle)) continue;
      hits.push({ rel: s.rel, line: n + 1, text: lines[n]!.replace(/\r$/, "") });
      inFile++;
      if (hits.length >= want) return { hits, partial };
    }
  }
  return { hits, partial };
}
