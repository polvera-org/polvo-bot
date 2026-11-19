// Removing a run's folder at its end (`removeRunDir`, W1/W13), for real: what the run user made in
// it, 0700 included, is gone afterwards; a symbolic link the run user planted is removed as a link
// and what it points at survives. Before, only a fake `removeDirectory` tested this.
import { chmod, chown, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { SETPRIV_BIN } from "@polvo/kernel/harness";
import { createWorkspaces } from "@polvo/workspaces";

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
});

// Review N1 and m7: another process of the run user (a second run of the space, a daemon) keeps
// filling a folder of the run with a tree it opens to everyone (0777, so the host's own pass
// really walks it) and swapping `a/b` for a link to a folder of the host's. Each round the run
// folder is made again and removed.
//
// - The control runs the old primitive, a recursive delete by path as the host (Node's `rm`,
//   kept here only), against the same attacker: it must lose a file of the canary at least once,
//   which proves the race is real and steers a path walk.
// - Then `removeRunDir` against the same attacker, in the run's TMPDIR and in a host-owned
//   harness folder (`cursor-config`, 2770): the canary survives every round, and a counter shows
//   the host's own `find` pass started on attacker content in many rounds (a stand-in for
//   setpriv lists the folder, as the host, right after the run user's pass).
//
// What it does not prove: that no interleaving at all can steer `find`. That rests on how GNU
// find walks (fts: O_NOFOLLOW opens relative to the parent's fd, unlinkat), not on this test.
//
// Measured once in the development stack's container (Docker Desktop, arm64), with this file's
// logic run by hand: the control lost canary files in 5 runs of 5 (4 to 29 files of 50); with a
// 5 ms link hold instead of 20 it missed once in 4. removeRunDir: 519 and 537 rounds, 300 and
// 285 links swapped in, the host's pass started on attacker content in 20 and 23 rounds, canary
// whole. If the control fails on a machine, the race there is too slow to mean anything.
const FILES = 50;
const SWAPPER = [
  "n=0",
  "end=$(( $(date +%s) + $3 ))",
  'files=""; i=0; while [ $i -lt $4 ]; do files="$files f$i"; i=$((i + 1)); done',
  'while [ "$(date +%s)" -lt "$end" ]; do',
  '  chmod 0777 "$1"',
  '  mkdir -m 0777 "$1/a" "$1/a/b" "$1/a/b/c"',
  '  chmod 0777 "$1/a" "$1/a/b" "$1/a/b/c"',
  '  (cd "$1/a/b/c" && touch $files)',
  '  mv "$1/a/b" "$1/a/old" && ln -s "$2" "$1/a/b" && n=$((n + 1)) && sleep 0.02',
  '  rm -f "$1/a/b"; mv "$1/a/old" "$1/a/x"; rm -rf "$1/a/x"',
  "done 2>/dev/null",
  'echo "$n"',
  "exit 0",
].join("\n");

/** A folder of the host's, as a path walk through the swapped link would meet it: `c/f<i>`. */
async function makeCanary(): Promise<string> {
  const canary = path.join(DATA, "runs", `canary-${newHex()}`);
  extra.push(canary);
  await mkdir(path.join(canary, "c"), { recursive: true, mode: 0o755 });
  for (let i = 0; i < FILES; i += 1) await writeFile(path.join(canary, "c", `f${i}`), "host's");
  return canary;
}

const canaryLeft = async (canary: string) => {
  let n = 0;
  for (let i = 0; i < FILES; i += 1) if (await exists(path.join(canary, "c", `f${i}`))) n += 1;
  return n;
};

/** The run folder as the runner makes it, with its TMPDIR and Cursor's config folder. */
async function makeRunDir(runDir: string): Promise<void> {
  await mkdir(runDir, { recursive: true, mode: 0o710 });
  await chmod(runDir, 0o710);
  await chown(runDir, process.getuid!(), A.gid);
  await makeRunTmp(runDir, A);
  const cfg = path.join(runDir, "cursor-config");
  await mkdir(cfg, { recursive: true, mode: 0o2770 });
  await chown(cfg, process.getuid!(), A.gid);
  await chmod(cfg, 0o2770);
}

