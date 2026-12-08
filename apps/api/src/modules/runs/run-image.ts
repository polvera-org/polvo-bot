// A picture an agent read, found in its run's folders for the chat to show (`GET
// /api/runs/:id/image`). Only a path the run read as a picture, and got, is served
// (`picturesRead`): the route is no way to browse the run's folders. The folders are
// agent-writable and the agent runs while we read, so:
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

import { runImageType, type RunEvent, type RunImageType, type StepKind } from "@polvo/shared";

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** The file a call names, as the chat reads it (`pathOf` in `apps/web/src/routes/chat/toolRows.ts`). */
function pathIn(input: unknown): string {
  const o = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  return text(o.file_path) || text(o.path) || text(o.notebook_path);
}

/**
 * The paths a run read as pictures and got, exactly as the chat names them, so it serves what the
 * chat draws and nothing else: a call of kind `read` (for a run stored before kinds, a harness tool
 * named "Read", as the chat's `legacyKind`) whose input names a picture, finished with `ok`. A
 * `tool.updated` replaces the kind or the input, as it does on screen; a call started again under
 * the same id starts over.
 */
export function picturesRead(events: readonly RunEvent[]): Set<string> {
  const calls = new Map<string, { kind: StepKind; input: unknown; ok: boolean | null }>();
  for (const e of events) {
    if (e.type === "tool.started") {
      const legacy: StepKind = e.origin === "harness" && e.name.toLowerCase() === "read" ? "read" : "other";
      calls.set(e.toolCallId, { kind: e.kind ?? legacy, input: e.input, ok: null });
    } else if (e.type === "tool.updated") {
      const c = calls.get(e.toolCallId);
      if (c) calls.set(e.toolCallId, { ...c, kind: e.kind ?? c.kind, input: e.input !== undefined ? e.input : c.input });
    } else if (e.type === "tool.finished") {
      const c = calls.get(e.toolCallId);
      if (c) calls.set(e.toolCallId, { ...c, ok: e.ok });
    }
  }
  const out = new Set<string>();
  for (const c of calls.values()) {
    const p = c.kind === "read" && c.ok === true ? pathIn(c.input) : "";
    if (p && runImageType(p)) out.add(p);
  }
  return out;
}

export interface RunImage {
  fh: FileHandle;
  mime: RunImageType;
  size: number;
  /** Changes when the file does: size and modification time. */
  etag: string;
}

const FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_NOCTTY;

/** True when `target` is inside `root` (not `root` itself). */
function inside(root: string, target: string): boolean {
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

export interface OpenRunImageOptions {
  /** Where the system names an open file (tests). Default: Linux's `/proc/self/fd/<fd>`. */
  fdPath?: (fd: number) => string;
}

/**
 * The picture `asked` names, opened, or null when it is none the chat may see: not a picture type,
 * not a plain file (a folder, a pipe, a device), or not inside any of the run's folders (`roots`;
 * a relative path is from `cwd`, the run's own folder) once opened. The caller closes `fh` and
 * checks the size.
 */
export async function openRunImage(
  roots: readonly string[],
  cwd: string,
  asked: string,
  o: OpenRunImageOptions = {},
): Promise<RunImage | null> {
  const mime = runImageType(asked);
  if (!mime) return null;
  const target = path.resolve(cwd, asked);
  const trusted = (await Promise.all(roots.map(trustedRoot))).filter((r): r is string => r !== null);
  if (!trusted.some((r) => inside(r, target)) && !roots.some((r) => inside(r, target))) return null;
  let fh: FileHandle;
  try {
    fh = await open(target, FLAGS);
  } catch {
    return null; // ignore: missing, or a final link (O_NOFOLLOW)
  }
  let found: RunImage | null = null;
  try {
    const s = await fh.stat();
    if (s.isFile()) {
      const fdPath = o.fdPath ?? ((fd: number) => `/proc/self/fd/${fd}`);
      const at = await readlink(fdPath(fh.fd)).catch(() => null); // ignore: cannot say, so refused
      if (at && path.isAbsolute(at) && trusted.some((r) => inside(r, at)))
        found = { fh, mime, size: s.size, etag: `"${s.size.toString(36)}-${Math.trunc(s.mtimeMs).toString(36)}"` };
    }
  } catch {
    found = null; // ignore: an open file we cannot read the facts of is not served
  } finally {
    if (!found) await fh.close().catch(() => undefined); // ignore: closing only tidies
  }
  return found;
}
