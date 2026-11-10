/**
 * Reading a build output from an agent's checkout (architecture 13.1 step 2). The host packs
 * the directory itself: it walks the tree with `lstat`, accepts regular files and directories
 * only, refuses symlinks and anything else, and never follows a link out of the directory.
 *
 * The checkout belongs to the agent and could change while it is read. Each file is opened
 * with `O_NOFOLLOW` and its inode compared with the one `lstat` saw, and each directory's real
 * path is checked before and after its files are read, so a swap to a symlink mid-walk is
 * caught. (Node has no `openat`; this narrows the window rather than closing it, and the run
 * that asked is blocked on the tool call meanwhile.)
 */
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";

import { FatalIssue, shown } from "./errors.js";
import { errno, safeSegments } from "./fsafe.js";
import type { DeployLimits } from "./limits.js";
import type { TreeEntry } from "./tar.js";

const fatal = (reason: FatalIssue["issue"]["reason"], message: string, file?: string) =>
  new FatalIssue(file === undefined ? { reason, message } : { reason, message, file });

/**
 * Entries of `base/rel`, depth first, sorted by name. `base` (the checkout) is trusted;
 * every component of `rel` and everything below it must be a real directory or file.
 */
export async function* readDirectory(
  base: string,
  rel: string,
  limits: DeployLimits,
  signal?: AbortSignal,
): AsyncGenerator<TreeEntry, void, undefined> {
  let segments: string[];
  try {
    segments = safeSegments(rel);
  } catch {
    throw fatal("path_invalid", `"${shown(rel)}" is not a path inside the checkout.`);
  }
  const baseReal = await realpath(base);
  let cur = baseReal;
  for (const s of segments) {
    cur = join(cur, s);
    let st;
    try {
      st = await lstat(cur);
    } catch (err) {
      if (errno(err) === "ENOENT") {
        throw fatal(
          "source_missing",
          `There is no build output at ${rel}. Run \`polvo-site build\` in the checkout first.`,
        );
      }
      throw err;
    }
    if (st.isSymbolicLink()) throw fatal("symlink", `${rel} goes through a symbolic link.`);
    if (!st.isDirectory()) throw fatal("source_missing", `${rel} is not a folder.`);
  }
  const root = cur;
  const deadline = Date.now() + limits.elapsedMs;
  let entries = 0;
  let pathBytes = 0;

  async function sameDir(abs: string): Promise<void> {
    if ((await realpath(abs)) !== abs) throw fatal("symlink", `A folder in ${rel} changed into a link while it was read.`);
  }

  async function* walk(dirAbs: string): AsyncGenerator<TreeEntry, void, undefined> {
    await sameDir(dirAbs);
    const names = (await readdir(dirAbs)).sort();
    for (const name of names) {
      if (signal?.aborted) throw fatal("aborted", "Reading the site was cancelled.");
      if (Date.now() > deadline) throw fatal("timeout", "Reading the site took too long.");
      const abs = join(dirAbs, name);
      const path = relative(root, abs).split(sep).join("/");
      if (++entries > limits.maxEntries) throw fatal("too_many_entries", `The site has more than ${limits.maxEntries} files and folders.`);
      pathBytes += Buffer.byteLength(path);
      if (Buffer.byteLength(path) > limits.maxPathBytes) {
        throw fatal("path_too_long", `A path is longer than ${limits.maxPathBytes} bytes: "${shown(path)}".`, shown(path));
      }
      if (pathBytes > limits.maxTotalPathBytes) throw fatal("paths_too_large", "The site's paths are too long in total.");
      const st = await lstat(abs);
      if (st.isSymbolicLink()) throw fatal("symlink", `Symbolic links are not allowed: "${shown(path)}".`, shown(path));
      if (st.isDirectory()) {
        yield { type: "dir", path };
        yield* walk(abs);
        continue;
      }
      if (!st.isFile()) throw fatal("special_file", `"${shown(path)}" is not a regular file.`, shown(path));
      if (st.nlink > 1) throw fatal("hardlink", `"${shown(path)}" is a hard link.`, shown(path));
      if (st.size > limits.maxFileBytes) {
        throw fatal("file_too_large", `"${shown(path)}" is larger than ${limits.maxFileBytes} bytes.`, shown(path));
      }
      const fh = await open(abs, constants.O_RDONLY | constants.O_NOFOLLOW);
      let data: Buffer;
      try {
        const now = await fh.stat();
        if (!now.isFile() || now.ino !== st.ino || now.dev !== st.dev) {
          throw fatal("symlink", `"${shown(path)}" changed while it was read.`, shown(path));
        }
        data = await fh.readFile();
      } finally {
        await fh.close();
      }
      if (data.length > limits.maxFileBytes) {
        throw fatal("file_too_large", `"${shown(path)}" is larger than ${limits.maxFileBytes} bytes.`, shown(path));
      }
      yield { type: "file", path, data };
    }
    await sameDir(dirAbs);
  }

  yield* walk(root);
}
