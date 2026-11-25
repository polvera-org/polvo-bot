// The slot's folders (slot.ts has the reasons): the host's own (`ensureHostDir`), the slot's
// (`ensureSlotDir`) and their wipe, as the slot. A leaf: slot.ts, slot-cache.ts and slot-copy.ts
// all import from here, never the other way round.
import { CodedError } from "@polvo/base";

import type { SlotOps, SlotPaths } from "./slot.js";
import { run } from "./slot-procs.js";
import { BASE_PATH, HOUSEKEEPING_TIMEOUT_MS, WIPE_SCRIPT } from "./slot-scripts.js";

/** `aborted`: the batch's signal stopped the copy; `failed`: anything else that left no slot. */
export type SlotErrorCode = "failed" | "aborted";

export class SlotError extends CodedError<SlotErrorCode> {
  constructor(message: string, code: SlotErrorCode = "failed") {
    super(code, message);
    this.name = "SlotError";
  }
}

/** A folder the host keeps: made if missing, else it must be a real directory the host owns. */
export async function ensureHostDir(ops: SlotOps, p: string, mode: number): Promise<void> {
  let st = await ops.lstat(p);
  if (!st) {
    await ops.mkdir(p, mode).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "EEXIST") throw e;
    });
    st = await ops.lstat(p);
  }
  if (!st || st.isSymbolicLink() || !st.isDirectory()) throw new SlotError(`${p} is not a directory`);
  if (st.uid !== ops.selfUid) throw new SlotError(`${p} is owned by uid ${st.uid}, not the API's user`);
  await ops.chmod(p, mode);
}

/**
 * A folder the slot owns: made empty and handed over if missing. If it exists it must be a real
 * directory owned by the slot (or by the host, from an interrupted hand-over); its contents are
 * the wipe's business, as the slot.
 */
export async function ensureSlotDir(ops: SlotOps, p: string, uid: number): Promise<void> {
  let st = await ops.lstat(p);
  if (!st) {
    await ops.mkdir(p, 0o700);
    st = await ops.lstat(p);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) throw new SlotError(`${p} vanished`);
    await ops.lchown(p, uid, uid);
    return;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new SlotError(`${p} is not a directory`);
  if (st.uid === ops.selfUid) {
    await ops.chmod(p, 0o700);
    await ops.lchown(p, uid, uid);
    return;
  }
  if (st.uid !== uid) throw new SlotError(`${p} is owned by uid ${st.uid}, not the slot ${uid}`);
}

export const housekeeping = (p: SlotPaths) => ({
  cwd: p.dir,
  env: { PATH: BASE_PATH.join(":"), LC_ALL: "C" },
  timeoutMs: HOUSEKEEPING_TIMEOUT_MS,
});

/** Empties `dirs` of the slot, as the slot (WIPE_SCRIPT). */
export async function wipe(ops: SlotOps, p: SlotPaths, uid: number, dirs: string[]): Promise<boolean> {
  const r = await run(ops.command(["/bin/sh", "-c", WIPE_SCRIPT, "polvo-wipe", ...dirs], { uid, gid: uid }, false), housekeeping(p));
  return r.code === 0;
}
