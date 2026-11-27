// The mount checks (mounts.ts): what Sandcrab refuses is refused here first, naming the folder,
// and before any sandbox is made. No Sandcrab server: the launcher gets a client that records.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { SandcrabClient } from "@sandcrab/sdk";
import { afterAll, describe, expect, it } from "vitest";

import { LauncherError, createLocalLauncher, runIdentity, type LaunchFolder } from "@polvo/kernel/harness";

import { createSandcrabLauncher } from "../src/index.js";
import { checkRealPaths, mountsOf, rootOf, type MountShape } from "../src/mounts.js";

const shape: MountShape = {
  programDirs: ["/opt/polvo-harness"],
  mountRoots: [
    { path: "/data/checkouts", mode: "rw" },
    { path: "/data/repos", mode: "ro" },
    { path: "/data/memory", mode: "rw" },
    { path: "/opt/polvo-harness", mode: "ro" },
  ],
  maxMounts: 16,
};
const rw = (p: string, role?: LaunchFolder["role"]): LaunchFolder => ({ path: p, mode: "rw", ...(role ? { role } : {}) });

describe("mountsOf", () => {
  it("adds the program folders read-only, and drops one inside a declared folder", () => {
    expect(mountsOf([rw("/data/checkouts/s1")], shape)).toEqual([
      { path: "/data/checkouts/s1", mode: "rw" },
      { path: "/opt/polvo-harness", mode: "ro" },
    ]);
    const s = { ...shape, programDirs: ["/data/checkouts/s1/bin"] };
    expect(mountsOf([rw("/data/checkouts/s1")], s)).toEqual([{ path: "/data/checkouts/s1", mode: "rw" }]);
  });

  it("refuses mounts that nest or repeat, naming both", () => {
    expect(() => mountsOf([rw("/data/memory/h", "memory"), rw("/data/memory/h/ada", "memory")], shape)).toThrow(
      "the agent's memory folder /data/memory/h/ada is inside the agent's memory folder /data/memory/h; Sandcrab does not nest mounts in one sandbox",
    );
    expect(() => mountsOf([rw("/data/checkouts/s1"), rw("/data/checkouts/s1")], shape)).toThrow(/is mounted twice/);
    // A declared folder inside a program folder nests too.
    expect(() => mountsOf([rw("/opt/polvo-harness/.check")], shape)).toThrow(/inside the program folder \/opt\/polvo-harness/);
  });

  it("refuses a folder outside the mount roots, or read-write under a read-only root", () => {
    expect(() => mountsOf([rw("/data/db", "home")], shape)).toThrow(
      "the harness home /data/db is outside the Sandcrab server's mount roots (/data/checkouts, /data/repos, /data/memory, /opt/polvo-harness)",
    );
    // `/data/checkoutsX` is not inside `/data/checkouts`.
    expect(() => mountsOf([rw("/data/checkoutsX/s1")], shape)).toThrow(/outside the Sandcrab server's mount roots/);
    expect(() => mountsOf([rw("/data/repos/w1.git", "mirror")], shape)).toThrow(
      "the git mirror /data/repos/w1.git is read-write, and its mount root /data/repos is read-only",
    );
    expect(mountsOf([{ path: "/data/repos/w1.git", mode: "ro" }], shape)).toHaveLength(2);
  });

  it("refuses a declared folder that is a whole mount root; the harness root is mounted whole", () => {
    expect(() => mountsOf([rw("/data/memory", "memory")], shape)).toThrow(
      "the agent's memory folder /data/memory is a whole mount root; a run gets a folder inside it",
    );
    expect(() => mountsOf([rw("/data/checkouts", "workdir")], shape)).toThrow(LauncherError);
    expect(() => mountsOf([{ path: "/data/repos", mode: "ro", role: "mirror" }], shape)).toThrow(/is a whole mount root/);
    // Declared, the harness root is refused too; as the program folder it is the one whole root.
    expect(() => mountsOf([{ path: "/opt/polvo-harness", mode: "ro" }], { ...shape, programDirs: [] })).toThrow(/is a whole mount root/);
    expect(mountsOf([rw("/data/memory/h/ada", "memory")], shape)).toEqual([
      { path: "/data/memory/h/ada", mode: "rw" },
      { path: "/opt/polvo-harness", mode: "ro" },
    ]);
  });

  it("refuses a path that is not plain", () => {
    for (const p of ["/data/checkouts/s1/", "/data/checkouts/../memory", "/data//checkouts/s1"])
      expect(() => mountsOf([rw(p)], shape)).toThrow(/is not a plain absolute path/);
  });

  it("refuses more mounts than the server's cap, never cuts the list", () => {
    const folders = ["a", "b", "c", "d"].map((n) => rw(`/data/checkouts/${n}`));
    expect(() => mountsOf(folders, { ...shape, maxMounts: 4 })).toThrow("5 mounts (with the program folders) is over the sandbox's cap of 4");
  });

  it("picks the longest root that holds a path", () => {
    const roots = [{ path: "/data", mode: "ro" as const }, { path: "/data/checkouts", mode: "rw" as const }];
    expect(rootOf("/data/checkouts/s1", roots)).toEqual(roots[1]);
    expect(rootOf("/data/repos/w", roots)).toEqual(roots[0]);
    expect(rootOf("/elsewhere", roots)).toBeNull();
  });
});

describe("checkRealPaths", () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-sandcrab-mounts-")));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("passes real folders; refuses a symlink anywhere in the path, and a missing folder", () => {
    mkdirSync(path.join(dir, "real", "inner"), { recursive: true });
    symlinkSync(path.join(dir, "real"), path.join(dir, "link"));
    expect(() => checkRealPaths([{ path: path.join(dir, "real", "inner"), mode: "rw" }])).not.toThrow();
    expect(() => checkRealPaths([{ path: path.join(dir, "link", "inner"), mode: "rw" }])).toThrow(
      `mount ${path.join(dir, "link", "inner")} has a symlink in its path (it resolves to ${path.join(dir, "real", "inner")})`,
    );
    expect(() => checkRealPaths([{ path: path.join(dir, "gone"), mode: "rw" }])).toThrow(/does not exist/);
  });
});

