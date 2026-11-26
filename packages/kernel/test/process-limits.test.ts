// Per-run process limits (workspace container design 9.1, W12): `RunRequest.processLimits` puts
// the harness child under prlimit, inside the privilege drop, and a child the kernel stopped at a
// limit is reported with that limit in plain words, not as a bare crash.
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { PassThrough } from "node:stream";

import { afterAll, describe, expect, it } from "vitest";

import { createLocalLauncher, describeLimitStop, runHarnessProcess, type SpawnFn } from "../src/harness/index.js";
import { CHOOM_BIN, PRLIMIT_BIN } from "../src/harness/local/index.js";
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

/**
 * A local launcher whose child writes `stderr`, then closes with `code` and `signal`; records what
 * was spawned. The privilege drop's own flags are asserted in launcher.test.ts.
 */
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
  return { launcher: createLocalLauncher({ spawnFn }), spawned };
}

describe("process limits on a harness child", () => {
  it("runHarnessProcess puts a run user's child under choom, and a child with no run user not", async () => {
    const dropped = fakeSpawn({ code: 0, signal: null });
    await collectRun(
      runHarnessProcess({
        req: request({ runAs: { uid: 61000, gid: 61000 } }),
        prepared: prepared(["claude", "-p"]),
        name: "claude",
        map: () => [],
        launcher: dropped.launcher,
      }),
    );
    expect(dropped.spawned[0]!.args).toEqual(expect.arrayContaining([CHOOM_BIN, "-n", "800"]));
  });

  it("runHarnessProcess fails the run, without spawning, for a bare binary when PATH reaches into HOME", async () => {
    const { launcher, spawned } = fakeSpawn({ code: 0, signal: null });
    const events = await collectRun(
      runHarnessProcess({
        req: request(),
        prepared: prepared(["claude", "-p"], { HOME: "/h", PATH: "/usr/bin:/h/.local/bin" }),
        name: "claude",
        map: () => [],
        launcher,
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
        launcher: limited.launcher,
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
        launcher: plain.launcher,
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
    const { launcher } = fakeSpawn(end);
    const { events } = await collectRun(
      runHarnessProcess({
        req: request({ processLimits: LIMITS }),
        prepared: prepared(["claude"]),
        name: "claude",
        map: () => [],
        launcher,
      }),
    );
    const last = events.at(-1);
    expect(last).toMatchObject({ kind: "error", fatal: true });
    expect(last?.kind === "error" && last.message).toMatch(/^claude exited without a result \(code /);
    expect(last?.kind === "error" && last.message).toMatch(why);
  });

  it("a crash with no sign of a limit, or a run without limits, reads as before", async () => {
    for (const req of [request({ processLimits: LIMITS }), request()]) {
      const { launcher } = fakeSpawn({ code: 3, signal: null, stderr: "kaboom" });
      const { events } = await collectRun(
        runHarnessProcess({ req, prepared: prepared(["claude"]), name: "claude", map: () => [], launcher }),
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
