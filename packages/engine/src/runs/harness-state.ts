// A space's harness state (`RunRequest.stateDir`): what a harness keeps across runs, such as
// Cursor's chats with "Continue chats" on.
//
//   DATA/harness-state/      polvo:polvo 0711: run users pass through, never list
//     <space hex>/           polvo:<space gid> 2750: the space's run users enter and read, never write
//       cursor/...           made by the harness inside, each folder given to the run's group
//
// Not in the space HOME: that is the run user's, mode 0700, and the host (no DAC override) cannot
// make folders in it (live-b: EACCES on agent-home/<hex>/.polvo/cursor). Here the host owns every
// level, and the run user can write none of them, so it cannot swap a folder the harness then
// chowns for a link. Another space's run user is not in this space's group: it cannot enter.
// Made at run time; the workspace image's entrypoint also makes the root, as it does the other
// roots. Never for an untrusted run (the caller).
import path from "node:path";

import type { HomeOps } from "./untrusted-home.js";
import { defaultHomeOps } from "./untrusted-home.js";

/**
 * Makes the space's state folder (`EnginePaths.harnessState`, see above) and returns it. `gid`
 * null: development.
 */
export async function ensureHarnessState(
  dir: string,
  gid: number | null,
  ops: Omit<HomeOps, "rm"> = defaultHomeOps(),
): Promise<string> {
  const made = async (p: string, mode: number): Promise<boolean> =>
    ops.mkdir(p, mode).then(
      () => true,
      (e: NodeJS.ErrnoException) => {
        if (e.code !== "EEXIST") throw e;
        return false;
      },
    );
  // The umask may have taken the x bits the run users need to pass through. Every call, not only
  // the one that made it: a root left 0710 (a crash between the two, or made by hand) would refuse
  // every run user while the host still prepares everything. A root the host does not own (EPERM)
  // is the install's to set (deploy.sh).
  const root = path.dirname(dir);
  await made(root, 0o711);
  await ops.chmod(root, 0o711).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "EPERM") throw e;
  });
  await made(dir, 0o2750);
  // Group first: a chown may clear the setgid bit. Development has no run user: the host's alone.
  if (gid !== null) await ops.chown(dir, ops.selfUid, gid);
  await ops.chmod(dir, gid !== null ? 0o2750 : 0o700);
  return dir;
}