describe("the launcher", () => {
  /** A client that records every create and makes nothing. */
  function recordingClient() {
    const creates: unknown[] = [];
    const client = {
      createSandbox(spec: unknown) {
        creates.push(spec);
        return Promise.reject(new Error("not in this test"));
      },
      capabilitiesSnapshot: () => ({ isolation: { ok: false, reason: "test" } }),
      on: () => client,
    } as unknown as SandcrabClient;
    return { client, creates };
  }

  it("refuses a spec Sandcrab would refuse before any sandbox is made, spawn and exec alike", async () => {
    const { client, creates } = recordingClient();
    const launcher = createSandcrabLauncher({
      client,
      local: createLocalLauncher(),
      template: "polvo",
      owner: "test",
      programDirs: shape.programDirs,
      mountRoots: shape.mountRoots,
      sandboxUser: "runAs",
    });
    const extras = [1, 2, 3, 4, 5].map((i) => rw(`/data/checkouts/s1--w${i}`, "extra"));
    const spec = {
      label: "run:r1",
      argv: ["/opt/polvo-harness/cli"],
      env: {},
      cwd: "/data/checkouts/s1",
      as: runIdentity({ uid: 61001, gid: 61001 }),
      folders: [rw("/data/checkouts/s1", "workdir"), ...extras],
    };
    expect(() => launcher.spawn(spec)).toThrow(LauncherError);
    expect(() => launcher.spawn(spec)).toThrow(/at most 4 extra folders; this one has 5/);
    await expect(launcher.exec({ ...spec, timeoutMs: 1000 })).rejects.toThrow(LauncherError);
    // A path with a symlink, or one that does not exist, is refused the same way.
    expect(() => launcher.spawn({ ...spec, folders: [rw("/data/checkouts/s1", "workdir")] })).toThrow(
      "mount /data/checkouts/s1 does not exist",
    );
    // A whole mount root as a run's folder, spawn and exec alike.
    const whole = { ...spec, folders: [rw("/data/checkouts/s1", "workdir"), rw("/data/memory", "memory")] };
    expect(() => launcher.spawn(whole)).toThrow(/\/data\/memory is a whole mount root/);
    await expect(launcher.exec({ ...whole, timeoutMs: 1000 })).rejects.toThrow(/is a whole mount root/);
    expect(creates).toEqual([]);
  });
});
