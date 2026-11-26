// The folder guard of a guarded ask (`workspaces.guardFolder`, the Antigravity writeup), for real:
// the run user changes, adds and deletes files in its checkout; the host takes the state before,
// sees the change, and puts every file back as the run user, byte for byte and still the run
// user's own, without touching the files the run did not change.
import { execFileSync } from "node:child_process";
import { lstat } from "node:fs/promises";
import path from "node:path";

import { afterAll, afterEach, describe, expect, it } from "vitest";

import { A, IN_CONTAINER, buildSpace, removeSource, removeSpace, shAs, workspaces } from "./support.js";
import type { SpaceFixture } from "./support.js";

const made: SpaceFixture[] = [];
afterEach(async () => {
  for (const f of made.splice(0)) await removeSpace(f);
});
afterAll(removeSource);

/**
 * Every file of the checkout but `.git` and `.polvo`: its sha256 and x bit (what git keeps; other
 * mode bits follow the run user's umask), or a link's target, as the run user sees it.
 */
async function sums(checkout: string): Promise<string> {
  const r = await shAs(
    A,
    'cd "$1" && find . \\( -path ./.git -o -path ./.polvo \\) -prune -o \\( -type f -o -type l \\) -print | LC_ALL=C sort | while read -r p; do if [ -L "$p" ]; then echo "link $p $(readlink "$p")"; else x=-; [ -x "$p" ] && x=x; echo "$(sha256sum < "$p" | cut -c1-64) $x $p"; fi; done',
    checkout,
  );
  if (!r.ok) throw new Error(r.stderr);
  return r.stdout;
}

describe.skipIf(!IN_CONTAINER)("isolation: the folder guard as the run user", () => {
  it("puts back what the run changed, as the run user, and leaves the rest alone", async () => {
    const f = await buildSpace(A);
    made.push(f);
    expect(f.checkoutError).toBeNull();
    const checkout = f.dirs.checkout!;
    const mirror = f.dirs.mirror!;
    const branch = `agent/iso-${f.hex.slice(0, 8)}`;
    // The checkout starts at the mirror's base branch; its own branch is not in the mirror yet.
    const baseSha = execFileSync("git", ["--git-dir", mirror, "rev-parse", "HEAD^{commit}"], {
      env: { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", HOME: "/nonexistent" },
    })
      .toString()
      .trim();
    // The agent's uncommitted work before the ask: an edit, a CRLF file, an executable.
    const prep = await shAs(
      A,
      'cd "$1" && printf "edited\\n" > README.md && printf "a\\r\\nb\\r\\n" > crlf.txt && printf "#!/bin/sh\\n" > run.sh && chmod 755 run.sh',
      checkout,
    );
    expect(prep.ok, prep.stderr).toBe(true);
    const before = await sums(checkout);

    const g = await workspaces.guardFolder({ mirrorPath: mirror, checkoutPath: checkout, branch, baseSha, runAs: A });
    // The ask, as the run user: edits, adds, deletes, turns a file into a folder.
    const ask = await shAs(
      A,
      'cd "$1" && printf "x\\n" > work.txt && printf "a\\nb\\n" > crlf.txt && chmod 644 run.sh && rm README.md && mkdir -p new/deep && printf n > new/deep/n.txt && printf y > added.txt',
      checkout,
    );
    expect(ask.ok, ask.stderr).toBe(true);
    expect((await g.changed()).sort()).toEqual(
      ["README.md", "added.txt", "crlf.txt", "new/deep/n.txt", "run.sh", "work.txt"].sort(),
    );
    await g.restore();
    expect(await g.changed()).toEqual([]);
    expect(await sums(checkout)).toBe(before);
    // Still the run user's own files.
    for (const name of ["README.md", "work.txt", "crlf.txt", "run.sh"])
      expect((await lstat(path.join(checkout, name))).uid).toBe(A.uid);
    await g.close();
  });
});