/** Makes and removes the run folder until the attacker in `dir` stops (or `until` holds). */
async function race(o: {
  runDir: string;
  dir: string;
  canary: string;
  seconds: number;
  remove: () => Promise<void>;
  until?: () => Promise<boolean>;
}): Promise<{ rounds: number; swaps: number; error: string | null; stderr: string }> {
  await makeRunDir(o.runDir);
  const swapper = shAs(A, SWAPPER, o.dir, o.canary, String(o.seconds), String(FILES));
  let done = false;
  void swapper.finally(() => {
    done = true;
  });
  let rounds = 0;
  while (!done && !(await (o.until?.() ?? false))) {
    await makeRunDir(o.runDir);
    await new Promise((r) => setTimeout(r, 5));
    await o.remove();
    rounds += 1;
  }
  const s = await swapper;
  return { rounds, swaps: Number(s.stdout.trim()), error: s.error, stderr: s.stderr };
}

/**
 * The workspaces helpers with a stand-in for setpriv: it runs the real one, then, after the run
 * user's `find -delete`, lists that folder as the host and counts a round when something is in it:
 * the host's own `find` pass, next, starts on what the attacker put there.
 */
async function countingWorkspaces(): Promise<{
  ws: typeof workspaces;
  entered: () => Promise<number>;
}> {
  const dir = await mkdtemp(path.join(tmpdir(), "polvo-setpriv-"));
  extra.push(dir);
  const log = path.join(dir, "entered");
  const bin = path.join(dir, "setpriv");
  await writeFile(
    bin,
    [
      "#!/bin/sh",
      `${SETPRIV_BIN} "$@"; rc=$?`,
      'prev=""; dir=""',
      'for a in "$@"; do [ "$prev" = "-P" ] && dir=$a; prev=$a; done',
      `if [ -n "$dir" ] && [ -n "$(ls -A "$dir" 2>/dev/null)" ]; then echo x >> '${log}'; fi`,
      "exit $rc",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return {
    ws: createWorkspaces({ dataDir: DATA, setprivBin: bin }),
    entered: async () =>
      (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).length,
  };
}

describe.skipIf(!IN_CONTAINER)(
  "isolation: the run folder's removal under a racing run user",
  () => {
    it("control: a recursive delete by path as the host is steered into the canary", async () => {
      const f = await buildSpace(A);
      made.push(f);
      const canary = await makeCanary();
      const r = await race({
        runDir: f.dirs.runDir!,
        dir: path.join(f.dirs.runDir!, "cursor-config"),
        canary,
        seconds: 12,
        remove: () => rm(f.dirs.runDir!, { recursive: true, force: true }).catch(() => undefined),
        until: async () => (await canaryLeft(canary)) < FILES,
      });
      expect(r.error, r.stderr).toBeNull();
      expect(r.swaps, "links swapped in").toBeGreaterThan(0);
      // If this fails, the race below proves nothing on this machine: say so, do not loosen it.
      expect(await canaryLeft(canary), `canary intact after ${r.rounds} rounds`).toBeLessThan(
        FILES,
      );
    }, 60_000);

    for (const where of ["tmp", "cursor-config"]) {
      it(`removeRunDir never steers into the canary (attacker in ${where})`, async () => {
        const f = await buildSpace(A);
        made.push(f);
        const canary = await makeCanary();
        const { ws, entered } = await countingWorkspaces();
        const runDir = f.dirs.runDir!;
        const r = await race({
          runDir,
          dir: path.join(runDir, where === "tmp" ? path.basename(runTmpOf(runDir)) : where),
          canary,
          seconds: 8,
          remove: () => removeRunDir(runDir, A, true, ws),
        });
        await removeRunDir(runDir, A, true, ws);

        // What matters: the host's folder survived every round.
        expect(await canaryLeft(canary)).toBe(FILES);
        expect(await exists(runDir)).toBe(false);
        // And it was raced: the attacker ran to its end swapping links in, and the host's own
        // pass started on its content in many rounds.
        expect(r.error, r.stderr).toBeNull();
        expect(r.swaps, "links swapped in").toBeGreaterThan(20);
        expect(r.rounds).toBeGreaterThan(10);
        expect(await entered(), `of ${r.rounds} rounds`).toBeGreaterThan(5);
      }, 60_000);
    }
  },
);
