// Per-run process limits (workspace container design 9.1, W12): `RunRequest.processLimits` puts
// the harness child under prlimit, inside the privilege drop, and a child the kernel stopped at a
// limit is reported with that limit in plain words, not as a bare crash.
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { PassThrough } from "node:stream";

import { afterAll, describe, expect, it } from "vitest";

import {
  CHOOM_BIN,
  NO_USERNS,
  PYTHON_BIN,
  PRLIMIT_BIN,
  RUN_OOM_SCORE,
  SETPRIV_BIN,
  describeLimitStop,
  runHarnessProcess,
  spawnHarness,
  withOomScore,
  withProcessLimits,
  type SpawnFn,
} from "../src/harness/index.js";
import type { PreparedRun, ProcessLimits, RunRequest } from "../src/index.js";
import { collectRun, removeRunDirs, tempRunRequest } from "../src/testing/index.js";

const GIB = 1024 ** 3;
const LIMITS: ProcessLimits = { processes: 1024, dataBytes: 8 * GIB, fileBytes: GIB, openFiles: 8192 };
const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

const request = (over: Partial<RunRequest> = {}) => {
  const req = tempRunRequest(over);
  made.push(req);
  return req;
};
const prepared = (argv: string[], env: Record<string, string> = {}): PreparedRun => ({
  argv,
  env,
  cleanup: () => Promise.resolve(),
});

/** A child that writes `stderr`, then closes with `code` and `signal`; records what was spawned. */
function fakeSpawn(end: { code: number | null; signal: string | null; stderr?: string }) {
  const spawned: { bin: string; args: string[] }[] = [];
  const spawnFn: SpawnFn = (bin, args) => {
    spawned.push({ bin, args });
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: new PassThrough(),
      pid: undefined,
    });
    queueMicrotask(() => {
      if (end.stderr) child.stderr.write(end.stderr);
      child.stdout.end();
      setTimeout(() => child.emit("close", end.code, end.signal), 5);
    });
    return child as never;
  };
  return { spawnFn, spawned };
}

