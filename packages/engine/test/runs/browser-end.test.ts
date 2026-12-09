// The browser a run leaves open ends with the run (#373): `closeRunBrowser` against a stand-in
// `agent-browser` whose daemon detaches into a session of its own with a "Chrome" child, as the
// real one does (its pid in `<socket dir>/default.pid`). As the test's own uid, through the local
// launcher. The real browser, through a whole engine run: test/live/browser-end.test.ts.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { AGENT_BIN_DIR, browserSocketDir, createLocalLauncher } from "@polvo/kernel/harness";
import { createMemoryLogger } from "@polvo/kernel/testing";

import { closeRunBrowser } from "../../src/runs/browser.js";

const UID = process.getuid!();
const root = mkdtempSync(path.join(tmpdir(), "browser-end-"));
const bin = path.join(root, "bin");
mkdirSync(bin);
const BASE_PATH = "/usr/bin:/bin";
/**
 * The stand-in. `open` starts the daemon (argv0 `agent-browser-daemon`) in a new session, with a
 * `sleep` for Chrome and, under it, a renderer with an empty environment (Chrome's children
 * overwrite theirs with their process title), and, double-forked out of the daemon, an orphan in
 * the daemon's session with an empty environment and another parent. It returns once its pid file
 * is written. `close --all` stops the session and removes the pid file, unless `$HOME/stuck`
 * exists: then it fails and leaves all running. Every call is logged to `$HOME/calls.log` with
 * the socket dir it was given.
 */
const fakeChrome = path.join(root, "fake-chrome");
writeFileSync(
  fakeChrome,
  `#!/bin/bash
env -i /bin/sleep 300 &
echo $! >"$1/default.renderer.tmp"
mv "$1/default.renderer.tmp" "$1/default.renderer"
exec sleep 300
`,
);
chmodSync(fakeChrome, 0o755);
writeFileSync(
  path.join(bin, "agent-browser"),
  `#!/bin/bash
d=$AGENT_BROWSER_SOCKET_DIR
printf '%s|%s\\n' "$*" "$d" >>"$HOME/calls.log"
case $1 in
  open)
    mkdir -p -m 0700 "$d"
    setsid bash -c '"$2" "$1" & echo $! >"$1/default.chrome"; (env -i /bin/sleep 300 & echo $! >"$1/default.orphan.tmp"; mv "$1/default.orphan.tmp" "$1/default.orphan") & until [ -f "$1/default.renderer" ] && [ -f "$1/default.orphan" ]; do sleep 0.02; done; echo $$ >"$1/default.pid.tmp"; mv "$1/default.pid.tmp" "$1/default.pid"; exec -a agent-browser-daemon sleep 300' _ "$d" "${fakeChrome}" </dev/null >/dev/null 2>&1 &
    for _ in $(seq 100); do [ -f "$d/default.pid" ] && exit 0; sleep 0.05; done
    exit 1 ;;
  close)
    [ -e "$HOME/stuck" ] && exit 1
    p=$(cat "$d/default.pid") && pkill -KILL -s "$p"
    rm -f "$d/default.pid"
    exit 0 ;;
esac
`,
);
chmodSync(path.join(bin, "agent-browser"), 0o755);

let n = 0;
const started: number[] = [];
afterAll(() => {
  for (const pid of started) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // gone already
    }
  }
  rmSync(root, { recursive: true, force: true });
});

/** A fresh run: its id, HOME and socket dir. */
function freshRun() {
  const runId = `t${process.pid}-${(n += 1)}`;
  const home = path.join(root, runId);
  mkdirSync(home);
  const dir = browserSocketDir(UID, runId);
  rmSync(dir, { recursive: true, force: true });
  return { runId, home, dir, env: { PATH: `${bin}:${BASE_PATH}`, HOME: home } };
}

