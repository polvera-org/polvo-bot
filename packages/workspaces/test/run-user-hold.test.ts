// Review N2: every call that runs as a run user (git, the file utilities) holds that user from
// before it spawns until its process has closed, so the engine's sweep of a space's run user never
// stops it. Tested with a stand-in for setpriv that drops nothing: it runs what follows `--` as the
// test's own user, so no other uid is ever involved.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { addRunUserHold, createLocalLauncher } from "@polvo/kernel/harness";
import { afterAll, describe, expect, test } from "vitest";

import { exec } from "../src/proc.js";

const dir = mkdtempSync(path.join(tmpdir(), "polvo-hold-"));
const fakeSetpriv = path.join(dir, "setpriv");
writeFileSync(
  fakeSetpriv,
  '#!/bin/sh\nwhile [ "$#" -gt 0 ] && [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n',
);
chmodSync(fakeSetpriv, 0o755);
const launcher = createLocalLauncher({ bins: { setpriv: fakeSetpriv } });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("exec holds the run user (review N2)", () => {
  test.skipIf(process.platform === "win32")(
    "from before the spawn until the process has closed; never without a run user",
    async () => {
      const events: string[] = [];
      const drop = addRunUserHold((runAs) => {
        events.push(`hold ${runAs.uid}`);
        return Promise.resolve(() => events.push(`release ${runAs.uid}`));
      });
      try {
        const out = await exec("/bin/sh", ["-c", "echo ran"], {
          env: { PATH: "/usr/bin:/bin" },
          runAs: { uid: 61001, gid: 61001 },
          launcher,
        }).then((r) => {
          events.push("closed");
          return r;
        });
        expect(out.stdout.trim()).toBe("ran");
        // Released inside exec, before its caller sees the result.
        expect(events).toEqual(["hold 61001", "release 61001", "closed"]);

        events.length = 0;
        await exec("/bin/sh", ["-c", "true"], { env: { PATH: "/usr/bin:/bin" }, runAs: null });
        expect(events).toEqual([]);
      } finally {
        drop();
      }
    },
  );

  test("a spawn is not started until the hold is granted", async () => {
    let grant: () => void = () => {};
    const granted = new Promise<void>((r) => (grant = r));
    let spawned = false;
    const drop = addRunUserHold(async () => {
      await granted;
      return () => {};
    });
    try {
      const running = exec("/bin/sh", ["-c", "true"], {
        env: { PATH: "/usr/bin:/bin" },
        runAs: { uid: 61001, gid: 61001 },
        launcher,
      }).then(() => {
        spawned = true;
      });
      await new Promise((r) => setTimeout(r, 50));
      expect(spawned).toBe(false);
      grant();
      await running;
      expect(spawned).toBe(true);
    } finally {
      drop();
    }
  });
});
