// The browser a run leaves open ends with the run (#373). `agent-browser`'s daemon detaches from
// the shell call that started it (so an agent can open a page in one call and read it in the
// next), so the harness ending does not end it, nor its Chrome. Each run has its own socket dir
// (`browserSocketDir`, from the run's `POLVO_RUN_ID`), and at the run's end the engine, as the run
// user: asks every session in that dir to close (`agent-browser close --all`); stops what is
// still there (a daemon that would not close, or a Chrome its daemon left behind) by its session;
// and removes the dir, so a later run never reaches this run's page, cookies or storage.
// A run that never opened the browser has no dir, and costs one `lstat`.
import { lstat } from "node:fs/promises";

import { errorMessage } from "@polvo/base";
import { AGENT_BIN_DIR, browserSocketDir, runIdentity } from "@polvo/kernel/harness";
import type { Launcher } from "@polvo/kernel/harness";
import type { Logger, RunAs } from "@polvo/kernel";

/** How long the close may take, all of it: the daemon's own close is cut at 10 s. */
export const BROWSER_CLOSE_TIMEOUT_MS = 20_000;

/**
 * Run as the run user, `$1` the socket dir. The dir must be a real dir of this uid, else it is left
 * alone (`foreign`). A `*.pid` file names a session's daemon: its session is stopped unless that
 * pid now belongs to another program (a reused pid). A daemon that is gone may have left its
 * Chrome running: that Chrome is still in the daemon's session, and `pkill -s` finds it. Prints
 * `close=<status>` (`none`: no agent-browser on PATH) and `stopped=<pid>` for each session stopped.
 */
export const CLOSE_SCRIPT = `d=$1
[ -d "$d" ] && [ ! -L "$d" ] && [ -O "$d" ] || { echo foreign; exit 0; }
uid=$(id -u)
if command -v agent-browser >/dev/null 2>&1; then
  AGENT_BROWSER_SOCKET_DIR=$d timeout -k 2 10 agent-browser close --all >/dev/null 2>&1
  echo "close=$?"
else
  echo close=none
fi
for f in "$d"/*.pid; do
  [ -f "$f" ] && [ ! -L "$f" ] || continue
  p=$(head -c 16 "$f")
  case $p in ''|*[!0-9]*) continue ;; esac
  [ "$p" -gt 1 ] || continue
  if kill -0 "$p" 2>/dev/null; then
    case $(tr '\\0' ' ' <"/proc/$p/cmdline" 2>/dev/null) in
      *agent-browser*) ;;
      *) continue ;;
    esac
  fi
  pkill -KILL -U "$uid" -s "$p" && echo "stopped=$p"
done
rm -rf -- "$d"
`;

export interface RunBrowserEnd {
  /** The run had no socket dir: it never opened the browser. */
  found: boolean;
  /** `agent-browser close --all` exited 0. */
  closed: boolean;
  /** The sessions (their daemons' pids) stopped after the close. */
  stopped: number[];
  /** Why the browser may still be there, or the dir left behind; null when all went. */
  problem: string | null;
}

/**
 * Ends the browser of run `runId` and removes its socket dir, as `runAs` (null: polvo's own uid,
 * development). `env`: the run's environment, for its PATH (the shim first, on a computer run) and
 * HOME. Never throws: what goes wrong is in `problem`, and logged.
 */
export async function closeRunBrowser(o: {
  launcher: Launcher;
  runAs: RunAs | null;
  runId: string;
  env: Readonly<Record<string, string>>;
  log: Logger;
  timeoutMs?: number;
}): Promise<RunBrowserEnd> {
  const uid = o.runAs?.uid ?? process.getuid?.() ?? null;
  const none: RunBrowserEnd = { found: false, closed: false, stopped: [], problem: null };
  if (uid === null) return none;
  const dir = browserSocketDir(uid, o.runId);
  // ignore: missing (or unreadable) reads as no browser; the run-user sweep is still the backstop
  if (!(await lstat(dir).catch(() => null))) return none;
  const end = await runClose(o, dir).catch((err: unknown): RunBrowserEnd => ({
    ...none,
    found: true,
    problem: `the close did not start: ${errorMessage(err)}`,
  }));
  // ignore: gone (or unreadable) reads as removed
  const left = await lstat(dir).catch(() => null);
  if (!end.problem && left) end.problem = "its socket dir is still there";
  if (end.problem)
    o.log.warn(
      { runId: o.runId, stopped: end.stopped, problem: end.problem },
      "the browser the run left open may still be running",
    );
  else if (end.stopped.length > 0)
    o.log.info(
      { runId: o.runId, stopped: end.stopped, closed: end.closed },
      "stopped the browser the run left open",
    );
  return end;
}

async function runClose(
  o: Parameters<typeof closeRunBrowser>[0],
  dir: string,
): Promise<RunBrowserEnd> {
  const env: Record<string, string> = {
    // The run's own PATH finds the agent-browser it used; the image's shim is the fallback.
    PATH: `${o.env.PATH ?? "/usr/bin:/bin"}:${AGENT_BIN_DIR}`,
    ...(o.env.HOME ? { HOME: o.env.HOME } : {}),
  };
  const r = await o.launcher.exec({
    label: "browser:close",
    argv: ["/bin/sh", "-c", CLOSE_SCRIPT, "sh", dir],
    env,
    cwd: "/",
    as: runIdentity(o.runAs),
    timeoutMs: o.timeoutMs ?? BROWSER_CLOSE_TIMEOUT_MS,
    killGraceMs: 0,
  });
  const out = Buffer.from(r.stdout).toString("utf8");
  const lines = out.split("\n");
  const stopped = lines.flatMap((l) => (/^stopped=\d+$/.test(l) ? [Number(l.slice(8))] : []));
  const closed = lines.includes("close=0");
  const problem = r.spawnError
    ? `the close did not start: ${r.spawnError}`
    : r.unavailable
      ? "the close did not start: the launcher is unavailable"
      : r.timedOut
        ? "the close timed out"
        : lines.includes("foreign")
          ? "its socket dir is not a private dir of the run user"
          : r.code !== 0
            ? `the close ended with ${r.code ?? r.signal ?? "an error"}: ${r.stderr.trim().slice(0, 200)}`
            : null;
  return { found: true, closed, stopped, problem };
}