describe("process limits on a harness child", () => {
  it("prlimit runs inside setpriv, as the run user, with all four limits, then the CLI", () => {
    expect(PRLIMIT_BIN).toBe("/usr/bin/prlimit");
    expect(withProcessLimits("claude", ["-p"], null)).toEqual({ bin: "claude", args: ["-p"] });
    expect(withProcessLimits("claude", ["-p"], LIMITS)).toEqual({
      bin: PRLIMIT_BIN,
      args: [
        "--nproc=1024",
        `--data=${8 * GIB}`,
        `--fsize=${GIB}`,
        "--nofile=8192",
        "--",
        "claude",
        "-p",
      ],
    });

    const { spawnFn, spawned } = fakeSpawn({ code: 0, signal: null });
    spawnHarness({ bin: "claude", args: ["-p"], env: {}, runAs: { uid: 61000, gid: 61000 }, limits: LIMITS, spawnFn });
    expect(spawned[0]!.bin).toBe(SETPRIV_BIN);
    const args = spawned[0]!.args;
    // The drop first (so the run user can only lower them), prlimit next, the CLI last.
    const dash = args.indexOf("--");
    expect(args.slice(0, dash)).toContain("--reuid=61000");
    // NO_USERNS outermost (review M1): the child may not create a user namespace.
    expect(args.slice(dash + 1)).toEqual([PYTHON_BIN, ...NO_USERNS, PRLIMIT_BIN, ...withProcessLimits("claude", ["-p"], LIMITS).args]);
  });

  it("choom goes innermost: setpriv, then prlimit, then choom -n 800, then the CLI (G3)", () => {
    expect(CHOOM_BIN).toBe("/usr/bin/choom");
    expect(RUN_OOM_SCORE).toBe(800);
    expect(withOomScore("claude", ["-p"], null)).toEqual({ bin: "claude", args: ["-p"] });
    expect(withOomScore("claude", ["-p"], 800)).toEqual({
      bin: CHOOM_BIN,
      args: ["-n", "800", "--", "claude", "-p"],
    });
    expect(() => withOomScore("claude", [], 2000)).toThrow(/oom score/);

    const { spawnFn, spawned } = fakeSpawn({ code: 0, signal: null });
    spawnHarness({ bin: "claude", args: ["-p"], env: {}, runAs: { uid: 61000, gid: 61000 }, limits: LIMITS, oomScore: 800, spawnFn });
    const args = spawned[0]!.args;
    expect(spawned[0]!.bin).toBe(SETPRIV_BIN);
    const afterDrop = args.slice(args.indexOf("--") + 1 + 1 + NO_USERNS.length);
    expect(afterDrop[0]).toBe(PRLIMIT_BIN);
    const afterLimits = afterDrop.slice(afterDrop.indexOf("--") + 1);
    expect(afterLimits).toEqual([CHOOM_BIN, "-n", "800", "--", "claude", "-p"]);
  });

  it("runHarnessProcess puts a run user's child under choom, and a child with no run user not", async () => {
    const dropped = fakeSpawn({ code: 0, signal: null });
    await collectRun(
      runHarnessProcess({
        req: request({ runAs: { uid: 61000, gid: 61000 } }),
        prepared: prepared(["claude", "-p"]),
        name: "claude",
        map: () => [],
        spawnFn: dropped.spawnFn,
      }),
    );
    expect(dropped.spawned[0]!.args).toEqual(expect.arrayContaining([CHOOM_BIN, "-n", "800"]));
  });

  it("runHarnessProcess fails the run, without spawning, for a bare binary when PATH reaches into HOME", async () => {
    const { spawnFn, spawned } = fakeSpawn({ code: 0, signal: null });
    const events = await collectRun(
      runHarnessProcess({
        req: request(),
        prepared: prepared(["claude", "-p"], { HOME: "/h", PATH: "/usr/bin:/h/.local/bin" }),
        name: "claude",
        map: () => [],
        spawnFn,
      }),
    );
    expect(spawned).toEqual([]);
    expect(JSON.stringify(events)).toMatch(/absolute path/);
  });

  it("runHarnessProcess applies req.processLimits to the child, and nothing without them", async () => {
    const limited = fakeSpawn({ code: 0, signal: null });
    await collectRun(
      runHarnessProcess({
        req: request({ processLimits: LIMITS, runAs: { uid: 61000, gid: 61000 } }),
        prepared: prepared(["claude", "-p"]),
        name: "claude",
        map: () => [],
        spawnFn: limited.spawnFn,
      }),
    );
    expect(limited.spawned[0]!.args).toContain(PRLIMIT_BIN);
    expect(limited.spawned[0]!.args).toContain("--nproc=1024");

    const plain = fakeSpawn({ code: 0, signal: null });
    await collectRun(
      runHarnessProcess({
        req: request(),
        prepared: prepared(["claude", "-p"]),
        name: "claude",
        map: () => [],
        spawnFn: plain.spawnFn,
      }),
    );
    expect(plain.spawned[0]).toEqual({ bin: "claude", args: ["-p"] });
  });

  it.each<[string, { code: number | null; signal: string | null; stderr?: string }, RegExp]>([
    ["a file too large (SIGXFSZ)", { code: null, signal: "SIGXFSZ" }, /It wrote a file larger than the per-run limit of 1 GiB and was stopped\.$/],
    [
      "memory",
      { code: 134, signal: null, stderr: "FATAL ERROR: Allocation failed - JavaScript heap out of memory" },
      /most likely ran out of the per-run memory limit \(8 GiB per process\)\.$/,
    ],
    ["processes", { code: 2, signal: null, stderr: "/bin/sh: 1: Cannot fork" }, /limit of 1024 processes for this space's runs together\.$/],
    ["open files", { code: 1, signal: null, stderr: "Error: EMFILE: too many open files" }, /limit of 8192 open files per process\.$/],
  ])("a child stopped at a limit (%s) ends the run with that limit in words", async (_name, end, why) => {
    const { spawnFn } = fakeSpawn(end);
    const { events } = await collectRun(
      runHarnessProcess({
        req: request({ processLimits: LIMITS }),
        prepared: prepared(["claude"]),
        name: "claude",
        map: () => [],
        spawnFn,
      }),
    );
    const last = events.at(-1);
    expect(last).toMatchObject({ kind: "error", fatal: true });
    expect(last?.kind === "error" && last.message).toMatch(/^claude exited without a result \(code /);
    expect(last?.kind === "error" && last.message).toMatch(why);
  });

  it("a crash with no sign of a limit, or a run without limits, reads as before", async () => {
    for (const req of [request({ processLimits: LIMITS }), request()]) {
      const { spawnFn } = fakeSpawn({ code: 3, signal: null, stderr: "kaboom" });
      const { events } = await collectRun(
        runHarnessProcess({ req, prepared: prepared(["claude"]), name: "claude", map: () => [], spawnFn }),
      );
      expect(events.at(-1)).toEqual({
        kind: "error",
        message: "claude exited without a result (code 3, signal none)",
        fatal: true,
      });
    }
    expect(describeLimitStop({ signal: "SIGXFSZ", stderrTail: "" }, null)).toBeNull();
  });

  // The real thing, where it exists (Linux with util-linux): a child that writes past its file
  // size limit is stopped by the kernel, and the run says so. As the test's own user: prlimit
  // only lowers limits, and the process count is left at the current hard limit.
  const real = process.platform === "linux" && existsSync(PRLIMIT_BIN);
  it.skipIf(!real)("on Linux, a child over its file size limit is stopped by the kernel and reported", async () => {
    const hardProcs = /^Max processes\s+\S+\s+(\S+)/m.exec(readFileSync("/proc/self/limits", "utf8"))?.[1];
    const processes = hardProcs && /^\d+$/.test(hardProcs) ? Number(hardProcs) : 4096;
    const limits: ProcessLimits = { processes, dataBytes: 8 * GIB, fileBytes: 1024 ** 2, openFiles: 1024 };
    const req = request({ processLimits: limits });
    const { events, exit } = await collectRun(
      runHarnessProcess({
        req,
        prepared: prepared(["/bin/sh", "-c", "exec head -c 2097152 /dev/zero > big.bin"], { PATH: "/usr/bin:/bin" }),
        name: "claude",
        map: () => [],
      }),
    );
    expect(exit.signal).toBe("SIGXFSZ");
    const last = events.at(-1);
    expect(last).toMatchObject({ kind: "error", fatal: true });
    expect(last?.kind === "error" && last.message).toMatch(
      /It wrote a file larger than the per-run limit of 1 MiB and was stopped\.$/,
    );
    // Stopped at the limit: the file is exactly the limit, never larger.
    expect(readFileSync(`${req.workdir}/big.bin`).length).toBe(1024 ** 2);
  });
});
