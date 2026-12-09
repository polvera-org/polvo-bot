// The last step of a file sign-in (`FileLoginRecipe`): the login file the CLI left in the sign-in
// HOME is moved into the space's harness state folder, where the plugin links each run to it.
//
// polvo never reads it. The sign-in HOME is the sign-in uid's (0700), which polvo cannot enter,
// so both the check and the copy run as that uid: `test` says whether the file is there, and
// `cat` writes it into a file polvo opened (`wx`, 0600). The launcher streams the child's stdout
// straight into that file: the bytes are in this process's memory only on their way there, and
// never reach a log or a reply.
//
// Where it lands (design: a space's runs share one run uid and group):
//
//   <stateDir>/                 polvo:<space gid> 2750 (ensureHarnessState)
//     <plugin>/                 polvo:<space gid> 2750: run users enter, never write
//       login/                  polvo:<space gid> 2750 (a plugin's run may open it, below)
//         <file>                <run uid>:<space gid> 0600
//
// The file is the run user's: a run reads it through its link and may rewrite it. No run user can
// replace the folders above it, and no other space's run user can enter. A plugin whose CLI saves
// its login with a temp file and a rename beside the link's target makes `login/` its runs'
// group's to write before each run (Codex: 2770, plugin-codex `codexHomes`, #389); this file
// leaves it 2750 at each sign-in. In such a folder any run of the space may delete, rename over
// or plant entries, so polvo touches the file it writes there through its open handle only.
// Development (no run user): polvo's own, 0600.
import { createWriteStream } from "node:fs";
import { chmod, lstat, mkdir, open, rename, rm, rmdir, unlink } from "node:fs/promises";
import path from "node:path";

import { isErrno } from "@polvo/base/node";
import type { RunAs } from "@polvo/kernel";
import { currentLauncher, execCapture, runIdentity, type Launcher } from "@polvo/kernel/harness";

import { ensureHarnessState } from "../runs/harness-state.js";
import { defaultHomeOps } from "../runs/untrusted-home.js";

const PATH_ENV = { PATH: "/usr/bin:/bin" };
const FIND = "/usr/bin/find";
const EMPTY_TIMEOUT_MS = 60_000;
/** The folders polvo makes on the way to the login file. */
const STORE_DIR_MODE = 0o2750;
const COPY_TIMEOUT_MS = 30_000;

/** The space's harness state folder (`RunRequest.stateDir`) and the user its runs run as. */
export interface SpaceState {
  dir: string;
  runAs: RunAs | null;
}

/** A path a recipe names: relative, inside its folder, no `..`. */
export function isInnerPath(p: string): boolean {
  if (!p || path.isAbsolute(p)) return false;
  const norm = path.normalize(p);
  return norm === p && !norm.startsWith("..") && !norm.split(path.sep).includes("..");
}

/** Whether `file` is there: a regular file, not a link, not empty. Asked as the sign-in uid. */
export async function loginFilePresent(o: {
  file: string;
  loginAs: RunAs | null;
  exec?: typeof execCapture;
}): Promise<boolean> {
  const exec = o.exec ?? execCapture;
  const r = await exec("/bin/sh", ["-c", 'test -f "$1" && test ! -L "$1" && test -s "$1"', "sh", o.file], {
    env: PATH_ENV,
    runAs: o.loginAs,
    timeoutMs: 10_000,
    cwd: "/",
  });
  return r.ok;
}

/** `cat <src>` as the sign-in uid, its stdout into the open file `fd`. Rejects unless it exits 0. */
async function copyAs(src: string, fd: number, loginAs: RunAs | null, launcher: Launcher): Promise<void> {
  const r = await launcher.exec({
    label: "sign-in:copy",
    argv: ["/bin/cat", "--", src],
    env: PATH_ENV,
    cwd: "/",
    as: runIdentity(loginAs),
    timeoutMs: COPY_TIMEOUT_MS,
    killGraceMs: 0,
    // The launcher ends the stream when the copy is done; the file stays open for the checks
    // below. A plain fd, not the FileHandle's own stream: that one would hold the handle open.
    output: createWriteStream("", { fd, autoClose: false }),
  });
  if (r.spawnError) throw new Error(`the copy of the login file did not start: ${r.spawnError}`);
  if (r.unavailable) throw new Error("the copy of the login file did not start: the launcher is unavailable");
  // Before the exit code: a write that failed after `cat` exited 0 leaves a file cut short.
  if (r.outputError) throw new Error(`the copy of the login file could not be written: ${r.outputError}`);
  if (r.timedOut || r.code !== 0)
    throw new Error(`the copy of the login file ended with ${r.timedOut ? "a timeout" : (r.code ?? "a signal")}`);
}

