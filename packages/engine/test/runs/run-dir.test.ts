// Review C, F2: in users mode the host cannot empty what the run user made inside a runDir (a
// Cursor HOME per attempt), so the run user removes its own first. Two uids cannot be had here, so
// the calls are recorded; the real removal is checked on the homelab.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
  // runDir itself, only each child folder (2770/3770, the run's group), which it can. N1: the host
  // then removes the runDir's own entries one level deep, never a recursive delete by path.
  it("users mode: the run user removes each child folder, then the host its own entries, one level", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "polvo-run-dir-"));
    temps.push(root);
    const runDir = path.join(root, "r1");
    mkdirSync(path.join(runDir, "cursor-home-abc", ".cursor"), { recursive: true });
    mkdirSync(path.join(runDir, "cursor-home-def"));
    mkdirSync(path.join(runDir, "cursor-config"));
    writeFileSync(path.join(runDir, "prompt.txt"), "x");
    writeFileSync(path.join(root, "keep"), "host's");
    symlinkSync(root, path.join(runDir, "link"));
    const calls: string[] = [];
    await removeRunDir(runDir, RUN_AS, true, {
      removeDirectory: (o) => {
        calls.push(`as ${o.runAs?.uid ?? "host"}: ${o.path}`);
        rmSync(o.path, { recursive: true });
        return Promise.resolve();
      },
      rm: (p) => Promise.resolve(void calls.push(`host rm: ${p}`)),
    });
    expect(calls.sort()).toEqual(
      ["cursor-config", "cursor-home-abc", "cursor-home-def"].map(
        (n) => `as 61001: ${path.join(runDir, n)}`,
      ),
    );
    expect(existsSync(runDir)).toBe(false);
    expect(readFileSync(path.join(root, "keep"), "utf8")).toBe("host's");
  });

  it("users mode: a child the run user could not empty stays whole; the host never recurses", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "polvo-run-dir-"));
    temps.push(root);
    const runDir = path.join(root, "r5");
    mkdirSync(path.join(runDir, "a", "deep"), { recursive: true });
    writeFileSync(path.join(runDir, "a", "deep", "f"), "x");
    mkdirSync(path.join(runDir, "b"));
    const calls: string[] = [];
    const left: string[] = [];
    await removeRunDir(runDir, RUN_AS, true, {
      removeDirectory: (o) => {
        calls.push(`as run user: ${path.basename(o.path)}`);
        return o.path.endsWith("a") ? Promise.reject(new Error("EACCES")) : Promise.resolve();
      },
      left: (name, code) => void left.push(`${name} ${code}`),
    });
    expect(calls.sort()).toEqual(["as run user: a", "as run user: b"]);
    expect(readFileSync(path.join(runDir, "a", "deep", "f"), "utf8")).toBe("x");
    // b was empty: the host's rmdir took it. a and the runDir are left, and said so.
    expect(existsSync(path.join(runDir, "b"))).toBe(false);
    expect(left).toEqual(["a error", "a ENOTEMPTY", ". ENOTEMPTY"]);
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

  it("never throws, and never hands the runDir to a recursive host delete in users mode", async () => {
    const calls: string[] = [];
    const left: string[] = [];
    await expect(
      removeRunDir("/data/runs/r3", RUN_AS, true, {
        childDirs: () => Promise.resolve(["cursor-home-abc"]),
        removeDirectory: () => Promise.reject(new Error("setpriv: permission denied")),
        rm: (p) => Promise.resolve(void calls.push(`host rm: ${p}`)),
        left: (name, code) => void left.push(`${name} ${code}`),
      }),
    ).resolves.toBeUndefined();
    expect(calls).toEqual([]);
    expect(left).toEqual(["cursor-home-abc error"]);
    // A runDir that cannot be listed (gone): nothing for the run user, nothing left to say.
    left.length = 0;
    await removeRunDir("/data/runs/missing", RUN_AS, true, {
      childDirs: () => Promise.reject(new Error("ENOENT")),
      removeDirectory: () => Promise.resolve(void calls.push("as run user")),
      left: (name, code) => void left.push(`${name} ${code}`),
    });
    expect(calls).toEqual([]);
    expect(left).toEqual([]);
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