/** `agent-browser open` as the run's agent would, then the daemon's and its Chrome's pids. */
function open(run: ReturnType<typeof freshRun>) {
  const r = spawnSync(path.join(bin, "agent-browser"), ["open", "http://x"], {
    env: { ...run.env, AGENT_BROWSER_SOCKET_DIR: run.dir },
    stdio: "ignore",
  });
  expect(r.status).toBe(0);
  const daemon = Number(readFileSync(path.join(run.dir, "default.pid"), "utf8"));
  const chrome = Number(readFileSync(path.join(run.dir, "default.chrome"), "utf8"));
  const renderer = Number(readFileSync(path.join(run.dir, "default.renderer"), "utf8"));
  const orphan = Number(readFileSync(path.join(run.dir, "default.orphan"), "utf8"));
  started.push(daemon, chrome, renderer, orphan);
  expect(alive(daemon) && alive(chrome) && alive(renderer) && alive(orphan)).toBe(true);
  expect(readFileSync(`/proc/${renderer}/environ`, "utf8")).toBe("");
  expect(readFileSync(`/proc/${orphan}/environ`, "utf8")).toBe("");
  // Double-forked: its parent is gone, so only its session ties it to the daemon.
  const [, , ppid, , sid] = statFields(orphan);
  expect([Number(ppid) !== daemon, Number(sid)]).toEqual([true, daemon]);
  return { daemon, chrome, renderer, orphan };
}

/** /proc/<pid>/stat after the command name: state, ppid, pgrp, session, ... (index 0 = pid). */
function statFields(pid: number): string[] {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  return [String(pid), ...stat.slice(stat.lastIndexOf(")") + 2).split(" ")];
}

/** Running, not a zombie. */
function alive(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2)[0] !== "Z";
  } catch {
    return false;
  }
}

async function goneSoon(pid: number): Promise<boolean> {
  for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
  return !alive(pid);
}

const calls = (home: string) =>
  existsSync(path.join(home, "calls.log"))
    ? readFileSync(path.join(home, "calls.log"), "utf8").trim().split("\n")
    : [];

const end = (run: ReturnType<typeof freshRun>, env = run.env) => {
  const log = createMemoryLogger();
  return closeRunBrowser({
    launcher: createLocalLauncher(),
    runAs: null,
    runId: run.runId,
    env,
    log,
  }).then((r) => ({ ...r, log }));
};

