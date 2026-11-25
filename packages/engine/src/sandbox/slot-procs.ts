// The slot uid's processes, as that uid (R-08), and the spawn every slot command goes through.
import { spawn } from "node:child_process";

import { privilegedCommand } from "@polvo/workspaces";

import { BASE_PATH, BUSY_SCRIPT, KILL_SCRIPT, STOP_SCRIPT } from "./slot-scripts.js";

/** As root or as the API's own uid, `kill -1` would reach the API itself. */
function refuseOwnUid(uid: number): void {
  if (!Number.isInteger(uid) || uid <= 0 || uid === process.getuid?.())
    throw new Error("refusing to signal as uid 0 or the API's own uid");
}

/**
 * Kills every process of `uid`, as `uid` (KILL_SCRIPT, through setpriv: no `command` a caller
 * swapped in), until none is left. True when none is. Used for a sandbox slot after each step
 * and for a deleted space's run user (apps/api purge.ts, foundation review M1). Throws for uid 0
 * and the API's own uid.
 */
export async function killUidProcesses(uid: number): Promise<boolean> {
  refuseOwnUid(uid);
  const cmd = privilegedCommand("/bin/sh", ["-c", KILL_SCRIPT, "polvo-kill", String(uid)], { uid, gid: uid });
  const r = await run(cmd, { cwd: "/", env: { PATH: BASE_PATH.join(":") }, timeoutMs: 30_000 });
  return r.code === 0;
}

/**
 * Stops every process of `uid`, as `uid` (STOP_SCRIPT): SIGTERM, `graceMs` for them to end, then
 * SIGKILL until none is left. True only when none is; false when that could not be confirmed.
 * Throws for uid 0 and the API's own uid. The engine's guard sweeps a space's run user with it
 * (runs/autonomy.ts, review N2), and checks the uid is that space's pool uid first.
 */
export async function stopUidProcesses(uid: number, o: { graceMs: number }): Promise<boolean> {
  refuseOwnUid(uid);
  const tenths = String(Math.max(0, Math.min(600, Math.ceil(o.graceMs / 100))));
  const cmd = privilegedCommand("/bin/sh", ["-c", STOP_SCRIPT, "polvo-stop", String(uid), tenths], { uid, gid: uid });
  const r = await run(cmd, { cwd: "/", env: { PATH: BASE_PATH.join(":") }, timeoutMs: o.graceMs + 30_000 });
  return r.code === 0;
}

/**
 * True while any process runs as `uid`, asked as that uid (BUSY_SCRIPT), so it holds where the
 * API cannot see other uids' processes (the homelab unit's ProtectProc=invisible). Rejects when
 * it cannot tell: setpriv refused, or the answer was not one of the two words. Diagnostics and
 * tests only: under hidepid a non-dumpable process is hidden even from its own uid, so `false` is
 * no proof (re-check R2). To clear a uid, `killUidProcesses`; its signal reaches such a process.
 */
export async function uidHasProcesses(uid: number): Promise<boolean> {
  refuseOwnUid(uid);
  const cmd = privilegedCommand("/bin/sh", ["-c", BUSY_SCRIPT, "polvo-busy", String(uid)], { uid, gid: uid });
  const r = await run(cmd, { cwd: "/", env: { PATH: BASE_PATH.join(":") }, timeoutMs: 30_000 });
  const word = r.output.trim();
  if (r.code === 0 && word === "busy") return true;
  if (r.code === 0 && word === "free") return false;
  throw new Error(`could not tell whether uid ${uid} runs a process: ${word.slice(0, 160) || `exit ${r.code}`}`);
}

/** Keeps the last `max` bytes. */
export function tail(max: number) {
  let chunks: Buffer[] = [];
  let size = 0;
  return {
    push(b: Buffer) {
      chunks.push(b);
      size += b.length;
      while (chunks.length > 1 && size - chunks[0]!.length >= max) size -= chunks.shift()!.length;
    },
    text(): string {
      const all = Buffer.concat(chunks);
      chunks = [];
      size = 0;
      return all.subarray(Math.max(0, all.length - max)).toString("utf8");
    },
  };
}

export interface RunResult {
  code: number | null;
  timedOut: boolean;
  output: string;
}

/** Spawns in its own process group; the group is killed on timeout, abort and exit. */
export function run(
  cmd: { bin: string; args: string[] },
  o: { cwd: string; env: Record<string, string>; timeoutMs: number; signal?: AbortSignal; max?: number },
): Promise<RunResult> {
  const out = tail(o.max ?? 16 * 1024);
  let timedOut = false;
  return new Promise((resolve) => {
    const child = spawn(cmd.bin, cmd.args, { cwd: o.cwd, env: o.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const killGroup = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // ignore: already gone
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, Math.max(1000, o.timeoutMs));
    const onAbort = () => killGroup();
    if (o.signal?.aborted) killGroup();
    o.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => out.push(b));
    let settled = false;
    const done = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", onAbort);
      killGroup(); // anything it left in its group
      resolve({ code, timedOut, output: out.text() });
    };
    child.on("error", (e: NodeJS.ErrnoException) => {
      out.push(Buffer.from(`\nspawn failed: ${e.code ?? e.message}`));
      done(null);
    });
    child.on("close", (code) => done(code));
  });
}
