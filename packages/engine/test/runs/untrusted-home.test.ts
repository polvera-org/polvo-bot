// Review R-02: in users mode an untrusted run's HOME must be reachable by the space's pool user,
// which is not in group polvo. The chowns cannot run on macOS, so they are recorded; the modes are
// real.
import { chownSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { freshUntrustedHome, type HomeOps } from "../../src/runs/untrusted-home.js";

let dataDir: string;
beforeEach(() => {
  dataDir = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-home-")));
  // On macOS a new directory takes its parent's group. Under /tmp (what `os.tmpdir()` falls back to
  // when TMPDIR is unset, e.g. inside turbo) that is `wheel`, and chmod then drops the setgid bit
  // the test checks. Our own primary group keeps it, as it does on Linux.
  chownSync(dataDir, process.getuid!(), process.getgid!());
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

describe("untrusted run HOME (R-02)", () => {
  it("gives <runId>/ the space's group, 0710, and the HOME inside 2770", async () => {
    const calls: string[] = [];
    const ops: HomeOps = {
      rm: (p) => Promise.resolve(void calls.push(`rm ${path.relative(dataDir, p)}`)),
      mkdir: (p, mode) => {
        calls.push(`mkdir ${path.relative(dataDir, p)} ${mode.toString(8)}`);
        if (existsSync(p)) return Promise.reject(Object.assign(new Error("exists"), { code: "EEXIST" }));
        mkdirSync(p, { mode });
        return Promise.resolve();
      },
      chmod: async (p, mode) => {
        calls.push(`chmod ${path.relative(dataDir, p)} ${mode.toString(8)}`);
        await chmod(p, mode);
      },
      chown: (p, uid, gid) => Promise.resolve(void calls.push(`chown ${path.relative(dataDir, p)} ${uid}:${gid}`)),
      selfUid: 999,
    };
    const home = await freshUntrustedHome(dataDir, "run-1", 61001, ops);
    expect(home).toBe(path.join(dataDir, "untrusted", "run-1", "home"));
    expect(calls).toEqual([
      "rm untrusted/run-1",
      "mkdir untrusted 711",
      "mkdir untrusted/run-1 710",
      "chmod untrusted/run-1 710",
      "chown untrusted/run-1 999:61001",
      "mkdir untrusted/run-1/home 2770",
      "chmod untrusted/run-1/home 2770",
      "chown untrusted/run-1/home 999:61001",
    ]);
    expect(statSync(path.dirname(home)).mode & 0o7777).toBe(0o710);
    expect(statSync(home).mode & 0o7777).toBe(0o2770);
  });

  it("chowns nothing in development (no space group)", async () => {
    const home = await freshUntrustedHome(dataDir, "run-2", null);
    expect(statSync(home).isDirectory()).toBe(true);
    expect(statSync(path.dirname(home)).mode & 0o777).toBe(0o710);
  });
});
