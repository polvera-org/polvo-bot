// The file wall, for real (design 5.3; architecture 14.2): one space's run user can neither read
// nor list another space's folders, made by the product's own code with the product's modes; the
// host (polvo) reaches what it must through its membership in each space's group; and a run user
// cannot read the environment of the processes that hold the secrets.
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

import { spawnHarness } from "@polvo/kernel/harness";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  A,
  B,
  DATA,
  DENIED,
  IN_CONTAINER,
  as,
  buildSpace,
  removeSource,
  removeSpace,
} from "./support.js";
import type { FolderKind, SpaceFixture } from "./support.js";

const KINDS: FolderKind[] = [
  "home",
  "harnessState",
  "memory",
  "scratch",
  "checkout",
  "mirror",
  "runDir",
];

describe.skipIf(!IN_CONTAINER)(
  "isolation: one space's folders against another space's run user",
  () => {
    let a: SpaceFixture;
    let b: SpaceFixture;

    beforeAll(async () => {
      a = await buildSpace(A);
      b = await buildSpace(B);
    }, 60_000);

    afterAll(async () => {
      if (a) await removeSpace(a);
      if (b) await removeSpace(b);
      await removeSource();
    }, 60_000);

    /** The path, or skip: only a checkout can be missing, and the known-defect test says why. */
    const need = (p: string | null, skip: () => void): string => {
      if (p === null) skip();
      return p!;
    };

    // KNOWN DEFECT, found by this suite (W6): `createCheckout` as a run user fails in the container.
    // git 2.39.5 (Debian 12, with the 2024 security fixes) checks the owner of a local clone's
    // source in upload-pack, and a local clone does not pass the command-scope config
    // (GIT_CONFIG_COUNT, where `safe.directory` is) to upload-pack. The mirror is polvo's, the
    // clone runs as the run user: "detected dubious ownership in repository". Marked `fails` so the
    // run stays readable; when workspaces.ts is fixed (for example `--upload-pack "git -c
    // safe.directory=<mirror> upload-pack"`, checked by hand in the container), this turns red:
    // remove the mark.
    it.fails(
      "KNOWN DEFECT: a run user can make a checkout of its space's mirror (createCheckout)",
      () => {
        expect(a.checkoutError).toBeNull();
      },
    );

    it.for(KINDS)(
      "the owner's run user reads its own %s file (the control)",
      async (k, { skip }) => {
        const r = await as(A, "/bin/cat", [need(a.files[k], skip)]);
        expect(r.error, r.stderr).toBeNull();
      },
    );

    it.for(KINDS)("another space's run user cannot read the %s file", async (k, { skip }) => {
      const r = await as(B, "/bin/cat", [need(a.files[k], skip)]);
      expect(r.ok).toBe(false);
      expect(r.stderr).toMatch(DENIED);
    });

    it.for(KINDS)("another space's run user cannot list the %s folder", async (k, { skip }) => {
      const r = await as(B, "/bin/ls", ["-a", need(a.dirs[k], skip)]);
      expect(r.ok).toBe(false);
      expect(r.stderr).toMatch(DENIED);
    });

    it("no run user can list a data root, so no space's hex can be found", async () => {
      for (const root of [
        "agent-home",
        "checkouts",
        "scratch",
        "memory",
        "harness-state",
        "repos",
        "runs",
        "untrusted",
        ".",
      ]) {
        const r = await as(B, "/bin/ls", [path.join(DATA, root)]);
        expect(r.ok, root).toBe(false);
        expect(r.stderr).toMatch(DENIED);
      }
      for (const root of ["pages", "policy", "ops"]) {
        const r = await as(A, "/bin/ls", [path.join(DATA, root)]);
        expect(r.ok, root).toBe(false);
      }
    });

    it("another space's run user cannot write into the space's group folders", async () => {
      for (const k of ["scratch", "checkout", "memory", "harnessState", "runDir"] as const) {
        const file = a.files[k];
        if (!file) continue;
        const target = path.join(path.dirname(file), "planted");
        const r = await as(B, "/usr/bin/touch", [target]);
        expect(r.ok, k).toBe(false);
      }
    });

    it("the host reaches the space's shared folders through its group membership", async () => {
      // Scratch, checkout, memory, the mirror and the harness state: the host lists them and reads
      // what the run user wrote (umask 0007 keeps the group's read bit).
      for (const k of ["scratch", "checkout", "memory", "harnessState", "mirror"] as const) {
        const dir = a.dirs[k];
        const file = a.files[k];
        if (!dir || !file) continue;
        expect(await readdir(dir), k).not.toHaveLength(0);
        expect(await readFile(file, "utf8"), k).not.toBe("");
      }
      // The run folder: listed by the host (removeRunDir hands the run user one child at a time).
      expect(await readdir(a.dirs.runDir!)).toEqual(["cursor-config"]);
    });

    it("the space HOME is the run user's alone: not even the host can list it", async () => {
      await expect(readdir(a.dirs.home!)).rejects.toMatchObject({ code: "EACCES" });
    });

    it("a run user cannot read the environment of init, the API or another run user's process", async () => {
      const pids = ["1"];
      for (const name of await readdir("/proc")) {
        if (!/^\d+$/.test(name)) continue;
        const cmd = await readFile(`/proc/${name}/cmdline`, "utf8").catch(() => "");
        if (cmd.includes("apps/api/dist/main.js")) pids.push(name);
      }
      expect(pids.length).toBeGreaterThan(1);
      for (const pid of pids) {
        const r = await as(A, "/bin/cat", [`/proc/${pid}/environ`]);
        expect(r.ok, `/proc/${pid}/environ`).toBe(false);
        expect(r.stderr).toMatch(DENIED);
      }
      // Another space's run user's process, started like a harness child.
      const other = spawnHarness({
        bin: "/bin/sleep",
        args: ["30"],
        env: { PATH: "/usr/bin:/bin", SECRET: "b" },
        runAs: B,
      });
      try {
        const r = await as(A, "/bin/cat", [`/proc/${other.pid}/environ`]);
        expect(r.ok).toBe(false);
        expect(r.stderr).toMatch(DENIED);
      } finally {
        await other.cancel(100);
      }
    });
  },
);
