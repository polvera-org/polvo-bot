// The slot uid's processes, and a space's run user's: every one stopped, as that uid (R-08,
// review N2), through the launcher's `sweep` (@polvo/kernel/harness).
import { currentLauncher, localUidBusy, runIdentity, type Launcher } from "@polvo/kernel/harness";

const asUid = (uid: number) => runIdentity({ uid, gid: uid });

/**
 * Kills every process of `uid`, as `uid`, until none is left (`sweep` with no grace). True when
 * none is. Used for a sandbox slot after each step and for a deleted space's run user (apps/api
 * purge.ts, foundation review M1). The local launcher rejects uid 0 and the API's own uid.
 */
export function killUidProcesses(uid: number, launcher: Launcher = currentLauncher()): Promise<boolean> {
  return launcher.sweep(asUid(uid), { graceMs: 0 });
}

/**
 * Stops every process of `uid`, as `uid`: SIGTERM, `graceMs` for them to end, then SIGKILL until
 * none is left. True only when none is; false when that could not be confirmed. The local launcher
 * rejects uid 0 and the API's own uid. The engine's guard sweeps a space's run user with it
 * (runs/autonomy.ts, review N2), and checks the uid is that space's pool uid first.
 */
export function stopUidProcesses(
  uid: number,
  o: { graceMs: number },
  launcher: Launcher = currentLauncher(),
): Promise<boolean> {
  return launcher.sweep(asUid(uid), { graceMs: o.graceMs });
}

/**
 * True while any process runs as `uid`, asked as that uid. Diagnostics and tests only: under
 * hidepid a non-dumpable process is hidden even from its own uid, so `false` is no proof (re-check
 * R2). To clear a uid, `killUidProcesses`; its signal reaches such a process.
 */
export const uidHasProcesses = (uid: number): Promise<boolean> => localUidBusy(uid);
