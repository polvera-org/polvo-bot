// Opens a file under a folder an agent can write to, refusing a symbolic link anywhere on the way.
// Node has no `openat`: every existing folder on the way is `lstat`ed and must be a real folder, and
// the file is opened with `O_NOFOLLOW`. `root` itself is trusted.
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

const errno = (err: unknown): string | undefined =>
  typeof err === "object" && err !== null ? (err as { code?: string }).code : undefined;

/** The segments of a relative path; throws on an absolute path, `.`, `..`, an empty segment or a control character. */
function safeSegments(rel: string): string[] {
  if (rel === "" || isAbsolute(rel)) throw new Error("path must be relative");
  const parts = rel.split("/");
  for (const p of parts) {
    // eslint-disable-next-line no-control-regex
    if (p === "" || p === "." || p === ".." || /[\u0000-\u001f\u007f\\]/.test(p)) throw new Error("path has an invalid segment");
  }
  return parts;
}

/** `root/rel` opened read-only; throws when a folder on the way or the file itself is a link. */
export async function openReadSafe(root: string, rel: string): Promise<FileHandle> {
  const parts = safeSegments(rel);
  let cur = root;
  for (const part of parts.slice(0, -1)) {
    cur = join(cur, part);
    let st;
    try {
      st = await lstat(cur);
    } catch (err) {
      if (errno(err) === "ENOENT") break;
      throw err;
    }
    if (st.isSymbolicLink()) throw new Error("refusing to follow a symlink");
    if (!st.isDirectory()) throw new Error("path component is not a directory");
  }
  return open(join(root, ...parts), constants.O_RDONLY | constants.O_NOFOLLOW);
}
