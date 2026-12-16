// A file in one of a run's folders, opened by the host for the chat (#343's picture route, #717's
// delivered files). The folders are agent-writable and the agent runs while we read, so:
// - a run folder is trusted by its parent's real path and its own name, never by resolving the
//   folder itself: an agent that renames its folder away and puts a link in its place (another
//   space's checkout) is refused. No run folder is ever made as a link, so none is lost.
// - the file is opened without blocking (a named pipe never hangs the API's file threads), without
//   following a final link and without taking a terminal;
// - where it landed is checked after the open, on the open file itself (`/proc/self/fd`): a folder
//   swapped for a link between any check and the open still cannot reach outside the run's
//   folders. Where the system cannot say (no procfs), nothing is served.
// A hard link to a file the agent could already read is served: it gives the owner nothing the
// agent did not have. That relies on `fs.protected_hardlinks=1` (the host default), which stops the
// agent hard-linking a file it cannot read.
import { constants } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { lstat, open, readlink, realpath } from "node:fs/promises";
import path from "node:path";

export interface RunFile {
  fh: FileHandle;
  size: number;
  mtimeMs: number;
  /** Where the open file is, by the system's word. */
  at: string;
  /** Which of the given roots it landed in (its index), and that root as trusted. */
  rootIndex: number;
  root: string;
}

/**
 * Why a file was not opened: `outside` (not inside any run folder, before or after the open),
 * `link` (the name is a link), `missing`, `not_a_file` (a folder, a pipe, a device), `unreadable`
 * (the host may not read it: under users isolation a file only the run user may read).
 */
export type RunFileRefusal = "outside" | "link" | "missing" | "not_a_file" | "unreadable";

export interface OpenRunFileOptions {
  /** Where the system names an open file (tests). Default: Linux's `/proc/self/fd/<fd>`. */
  fdPath?: (fd: number) => string;
}

const FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_NOCTTY;

/** True when `target` is inside `root` (not `root` itself). */
export function inside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * A run folder as it may be trusted: its parent's real path and its own name, when it is a real
 * folder there (not a link). Null otherwise.
 */
async function trustedRoot(root: string): Promise<string | null> {
  const parent = await realpath(path.dirname(root)).catch(() => null); // ignore: gone
  if (!parent) return null;
  const full = path.join(parent, path.basename(root));
  const st = await lstat(full).catch(() => null); // ignore: gone
  return st?.isDirectory() ? full : null;
}

const code = (err: unknown) => (err as NodeJS.ErrnoException | null)?.code;

/**
 * The file `asked` names, opened, when it is a plain file inside one of `roots` once opened; a
 * relative path is from `cwd`. Otherwise why not. The caller closes `fh`.
 */
export async function openRunFile(
  roots: readonly string[],
  cwd: string,
  asked: string,
  o: OpenRunFileOptions = {},
): Promise<{ ok: true; file: RunFile } | { ok: false; reason: RunFileRefusal }> {
  const target = path.resolve(cwd, asked);
  const trusted = await Promise.all(roots.map(trustedRoot));
  if (!trusted.some((r) => r !== null && inside(r, target)) && !roots.some((r) => inside(r, target)))
    return { ok: false, reason: "outside" };
  let fh: FileHandle;
  try {
    fh = await open(target, FLAGS);
  } catch (err) {
    const c = code(err);
    if (c === "ELOOP") return { ok: false, reason: "link" };
    if (c === "EACCES" || c === "EPERM") return { ok: false, reason: "unreadable" };
    if (c === "ENXIO") return { ok: false, reason: "not_a_file" };
    return { ok: false, reason: "missing" };
  }
  let answer: { ok: true; file: RunFile } | { ok: false; reason: RunFileRefusal } = { ok: false, reason: "not_a_file" };
  try {
    const s = await fh.stat();
    if (s.isFile()) {
      const fdPath = o.fdPath ?? ((fd: number) => `/proc/self/fd/${fd}`);
      const at = await readlink(fdPath(fh.fd)).catch(() => null); // ignore: cannot say, so refused
      const rootIndex = at && path.isAbsolute(at) ? trusted.findIndex((r) => r !== null && inside(r, at)) : -1;
      answer =
        rootIndex >= 0
          ? { ok: true, file: { fh, size: s.size, mtimeMs: s.mtimeMs, at: at!, rootIndex, root: trusted[rootIndex]! } }
          : { ok: false, reason: "outside" };
    }
  } catch {
    answer = { ok: false, reason: "unreadable" }; // ignore: an open file we cannot read the facts of is not served
  } finally {
    if (!answer.ok) await fh.close().catch(() => undefined); // ignore: closing only tidies
  }
  return answer;
}
