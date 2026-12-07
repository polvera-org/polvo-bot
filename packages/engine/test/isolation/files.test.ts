// The file wall, for real (design 5.3; architecture 14.2): one space's run user can neither read
// nor list another space's folders, made by the product's own code with the product's modes; the
// host (polvo) reaches what it must through its membership in each space's group; and a run user
// cannot read the environment of the processes that hold the secrets.
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

import { spawnHarness } from "@polvo/kernel/testing";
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
  shAs,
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

    /** The path, or skip: only a checkout can be missing, and the createCheckout test fails then. */
    const need = (p: string | null, skip: () => void): string => {
      if (p === null) skip();
      return p!;
    };

    // Found by this suite (W6): over the local transport git strips GIT_CONFIG_COUNT from
    // upload-pack's env, so the command-scope `safe.directory` never reached it, and upload-pack
    // (git 2.39.4 and later) refuses a mirror another uid owns. `createCheckout` now passes it with
    // `--upload-pack` (`uploadPackFor` in @polvo/workspaces).
    it("a run user makes a checkout of its space's mirror (createCheckout)", () => {
      expect(a.checkoutError).toBeNull();
      expect(b.checkoutError).toBeNull();
    });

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

    // #295: an agent whose tools run in its own process (`crabagent acp --host-sandbox`) refuses
    // writes into a read-only folder in its file tools only; a command it runs writes as the run
    // user. The mirror is read-only for that user here, at the OS level, whatever the agent does.
    it("the space's own run user cannot change its mirror: no new file, no edit, no delete, no mode", async () => {
      const mirror = a.dirs.mirror!;
      const head = a.files.mirror!;
      const before = await readFile(head, "utf8");
      for (const script of [
        'echo x > "$1/planted"',
        'mkdir "$1/objects/planted"',
        'echo "ref: refs/heads/evil" > "$2"',
        'rm -f "$2"',
        'chmod u+w "$2"',
        'mv "$2" "$1/moved"',
      ]) {
        const r = await shAs(A, script, mirror, head);
        expect(r.ok, script).toBe(false);
        expect(r.stderr, script).toMatch(/Permission denied|Operation not permitted/);
      }
      expect(await readFile(head, "utf8")).toBe(before);
      // And it still reads it: git in its checkout borrows the mirror's objects.
      const read = await as(A, "/bin/cat", [head]);
      expect(read.error, read.stderr).toBeNull();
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
