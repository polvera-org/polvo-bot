// Removing a run's folder at its end (`removeRunDir`, W1/W13), for real: what the run user made in
// it, 0700 included, is gone afterwards; a symbolic link the run user planted is removed as a link
// and what it points at survives. Before, only a fake `removeDirectory` tested this.
import { chmod, chown, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterAll, afterEach, describe, expect, it } from "vitest";

import { makeRunTmp, removeRunDir, runTmpOf } from "../../src/runs/run-dir.js";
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
  workspaces,
} from "./support.js";
import type { SpaceFixture } from "./support.js";

const made: SpaceFixture[] = [];
const extra: string[] = [];

afterEach(async () => {
  for (const f of made.splice(0)) await removeSpace(f);
  for (const p of extra.splice(0)) await rm(p, { recursive: true, force: true });
});
afterAll(removeSource);

describe.skipIf(!IN_CONTAINER)("isolation: removeRunDir as the run user", () => {
  it("cannot be done by the host alone (the control), and removeRunDir does it", async () => {
    const f = await buildSpace(A);
    made.push(f);
    const home = path.dirname(f.files.runDir!);
    // The host has no DAC override: the run user's 0700 folder stays.
    await rm(f.dirs.runDir!, { recursive: true, force: true }).catch(() => undefined);
    expect(await exists(home)).toBe(true);

    await removeRunDir(f.dirs.runDir!, A, true, workspaces);
    expect(await exists(f.dirs.runDir!)).toBe(false);
  });

  it("removes a planted link as a link; what it points at survives", async () => {
    const f = await buildSpace(A);
    made.push(f);
    // A folder of the host's outside the run folder, and one of the run user's own (its scratch):
    // following either link would delete what the run user may or may not touch.
    const hostDir = path.join(DATA, "runs", `victim-${newHex()}`);
    extra.push(hostDir);
    await mkdir(hostDir, { mode: 0o711 });
    await writeFile(path.join(hostDir, "keep"), "host's");
    const cfg = path.join(f.dirs.runDir!, "cursor-config");
    const r = await shAs(
      A,
      'ln -s -- "$2" "$1/to-host" && ln -s -- "$3" "$1/to-scratch" && ln -s -- "$3" "$1/home/to-scratch"',
      cfg,
      hostDir,
      f.dirs.scratch!,
    );
    expect(r.error, r.stderr).toBeNull();

    await removeRunDir(f.dirs.runDir!, A, true, workspaces);

    expect(await exists(f.dirs.runDir!)).toBe(false);
    expect(await readFile(path.join(hostDir, "keep"), "utf8")).toBe("host's");
    expect(await readFile(f.files.scratch!, "utf8")).toBe("secret\n");
  });

  // Review N1: another process of the run user (a second run of the space, a daemon) keeps
  // swapping a folder in the run's TMPDIR for a link to a folder of the host's, while the run
  // folder is made and removed again and again. A path-based recursive delete by the host could
  // follow the link mid-walk; the run user's own pass cannot write the host's folder, and the
  // host's pass never follows a link. The host's folder survives every round.
  it("a run user swapping folders for links mid-removal never steers the delete", async () => {
    const f = await buildSpace(A);
    made.push(f);
    const runDir = f.dirs.runDir!;
    const canary = path.join(DATA, "runs", `canary-${newHex()}`);
    extra.push(canary);
    await mkdir(path.join(canary, "c"), { recursive: true, mode: 0o755 });
    await writeFile(path.join(canary, "c", "f"), "host's");
    await writeFile(path.join(canary, "keep"), "host's");
    // `touch`, not `: >`: a redirection that fails on a special builtin (the folder was just
    // removed) makes dash exit 2. It prints how many links it swapped in.
    const swapper = shAs(
      A,
      [
        "n=0",
        "end=$(( $(date +%s) + $3 ))",
        'while [ "$(date +%s)" -lt "$end" ]; do',
        '  mkdir -p "$1/a/b/c" && touch "$1/a/b/c/f" "$1/a/keep"',
        '  mv "$1/a/b" "$1/a/old" && ln -s "$2" "$1/a/b" && n=$((n + 1))',
        '  mv "$1/a/old" "$1/a/x" ; rm -f "$1/a/b" ; rm -rf "$1/a/x"',
        "done 2>/dev/null",
        'echo "$n"',
        "exit 0",
      ].join("\n"),
      runTmpOf(runDir),
      canary,
      "8",
    );
    let rounds = 0;
    let done = false;
    void swapper.finally(() => {
      done = true;
    });
    while (!done) {
      await mkdir(runDir, { recursive: true, mode: 0o710 });
      await chmod(runDir, 0o710);
      await chown(runDir, process.getuid!(), A.gid);
      await makeRunTmp(runDir, A);
      await new Promise((r) => setTimeout(r, 10));
      await removeRunDir(runDir, A, true, workspaces);
      rounds += 1;
    }
    const s = await swapper;
    await removeRunDir(runDir, A, true, workspaces);

    // What matters: the host's folder survived every round.
    expect(await readFile(path.join(canary, "c", "f"), "utf8")).toBe("host's");
    expect(await readFile(path.join(canary, "keep"), "utf8")).toBe("host's");
    expect(await exists(runDir)).toBe(false);
    // And it was raced: the attacker ran to its end, swapping links in, while the folder was
    // made and removed again and again.
    expect(s.error, s.stderr).toBeNull();
    expect(Number(s.stdout.trim()), "links swapped in").toBeGreaterThan(20);
    expect(rounds).toBeGreaterThan(10);
  }, 60_000);
});
