// An agent's daily memory log (#679): `log/YYYY-MM-DD.md` in its memory folder, one file per day,
// what it did and found. `MEMORY.md` keeps what lasts; the log keeps what happened. A run that
// starts a fresh conversation is given the log's last lines (`readMemoryLog`), and its file list
// counts the daily files in one line instead of listing them (`memoryLogDate`).
//
// The path rules are memory-files.ts's: only `log/` is walked, and only when it is a real folder
// (not a link) on the memory folder's file system; it is walked without following a link and
// without leaving its file system (`walk`, as the run user when there is one), dot-names and
// sensitive paths are never read, and only a regular file the walk saw is read: as the run user with `tail`,
// so a file swapped in after the walk yields only what that user could read itself; without a run
// user the host opens it with O_NOFOLLOW, regular files only, at its own real path.
import { constants as fsc } from "node:fs";
import { lstat, open, realpath, stat } from "node:fs/promises";
import path from "node:path";

import { isErrno } from "@polvo/base/node";

import type { WsCore } from "./core.js";
import { MEMORY_FILES_TIMEOUT_MS, shown, walk } from "./memory-files.js";
import { realDir } from "./paths.js";
import { exec, SAFE_PATH, type RunAs } from "./proc.js";

/** The daily log's folder in an agent's memory folder. */
export const MEMORY_LOG_DIR = "log";
/** Lines of the log a fresh conversation is given at most. */
export const MEMORY_LOG_TAIL_LINES = 15;
/** Daily files read at most for those lines, newest first. */
export const MEMORY_LOG_MAX_FILES = 15;
/** The longest log line given; the rest is cut and marked. */
export const MEMORY_LOG_LINE_CHARS = 500;
/** Bytes read from the end of one daily file at most. */
export const MEMORY_LOG_READ_BYTES = 32 * 1024;
/** Said after a line cut at MEMORY_LOG_LINE_CHARS. */
export const MEMORY_LOG_CUT_MARK = " [cut]";

const DAY_RE = /^log\/(\d{4})-(\d{2})-(\d{2})\.md$/;

/**
 * The day of a daily log file, from its path relative to the memory folder: `log/2026-12-15.md` is
 * `2026-12-15`. Null for anything else, a date that does not exist (`2026-02-30`) included.
 */
export function memoryLogDate(rel: string): string | null {
  const m = DAY_RE.exec(rel);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const at = new Date(Date.UTC(y, mo - 1, d));
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== d) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

export interface MemoryLogLine {
  /** The day of the file the line is in, `YYYY-MM-DD`. */
  date: string;
  /** The line as written, at most MEMORY_LOG_LINE_CHARS and the cut mark. */
  text: string;
}

export interface ReadLogInput {
  /** The agent's memory folder (from `ensureMemory`). */
  dir: string;
  /** The space's run user; null without isolation (development). */
  runAs: RunAs | null;
  /** Default MEMORY_LOG_TAIL_LINES. */
  maxLines?: number;
  /**
   * Masks each file's text as read, whole, before it is split into lines and a line is cut (the
   * engine's redactor): a secret that spans lines, such as a PEM key, is masked whole, and a cut
   * cannot leave part of a token unmasked. It should keep line breaks.
   */
  mask?: (text: string) => string;
  /** The time now, for which days are in the future; default the host's clock. */
  now?: Date;
}

/** The last `bound` bytes of `file` as the run user; null when that user cannot read it. */
async function tailAs(core: WsCore, file: string, bound: number, runAs: RunAs): Promise<Buffer | null> {
  const res = await exec("/usr/bin/tail", ["-c", String(bound), "--", file], {
    // From /: the child never starts in a folder of the host's.
    cwd: "/",
    env: { PATH: SAFE_PATH, LC_ALL: "C", HOME: "/nonexistent" },
    runAs,
    launcher: core.launcher,
    // A file swapped for a FIFO after the walk would hold the read open.
    timeoutMs: MEMORY_FILES_TIMEOUT_MS,
    maxOutputBytes: bound,
  });
  if (res.code !== 0) {
    core.log.warn({ file, code: res.code, stderr: res.stderr.slice(0, 300) }, "memory log unreadable");
    return null;
  }
  return res.raw;
}

/**
 * The last `bound` bytes of `file` as the host: no link, regular file only, still the file at its
 * own real path (as memory-files.ts's `headDirect`: development only, a race narrowed, not closed).
 */
async function tailDirect(file: string, bound: number): Promise<Buffer | null> {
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
    // ignore: a path that went away since the open is not read
    const real = await realpath(file).catch(() => null);
    // ignore: gone since the realpath
    const now = real === file ? await stat(file).catch(() => null) : null;
    if (!now || now.ino !== st.ino || now.dev !== st.dev) return null;
    const from = Math.max(0, st.size - bound);
    const buf = Buffer.alloc(Math.min(bound, st.size));
    let n = 0;
    while (n < buf.length) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, from + n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    return buf.subarray(0, n);
  } finally {
    await fh.close();
  }
}

