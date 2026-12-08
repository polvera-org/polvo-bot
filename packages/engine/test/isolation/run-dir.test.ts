// Removing a run's folder at its end (`removeRunDir`, W1/W13), for real: what the run user made in
// it, 0700 included, is gone afterwards; a symbolic link the run user planted is removed as a link
// and what it points at survives. Before, only a fake `removeDirectory` tested this.
import {
  chmod,
  chown,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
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
// Review N1 and m7: another process of the run user (a second run of the space, a daemon) fills a
// folder of the run with a tree it opens to everyone (0777, so the host's own pass really walks
// it) and swaps `a/b` for a link to a folder of the host's (the canary).
//
// - The control (#411: no race, so it cannot lose one) runs the old primitive, a recursive delete
//   by path as the host, the shape of Node's `rm` (lstat, then read the folder and recurse by
//   path), written out here so it can be paused. It stops right after it has seen `a/b` as a
//   folder; the run user, a process of its own, swaps `a/b` for a link with the same commands
//   the attacker below uses; the walk goes on and empties the canary through the link. That
//   proves, every time, that this machine's walls let the run user make that swap in a run folder
//   and that it steers a path walk: what the tests below must withstand.
// - Then `removeRunDir`, with an attacker that keeps filling and swapping (a second loop refills
//   without pause) in the run's TMPDIR and in a host-owned harness folder (`cursor-config`, 2770).
//   The run folder is made again and removed, round after round, until the host's own `find`
//   pass has started on attacker content in ENTERED rounds (a stand-in for setpriv lists the
//   folder, as the host, right after the run user's pass) and SWAPS links were swapped in, under a
//   generous time cap. The canary must be whole at the end. These need no race won: the counts
//   come in a few seconds (3.8 to 5.4 s seen in CI).
//
// What it does not prove: that no interleaving at all can steer `find`. That rests on how GNU find
// walks (fts: O_NOFOLLOW opens relative to the parent's fd, unlinkat), not on this test.
const FILES = 50;
const ENTERED = 20;
const SWAPS = 50;
/** `$1` the folder, `$files` the names: the tree a path walk through the swapped link would meet. */
const FILL = [
  'mkdir -m 0777 "$1/a" "$1/a/b" "$1/a/b/c"',
  'chmod 0777 "$1/a" "$1/a/b" "$1/a/b/c"',
  '(cd "$1/a/b/c" && touch $files)',
];
/** `$1` the folder, `$2` the canary: `a/b` becomes a link to it. */
const SWAP = 'mv "$1/a/b" "$1/a/old" && ln -s "$2" "$1/a/b"';
/** `$4` the count: the canary's file names, in `$files`. */
const NAMES = 'files=""; i=0; while [ $i -lt $4 ]; do files="$files f$i"; i=$((i + 1)); done';
const SWAPPER = [
  "n=0",
  "end=$(( $(date +%s) + $3 ))",
  NAMES,
  // A function's $1.. are its own arguments: keep the control folder in a variable.
  "ctl=$5",
  'go() { [ ! -e "$ctl/stop" ] && [ "$(date +%s)" -lt "$end" ]; }',
  // The refiller: something of the attacker's is in the folder at almost any moment.
  '( while go; do mkdir -m 0777 "$1/z"; chmod 0777 "$1/z"; touch "$1/z/f" "$1/y"; sleep 0.01; done ) 2>/dev/null &',
  "while go; do",
  '  chmod 0777 "$1"',
  ...FILL.map((l) => `  ${l}`),
  `  ${SWAP} && n=$((n + 1)) && echo "$n" > "$ctl/swaps" && sleep 0.02`,
  '  rm -f "$1/a/b"; mv "$1/a/old" "$1/a/x"; rm -rf "$1/a/x"',
  "done 2>/dev/null",
  "wait",
  'echo "$n"',
  "exit 0",
].join("\n");

/**
 * The old primitive, as the host: a recursive delete by path that checks each entry with `lstat`
 * (a link is unlinked, never followed), then reads a folder and recurses into its entries by
 * path. `seen` is awaited after a folder passed its check and before it is read: the window a
 * swap mid-walk uses. Errors are skipped, as `rm`'s `force` does.
 */
async function deleteByPath(p: string, seen: (dir: string) => Promise<void>): Promise<void> {
  const st = await lstat(p).catch(() => null);
  if (!st) return;
  if (!st.isDirectory()) {
    await unlink(p).catch(() => undefined);
    return;
  }
  await seen(p);
  // MUTATION M1: re-check after the pause
  if ((await lstat(p).catch(() => null))?.isSymbolicLink()) {
    await unlink(p).catch(() => undefined);
    return;
  }
  for (const name of await readdir(p).catch(() => [] as string[]))
    await deleteByPath(path.join(p, name), seen);
  await rmdir(p).catch(() => undefined);
}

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
      const runDir = f.dirs.runDir!;
      await makeRunDir(runDir);
      const cfg = path.join(runDir, "cursor-config");
      const fill = await shAs(A, [NAMES, ...FILL].join("\n"), cfg, canary, "", String(FILES));
      expect(fill.error, fill.stderr).toBeNull();

      const swaps: { error: string | null; stderr: string }[] = [];
      await deleteByPath(runDir, async (dir) => {
        if (dir === path.join(cfg, "a", "b")) swaps.push(await shAs(A, SWAP, cfg, canary));
      });

      // The walk reached `a/b` once, and the run user's swap went through: if not, the walls
      // changed and the tests below would prove nothing here. Say so; do not loosen it.
      expect(swaps).toHaveLength(1);
      expect(swaps[0]!.error, swaps[0]!.stderr).toBeNull();
      expect(await canaryLeft(canary), "the walk went on through the link into the canary").toBe(0);
      await removeRunDir(runDir, A, true, workspaces);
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
          capSeconds: 90,
          // MUTATION M2: protection removed
          remove: () => rm(runDir, { recursive: true, force: true }).catch(() => undefined),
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
