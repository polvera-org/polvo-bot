// Removing a run's folder at its end. The runDir is the host's (0710), but a harness may make
// folders in it the run user can write (Cursor: its config dir and a HOME per attempt, 2770 or
// 3770). In users mode what the run user creates inside them carries its own umask, and the host
// (no CAP_DAC_OVERRIDE or CAP_FOWNER) cannot empty a folder it cannot write. So the run user
// removes what it made first, as for an untrusted run's HOME, then the host removes the rest.
// The run user only has search (x) on the runDir itself, not read: it could not list it. So the
// host lists it and hands the run user one child folder at a time; the runDir's mode stays 0710.
import { chown, lstat, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";

import type { RunAs } from "@polvo/kernel";

export interface RunDirOps {
  /** `workspaces.removeDirectory`: contents as `runAs`, then the host's own. */
  removeDirectory(o: { path: string; runAs: RunAs | null }): Promise<void>;
  rm(p: string): Promise<void>;
  /** The names of the runDir's child folders, listed by the host (no symlinks, no files). */
  childDirs(p: string): Promise<string[]>;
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
    lstat: (p) => lstat(p).catch(() => null),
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

/** Never throws: a cleanup error must not turn a finished run into a failed one. */
export async function removeRunDir(
  runDir: string,
  runAs: RunAs | null,
  users: boolean,
  ops: Pick<RunDirOps, "removeDirectory"> & Partial<Pick<RunDirOps, "rm" | "childDirs">>,
): Promise<void> {
  const hostRm = ops.rm ?? ((p: string) => rm(p, { recursive: true, force: true }));
  if (users && runAs) {
    const children = await (ops.childDirs ?? hostChildDirs)(runDir).catch(() => [] as string[]);
    for (const name of children)
      await ops.removeDirectory({ path: path.join(runDir, name), runAs }).catch(() => undefined);
  }
  await hostRm(runDir).catch(() => undefined);
}
