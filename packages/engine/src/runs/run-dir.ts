// Removing a run's folder at its end. The runDir is the host's (0710), but a harness may make
// folders in it the run user can write (Cursor: its config dir and a HOME per attempt, 2770 or
// 3770). In users mode what the run user creates inside them carries its own umask, and the host
// (no CAP_DAC_OVERRIDE or CAP_FOWNER) cannot empty a folder it cannot write. So the run user
// removes what it made first, as for an untrusted run's HOME, then the host removes the rest.
// The run user only has search (x) on the runDir itself, not read: it could not list it. So the
// host lists it and hands the run user one child folder at a time; the runDir's mode stays 0710.
// Review N1: the host never deletes a child folder recursively by path. Another run of the space
// (the same uid) may still write in it and swap a folder for a link mid-walk. `removeDirectory`
// empties each child without following a link; the runDir itself, which only the host can write,
// then loses its own files with `unlink` and its folders with `rmdir`, never a recursive delete.
import { chown, lstat, mkdir, readdir, rm, rmdir, unlink } from "node:fs/promises";
import path from "node:path";

import type { RunAs } from "@polvo/kernel";

export interface RunDirOps {
  /** `workspaces.removeDirectory`: contents as `runAs`, then the host's own. */
  removeDirectory(o: { path: string; runAs: RunAs | null }): Promise<void>;
  rm(p: string): Promise<void>;
  /** The names of the runDir's child folders, listed by the host (no symlinks, no files). */
  childDirs(p: string): Promise<string[]>;
  /** Told of what could not be removed (a name in the runDir and an error code). */
  left(name: string, code: string): void;
}

const hostChildDirs = async (p: string): Promise<string[]> =>
  (await readdir(p, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);

/** The run's own TMPDIR: `<runDir>/tmp`. */
export const runTmpOf = (runDir: string) => path.join(runDir, "tmp");

/**
 * Users isolation: the run's private TMPDIR, `<runDir>/tmp`, 0700 and owned by the run user. The
 * host makes it fresh in the runDir (its own folder, which the run user cannot write) and chowns
 * only that empty folder; nothing else of /tmp is shared with other spaces or with polvo (review
 * M2). It is a child folder of the runDir, so `removeRunDir` empties it as the run user.
 */
export async function makeRunTmp(
  runDir: string,
  runAs: RunAs,
  ops: {
    mkdir(p: string, mode: number): Promise<void>;
    lstat(p: string): Promise<{ isDirectory(): boolean; isSymbolicLink(): boolean } | null>;
    chown(p: string, uid: number, gid: number): Promise<void>;
  } = {
    // A second attempt of the same run finds it: the run user cannot have replaced it (it cannot
    // write the runDir), and the lstat below still refuses anything but a folder.
    mkdir: async (p, mode) => {
      await mkdir(p, { mode }).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "EEXIST") throw e;
      });
    },
    lstat: (p) => lstat(p).catch(() => null), // ignore: missing reads as null
    chown: (p, uid, gid) => chown(p, uid, gid),
  },
): Promise<string> {
  const tmp = runTmpOf(runDir);
  await ops.mkdir(tmp, 0o700);
  const st = await ops.lstat(tmp);
  if (!st || st.isSymbolicLink() || !st.isDirectory())
    throw new Error("the run's temporary folder is not a folder");
  await ops.chown(tmp, runAs.uid, runAs.gid);
  return tmp;
}

const codeOf = (err: unknown): string => (err as NodeJS.ErrnoException).code ?? "error";

/**
 * The runDir's own entries, one level: files and links with `unlink` (never followed), folders
 * with `rmdir` (only when empty), then the runDir. Safe by path: only the host writes the runDir.
 */
async function removeOwnEntries(runDir: string, left: (name: string, code: string) => void) {
  const entries = await readdir(runDir, { withFileTypes: true }).catch((err: unknown) => {
    if (codeOf(err) !== "ENOENT") left(".", codeOf(err));
    return null;
  });
  if (!entries) return;
  for (const e of entries) {
    const p = path.join(runDir, e.name);
    await (e.isDirectory() ? rmdir(p) : unlink(p)).catch((err: unknown) => {
      if (codeOf(err) !== "ENOENT") left(e.name, codeOf(err));
    });
  }
  await rmdir(runDir).catch((err: unknown) => {
    if (codeOf(err) !== "ENOENT") left(".", codeOf(err));
  });
}

/** Never throws: a cleanup error must not turn a finished run into a failed one. */
export async function removeRunDir(
  runDir: string,
  runAs: RunAs | null,
  users: boolean,
  ops: Pick<RunDirOps, "removeDirectory"> & Partial<Pick<RunDirOps, "rm" | "childDirs" | "left">>,
): Promise<void> {
  if (users && runAs) {
    const left = ops.left ?? (() => undefined);
    // ignore: nothing listed; the host's own pass below still removes what it can
    const children = await (ops.childDirs ?? hostChildDirs)(runDir).catch(() => [] as string[]);
    for (const name of children)
      await ops
        .removeDirectory({ path: path.join(runDir, name), runAs })
        .catch((err: unknown) => left(name, codeOf(err)));
    await removeOwnEntries(runDir, left);
    return;
  }
  const hostRm = ops.rm ?? ((p: string) => rm(p, { recursive: true, force: true }));
  // ignore: never throws, by contract: a cleanup error must not fail a finished run
  await hostRm(runDir).catch(() => undefined);
}
