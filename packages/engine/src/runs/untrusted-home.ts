// The HOME of an untrusted run in users mode (S-03, design §6.4; review R-02).
//
//   DATA/untrusted/           polvo:polvo 0711 (the workspace image's entrypoint)
//     <runId>/                polvo:<space gid> 0710: the run user may enter, not list or write
//       home/                 polvo:<space gid> 2770: HOME, writable by the run user
//
// Both folders are made fresh by the host in a parent only it can write, so the chowns touch
// nothing anyone else made. Without the group on <runId>/ the pool user (not in group polvo)
// cannot reach its own HOME, and the CLI fails at once writing ~/.claude.json.
import { chmod, chown, mkdir, rmdir } from "node:fs/promises";
import path from "node:path";

export interface HomeOps {
  /**
   * Removes a `<runId>/` an earlier attempt left. Never a recursive delete by the host: the HOME
   * in it is the run user's to write (review N1). The runner empties it as the run user; this
   * default only removes it when empty.
   */
  rm(p: string): Promise<void>;
  /** One level, never recursive. */
  mkdir(p: string, mode: number): Promise<void>;
  chmod(p: string, mode: number): Promise<void>;
  chown(p: string, uid: number, gid: number): Promise<void>;
  selfUid: number;
}

export const defaultHomeOps = (): HomeOps => ({
  rm: (p) =>
    rmdir(p).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
    }),
  mkdir: async (p, mode) => {
    await mkdir(p, { mode });
  },
  chmod: (p, mode) => chmod(p, mode),
  chown: (p, uid, gid) => chown(p, uid, gid),
  selfUid: process.getuid?.() ?? 0,
});

export const untrustedHomeOf = (dataDir: string, runId: string) =>
  path.join(dataDir, "untrusted", runId, "home");

/** Makes the run's HOME, empty. `gid`: the space's harness group (null in development). */
export async function freshUntrustedHome(
  dataDir: string,
  runId: string,
  gid: number | null,
  ops: HomeOps = defaultHomeOps(),
): Promise<string> {
  const home = untrustedHomeOf(dataDir, runId);
  const runRoot = path.dirname(home);
  await ops.rm(runRoot);
  await ops.mkdir(path.dirname(runRoot), 0o711).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "EEXIST") throw e;
  });
  await ops.mkdir(runRoot, 0o710);
  await ops.chmod(runRoot, 0o710);
  if (gid !== null) await ops.chown(runRoot, ops.selfUid, gid);
  await ops.mkdir(home, 0o2770);
  await ops.chmod(home, 0o2770);
  if (gid !== null) await ops.chown(home, ops.selfUid, gid);
  return home;
}
