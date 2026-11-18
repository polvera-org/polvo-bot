// Removing a run's folder at its end (`removeRunDir`, W1/W13), for real: what the run user made in
// it, 0700 included, is gone afterwards; a symbolic link the run user planted is removed as a link
// and what it points at survives. Before, only a fake `removeDirectory` tested this.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterAll, afterEach, describe, expect, it } from "vitest";

import { removeRunDir } from "../../src/runs/run-dir.js";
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
});
