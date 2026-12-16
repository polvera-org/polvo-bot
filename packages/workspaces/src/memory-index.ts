// The index an agent keeps in its memory folder (`MEMORY.md`, agent memory design 2.5 and 2.7): its
// head, capped by lines and bytes and cut on a line, read as the run user, never as the host.
// Split from memory.ts; `createMemoryOps` exposes it as `readMemoryIndex`.
import { constants as fsc } from "node:fs";
import { lstat, open } from "node:fs/promises";
import path from "node:path";

import { isErrno } from "@polvo/base/node";

import type { WsCore } from "./core.js";
import { WorkspaceError } from "./errors.js";
import { realDir } from "./paths.js";
import { exec, SAFE_PATH, type RunAs } from "./proc.js";

export const MEMORY_INDEX_FILE = "MEMORY.md";
export const MEMORY_INDEX_MAX_LINES = 500;
export const MEMORY_INDEX_MAX_BYTES = 70 * 1024;
/**
 * The shared knowledge folder of a space (agent memory design 3.1): beside the agents' folders in
 * the memory root. Never an agent slug: slugs match `SLUG_RE`, which has no `_`.
 */
export const SHARED_DIR = "_shared";
/** The hub of the shared folder, injected beside `MEMORY.md` (design 3.1, decision 7). */
export const SHARED_INDEX_FILE = "INDEX.md";
export const SHARED_INDEX_MAX_LINES = 200;
export const SHARED_INDEX_MAX_BYTES = 20 * 1024;
/** Read past the byte cap up to here, only to count the file's lines; a bigger file reports bytes. */
const COUNT_BYTES = 256 * 1024;
const READ_TIMEOUT_MS = 10_000;

export interface MemoryIndex {
  /** The head of the file: whole lines, never more than the caps. */
  text: string;
  /** The file goes on past `text`. */
  truncated: boolean;
  /** Lines in the whole file, or null when it is too big to count cheaply (see `totalBytes`). */
  totalLines: number | null;
  totalBytes: number;
}

export interface ReadIndexInput {
  /** The agent's memory folder, or the space's shared one (both from `ensureMemory`). */
  dir: string;
  /** The space's run user; null without isolation (development). */
  runAs: RunAs | null;
  /** A plain file name in `dir`. Default `MEMORY.md`. */
  file?: string;
  /** Default 500. */
  maxLines?: number;
  /** Default 70 KB. */
  maxBytes?: number;
}

function capsOf(o: ReadIndexInput): { name: string; maxLines: number; maxBytes: number } {
  const name = o.file ?? MEMORY_INDEX_FILE;
  if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\\"))
    throw new WorkspaceError("config", "index file must be a plain file name");
  const maxLines = o.maxLines ?? MEMORY_INDEX_MAX_LINES;
  const maxBytes = o.maxBytes ?? MEMORY_INDEX_MAX_BYTES;
  if (!Number.isInteger(maxLines) || maxLines < 1 || !Number.isInteger(maxBytes) || maxBytes < 1)
    throw new WorkspaceError("config", "index caps must be positive integers");
  return { name, maxLines, maxBytes };
}

/** `\n`-separated lines; a last line without its newline counts. */
function countLines(buf: Buffer): number {
  if (!buf.length) return 0;
  let n = 0;
  for (let i = buf.indexOf(10); i !== -1; i = buf.indexOf(10, i + 1)) n++;
  return buf[buf.length - 1] === 10 ? n : n + 1;
}

/**
 * Where the head of `buf` ends: after the `maxLines`-th line or the last whole line within
 * `maxBytes`, whichever is first. One line longer than `maxBytes` is cut at a UTF-8 character.
 */
function cutAt(buf: Buffer, complete: boolean, maxLines: number, maxBytes: number): number {
  const limit = Math.min(buf.length, maxBytes);
  let lines = 0;
  let lastNl = -1;
  for (let i = buf.indexOf(10); i !== -1 && i < limit; i = buf.indexOf(10, i + 1)) {
    lastNl = i;
    if (++lines === maxLines) return i + 1;
  }
  if (complete && buf.length <= maxBytes) return buf.length;
  if (lastNl !== -1) return lastNl + 1;
  let cut = limit;
  while (cut > 0 && ((buf[cut] ?? 0) & 0xc0) === 0x80) cut--;
  return cut;
}

