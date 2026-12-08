// A picture an agent read, found in its run's folders for the chat to show (`GET
// /api/runs/:id/image`). The folders are agent-writable, so the file is opened as attachments
// are: read-only, a symbolic link anywhere on the way refused (`openReadSafe`).
import type { FileHandle } from "node:fs/promises";
import { realpath } from "node:fs/promises";
import path from "node:path";

import { openReadSafe } from "@polvo/pages";
import { runImageType, type RunImageType } from "@polvo/shared";

export interface RunImage {
  fh: FileHandle;
  mime: RunImageType;
  size: number;
}

/** `rel` when `target` is inside `root` (not `root` itself), else null. */
function inside(root: string, target: string): string | null {
  const rel = path.relative(root, target);
  if (rel === "" || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join("/");
}

/** A folder as written and, when it differs, as the disk names it: a harness may report either. */
async function namesOf(root: string): Promise<string[]> {
  const real = await realpath(root).catch(() => root); // ignore: a folder gone has no picture to find
  return real === root ? [root] : [root, real];
}

/**
 * The picture `asked` names, opened, or null when it is none the chat may see: not a picture type,
 * outside every folder of the run (`roots`; a relative path is from `cwd`, the run's own folder),
 * through a link, missing, or not a file. The caller closes `fh` and checks the size.
 */
export async function openRunImage(roots: readonly string[], cwd: string, asked: string): Promise<RunImage | null> {
  const mime = runImageType(asked);
  if (!mime) return null;
  const target = path.resolve(cwd, asked);
  for (const root of roots) {
    for (const name of await namesOf(root)) {
      const rel = inside(name, target);
      if (rel === null) continue;
      let fh: FileHandle;
      try {
        fh = await openReadSafe(name, rel);
      } catch {
        continue; // ignore: a link, or not there
      }
      const s = await fh.stat();
      if (!s.isFile()) {
        await fh.close();
        continue;
      }
      return { fh, mime, size: s.size };
    }
  }
  return null;
}
