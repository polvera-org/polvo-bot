// b-fix3 (live-b): the space's harness state folder (`RunRequest.stateDir`), where Cursor keeps its
// chats. Host-owned outside the space HOME (which the host cannot write in users mode), entered by
// the space's run group and by no other space's. The chowns cannot run on macOS, so they are
// recorded; the modes are real.
import { chownSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { enginePaths } from "../../src/core/context.js";
import { ensureHarnessState } from "../../src/runs/harness-state.js";
import type { HomeOps } from "../../src/runs/untrusted-home.js";

let dataDir: string;
beforeEach(() => {
  dataDir = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-state-")));
  // As in untrusted-home.test.ts: our own group keeps the setgid bit on macOS.
  chownSync(dataDir, process.getuid!(), process.getgid!());
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

function recording(calls: string[]): Omit<HomeOps, "rm"> {
  return {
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
}

describe("the space's harness state folder", () => {
  it("is <data>/harness-state/<hex>, beside the space HOME, not in it", () => {
    const p = enginePaths(dataDir, "abc123");
    expect(p.harnessState).toBe(path.join(dataDir, "harness-state", "abc123"));
    expect(p.harnessState.startsWith(p.home + path.sep)).toBe(false);
  });

  it("users mode: harness-state/ 0711, <hex>/ the space's group 2750 (chown before chmod)", async () => {
    const calls: string[] = [];
    const dir = path.join(dataDir, "harness-state", "abc123");
    expect(await ensureHarnessState(dir, 61001, recording(calls))).toBe(dir);
    expect(calls).toEqual([
      "mkdir harness-state 711",
      "chmod harness-state 711",
      "mkdir harness-state/abc123 2750",
      "chown harness-state/abc123 999:61001",
      "chmod harness-state/abc123 2750",
    ]);
    expect(statSync(path.dirname(dir)).mode & 0o7777).toBe(0o711);
    expect(statSync(dir).mode & 0o7777).toBe(0o2750);

    // Every run: what exists is kept, its group and modes set again.
    calls.splice(0);
    await ensureHarnessState(dir, 61001, recording(calls));
    expect(calls).toEqual([
      "mkdir harness-state 711",
      "chmod harness-state 711",
      "mkdir harness-state/abc123 2750",
      "chown harness-state/abc123 999:61001",
      "chmod harness-state/abc123 2750",
    ]);
  });

  it("sets the root back to 0711 when a run finds it 0710 (umask, a crash before the chmod)", async () => {
    const root = path.join(dataDir, "harness-state");
    mkdirSync(root, { mode: 0o700 });
    await chmod(root, 0o710);
    await ensureHarnessState(path.join(root, "abc123"), 61001, recording([]));
    expect(statSync(root).mode & 0o7777).toBe(0o711);
  });

  it("leaves a root it does not own to the install (EPERM), and goes on", async () => {
    const calls: string[] = [];
    const ops = recording(calls);
    const dir = path.join(dataDir, "harness-state", "abc123");
    const denied = Object.assign(new Error("not owner"), { code: "EPERM" });
    const chmodOwn = ops.chmod;
    ops.chmod = (p, mode) => (p === path.dirname(dir) ? Promise.reject(denied) : chmodOwn(p, mode));
    expect(await ensureHarnessState(dir, 61001, ops)).toBe(dir);
    expect(statSync(dir).mode & 0o7777).toBe(0o2750);
    // Any other error still fails, and the runner then leaves `stateDir` out.
    ops.chmod = (p, mode) =>
      p === path.dirname(dir) ? Promise.reject(Object.assign(new Error("io"), { code: "EIO" })) : chmodOwn(p, mode);
    await expect(ensureHarnessState(dir, 61001, ops)).rejects.toMatchObject({ code: "EIO" });
  });

  it("development: no group, the host's alone", async () => {
    const dir = path.join(dataDir, "harness-state", "dev");
    await ensureHarnessState(dir, null);
    expect(statSync(dir).mode & 0o7777).toBe(0o700);
  });
});
