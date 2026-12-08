// A picture an agent read, found in its run's folders for the chat to show (`GET
// /api/runs/:id/image`). The folders are agent-writable and the agent runs while we read, so:
// - the file is opened without blocking (a named pipe never hangs the API's file threads) and
//   without following a final link;
// - where it landed is checked after the open, on the open file itself: a folder swapped for a
//   link between any check and the open still cannot reach outside the run's folders.
// A hard link to a file the agent could already read is served: it gives the owner nothing the
// agent did not have.
import { constants } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { open, readlink, realpath, stat } from "node:fs/promises";
import path from "node:path";

import { runImageType, type RunImageType } from "@polvo/shared";

export interface RunImage {
  fh: FileHandle;
  mime: RunImageType;
  size: number;
  /** Changes when the file does: size and modification time. */
  etag: string;
}

const FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** True when `target` is inside `root` (not `root` itself). */
function inside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

const real = (p: string): Promise<string | null> => realpath(p).catch(() => null); // ignore: gone

/**
 * Where an open file really is, from the file itself where the system says (Linux
 * `/proc/self/fd`); else the real path of `target`, trusted only when it is the same file
 * (device and inode) as the one open.
 */
async function whereOpen(fh: FileHandle, target: string, opened: { dev: number; ino: number }): Promise<string | null> {
  const viaFd = await readlink(`/proc/self/fd/${fh.fd}`).catch(() => null); // ignore: no procfs here
  if (viaFd && path.isAbsolute(viaFd)) return viaFd;
  const named = await real(target);
  if (!named) return null;
  const s = await stat(named).catch(() => null); // ignore: gone since
  return s && s.dev === opened.dev && s.ino === opened.ino ? named : null;
}

/**
 * The picture `asked` names, opened, or null when it is none the chat may see: not a picture type,
 * not a plain file (a folder, a pipe, a device), or not inside any of the run's folders (`roots`;
 * a relative path is from `cwd`, the run's own folder) once opened. The caller closes `fh` and
 * checks the size.
 */
export async function openRunImage(roots: readonly string[], cwd: string, asked: string): Promise<RunImage | null> {
  const mime = runImageType(asked);
  if (!mime) return null;
  const target = path.resolve(cwd, asked);
  const realRoots = (await Promise.all(roots.map(real))).filter((r): r is string => r !== null);
  if (!realRoots.some((r) => inside(r, target)) && !roots.some((r) => inside(r, target))) return null;
  let fh: FileHandle;
  try {
    fh = await open(target, FLAGS);
  } catch {
    return null; // ignore: missing, or a final link (O_NOFOLLOW)
  }
  const s = await fh.stat();
  const at = s.isFile() ? await whereOpen(fh, target, s) : null;
  if (!at || !realRoots.some((r) => inside(r, at))) {
    await fh.close();
    return null;
  }
  return { fh, mime, size: s.size, etag: `"${s.size.toString(36)}-${Math.trunc(s.mtimeMs).toString(36)}"` };
}
