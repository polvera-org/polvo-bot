// The browser a run leaves open ends with the run (#373). `agent-browser`'s daemon detaches from
// the shell call that started it (so an agent can open a page in one call and read it in the
// next), so the harness ending does not end it, nor its Chrome. Each run has its own socket dir
// (`browserSocketDir`, from the run's `POLVO_RUN_ID`), and at the run's end the engine, as the run
// user: asks every session in that dir to close (`agent-browser close --all`); stops what is
// still there (a daemon that would not close, or a Chrome its daemon left behind) by its session,
// only the processes whose environment names this run's dir (#400);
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
 * alone (`foreign`). A `*.pid` file names a session's daemon. A daemon that is gone may have left
 * its Chrome running: that Chrome is still in the daemon's session, as is anything double-forked
 * out of it. Runs of one space share a run user (#400), so the uid does not tell this run's
 * session from another run's: a session is this run's when one of its processes has this socket
 * dir in its environment (`AGENT_BROWSER_SOCKET_DIR`, set by the shim and inherited by the daemon
 * and its Chrome; Chrome's zygote and renderers write their title over theirs), and then every
 * process of it is stopped. Each pid's session is read again just before its `kill`, so a pid
 * reused meanwhile is left alone; a few rounds catch what forked during the kill. A pid file
 * naming another run's daemon, or a pid reused by another program, stops nothing. Prints
 * `close=<status>` (`none`: no agent-browser on PATH) and `stopped=<pid>` for each session stopped.
 *
 * What this close does not reach, the run user's sweep when the space's last run ends does:
 * - a run that sets `AGENT_BROWSER_SOCKET_DIR` or `POLVO_RUN_ID` itself puts its browser in a dir
 *   this close never looks at;
 * - a Chrome whose daemon is gone and whose pid file was already removed is not found;
 * - a session none of whose processes still has this dir in its environment (the daemon and its
 *   Chrome both gone) is left alone.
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
  want="AGENT_BROWSER_SOCKET_DIR=$d"
  ours=
  for q in $(pgrep -U "$uid" -s "$p"); do
    if tr '\\0' '\\n' <"/proc/$q/environ" 2>/dev/null | grep -Fxq -- "$want"; then
      ours=1
      break
    fi
  done
  [ -n "$ours" ] || continue
  for _ in 1 2 3; do
    left=
    for q in $(pgrep -U "$uid" -s "$p"); do
      [ "$(sed 's/.*) //' "/proc/$q/stat" 2>/dev/null | cut -d' ' -f4)" = "$p" ] || continue
      kill -KILL "$q" 2>/dev/null && left=1
    done
    [ -n "$left" ] || break
  done
  echo "stopped=$p"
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
 * Ends the browser of run `runId` and removes its socket dir, as `runAs`. Null only without users
 * isolation (development): then the close runs as polvo's own uid, and only the environment check
 * of `CLOSE_SCRIPT` keeps it to this run's browser. A computer run always has a run user: it needs
 * users isolation (`decideComputer`), under which every space's runtime has its harness uid as
 * `runAs` (a space without one does not open). `env`: the run's environment, for its PATH (the shim
 * first, on a computer run) and HOME. Never throws: what goes wrong is in `problem`, and logged.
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