/** Up to `bound` bytes of `file`, as the run user; null when that user cannot read it. */
async function headAs(
  core: WsCore,
  file: string,
  bound: number,
  runAs: RunAs,
): Promise<Buffer | null> {
  const res = await exec("/usr/bin/head", ["-c", String(bound), "--", file], {
    // From /: the child never starts in a folder of the host's.
    cwd: "/",
    env: { PATH: SAFE_PATH, LC_ALL: "C", HOME: "/nonexistent" },
    runAs,
    launcher: core.launcher,
    // A file swapped for a FIFO after the lstat would hold the read open.
    timeoutMs: READ_TIMEOUT_MS,
    maxOutputBytes: bound,
  });
  if (res.code !== 0) {
    core.log.warn(
      { file, code: res.code, stderr: res.stderr.slice(0, 300) },
      "memory index unreadable",
    );
    return null;
  }
  return res.raw;
}

/** Up to `bound` bytes of `file` as the host, which here is the agent's own user: no link, regular file only. */
async function headDirect(file: string, bound: number): Promise<Buffer | null> {
  let fh;
  try {
    fh = await open(file, fsc.O_RDONLY | fsc.O_NOFOLLOW | fsc.O_NONBLOCK);
  } catch (err) {
    if (isErrno(err, "ENOENT", "ENOTDIR", "ELOOP", "EACCES")) return null;
    throw err;
  }
  try {
    if (!(await fh.stat()).isFile()) return null;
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

/**
 * The head of an index file an agent keeps in its memory folder (`MEMORY.md` by default): the
 * first `maxLines` lines or `maxBytes` bytes, whichever is first, cut on a line. Read as `runAs`,
 * never as the host, so a link to a host file yields nothing the agent could not read itself;
 * without a run user read directly, refusing links. Null for a missing, empty or whitespace-only
 * file, a link, or anything but a regular file. Reads at most 256 KB (or the cap and one byte,
 * when that is more): enough to count a file's lines; past that, `totalLines` is null.
 */
export async function readMemoryIndex(
  core: WsCore,
  o: ReadIndexInput,
): Promise<MemoryIndex | null> {
  const { name, maxLines, maxBytes } = capsOf(o);
  const real = await realDir(o.dir, await core.dataDir(), "memory dir");
  const file = path.join(real, name);
  // lstat looks at the entry only, never at what a link points to.
  const st = await lstat(file).catch((err: unknown) => {
    if (isErrno(err, "ENOENT", "ENOTDIR")) return null;
    throw err;
  });
  if (!st || !st.isFile() || st.size === 0) return null;
  const bound = Math.max(maxBytes + 1, COUNT_BYTES);
  const buf = o.runAs ? await headAs(core, file, bound, o.runAs) : await headDirect(file, bound);
  if (!buf?.length) return null;
  const complete = buf.length < bound;
  const cut = cutAt(buf, complete, maxLines, maxBytes);
  const text = buf.subarray(0, cut).toString("utf8");
  if (!text.trim()) return null;
  return {
    text,
    truncated: !(complete && cut === buf.length),
    totalLines: complete ? countLines(buf) : null,
    totalBytes: complete ? buf.length : Math.max(st.size, buf.length),
  };
}

/** Where `readMemoryIndex` cuts a file that goes on past what loads (`memoryIndexCut`). */
export interface MemoryIndexCut {
  /** Whole lines that load: 0 when the first line is longer than the byte cap. */
  loadedLines: number;
  loadedBytes: number;
  /** Which cap cut it: the line cap, or the byte cap (cut back to a whole line). */
  by: "lines" | "bytes";
  /** Lines in the whole file, or null when `head` is not all of it. */
  totalLines: number | null;
  totalBytes: number;
}

/**
 * The cut `readMemoryIndex` makes, for a caller that already holds the file's head: pure, no read.
 * `head` is the file's first bytes (all of them, or at least `maxBytes + 1`), `totalBytes` its
 * size. Null when the whole file loads.
 */
export function memoryIndexCut(
  head: Buffer,
  totalBytes: number,
  maxLines = MEMORY_INDEX_MAX_LINES,
  maxBytes = MEMORY_INDEX_MAX_BYTES,
): MemoryIndexCut | null {
  const complete = head.length >= totalBytes;
  const cut = cutAt(head, complete, maxLines, maxBytes);
  if (complete && cut === head.length) return null;
  // Whole lines only: one line longer than `maxBytes` loads cut inside it, which is no whole line.
  let loadedLines = 0;
  for (let i = head.indexOf(10); i !== -1 && i < cut; i = head.indexOf(10, i + 1)) loadedLines++;
  return {
    loadedLines,
    loadedBytes: cut,
    by: loadedLines >= maxLines && head[cut - 1] === 10 ? "lines" : "bytes",
    totalLines: complete ? countLines(head) : null,
    totalBytes: Math.max(totalBytes, head.length),
  };
}
