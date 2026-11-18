// The disk half of deleting a space, for real (purge.ts, W13; held-uids.ts): inside the workspace
// container, a space's folders made by the product's code and filled by its run user (a 0700 HOME
// with a 0700 folder in it, a run folder) are all removed as that run user, which the host alone
// cannot do; a link the run user planted is removed as a link and its target survives; and the
// space's uid stays held, so it is not handed to the next space, while any of its folders is left.
// Elsewhere this file skips; with POLVO_REQUIRE_ISOLATION=1 it fails instead (vitest.shared.ts).
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterAll, afterEach, describe, expect, it } from "vitest";

import { HELD_UIDS_FILE, heldUids, holdUid } from "../../src/ops/held-uids.js";
import { removeUnder } from "../../src/purge.js";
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