/** Each folder of `rel` under `root`, made if missing, a real folder (not a link), polvo's 2750. */
async function storeFolders(
  root: string,
  rel: string,
  gid: number | null,
  ops: { chown: (p: string, uid: number, gid: number) => Promise<void>; selfUid: number },
): Promise<void> {
  let dir = root;
  // Top down: once a folder is polvo's 2750 no run user can swap what is inside it.
  for (const part of rel.split(path.sep).filter(Boolean)) {
    dir = path.join(dir, part);
    await mkdir(dir, { mode: STORE_DIR_MODE }).catch((e: unknown) => {
      if (!isErrno(e, "EEXIST")) throw e;
    });
    const st = await lstat(dir);
    if (!st.isDirectory()) throw new Error(`${path.basename(dir)} in the state folder is not a folder`);
    if (gid !== null) await ops.chown(dir, ops.selfUid, gid);
    await chmod(dir, STORE_DIR_MODE);
  }
}

/**
 * Copies the login file `src` (in the sign-in HOME, read as `loginAs`) to `<state.dir>/<store>`,
 * owned as described at the top of this file. Replaces an earlier one at once (`rename`): a run
 * already linked to it reads the new one next time it opens it.
 */
export async function storeLoginFile(o: {
  src: string;
  state: SpaceState;
  store: string;
  loginAs: RunAs | null;
  /** Default: the process's launcher (`currentLauncher()`). */
  launcher?: Launcher;
  chown?: (p: string, uid: number, gid: number) => Promise<void>;
}): Promise<void> {
  const base = defaultHomeOps();
  const ops = { ...base, ...(o.chown ? { chown: o.chown } : {}) };
  const gid = o.state.runAs?.gid ?? null;
  await ensureHarnessState(o.state.dir, gid, ops);
  await storeFolders(o.state.dir, path.dirname(o.store), gid, ops);
  const dest = path.join(o.state.dir, o.store);
  const tmp = `${dest}.new`;
  await rm(tmp, { force: true });
  const fh = await open(tmp, "wx", 0o600);
  try {
    await copyAs(o.src, fh.fd, o.loginAs, o.launcher ?? currentLauncher());
    const st = await fh.stat();
    if (st.size === 0) throw new Error("the copied login file is empty");
    // Through the handle, never by path: a run of the space's group may write in `login/`
    // (2770 while runs start, Codex #389) and swap `tmp` for a link during the copy; a chown by
    // path would give the link's target to the run user.
    await fh.chmod(0o600);
    if (o.state.runAs) await fh.chown(o.state.runAs.uid, o.state.runAs.gid);
    // A file someone put at `tmp` instead of ours is not stored. What a run could still swap
    // in after this check stays in the space's own folder, and is no more than it can already
    // write through the stored file it owns; `loginFileStored` never takes a link.
    if (!sameFile(await lstat(tmp), st)) throw new Error("the new login file was replaced while it was written");
  } catch (err) {
    await fh.close();
    await rm(tmp, { force: true });
    throw err;
  }
  await fh.close();
  await rename(tmp, dest);
}

function sameFile(a: { dev: number; ino: number; isFile(): boolean }, b: { dev: number; ino: number }): boolean {
  return a.isFile() && a.dev === b.dev && a.ino === b.ino;
}

/** Whether the space has a stored login file. polvo may stat it: every folder above is its own. */
export async function loginFileStored(state: SpaceState, store: string): Promise<boolean> {
  try {
    const st = await lstat(path.join(state.dir, store));
    return st.isFile() && st.size > 0;
  } catch (err) {
    if (isErrno(err, "ENOENT", "ENOTDIR")) return false;
    throw err;
  }
}

/**
 * Removes the space's stored login file (sign out). True when there was one. Only the file: the
 * folders above it are polvo's and stay. A run already linked to it finds nothing next time it
 * opens the link, and reports not signed in.
 */
export async function removeLoginFile(state: SpaceState, store: string): Promise<boolean> {
  const had = await loginFileStored(state, store);
  // The copy a sign-in was writing, too: nothing half-made stays behind.
  for (const p of [path.join(state.dir, store), `${path.join(state.dir, store)}.new`])
    await rm(p, { force: true }).catch((err: unknown) => {
      if (!isErrno(err, "ENOTDIR")) throw err;
    });
  return had;
}

/**
 * Empties and removes a folder of the space's state that runs write in (sign out: Codex's
 * CODEX_HOME, whose logs hold token-shaped strings; review M3). Every folder above it is polvo's
 * 2750, so it cannot be swapped; inside it the run user empties what it made (`find -P … -delete`,
 * never following a link), then polvo what is left the same way, then the folder goes with
 * `rmdir` (review N1: never a recursive delete by path). Throws when something is left.
 */
export async function removeStateFolder(
  state: SpaceState,
  rel: string,
  exec: typeof execCapture = execCapture,
): Promise<void> {
  const dir = path.join(state.dir, rel);
  let folder: boolean;
  try {
    folder = (await lstat(dir)).isDirectory();
  } catch (err) {
    if (isErrno(err, "ENOENT", "ENOTDIR")) return;
    throw err;
  }
  if (!folder) return unlink(dir);
  const args = ["-P", dir, "-xdev", "-mindepth", "1", "-delete"];
  const opts = { env: PATH_ENV, cwd: "/", timeoutMs: EMPTY_TIMEOUT_MS };
  if (state.runAs) await exec(FIND, args, { ...opts, runAs: state.runAs });
  await exec(FIND, args, { ...opts, runAs: null });
  await rmdir(dir);
}
