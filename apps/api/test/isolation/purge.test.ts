// The disk half of deleting a space, for real (purge.ts, W13; held-uids.ts): inside the workspace
// container, a space's folders made by the product's code and filled by its run user (a 0700 HOME
// with a 0700 folder in it, a run folder) are all removed as that run user, which the host alone
// cannot do; a link the run user planted is removed as a link and its target survives; and the
// space's uid stays held, so it is not handed to the next space, while any of its folders is left.
// And a daemon the run user left with `setsid` (which outlives the run's process group) is killed
// before the uid is let go, and keeps the uid busy until then (foundation review M1).
// Elsewhere this file skips; with POLVO_REQUIRE_ISOLATION=1 it fails instead (vitest.shared.ts).
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { uidHasProcesses } from "@polvo/engine";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { HELD_UIDS_FILE, heldUids, holdUid } from "../../src/ops/held-uids.js";
import { removeUnder, stopRunUser } from "../../src/purge.js";
import type { AsRunUser } from "../../src/purge.js";
import {
  A,
  DATA,
  IN_CONTAINER,
  buildSpace,
  exists,
  newHex,
  removeSource,
  removeSpace,
  shAs,
  spaceRels,
  workspaces,
} from "../../../../packages/engine/test/isolation/support.js";
import type { SpaceFixture } from "../../../../packages/engine/test/isolation/support.js";

/** What `runUserOf` gives a delete in users isolation. */
const asRunUser = (f: SpaceFixture): AsRunUser => ({
  runAs: f.runAs,
  removeDirectory: (o) => workspaces.removeDirectory(o),
});
const quiet = { warn: () => undefined, error: () => undefined };

const made: SpaceFixture[] = [];
const extra: string[] = [];
afterEach(async () => {
  for (const f of made.splice(0)) await removeSpace(f);
  for (const p of extra.splice(0)) await rm(p, { recursive: true, force: true });
});
afterAll(removeSource);

/** A space, with a deeper tree in its HOME: a 0700 folder and a 0600 file, as a CLI leaves them. */
async function space(): Promise<SpaceFixture> {
  const f = await buildSpace(A);
  made.push(f);
  const r = await shAs(
    A,
    'mkdir -m 0700 -p "$1/.cache/deep" && printf x > "$1/.cache/deep/token" && chmod 0600 "$1/.cache/deep/token"',
    f.dirs.home!,
  );
  if (!r.ok) throw new Error(r.stderr);
  return f;
}

describe.skipIf(!IN_CONTAINER)("isolation: deleting a space's folders as its run user", () => {
  it("the control: the host alone leaves the run user's HOME behind", async () => {
    const f = await space();
    expect(await removeUnder(DATA, `agent-home/${f.hex}`, quiet)).toBe(false);
    expect(await exists(f.dirs.home!)).toBe(true);
  });

  it("removes every folder of the space and its run folder, 0700 trees included", async () => {
    const f = await space();
    for (const rel of spaceRels(f))
      expect(await removeUnder(DATA, rel, quiet, asRunUser(f)), rel).toBe(true);
    for (const rel of spaceRels(f)) expect(await exists(path.join(DATA, rel)), rel).toBe(false);
  });

  it("removes a planted link as a link; what it points at survives", async () => {
    const f = await space();
    const victim = path.join(DATA, "runs", `victim-${newHex()}`);
    extra.push(victim);
    await mkdir(victim, { mode: 0o711 });
    await writeFile(path.join(victim, "keep"), "host's");
    // In the HOME (the run user's own folder) and at its top: links to a host folder.
    const r = await shAs(
      A,
      'ln -s -- "$2" "$1/to-host" && ln -s -- "$2" "$1/.cache/deep/to-host"',
      f.dirs.home!,
      victim,
    );
    expect(r.error, r.stderr).toBeNull();
    for (const rel of spaceRels(f))
      expect(await removeUnder(DATA, rel, quiet, asRunUser(f)), rel).toBe(true);
    expect(await readFile(path.join(victim, "keep"), "utf8")).toBe("host's");
  });
});

describe.skipIf(!IN_CONTAINER)(
  "isolation: a deleted space's uid is held while its folders exist",
  () => {
    const file = path.join(DATA, HELD_UIDS_FILE);
    let before: string | null = null;

    afterEach(async () => {
      // held-uids.jsonl is append-only for the product; the test puts back what was there.
      if (before === null) await rm(file, { force: true });
      else await writeFile(file, before, { mode: 0o600 });
    });

    it("holds the uid while a run-user folder is left, and frees it once the last one is gone", async () => {
      before = await readFile(file, "utf8").catch(() => null);
      const f = await space();
      const rels = spaceRels(f);
      await holdUid(DATA, f.runAs.uid, rels);
      // The host sees the space's folders (lstat through the 0711 roots), even the run user's 0700 HOME.
      expect(await heldUids(DATA)).toContain(f.runAs.uid);

      // Everything but the HOME goes: the uid stays held.
      for (const rel of rels.filter((r) => !r.startsWith("agent-home/")))
        await removeUnder(DATA, rel, quiet, asRunUser(f));
      expect(await exists(f.dirs.home!)).toBe(true);
      expect(await heldUids(DATA)).toContain(f.runAs.uid);

      // The HOME as well: the hold is spent.
      expect(await removeUnder(DATA, `agent-home/${f.hex}`, quiet, asRunUser(f))).toBe(true);
      expect(await heldUids(DATA)).not.toContain(f.runAs.uid);
    });
  },
);

describe.skipIf(!IN_CONTAINER)(
  "isolation: a deleted space's run user leaves no process behind",
  () => {
    // A pool uid no other suite runs as: the kill reaches every process of the uid.
    const D = { uid: A.uid + 5, gid: A.uid + 5 };

    afterEach(async () => {
      await stopRunUser({ runAs: D }).catch(() => undefined);
    });

    it("kills a setsid daemon that outlived its run, and the uid is busy until then", async () => {
      // As an agent would: a loop in its own session. shAs's process group is killed when the
      // shell exits (the launcher's exec does, as a run's is on stop); the daemon is not in it.
      // The shell waits until the daemon has left its group (field 5 of /proc/<pid>/stat), or the
      // kill at its exit could reach it before `setsid` ran.
      const r = await shAs(
        D,
        'setsid sh -c "while :; do sleep 1; done" </dev/null >/dev/null 2>&1 & p=$!; ' +
          'while [ "$(cut -d" " -f5 /proc/$p/stat)" = "$$" ]; do sleep 0.05; done; echo started',
      );
      expect(r.stdout.trim(), r.stderr).toBe("started");
      // The run's group is gone; the daemon is not, and the uid counts as busy.
      expect(await uidHasProcesses(D.uid)).toBe(true);

      // What deleteSpace does first, before it holds the uid and releases it.
      await stopRunUser({ runAs: D });
      expect(await uidHasProcesses(D.uid)).toBe(false);
    });

    it("refuses to signal as uid 0 or the API's own uid", async () => {
      await expect(stopRunUser({ runAs: { uid: 0, gid: 0 } })).rejects.toThrow(
        /could not be stopped/,
      );
      const self = process.getuid!();
      await expect(stopRunUser({ runAs: { uid: self, gid: self } })).rejects.toThrow(
        /could not be stopped/,
      );
      await expect(uidHasProcesses(self)).rejects.toThrow(/refusing/);
    });
  },
);