/** One line cut to MEMORY_LOG_LINE_CHARS, never inside a UTF-16 pair, with the mark. */
function cutLine(line: string): string {
  if (line.length <= MEMORY_LOG_LINE_CHARS) return line;
  let end = MEMORY_LOG_LINE_CHARS;
  const last = line.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return `${line.slice(0, end)}${MEMORY_LOG_CUT_MARK}`;
}

/**
 * The non-blank lines of a file's last bytes, after `mask` saw their whole text. `cut`: the read
 * began inside the file, so its first line is a part of one and is dropped (and a read with no line
 * break holds no whole line).
 */
function linesOf(buf: Buffer, cut: boolean, mask: ((text: string) => string) | undefined): string[] {
  let text = buf.toString("utf8");
  if (cut) {
    const nl = text.indexOf("\n");
    text = nl === -1 ? "" : text.slice(nl + 1);
  }
  if (mask) text = mask(text);
  return text
    .split("\n")
    .map((l) => l.replace(/\r$/, ""))
    .filter((l) => l.trim() !== "");
}

/** `YYYY-MM-DD` of the day after `now`, in UTC: a daily file named later than that is a typo. */
function latestDay(now: Date): string {
  return new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/**
 * `log/` in the real memory folder `real`, when it is a real folder (not a link) on the same file
 * system; null otherwise (missing included).
 */
async function logDirOf(core: WsCore, real: string): Promise<string | null> {
  if (!shown(core, MEMORY_LOG_DIR)) return null;
  const dir = path.join(real, MEMORY_LOG_DIR);
  // lstat looks at the entry only, never at what a link points to.
  const st = await lstat(dir).catch((err: unknown) => {
    if (isErrno(err, "ENOENT", "ENOTDIR")) return null;
    throw err;
  });
  if (!st?.isDirectory()) return null;
  return st.dev === (await lstat(real)).dev ? dir : null;
}

/**
 * The last lines of an agent's daily memory log: the last `maxLines` non-blank lines of the newest
 * daily file, filled from the days before it when that one has fewer, oldest first, each with its
 * file's day. Reads at most MEMORY_LOG_MAX_FILES files and MEMORY_LOG_READ_BYTES of each, from its
 * end; a line is cut at MEMORY_LOG_LINE_CHARS. Only regular files named `log/YYYY-MM-DD.md` for a
 * real date count, and not one later than tomorrow (a typo there would stay the newest forever);
 * anything else in `log/` is left alone. With `mask`, each file's text is masked whole before its
 * lines are taken and cut. Empty when there is no log, or no line.
 */
export async function readMemoryLog(core: WsCore, o: ReadLogInput): Promise<MemoryLogLine[]> {
  const want = o.maxLines ?? MEMORY_LOG_TAIL_LINES;
  if (!Number.isInteger(want) || want < 1) return [];
  const real = await realDir(o.dir, await core.dataDir(), "memory dir");
  const logDir = await logDirOf(core, real);
  if (!logDir) return [];
  const w = await walk(core, logDir, o.runAs);
  if (w.partial)
    core.log.warn({ dir: logDir, capped: w.capped, unreadable: w.unreadable }, "memory log walk stopped early; some days may be missed");
  const latest = latestDay(o.now ?? new Date());
  const days = w.seen
    .map((s) => ({ ...s, rel: `${MEMORY_LOG_DIR}/${s.rel}` }))
    .filter((s) => s.type === "f" && s.bytes > 0 && shown(core, s.rel))
    .map((s) => ({ rel: s.rel, date: memoryLogDate(s.rel) }))
    .filter((d): d is { rel: string; date: string } => d.date !== null && d.date <= latest)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .slice(0, MEMORY_LOG_MAX_FILES);
  // Newest day first; within a day, its last lines. Reversed into reading order at the end.
  const newestFirst: MemoryLogLine[][] = [];
  let have = 0;
  const bound = MEMORY_LOG_READ_BYTES + 1;
  for (const d of days) {
    if (have >= want) break;
    const file = path.join(real, d.rel);
    const got = o.runAs ? await tailAs(core, file, bound, o.runAs) : await tailDirect(file, bound);
    // A NUL anywhere in what was read: binary, skipped.
    if (!got?.length || got.includes(0)) continue;
    // As many bytes as asked: the file is longer than what was read (or exactly that long).
    const lines = linesOf(got, got.length === bound, o.mask);
    const take = lines.slice(Math.max(0, lines.length - (want - have)));
    if (!take.length) continue;
    newestFirst.push(take.map((text) => ({ date: d.date, text: cutLine(text) })));
    have += take.length;
  }
  return newestFirst.reverse().flat();
}
