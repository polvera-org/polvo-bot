// The launcher (01-launcher spec, step 2): the local launcher passes the conformance suite as the
// developer's own user, builds a run user's command line as the privilege drop always has, holds
// a run user around `exec` and never around `spawn`, and refuses to sweep the app itself. And the
// one place a run becomes a spec, `launchSpecOf`.
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";

import { afterEach, describe, expect, it } from "vitest";

import {
  HOST,
  LauncherError,
  NO_USERNS,
  PYTHON_BIN,
  addRunUserHold,
  bindLauncher,
  bindRunLauncher,
  createLineSplitter,
  createLocalLauncher,
  currentLauncher,
  currentRunLauncher,
  runHarnessDuplex,
  runHarnessProcess,
  launchNetworkOf,
  launchSpecOf,
  runIdentity,
  type LaunchExit,
  type LaunchSpec,
  type Launcher,
  type SpawnFn,
} from "../src/harness/index.js";
import {
  CHOOM_BIN,
  PRLIMIT_BIN,
  RUN_OOM_SCORE,
  SETPRIV_BIN,
  dropPrivileges,
  withOomScore,
  withProcessLimits,
} from "../src/harness/local/index.js";
import { stopOrphanProcess } from "../src/harness/local/reap.js";
import type { PreparedRun, ProcessLimits, RunRequest } from "../src/index.js";
import { launcherConformance, registerConformance, removeRunDirs, tempRunRequest } from "../src/testing/index.js";

const made: RunRequest[] = [];
afterEach(() => made.splice(0).forEach(removeRunDirs));
const request = (over: Partial<RunRequest> = {}) => {
  const req = tempRunRequest(over);
  made.push(req);
  return req;
};
const prepared = (argv: string[], env: Record<string, string> = {}, stdin?: string): PreparedRun => ({
  argv,
  env,
  ...(stdin !== undefined ? { stdin } : {}),
  cleanup: () => Promise.resolve(),
});

/** A spawn that records each command and answers with a child that exits 0 at once. */
function recordingSpawn(o: { stdout?: string; code?: number } = {}) {
  const spawned: { bin: string; args: string[]; opts: Record<string, unknown> }[] = [];
  const spawnFn: SpawnFn = (bin, args, opts) => {
    spawned.push({ bin, args, opts });
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: new PassThrough(),
      pid: undefined,
    });
    queueMicrotask(() => {
      child.stdout.end(o.stdout ?? "");
      child.stderr.end();
      setTimeout(() => child.emit("close", o.code ?? 0, null), 5);
    });
    return child as never;
  };
  return { spawnFn, spawned };
}

describe("the local launcher, as the current user", () => {
  registerConformance(launcherConformance(() => createLocalLauncher()), it);
});

