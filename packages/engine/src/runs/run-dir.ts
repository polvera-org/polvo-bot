// Removing a run's folder at its end. The runDir is the host's (0710), but a harness may make
// folders in it the run user can write (Cursor: its config dir and a HOME per attempt, 2770 or
// 3770). In users mode what the run user creates inside them carries its own umask, and the host
// (no CAP_DAC_OVERRIDE or CAP_FOWNER) cannot empty a folder it cannot write. So the run user
// removes what it made first, as for an untrusted run's HOME, then the host removes the rest.
import { rm } from "node:fs/promises";

import type { RunAs } from "@polvo/kernel";

export interface RunDirOps {
  /** `workspaces.removeDirectory`: contents as `runAs`, then the host's own. */
  removeDirectory(o: { path: string; runAs: RunAs | null }): Promise<void>;
  rm(p: string): Promise<void>;
}

/** Never throws: a cleanup error must not turn a finished run into a failed one. */
export async function removeRunDir(
  runDir: string,
  runAs: RunAs | null,
  users: boolean,
  ops: Pick<RunDirOps, "removeDirectory"> & Partial<Pick<RunDirOps, "rm">>,
): Promise<void> {
  const hostRm = ops.rm ?? ((p: string) => rm(p, { recursive: true, force: true }));
  if (users && runAs)
    await ops.removeDirectory({ path: runDir, runAs }).catch(() => undefined);
  await hostRm(runDir).catch(() => undefined);
}