describe.skipIf(process.platform !== "linux")("closeRunBrowser (#373)", () => {
  it("a run that never opened the browser: nothing is started", async () => {
    const run = freshRun();
    const r = await end(run);
    expect(r).toMatchObject({ found: false, closed: false, stopped: [], problem: null });
    expect(calls(run.home)).toEqual([]);
  });

  it("closes every session of the run's socket dir, then removes the dir", async () => {
    const run = freshRun();
    const { daemon, chrome, renderer, orphan } = open(run);
    const r = await end(run);
    expect(r).toMatchObject({ found: true, closed: true, stopped: [], problem: null });
    expect(calls(run.home)).toEqual([`open http://x|${run.dir}`, `close --all|${run.dir}`]);
    expect(await goneSoon(daemon)).toBe(true);
    expect(await goneSoon(chrome)).toBe(true);
    expect(await goneSoon(renderer)).toBe(true);
    expect(await goneSoon(orphan)).toBe(true);
    expect(existsSync(run.dir)).toBe(false);
  });

  it("a daemon that will not close is stopped with its Chrome, by its session", async () => {
    const run = freshRun();
    const { daemon, chrome, renderer, orphan } = open(run);
    writeFileSync(path.join(run.home, "stuck"), "");
    const r = await end(run);
    expect(r).toMatchObject({ found: true, closed: false, stopped: [daemon], problem: null });
    expect(await goneSoon(daemon)).toBe(true);
    expect(await goneSoon(chrome)).toBe(true);
    expect(await goneSoon(renderer)).toBe(true);
    expect(await goneSoon(orphan)).toBe(true);
    expect(existsSync(run.dir)).toBe(false);
    expect(r.log.entries.some((e) => e.msg === "stopped the browser the run left open")).toBe(true);
  });

  // Where the image's shim is installed it is the fallback, and this box has an agent-browser.
  it.skipIf(existsSync(path.join(AGENT_BIN_DIR, "agent-browser")))(
    "with no agent-browser on PATH, the daemon is still stopped and the dir removed",
    async () => {
      const run = freshRun();
      const { daemon, chrome, renderer, orphan } = open(run);
      const r = await end(run, { ...run.env, PATH: BASE_PATH });
      expect(r).toMatchObject({ closed: false, stopped: [daemon], problem: null });
      expect(await goneSoon(daemon)).toBe(true);
      expect(await goneSoon(chrome)).toBe(true);
      expect(await goneSoon(renderer)).toBe(true);
      expect(await goneSoon(orphan)).toBe(true);
      expect(existsSync(run.dir)).toBe(false);
    },
  );

  it("a Chrome its dead daemon left behind is stopped too", async () => {
    const run = freshRun();
    const { daemon, chrome, renderer, orphan } = open(run);
    process.kill(daemon, "SIGKILL");
    expect(await goneSoon(daemon)).toBe(true);
    writeFileSync(path.join(run.home, "stuck"), "");
    const r = await end(run);
    expect(r).toMatchObject({ stopped: [daemon], problem: null });
    expect(await goneSoon(chrome)).toBe(true);
    expect(await goneSoon(renderer)).toBe(true);
    expect(await goneSoon(orphan)).toBe(true);
  });

  it("a pid file naming another program (a reused pid) stops nothing", async () => {
    const run = freshRun();
    mkdirSync(run.dir, { mode: 0o700 });
    // Its own session leader (detached: setsid), as the daemon whose pid it took was.
    const other = spawn("sleep", ["300"], { detached: true, stdio: "ignore" });
    other.unref();
    const pid = other.pid!;
    started.push(pid);
    expect(readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]!.split(" ")[3]).toBe(
      String(pid),
    );
    writeFileSync(path.join(run.dir, "default.pid"), String(pid));
    // A close that does nothing, so the pid file is still there for the check.
    writeFileSync(path.join(run.home, "stuck"), "");
    const r = await end(run);
    expect(r).toMatchObject({ found: true, stopped: [], problem: null });
    expect(alive(pid)).toBe(true);
    expect(existsSync(run.dir)).toBe(false);
  });

  // Runs of one space share a run user (#400): a pid file in this run's dir that names another
  // run's daemon (planted by the run, or a stale pid) must not end that run's browser.
  it("a pid file naming another run's daemon stops nothing of that run", async () => {
    const run = freshRun();
    const other = freshRun();
    const theirs = open(other);
    mkdirSync(run.dir, { mode: 0o700 });
    writeFileSync(path.join(run.dir, "default.pid"), String(theirs.daemon));
    writeFileSync(path.join(run.home, "stuck"), "");
    const r = await end(run);
    expect(r).toMatchObject({ found: true, stopped: [], problem: null });
    expect(alive(theirs.daemon)).toBe(true);
    expect(alive(theirs.chrome)).toBe(true);
    expect(alive(theirs.renderer)).toBe(true);
    expect(alive(theirs.orphan)).toBe(true);
    expect(existsSync(run.dir)).toBe(false);
    expect(existsSync(path.join(other.dir, "default.pid"))).toBe(true);
    // Its own end still stops it.
    const mine = await end(other);
    expect(mine).toMatchObject({ found: true, closed: true, problem: null });
    expect(await goneSoon(theirs.daemon)).toBe(true);
    expect(await goneSoon(theirs.chrome)).toBe(true);
    expect(await goneSoon(theirs.renderer)).toBe(true);
    expect(await goneSoon(theirs.orphan)).toBe(true);
  });

  it("a planted link in the dir's place is left alone, and said", async () => {
    const run = freshRun();
    const target = path.join(run.home, "elsewhere");
    mkdirSync(target);
    writeFileSync(path.join(target, "keep"), "x");
    symlinkSync(target, run.dir);
    try {
      const r = await end(run);
      expect(r).toMatchObject({ found: true, stopped: [] });
      expect(r.problem).toMatch(/not a private dir/);
      expect(lstatSync(run.dir).isSymbolicLink()).toBe(true);
      expect(existsSync(path.join(target, "keep"))).toBe(true);
      expect(calls(run.home)).toEqual([]);
      expect(r.log.entries.some((e) => e.level === "warn")).toBe(true);
    } finally {
      rmSync(run.dir, { force: true });
    }
  });
});
