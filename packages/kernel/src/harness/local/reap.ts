// A harness process that outlived a crash of the host is still running, and still spending. The
// engine recorded its pid (the leader of its own process group) and the binary it started. On
// the next start, recovery stops that group, but only when it is certainly the same process:
//
//   - it still leads its own group (pgid = pid),
//   - its command line still contains the binary the engine recorded,
//   - it started after the run row was written (a reused pid belongs to a younger process only
//     if it started later, so this rejects an older one; a younger one must also pass both above).
//
// Anything that cannot be checked (no `ps`, an unreadable answer) is left alone. Never a blind
// kill by pid.
//
// Moved from the engine's recovery/processes.ts, which re-exports it until recovery calls
// `Launcher.reap`.
import { execFile } from "node:child_process";

import { sleep } from "@polvo/base";

export type OrphanProcessResult = "stopped" | "gone" | "mismatch" | "unknown";

export interface ProcessInfo {
  pgid: number;
  elapsedSeconds: number;
  command: string;
}

/** `[[dd-]hh:]mm:ss` from `ps -o etime=` to seconds; null when unreadable. */
export function parseElapsed(text: string): number | null {
  const m = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (!m) return null;
  const [, d, h, mm, ss] = m;
  return Number(d ?? 0) * 86_400 + Number(h ?? 0) * 3600 + Number(mm) * 60 + Number(ss);
}

/** One process as `ps` sees it, or null when it does not exist; throws when `ps` cannot answer. */
export function inspectProcess(pid: number): Promise<ProcessInfo | null> {
  return new Promise((resolve, reject) => {
    execFile(
      "ps",
      ["-o", "pgid=", "-o", "etime=", "-o", "command=", "-p", String(pid)],
      { timeout: 5000, env: { PATH: "/bin:/usr/bin", LC_ALL: "C" } },
      (err, stdout) => {
        const line = String(stdout ?? "").trim();
        // `ps -p` exits 1 when there is no such process.
        if (!line)
          return err && (err as { code?: unknown }).code !== 1
            ? reject(new Error(`ps failed: ${err.message}`))
            : resolve(null);
        const m = /^(\d+)\s+(\S+)\s+(.*)$/.exec(line.split("\n")[0]!);
        if (!m) return reject(new Error("unreadable ps output"));
        const elapsed = parseElapsed(m[2]!);
        if (elapsed === null) return reject(new Error("unreadable ps elapsed time"));
        resolve({ pgid: Number(m[1]), elapsedSeconds: elapsed, command: m[3]! });
      },
    );
  });
}

const groupAlive = (pid: number): boolean => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * Stops the recorded harness process group of an interrupted run, after checking it is that
 * process (see the top of this file). SIGTERM to the group, SIGKILL after `graceMs`.
 */
export async function stopOrphanProcess(p: {
  pid: number;
  command: string;
  /** When the run row was written: the process cannot be older. */
  since: Date;
  graceMs: number;
  inspect?: (pid: number) => Promise<ProcessInfo | null>;
}): Promise<OrphanProcessResult> {
  if (!Number.isInteger(p.pid) || p.pid <= 1 || p.pid === process.pid || !p.command)
    return "mismatch";
  let info: ProcessInfo | null;
  try {
    info = await (p.inspect ?? inspectProcess)(p.pid);
  } catch {
    // ignore: the answer is "unknown", which the caller reports
    return "unknown";
  }
  if (!info) return "gone";
  if (info.pgid !== p.pid) return "mismatch";
  if (!info.command.includes(p.command)) return "mismatch";
  // `etime` has a one-second resolution; allow that and a little clock skew.
  const startedAt = Date.now() - info.elapsedSeconds * 1000;
  if (startedAt < p.since.getTime() - 3000) return "mismatch";

  try {
    process.kill(-p.pid, "SIGTERM");
  } catch {
    // ignore: no such group: the process is gone
    return "gone";
  }
  const started = Date.now();
  let killed = false;
  while (groupAlive(p.pid) && Date.now() - started < p.graceMs + 5000) {
    if (!killed && Date.now() - started >= p.graceMs) {
      try {
        process.kill(-p.pid, "SIGKILL");
      } catch {
        // ignore: already gone
      }
      killed = true;
    }
    await sleep(25);
  }
  return "stopped";
}
