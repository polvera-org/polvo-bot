// Removing a run's folder at its end (`removeRunDir`, W1/W13), for real: what the run user made in
// it, 0700 included, is gone afterwards; a symbolic link the run user planted is removed as a link
// and what it points at survives. Before, only a fake `removeDirectory` tested this.
import { chmod, chown, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createLocalLauncher, execCapture } from "@polvo/kernel/harness";
import { SETPRIV_BIN } from "@polvo/kernel/testing";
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
// really walks it) and swapping `a/b` for a link to a folder of the host's, while a second loop
// of it refills the folder without pause. The run folder is made again and removed, round after
// round, until the race is shown to have happened, under a generous time cap:
//
// - The control runs the old primitive, a recursive delete by path as the host (Node's `rm`,
//   kept here only), against the same attacker, until it loses a file of the canary. That proves
//   the race is real and steers a path walk on this machine.
// - Then `removeRunDir`, with the attacker in the run's TMPDIR and in a host-owned harness folder
//   (`cursor-config`, 2770), until the host's own `find` pass has started on attacker content in
//   ENTERED rounds (a stand-in for setpriv lists the folder, as the host, right after the run
//   user's pass) and SWAPS links were swapped in. The canary must be whole at the end.
//
// Each fails only when its cap passes first. What it does not prove: that no interleaving at all
// can steer `find`. That rests on how GNU find walks (fts: O_NOFOLLOW opens relative to the
// parent's fd, unlinkat), not on this test.
//
// Measured in the development stack's container (Docker Desktop, arm64), this file's logic run by
// hand: the control lost canary files within 2.6 to 3.9 s; removeRunDir reached its counts within
// 2.6 to 5.4 s (180 to 384 rounds, 104 to 220 swaps), canary whole every time.
const FILES = 50;
const ENTERED = 20;
const SWAPS = 50;
const SWAPPER = [
  "n=0",
  "end=$(( $(date +%s) + $3 ))",
  'files=""; i=0; while [ $i -lt $4 ]; do files="$files f$i"; i=$((i + 1)); done',
  // A function's $1.. are its own arguments: keep the control folder in a variable.
  "ctl=$5",
  'go() { [ ! -e "$ctl/stop" ] && [ "$(date +%s)" -lt "$end" ]; }',
  // The refiller: something of the attacker's is in the folder at almost any moment.
  '( while go; do mkdir -m 0777 "$1/z"; chmod 0777 "$1/z"; touch "$1/z/f" "$1/y"; sleep 0.01; done ) 2>/dev/null &',
  "while go; do",
  '  chmod 0777 "$1"',
  '  mkdir -m 0777 "$1/a" "$1/a/b" "$1/a/b/c"',
  '  chmod 0777 "$1/a" "$1/a/b" "$1/a/b/c"',
  '  (cd "$1/a/b/c" && touch $files)',
  '  mv "$1/a/b" "$1/a/old" && ln -s "$2" "$1/a/b" && n=$((n + 1)) && echo "$n" > "$ctl/swaps" && sleep 0.02',
  '  rm -f "$1/a/b"; mv "$1/a/old" "$1/a/x"; rm -rf "$1/a/x"',
  "done 2>/dev/null",
  "wait",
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

interface RaceResult {
  rounds: number;
  swaps: number;
  capped: boolean;
  error: string | null;
  stderr: string;
}

/**
 * Makes and removes the run folder while the attacker works in `dir`, until `enough` holds or
 * `capSeconds` pass. The attacker stops when told (a file in a folder it can read and write).
 */
async function race(o: {
  runDir: string;
  dir: string;
  canary: string;
  capSeconds: number;
  remove: () => Promise<void>;
  enough: (r: { rounds: number; swaps: number }) => Promise<boolean>;
}): Promise<RaceResult> {
  const ctl = path.join(DATA, "runs", `race-${newHex()}`);
  extra.push(ctl);
  await mkdir(ctl);
  await chmod(ctl, 0o777);
  const swapsNow = async () =>
    Number((await readFile(path.join(ctl, "swaps"), "utf8").catch(() => "0")).trim()) || 0;
  await makeRunDir(o.runDir);
  const attacker = execCapture(
    "/bin/sh",
    ["-c", SWAPPER, "sh", o.dir, o.canary, String(o.capSeconds), String(FILES), ctl],
    {
      env: { PATH: "/usr/bin:/bin", LC_ALL: "C", HOME: "/nonexistent" },
      runAs: A,
      timeoutMs: (o.capSeconds + 30) * 1000,
      cwd: "/",
    },
  );
  let over = false;
  void attacker.finally(() => {
    over = true;
  });
  const until = Date.now() + o.capSeconds * 1000;
  let rounds = 0;
  let capped = false;
  for (;;) {
    if (await o.enough({ rounds, swaps: await swapsNow() })) break;
    if (over || Date.now() > until) {
      capped = true;
      break;
    }
    await makeRunDir(o.runDir);
    await new Promise((r) => setTimeout(r, 5));
    await o.remove();
    rounds += 1;
  }
  await writeFile(path.join(ctl, "stop"), "");
  const s = await attacker;
  return {
    rounds,
    swaps: Math.max(Number(s.stdout.trim()) || 0, await swapsNow()),
    capped,
    error: s.error,
    stderr: s.stderr,
  };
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
    ws: createWorkspaces({ dataDir: DATA, launcher: createLocalLauncher({ bins: { setpriv: bin } }) }),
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
        capSeconds: 60,
        remove: () => rm(f.dirs.runDir!, { recursive: true, force: true }).catch(() => undefined),
        enough: async () => (await canaryLeft(canary)) < FILES,
      });
      expect(r.error, r.stderr).toBeNull();
      // Capped: the race on this machine never steered the old delete, so the tests below would
      // prove nothing here. Say so; do not loosen it.
      expect(r.capped, `canary intact after ${r.rounds} rounds, ${r.swaps} swaps`).toBe(false);
      expect(await canaryLeft(canary)).toBeLessThan(FILES);
    }, 120_000);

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
          capSeconds: 90,
          remove: () => removeRunDir(runDir, A, true, ws),
          enough: async ({ swaps }) => swaps >= SWAPS && (await entered()) >= ENTERED,
        });
        await removeRunDir(runDir, A, true, ws);

        // What matters: the host's folder survived every round.
        expect(await canaryLeft(canary)).toBe(FILES);
        expect(await exists(runDir)).toBe(false);
        // And it was raced: links were swapped in, and the host's own pass started on attacker
        // content, enough times before the cap.
        expect(r.error, r.stderr).toBeNull();
        expect(
          r.capped,
          `cap reached: ${r.rounds} rounds, ${r.swaps} swaps, ${await entered()} entered`,
        ).toBe(false);
      }, 150_000);
    }
  },
);