describe("the local launcher", () => {
  it("starts a run user's command under setpriv, the user-namespace filter, prlimit and choom, in that order", () => {
    const { spawnFn, spawned } = recordingSpawn();
    const launcher = createLocalLauncher({
      spawnFn,
      bins: { setpriv: "/x/setpriv", prlimit: "/x/prlimit", choom: "/x/choom", python: "/x/python3" },
    });
    launcher.spawn({
      label: "run:r1",
      argv: ["/opt/cli", "-p"],
      env: { PATH: "/usr/bin" },
      cwd: "/w",
      as: runIdentity({ uid: 61001, gid: 61001 }),
      folders: [{ path: "/w", mode: "rw" }],
      limits: { processes: 64, dataBytes: 1024, fileBytes: 2048, openFiles: 32 },
      oomVictim: true,
    });
    const { bin, args, opts } = spawned[0]!;
    expect(bin).toBe("/x/setpriv");
    const afterDrop = args.slice(args.indexOf("--") + 1);
    expect(afterDrop[0]).toBe("/x/python3");
    const afterFilter = afterDrop.slice(afterDrop.indexOf("/x/prlimit"));
    expect(afterFilter).toEqual([
      "/x/prlimit",
      "--nproc=64",
      "--data=1024",
      "--fsize=2048",
      "--nofile=32",
      "--",
      "/x/choom",
      "-n",
      "800",
      "--",
      "/opt/cli",
      "-p",
    ]);
    // The spec's env exactly, its own group, never node's uid/gid options.
    expect(opts).toMatchObject({ detached: true, env: { PATH: "/usr/bin" }, cwd: "/w" });
    expect(opts).not.toHaveProperty("uid");
  });

  it("starts the host and a run identity with no run user as itself, and lets the sandbox launcher make a user namespace", () => {
    const { spawnFn, spawned } = recordingSpawn();
    const launcher = createLocalLauncher({ spawnFn });
    const spec = { label: "x", argv: ["/bin/true"], env: {}, cwd: "/", folders: [] };
    launcher.spawn({ ...spec, as: HOST, oomVictim: true });
    launcher.spawn({ ...spec, as: runIdentity(null), oomVictim: true });
    expect(spawned.map((s) => [s.bin, s.args])).toEqual([
      ["/bin/true", []],
      ["/bin/true", []],
    ]);
    launcher.spawn({ ...spec, argv: ["/usr/bin/unshare", "-rn"], as: runIdentity({ uid: 2, gid: 2 }), local: { userNamespace: true } });
    expect(spawned[2]!.args.slice(-3)).toEqual(["--", "/usr/bin/unshare", "-rn"]);
  });

  it("reports a program that cannot start as not started, with the reason, and no orphan", async () => {
    const h = createLocalLauncher().spawn({
      label: "x",
      argv: ["/nonexistent/polvo-nope"],
      env: {},
      cwd: "/",
      as: runIdentity(null),
      folders: [],
    });
    expect(h.started).toBe(false);
    expect(h.orphan).toBeNull();
    expect(await h.exit).toMatchObject({ code: null, spawnError: "ENOENT", unavailable: false });
  });

  it("refuses a malformed spec before anything starts", async () => {
    const { spawnFn, spawned } = recordingSpawn();
    const launcher = createLocalLauncher({ spawnFn });
    const base = { label: "x", argv: ["/bin/true"], env: {}, cwd: "/w", as: runIdentity(null) };
    expect(() => launcher.spawn(base)).toThrow(/declare its folders/);
    expect(() => launcher.spawn({ ...base, folders: [{ path: "/a", mode: "rw" }] })).toThrow(/not inside a declared folder/);
    expect(() =>
      launcher.spawn({ ...base, folders: [{ path: "/w", mode: "rw" }, { path: "/w/x", mode: "ro" }] }),
    ).toThrow(/inside another declared folder/);
    expect(() =>
      launcher.spawn({ ...base, folders: [{ path: "/w", mode: "rw" }], network: { kind: "endpoints", endpoints: [{ port: 0 }] } }),
    ).toThrow(LauncherError);
    expect(() =>
      launcher.spawn({ ...base, argv: ["claude"], env: { HOME: "/h", PATH: "/h/bin" }, folders: [{ path: "/w", mode: "rw" }] }),
    ).toThrow(/absolute path/);
    await expect(launcher.exec({ ...base, timeoutMs: 0 })).rejects.toThrow(LauncherError);
    expect(spawned).toEqual([]);
  });

  it("holds a run user around exec, from before the start until the end, and never around spawn", async () => {
    const events: string[] = [];
    const { spawnFn } = recordingSpawn();
    const wrapped: SpawnFn = (bin, args, opts) => {
      events.push("start");
      return spawnFn(bin, args, opts);
    };
    const remove = addRunUserHold((runAs) => {
      events.push(`hold ${runAs.uid}`);
      return Promise.resolve(() => void events.push(`release ${runAs.uid}`));
    });
    try {
      const launcher = createLocalLauncher({ spawnFn: wrapped });
      const as = runIdentity({ uid: 61001, gid: 61001 });
      await launcher.exec({ label: "x", argv: ["/bin/true"], env: {}, cwd: "/", as, timeoutMs: 1000 });
      expect(events).toEqual(["hold 61001", "start", "release 61001"]);
      events.length = 0;
      await launcher.exec({ label: "x", argv: ["/bin/true"], env: {}, cwd: "/", as: HOST, timeoutMs: 1000 });
      await launcher.spawn({ label: "x", argv: ["/bin/true"], env: {}, cwd: "/", as, folders: [] }).exit;
      expect(events).toEqual(["start", "start"]);
    } finally {
      remove();
    }
  });

  it("sweep refuses uid 0, the app's own uid, the host and a run identity with no run user", async () => {
    const { spawnFn, spawned } = recordingSpawn();
    const launcher = createLocalLauncher({ spawnFn });
    await expect(launcher.sweep(HOST, { graceMs: 0 })).rejects.toThrow(/host/);
    await expect(launcher.sweep(runIdentity(null), { graceMs: 0 })).rejects.toThrow(/app's own user/);
    await expect(launcher.sweep(runIdentity({ uid: 0, gid: 0 }), { graceMs: 0 })).rejects.toThrow(/uid 0/);
    const own = process.getuid?.();
    if (own !== undefined && own > 0)
      await expect(launcher.sweep(runIdentity({ uid: own, gid: own }), { graceMs: 0 })).rejects.toThrow(/own uid/);
    expect(spawned).toEqual([]);
  });

  it("sweeps as the uid itself: the kill script with no grace, the stop script with one", async () => {
    const { spawnFn, spawned } = recordingSpawn();
    const launcher = createLocalLauncher({ spawnFn, bins: { setpriv: "/x/setpriv" } });
    expect(await launcher.sweep(runIdentity({ uid: 61001, gid: 61001 }), { graceMs: 0 })).toBe(true);
    expect(await launcher.sweep(runIdentity({ uid: 61001, gid: 61001 }), { graceMs: 1500 })).toBe(true);
    for (const s of spawned) {
      expect(s.bin).toBe("/x/setpriv");
      expect(s.args).toEqual(expect.arrayContaining(["--reuid=61001", "--regid=61001", "/bin/sh", "-c"]));
    }
    expect(spawned[0]!.args.slice(-2)).toEqual(["polvo-kill", "61001"]);
    expect(spawned[1]!.args.slice(-3)).toEqual(["polvo-stop", "61001", "15"]);
    const failing = createLocalLauncher({ spawnFn: recordingSpawn({ code: 1 }).spawnFn });
    expect(await failing.sweep(runIdentity({ uid: 61001, gid: 61001 }), { graceMs: 0 })).toBe(false);
  });

  it("reap leaves a process it cannot name alone", async () => {
    const launcher = createLocalLauncher();
    expect(await launcher.reap({ label: "run:r1", since: new Date(), graceMs: 10 })).toBe("mismatch");
    expect(await launcher.reap({ label: "run:r1", since: new Date(), graceMs: 10, pid: 1, command: "x" })).toBe("mismatch");
  });

  // Moved from the engine's gaps test (gap 10) with recovery/processes.ts.
  it("reap stops a group that is the recorded process, never one that is not", async () => {
    const launcher = createLocalLauncher();
    // A process that leads its own group and runs until stopped, like a harness CLI.
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    child.unref();
    const pid = child.pid!;
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const orphan = { label: "run:r1", pid, graceMs: 200 };
    try {
      // A different command line: left alone.
      expect(await launcher.reap({ ...orphan, command: "/no/such/claude", since: new Date() })).toBe("mismatch");
      // Started long after the run row: a reused pid, left alone.
      expect(await launcher.reap({ ...orphan, command: process.execPath, since: new Date(Date.now() + 60_000) })).toBe(
        "mismatch",
      );
      // `ps` that cannot answer: left alone.
      expect(
        await stopOrphanProcess({
          pid,
          command: process.execPath,
          since: new Date(Date.now() - 60_000),
          graceMs: 200,
          inspect: () => Promise.reject(new Error("no ps")),
        }),
      ).toBe("unknown");
      expect(alive()).toBe(true);

      expect(await launcher.reap({ ...orphan, command: process.execPath, since: new Date(Date.now() - 60_000) })).toBe(
        "stopped",
      );
      const until = Date.now() + 15_000;
      while (alive() && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
      expect(alive()).toBe(false);
      expect(await launcher.reap({ ...orphan, command: process.execPath, since: new Date(0) })).toBe("gone");
    } finally {
      if (alive()) process.kill(-pid, "SIGKILL");
    }
  });

  it("exec holds the command back while its output stream is full, instead of piling up its output", async () => {
    const total = 8 * 1024 * 1024;
    let taken = 0;
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    // A reader that takes nothing until the test lets it.
    const output = new Writable({
      highWaterMark: 16 * 1024,
      write(chunk: Buffer, _enc, done) {
        taken += chunk.length;
        void released.then(() => done());
      },
    });
    const pending = createLocalLauncher().exec({
      label: "x",
      argv: [process.execPath, "-e", `process.stdout.write(Buffer.alloc(${total}))`],
      env: {},
      cwd: "/",
      as: HOST,
      timeoutMs: 30_000,
      output,
    });
    await new Promise((r) => setTimeout(r, 500));
    // Without the hold, all 8 MiB would have gone into the stream's buffer by now.
    expect(output.writableLength).toBeLessThan(1024 * 1024);
    release();
    const r = await pending;
    expect(r.code).toBe(0);
    expect(taken).toBe(total);
  });

  it("exec loses nothing of a command that ended while its output was held back", async () => {
    // Small enough to sit in the pipe once the command has exited; the reader takes it later than
    // the wait for a grandchild's pipes (2 s).
    const total = 100 * 1024;
    const chunks: Buffer[] = [];
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    const output = new Writable({
      highWaterMark: 1024,
      write(chunk: Buffer, _enc, done) {
        chunks.push(chunk);
        void released.then(() => done());
      },
    });
    const pending = createLocalLauncher().exec({
      label: "x",
      argv: [process.execPath, "-e", `process.stdout.write(Buffer.alloc(${total}, 7))`],
      env: {},
      cwd: "/",
      as: HOST,
      timeoutMs: 30_000,
      output,
    });
    setTimeout(release, 3000);
    const r = await pending;
    expect(r.code).toBe(0);
    expect(Buffer.concat(chunks)).toEqual(Buffer.alloc(total, 7));
  });

  it("proves nothing until the host says who proves it, then asks at every call", () => {
    const launcher = createLocalLauncher();
    expect(launcher.capabilities()).toMatchObject({ backend: "local", isolation: { ok: false }, computer: { ok: false } });
    let ok = true;
    launcher.prove(() => ({
      isolation: ok ? { ok: true, reason: null } : { ok: false, reason: "a line failed" },
      computer: { ok: false, reason: "off" },
    }));
    expect(launcher.capabilities().isolation).toEqual({ ok: true, reason: null });
    ok = false;
    expect(launcher.capabilities().isolation).toEqual({ ok: false, reason: "a line failed" });
  });
});

// The command lines of local/privileges.ts. This is the only place their exact flags are asserted.
// Moved from harness.test.ts and process-limits.test.ts with the functions.
describe("the privilege drop", () => {
  const GIB = 1024 ** 3;
  const LIMITS: ProcessLimits = { processes: 1024, dataBytes: 8 * GIB, fileBytes: GIB, openFiles: 8192 };
  const run = (over: Partial<LaunchSpec> = {}) => {
    const { spawnFn, spawned } = recordingSpawn();
    createLocalLauncher({ spawnFn }).spawn({
      label: "run:x",
      argv: ["claude", "-p"],
      env: {},
      cwd: "/",
      as: runIdentity({ uid: 61000, gid: 61000 }),
      folders: [],
      ...over,
    });
    return spawned[0]!;
  };

  it("drops privileges through setpriv with every capability set cleared, never node's uid/gid", () => {
    expect(dropPrivileges("claude", ["-p"], null)).toEqual({ bin: "claude", args: ["-p"] });
    expect(dropPrivileges("claude", ["-p"], { uid: 2001, gid: 2002 })).toEqual({
      bin: SETPRIV_BIN,
      args: [
        "--reuid=2001",
        "--regid=2002",
        "--clear-groups",
        "--inh-caps=-all",
        "--ambient-caps=-all",
        "--bounding-set=-all",
        "--no-new-privs",
        "--",
        PYTHON_BIN,
        ...NO_USERNS,
        "claude",
        "-p",
      ],
    });
    // Only the sandbox launcher may create a user namespace (review M1).
    expect(
      dropPrivileges("unshare", ["-rn"], { uid: 2001, gid: 2002 }, SETPRIV_BIN, { allowUserNamespace: true }).args.slice(-3),
    ).toEqual(["--", "unshare", "-rn"]);
    expect(SETPRIV_BIN).toBe("/usr/bin/setpriv");
    expect(dropPrivileges("git", [], { uid: 1, gid: 1 }, "/opt/fake-setpriv").bin).toBe("/opt/fake-setpriv");

    const spawned = run({ as: runIdentity({ uid: 2001, gid: 2002 }) });
    expect(spawned.bin).toBe(SETPRIV_BIN);
    expect(spawned.args).toEqual(dropPrivileges("claude", ["-p"], { uid: 2001, gid: 2002 }).args);
    expect(spawned.opts).toMatchObject({ detached: true, env: {} });
    expect(spawned.opts).not.toHaveProperty("uid");
    expect(spawned.opts).not.toHaveProperty("gid");
  });

  it("prlimit runs inside setpriv, as the run user, with all four limits, then the CLI", () => {
    expect(PRLIMIT_BIN).toBe("/usr/bin/prlimit");
    expect(withProcessLimits("claude", ["-p"], null)).toEqual({ bin: "claude", args: ["-p"] });
    expect(withProcessLimits("claude", ["-p"], LIMITS)).toEqual({
      bin: PRLIMIT_BIN,
      args: ["--nproc=1024", `--data=${8 * GIB}`, `--fsize=${GIB}`, "--nofile=8192", "--", "claude", "-p"],
    });
    const spawned = run({ limits: LIMITS });
    expect(spawned.bin).toBe(SETPRIV_BIN);
    const dash = spawned.args.indexOf("--");
    expect(spawned.args.slice(0, dash)).toContain("--reuid=61000");
    // NO_USERNS outermost (review M1): the child may not create a user namespace.
    expect(spawned.args.slice(dash + 1)).toEqual([
      PYTHON_BIN,
      ...NO_USERNS,
      PRLIMIT_BIN,
      ...withProcessLimits("claude", ["-p"], LIMITS).args,
    ]);
  });

  it("choom goes innermost: setpriv, then prlimit, then choom -n 800, then the CLI (G3)", () => {
    expect(CHOOM_BIN).toBe("/usr/bin/choom");
    expect(RUN_OOM_SCORE).toBe(800);
    expect(withOomScore("claude", ["-p"], null)).toEqual({ bin: "claude", args: ["-p"] });
    expect(withOomScore("claude", ["-p"], 800)).toEqual({ bin: CHOOM_BIN, args: ["-n", "800", "--", "claude", "-p"] });
    expect(() => withOomScore("claude", [], 2000)).toThrow(/oom score/);
    const { bin, args } = run({ limits: LIMITS, oomVictim: true });
    expect(bin).toBe(SETPRIV_BIN);
    const afterDrop = args.slice(args.indexOf("--") + 1 + 1 + NO_USERNS.length);
    expect(afterDrop[0]).toBe(PRLIMIT_BIN);
    expect(afterDrop.slice(afterDrop.indexOf("--") + 1)).toEqual([CHOOM_BIN, "-n", "800", "--", "claude", "-p"]);
    // No run user, no choom: the app's own processes are not offered to the OOM killer first.
    expect(run({ as: runIdentity(null), oomVictim: true })).toMatchObject({ bin: "claude", args: ["-p"] });
  });

  it("stays inside the local launcher: @polvo/kernel/harness exports none of its pieces", async () => {
    const harness: Record<string, unknown> = await import("../src/harness/index.js");
    for (const name of [
      "dropPrivileges",
      "withProcessLimits",
      "withOomScore",
      "spawnHarness",
      "probeChildCaps",
      "SETPRIV_BIN",
      "PRLIMIT_BIN",
      "CHOOM_BIN",
      "RUN_OOM_SCORE",
      "holdRunUser",
      "withRunUser",
    ])
      expect(harness, name).not.toHaveProperty(name);
  });
});

describe("bindLauncher", () => {
  it("binds one launcher for the process, and its undo puts the earlier one back", () => {
    const before = currentLauncher();
    expect(currentLauncher()).toBe(before); // one default, not one per call
    const a = createLocalLauncher();
    const b = createLocalLauncher();
    const undoA = bindLauncher(a);
    expect(currentLauncher()).toBe(a);
    const undoB = bindLauncher(b);
    expect(currentLauncher()).toBe(b);
    undoB();
    expect(currentLauncher()).toBe(a);
    undoB(); // twice is safe
    expect(currentLauncher()).toBe(a);
    undoA();
    expect(currentLauncher()).toBe(before);
  });
});

/** A launcher whose every spawn ends at once with `exit`, and that records the specs. */
function endingLauncher(exit: Partial<LaunchExit> = {}): Launcher & { specs: LaunchSpec[] } {
  const specs: LaunchSpec[] = [];
  const full: LaunchExit = { code: 0, signal: null, stderrTail: "", spawnError: null, unavailable: false, ...exit };
  const fail = () => Promise.reject(new Error("not used"));
  return {
    specs,
    spawn(spec) {
      specs.push(spec);
      return {
        stdout: (async function* () {})(),
        write: () => {},
        end: () => {},
        cancel: () => Promise.resolve(),
        cancelled: () => false,
        exit: Promise.resolve(full),
        started: true,
        orphan: null,
      };
    },
    exec: fail,
    sweep: fail,
    reap: () => Promise.resolve("unknown"),
    capabilities: () => ({
      backend: "test",
      isolation: { ok: false, reason: "test" },
      computer: { ok: false, reason: "test" },
    }),
  };
}

/** Every event of a run, in order. */
async function eventsOf(handle: { events: AsyncIterable<unknown>; exit: Promise<unknown> }): Promise<unknown[]> {
  const out: unknown[] = [];
  for await (const ev of handle.events) out.push(ev);
  await handle.exit;
  return out;
}

describe("bindRunLauncher", () => {
  it("harness runs start through the run launcher; everything else keeps the process's launcher", async () => {
    const all = endingLauncher();
    const runs = endingLauncher();
    const undoAll = bindLauncher(all);
    try {
      expect(currentRunLauncher()).toBe(all); // nothing bound for runs: the process's launcher
      const undoRuns = bindRunLauncher(runs);
      expect(currentRunLauncher()).toBe(runs);
      expect(currentLauncher()).toBe(all);
      const req = request();
      await eventsOf(runHarnessProcess({ req, prepared: prepared(["/opt/cli"]), name: "cli", map: () => [] }));
      await eventsOf(
        runHarnessDuplex({ req, prepared: prepared(["/opt/cli"]), name: "cli", drive: () => Promise.resolve(), settleMs: 0 }),
      );
      expect(runs.specs.map((s) => s.label)).toEqual([`run:${req.runId}`, `run:${req.runId}`]);
      expect(all.specs).toEqual([]);
      undoRuns();
      undoRuns(); // twice is safe
      expect(currentRunLauncher()).toBe(all);
    } finally {
      undoAll();
    }
  });
});

describe("a harness run whose launcher could not run it", () => {
  const fatalOf = async (exit: Partial<LaunchExit>) => {
    const events = await eventsOf(
      runHarnessProcess({
        req: request(),
        prepared: prepared(["/opt/cli"]),
        name: "cli",
        map: () => [],
        launcher: endingLauncher(exit),
      }),
    );
    return events.at(-1);
  };

  it("unavailable: a fatal error that says nothing ran, not a crash with no code", async () => {
    expect(await fatalOf({ code: null, unavailable: true })).toEqual({
      kind: "error",
      message:
        "could not start cli: the sandbox service did not answer, so nothing ran. Try again; if it keeps failing, check the sandbox service.",
      fatal: true,
    });
  });

  it("no code and no signal (a lost sandbox): a fatal error the owner can read", async () => {
    expect(await fatalOf({ code: null, signal: null, stderrTail: "polvo: gone" })).toEqual({
      kind: "error",
      message:
        "cli was lost: its sandbox went away (the sandbox service restarted, or the sandbox was stopped), so how it ended is not known. Start it again.",
      fatal: true,
    });
  });

  it("a code or a signal keeps the message it always had", async () => {
    expect(await fatalOf({ code: 3 })).toMatchObject({ message: "cli exited without a result (code 3, signal none)" });
  });

  it("duplex: a lost sandbox is the same one fatal error, after a drive that read until the peer went", async () => {
    const events = await eventsOf(
      runHarnessDuplex({
        req: request(),
        prepared: prepared(["/opt/cli"]),
        name: "cli",
        drive: async (t) => {
          for await (const line of t.lines) void line;
        },
        settleMs: 0,
        launcher: endingLauncher({ code: null, signal: null, stderrTail: "polvo: gone" }),
      }),
    );
    expect(events).toEqual([
      {
        kind: "error",
        message:
          "cli was lost: its sandbox went away (the sandbox service restarted, or the sandbox was stopped), so how it ended is not known. Start it again.",
        fatal: true,
      },
    ]);
  });
});

describe("launchSpecOf", () => {
  it("a run's spec: its label, identity, cwd, env and input, limits, and whether it goes first under memory pressure", () => {
    const req = request({ runAs: { uid: 61001, gid: 61001 }, processLimits: { processes: 1, dataBytes: 2, fileBytes: 3, openFiles: 4 } });
    const spec = launchSpecOf(req, prepared(["/opt/cli", "-p"], { PATH: "/usr/bin" }, "the prompt"), { stdin: "end" });
    expect(spec).toMatchObject({
      label: `run:${req.runId}`,
      argv: ["/opt/cli", "-p"],
      env: { PATH: "/usr/bin" },
      cwd: req.workdir,
      as: { kind: "run", runAs: { uid: 61001, gid: 61001 } },
      limits: req.processLimits,
      oomVictim: true,
      stderr: "tail",
      stdin: "end",
      input: "the prompt",
    });
    const dev = launchSpecOf(request(), prepared(["/opt/cli"], {}, "p"), { stdin: "open" });
    expect(dev).toMatchObject({ as: { kind: "run", runAs: null }, oomVictim: false, stdin: "open" });
    expect(dev).not.toHaveProperty("input");
  });

  it("declares the run's folders, read-write, with a folder inside another dropped", () => {
    const req = request();
    req.extraDirs = [`${req.workdir}/sub`, "/srv/other"];
    req.memoryDir = "/srv/memory/ada";
    req.knowledgeDir = "/srv/memory/_shared";
    const paths = launchSpecOf(req, prepared(["/opt/cli"]), { stdin: "end" }).folders!.map((f) => f.path);
    expect(paths).toEqual(
      expect.arrayContaining([req.workdir, "/srv/other", "/srv/memory/ada", "/srv/memory/_shared", req.home, req.runDir]),
    );
    // Only the two folders, never the memory root with its `.git`.
    expect(paths).not.toContain("/srv/memory");
    expect(paths).not.toContain(`${req.workdir}/sub`);
    expect(new Set(paths).size).toBe(paths.length);
    for (const f of launchSpecOf(req, prepared(["/opt/cli"]), { stdin: "end" }).folders!) expect(f.mode).toBe("rw");
  });

  it("says what each folder is, and declares the checkouts' mirrors read-only", () => {
    const req = request({
      extraDirs: ["/srv/checkouts/s1--w2"],
      memoryDir: "/srv/memory/ada",
      knowledgeDir: "/srv/memory/_shared",
      stateDir: "/srv/harness-state",
      mirrorDirs: ["/srv/repos/w1.git", "/srv/repos/w2.git"],
    });
    const folders = launchSpecOf(req, prepared(["/opt/cli"]), { stdin: "end" }).folders!;
    expect(folders).toEqual([
      { path: req.workdir, mode: "rw", role: "workdir" },
      { path: "/srv/checkouts/s1--w2", mode: "rw", role: "extra" },
      { path: "/srv/memory/ada", mode: "rw", role: "memory" },
      { path: "/srv/memory/_shared", mode: "rw", role: "shared" },
      { path: req.home, mode: "rw", role: "home" },
      { path: req.runDir, mode: "rw", role: "run" },
      { path: "/srv/harness-state", mode: "rw", role: "state" },
      { path: "/srv/repos/w1.git", mode: "ro", role: "mirror" },
      { path: "/srv/repos/w2.git", mode: "ro", role: "mirror" },
    ]);
  });

  it("mounts the host authority folder read-only when the run has one", () => {
    const req = request({ authorityDir: "/var/lib/polvo/authority/space/run" });
    const folders = launchSpecOf(req, prepared(["/opt/cli"]), { stdin: "end" }).folders!;
    expect(folders).toContainEqual({
      path: "/var/lib/polvo/authority/space/run",
      mode: "ro",
      role: "authority",
    });
  });

  it("declares exactly the loopback ports it was told to use; open in development, with no proxy", () => {
    const req = request({
      mcp: { name: "polvo", url: "http://127.0.0.1:4421/mcp", token: "t", tools: [] },
      modelProxy: { url: "http://localhost:4423/v1", token: "t" },
    });
    const env = { HTTPS_PROXY: "http://127.0.0.1:4422", HTTP_PROXY: "http://127.0.0.1:4422" };
    expect(launchSpecOf(req, prepared(["/opt/cli"], env), { stdin: "end" }).network).toEqual({
      kind: "endpoints",
      endpoints: [{ port: 4421 }, { port: 4422 }, { port: 4423 }],
    });
    expect(launchSpecOf(req, prepared(["/opt/cli"], {}), { stdin: "end" }).network).toEqual({ kind: "open" });
    // A host that is not loopback is never an endpoint.
    expect(launchNetworkOf(env, ["https://api.example.com/v1"])).toEqual({ kind: "endpoints", endpoints: [{ port: 4422 }] });
  });

  it("declares the credential proxy's port, also when the harness has no model proxy (#394)", () => {
    const credentialProxy = { url: "http://127.0.0.1:4423" };
    const env = { HTTPS_PROXY: "http://127.0.0.1:4422", HTTP_PROXY: "http://127.0.0.1:4422" };
    expect(launchSpecOf(request({ credentialProxy, modelProxy: null }), prepared(["/opt/cli"], env), { stdin: "end" }).network).toEqual({
      kind: "endpoints",
      endpoints: [{ port: 4422 }, { port: 4423 }],
    });
    // A run user with its network off: the credential proxy is its only way out.
    const runAs = { uid: 61001, gid: 61001 };
    expect(launchSpecOf(request({ runAs, credentialProxy }), prepared(["/opt/cli"], {}), { stdin: "end" }).network).toEqual({
      kind: "endpoints",
      endpoints: [{ port: 4423 }],
    });
  });

  it("declares the test database's port; a Postgres URL without one means 5432", () => {
    const env = { HTTPS_PROXY: "http://127.0.0.1:4422", POLVO_TEST_DATABASE_URL: "postgres://r:p@127.0.0.1:5442/run_1" };
    expect(launchSpecOf(request(), prepared(["/opt/cli"], env), { stdin: "end" }).network).toEqual({
      kind: "endpoints",
      endpoints: [{ port: 4422 }, { port: 5442 }],
    });
    const bare = { ...env, POLVO_TEST_DATABASE_URL: "postgresql://r:p@localhost/run_1" };
    expect(launchSpecOf(request(), prepared(["/opt/cli"], bare), { stdin: "end" }).network).toEqual({
      kind: "endpoints",
      endpoints: [{ port: 4422 }, { port: 5432 }],
    });
  });

  it("never declares an open network for a run user: no proxy means its loopback URLs only", () => {
    const runAs = { uid: 61001, gid: 61001 };
    const mcp = { name: "polvo" as const, url: "http://127.0.0.1:4421/mcp", token: "t", tools: [] };
    expect(launchSpecOf(request({ runAs, mcp }), prepared(["/opt/cli"], {}), { stdin: "end" }).network).toEqual({
      kind: "endpoints",
      endpoints: [{ port: 4421 }],
    });
    expect(launchSpecOf(request({ runAs }), prepared(["/opt/cli"], {}), { stdin: "end" }).network).toEqual({ kind: "none" });
  });
});

describe("createLineSplitter", () => {
  it("cuts on \\n, drops a trailing \\r, decodes characters split across chunks, keeps an unterminated last line", () => {
    const split = createLineSplitter();
    const bytes = new TextEncoder().encode("a\r\nü\nlast");
    const out = [...split.push(bytes.subarray(0, 2)), ...split.push(bytes.subarray(2, 5)), ...split.push(bytes.subarray(5))];
    expect([...out, ...split.end()]).toEqual(["a", "ü", "last"]);
    expect(createLineSplitter().end()).toEqual([]);
  });
});
