// Review C, F2: in users mode the host cannot empty what the run user made inside a runDir (a
// Cursor HOME per attempt), so the run user removes its own first. Two uids cannot be had here, so
// the calls are recorded; the real removal is checked on the homelab.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { makeRunTmp, removeRunDir, runTmpOf } from "../../src/runs/run-dir.js";

const RUN_AS = { uid: 61001, gid: 61001 };
const temps: string[] = [];
afterEach(() => temps.splice(0).forEach((t) => rmSync(t, { recursive: true, force: true })));

describe("removeRunDir", () => {
  // R2: the runDir is the host's, 0710: the run user cannot list it, so it is never handed the
  // runDir itself, only each child folder (2770/3770, the run's group), which it can.
  it("users mode: the host lists the runDir, the run user removes each child folder, then the host the rest", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "polvo-run-dir-"));
    temps.push(root);
    const runDir = path.join(root, "r1");
    mkdirSync(path.join(runDir, "cursor-home-abc", ".cursor"), { recursive: true });
    mkdirSync(path.join(runDir, "cursor-home-def"));
    mkdirSync(path.join(runDir, "cursor-config"));
    writeFileSync(path.join(runDir, "prompt.txt"), "x");
    symlinkSync(root, path.join(runDir, "link"));
    const calls: string[] = [];
    await removeRunDir(runDir, RUN_AS, true, {
      removeDirectory: (o) =>
        Promise.resolve(void calls.push(`as ${o.runAs?.uid ?? "host"}: ${o.path}`)),
      rm: (p) => Promise.resolve(void calls.push(`host: ${p}`)),
    });
    expect(calls.slice(0, -1).sort()).toEqual(
      ["cursor-config", "cursor-home-abc", "cursor-home-def"].map(
        (n) => `as 61001: ${path.join(runDir, n)}`,
      ),
    );
    expect(calls.at(-1)).toBe(`host: ${runDir}`);
    expect(calls).not.toContain(`as 61001: ${runDir}`);
  });

  it("users mode: one child's failure does not stop the others or the host", async () => {
    const calls: string[] = [];
    await removeRunDir("/data/runs/r5", RUN_AS, true, {
      childDirs: () => Promise.resolve(["a", "b"]),
      removeDirectory: (o) => {
        calls.push(`as run user: ${o.path}`);
        return o.path.endsWith("a") ? Promise.reject(new Error("EACCES")) : Promise.resolve();
      },
      rm: (p) => Promise.resolve(void calls.push(`host: ${p}`)),
    });
    expect(calls).toEqual([
      "as run user: /data/runs/r5/a",
      "as run user: /data/runs/r5/b",
      "host: /data/runs/r5",
    ]);
  });

  it("development (no run user) or no isolation: the host alone", async () => {
    for (const [runAs, users] of [
      [null, true],
      [RUN_AS, false],
    ] as const) {
      const calls: string[] = [];
      await removeRunDir("/data/runs/r2", runAs, users, {
        removeDirectory: () => Promise.resolve(void calls.push("as run user")),
        rm: (p) => Promise.resolve(void calls.push(`host: ${p}`)),
      });
      expect(calls).toEqual(["host: /data/runs/r2"]);
    }
  });

  it("never throws, and the host still tries when the run user's removal fails", async () => {
    const calls: string[] = [];
    await expect(
      removeRunDir("/data/runs/r3", RUN_AS, true, {
        childDirs: () => Promise.resolve(["cursor-home-abc"]),
        removeDirectory: () => Promise.reject(new Error("setpriv: permission denied")),
        rm: (p) => {
          calls.push(`host: ${p}`);
          return Promise.reject(new Error("EACCES"));
        },
      }),
    ).resolves.toBeUndefined();
    expect(calls).toEqual(["host: /data/runs/r3"]);
    // A runDir that cannot be listed: nothing for the run user, the host still tries.
    calls.length = 0;
    await removeRunDir("/data/runs/missing", RUN_AS, true, {
      childDirs: () => Promise.reject(new Error("ENOENT")),
      removeDirectory: () => Promise.resolve(void calls.push("as run user")),
      rm: (p) => Promise.resolve(void calls.push(`host: ${p}`)),
    });
    expect(calls).toEqual(["host: /data/runs/missing"]);
  });

  it("removes a real folder with the default host rm", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "polvo-run-dir-"));
    temps.push(root);
    const runDir = path.join(root, "r4");
    mkdirSync(path.join(runDir, "cursor-home-abc", ".cursor"), { recursive: true });
    writeFileSync(path.join(runDir, "cursor-home-abc", ".cursor", "mcp.json"), "{}");
    await removeRunDir(runDir, null, false, { removeDirectory: () => Promise.resolve() });
    expect(existsSync(runDir)).toBe(false);
  });
});

describe("makeRunTmp", () => {
  // Review M2: a run's TMPDIR is its own, made by the host in the runDir and given to the run user.
  it("makes <runDir>/tmp 0700 and chowns only that folder to the run user", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "polvo-run-tmp-"));
    temps.push(root);
    const runDir = path.join(root, "r1");
    mkdirSync(runDir);
    const chowned: string[] = [];
    const ops = {
      mkdir: (p: string, mode: number) => Promise.resolve(void mkdirSync(p, { mode })),
      lstat: (p: string) => Promise.resolve(lstatSync(p, { throwIfNoEntry: false }) ?? null),
      chown: (p: string, uid: number, gid: number) =>
        Promise.resolve(void chowned.push(`${p} ${uid}:${gid}`)),
    };
    const tmp = await makeRunTmp(runDir, RUN_AS, ops);
    expect(tmp).toBe(runTmpOf(runDir));
    expect(statSync(tmp).mode & 0o777).toBe(0o700);
    expect(chowned).toEqual([`${tmp} 61001:61001`]);
  });

  it("refuses a link in its place and chowns nothing", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "polvo-run-tmp-"));
    temps.push(root);
    const runDir = path.join(root, "r1");
    mkdirSync(runDir);
    symlinkSync(root, runTmpOf(runDir));
    const chowned: string[] = [];
    await expect(
      makeRunTmp(runDir, RUN_AS, {
        mkdir: () => Promise.resolve(),
        lstat: (p) => Promise.resolve(lstatSync(p, { throwIfNoEntry: false }) ?? null),
        chown: (p) => Promise.resolve(void chowned.push(p)),
      }),
    ).rejects.toThrow(/not a folder/);
    expect(chowned).toEqual([]);
  });
});
