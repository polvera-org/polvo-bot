// Review C, F2: in users mode the host cannot empty what the run user made inside a runDir (a
// Cursor HOME per attempt), so the run user removes its own first. Two uids cannot be had here, so
// the calls are recorded; the real removal is checked on the homelab.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { removeRunDir } from "../../src/runs/run-dir.js";

const RUN_AS = { uid: 61001, gid: 61001 };
const temps: string[] = [];
afterEach(() => temps.splice(0).forEach((t) => rmSync(t, { recursive: true, force: true })));

describe("removeRunDir", () => {
  it("users mode: the run user removes its contents first, then the host removes the rest", async () => {
    const calls: string[] = [];
    await removeRunDir("/data/runs/r1", RUN_AS, true, {
      removeDirectory: (o) =>
        Promise.resolve(void calls.push(`as ${o.runAs?.uid ?? "host"}: ${o.path}`)),
      rm: (p) => Promise.resolve(void calls.push(`host: ${p}`)),
    });
    expect(calls).toEqual(["as 61001: /data/runs/r1", "host: /data/runs/r1"]);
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
        removeDirectory: () => Promise.reject(new Error("setpriv: permission denied")),
        rm: (p) => {
          calls.push(`host: ${p}`);
          return Promise.reject(new Error("EACCES"));
        },
      }),
    ).resolves.toBeUndefined();
    expect(calls).toEqual(["host: /data/runs/r3"]);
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
