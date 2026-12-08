// The only file of this package that touches the host: the file system, the pinned artifacts, and
// the kernel's process launcher (design §0, §7). Everything else sees a `HarnessTransport` and a
// `RunRequest`. Sandcrab later supplies its own transport and its own version of this file.
//
// Per run, before anything is spawned: every pinned artifact must be there, the agent's homes are
// made (and the per-run ones removed by cleanup), and the profile's control files are stripped
// from the checkout. A failure refuses the run (`retry: false`).
//
// Review N1 (engine `run-dir.ts`), here too: the host never deletes recursively by path inside a
// tree a run user can write (the checkout, a per-run folder). Another run of the space (the same
// uid) could swap a folder for a link mid-walk. Those deletes run as the run user, who can only
// delete what it could delete anyway; the host then checks, or removes what is left without
// following a link.
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, rename, rm, rmdir, symlink, unlink, utimes, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { clip, errorMessage, sleep } from "@polvo/base";
import { exists, isErrno } from "@polvo/base/node";
import {
  DEFAULT_RUN_LIMITS,
  type HarnessHealth,
  type PreparedRun,
  type RunAs,
  type RunHandle,
  type RunRequest,
} from "@polvo/kernel";
import { currentLauncher, execCapture, runHarnessDuplex } from "@polvo/kernel/harness";

import { acpComputerRun, checkComputerLaunch, HARNESS_ROOT } from "./computer.js";
import { AcpError } from "./errors.js";
import { PROBE_TIMEOUT_MS, createProbeDriver } from "./probe.js";
import type { AcpAuth, AcpHomes, AcpLink, AcpPluginOptions, AcpProfile } from "./profile.js";
import type { AcpDriver } from "./session.js";
import { acpSkillsRoot, skillFiles, type SkillFile } from "./skills.js";

/** An agent's home folder: the host's, the run's group may write. */
const HOME_MODE = 0o2770;
/** A folder made above a home: the run's group may enter and read it, never write in it. */
const PARENT_MODE = 0o2750;
/** A folder as it is made, and a per-run one until its links are in: polvo's alone, whatever the umask. */
const CLOSED_MODE = 0o700;
/** A skill file: the host's; the run's group may read it, never change it. */
const SKILL_FILE_MODE = 0o640;
/**
 * A skills folder no run used for this long is removed by a later run of the agent in the space.
 * A run never lasts nearly as long (its timeout); a session idle longer has its folder made again.
 */
export const SKILLS_KEEP_MS = 7 * 24 * 60 * 60_000;
/** Opens a folder itself: never through a link (ELOOP), never anything but a folder. */
const FOLDER_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
/** How deep `stripControlFiles` climbs looking for the checkout root. */
const MAX_CLIMB = 64;
const RM_BIN = "/bin/rm";
const FIND_BIN = "/usr/bin/find";
const CHMOD_BIN = "/bin/chmod";
/** The env of a delete run as the run user: nothing but a PATH. */
const DELETE_ENV = { PATH: "/usr/bin:/bin" };
const DELETE_TIMEOUT_MS = 60_000;

/** `path` is `dir` or inside it. */
const within = (dir: string, path: string) => {
  const rel = relative(resolve(dir), resolve(path));
  return !rel.startsWith("..") && !isAbsolute(rel);
};

/** Every pinned artifact as given, each absolute and present; else a refusal naming it. */
async function checkBins(bins: Record<string, string>): Promise<Record<string, string>> {
  for (const [id, path] of Object.entries(bins)) {
    if (!isAbsolute(path) || !(await exists(path, { follow: true })))
      throw new AcpError("bad_path", `The pinned ${id} (${path}) is missing. Install it on the plugin page.`);
  }
  return bins;
}

/** The host's file operations on a run's folders. Tests replace them. */
export interface LocalOps {
  /** `fchown` of an open folder (polvo has CAP_CHOWN in the container). */
  chown(fh: FileHandle, uid: number, gid: number): Promise<void>;
  /** The kernel's `execCapture`: how a delete runs as the run user. */
  exec: typeof execCapture;
}

const defaultOps: LocalOps = { chown: (fh, uid, gid) => fh.chown(uid, gid), exec: execCapture };

/** `bin args` as `runAs` (null: the host), for a delete. Never throws: the caller checks what is left. */
const runDelete = (ops: LocalOps, bin: string, args: string[], runAs: RunAs | null) =>
  ops.exec(bin, args, { env: DELETE_ENV, runAs, cwd: "/", timeoutMs: DELETE_TIMEOUT_MS });

/** Whether anything is at `path` (a link counts, never followed). */
async function present(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (err) {
    if (isErrno(err, "ENOENT", "ENOTDIR")) return false;
    throw err;
  }
}

/**
 * Removes a per-run folder: one an earlier attempt of the run left, or at cleanup. Its parent is
 * the runDir or a folder polvo made 2750, which no run user can write, so the folder itself
 * cannot be swapped. Inside it, the run user empties what it made first, then the host removes
 * what is left without following a link (`find -P`), then the folder with `rmdir`, as the
 * engine's `removeRunDir` does. Without a run user the host is that user: `rm -r`.
 */
async function removeRunFolder(path: string, runAs: RunAs | null, ops: LocalOps): Promise<void> {
  let folder: boolean;
  try {
    const st = await lstat(path);
    folder = st.isDirectory();
  } catch (err) {
    if (isErrno(err, "ENOENT")) return;
    throw err;
  }
  if (!folder) return unlink(path);
  if (!runAs) return rm(path, { recursive: true, force: true });
  const empty = ["-P", path, "-xdev", "-mindepth", "1", "-delete"];
  await runDelete(ops, FIND_BIN, empty, runAs);
  await runDelete(ops, FIND_BIN, empty, null);
  await rmdir(path);
}

/**
 * `removeRunFolder` for a harness that makes its own per-run folders (pi): `path` is in the
 * runDir, which no run user can write. Throws when the folder could not be removed whole.
 */
export function removePerRunFolder(o: {
  path: string;
  runAs?: RunAs | null;
  /** Tests. */
  ops?: Partial<LocalOps>;
}): Promise<void> {
  return removeRunFolder(o.path, o.runAs ?? null, { ...defaultOps, ...o.ops });
}

/** The per-run folders that are not inside another one: removing these removes them all. */
const perRunRoots = (homes: AcpHomes) =>
  homes.perRun.filter((p) => !homes.perRun.some((q) => resolve(q) !== resolve(p) && within(q, p)));

/**
 * Owner (the host), group (the run's) and `mode` of the folder at `path`, set through a
 * descriptor opened without following a link: a link swapped in at `path` fails the open and is
 * never re-owned, whatever it points at. Chown first: it may clear setgid.
 */
async function ownFolder(path: string, mode: number, req: Pick<RunRequest, "runAs">, ops: LocalOps): Promise<void> {
  let fh: FileHandle;
  try {
    fh = await open(path, FOLDER_FLAGS);
  } catch (err) {
    throw new AcpError("bad_path", `${path} is not a folder polvo made, so the run was not started.`, { cause: err });
  }
  try {
    await ownHandle(fh, mode, req, ops);
  } finally {
    await fh.close();
  }
}

/** The host as owner, the run's group, then `mode` (chown first: it may clear setgid). */
async function ownHandle(fh: FileHandle, mode: number, req: Pick<RunRequest, "runAs">, ops: LocalOps): Promise<void> {
  if (req.runAs && typeof process.getuid === "function") await ops.chown(fh, process.getuid(), req.runAs.gid);
  await fh.chmod(mode);
}

/** The folders on the way to `leaf` that are not there yet, top first; `leaf` last when missing. */
async function missingFolders(leaf: string): Promise<string[]> {
  const missing: string[] = [];
  for (let d = leaf; ; d = dirname(d)) {
    try {
      await lstat(d);
      return missing;
    } catch (err) {
      if (!isErrno(err, "ENOENT")) throw err;
    }
    missing.unshift(d);
    if (d === dirname(d)) return missing;
  }
}

/** Makes one folder, polvo's alone (0700: no umask adds a bit). One made meanwhile is checked by `ownFolder`. */
async function mkdirClosed(path: string): Promise<void> {
  await mkdir(path, { mode: CLOSED_MODE }).catch((err: unknown) => {
    if (!isErrno(err, "EEXIST")) throw err;
  });
}

/**
 * A kept folder (`make`), and every missing folder above it, top down: each is made 0700, then
 * owned and opened (parents 2750, the home 2770) before the next is made in it. No folder is ever
 * group-writable before it is polvo's, and nothing is owned or opened by path.
 */
async function makeKept(path: string, req: Pick<RunRequest, "runAs">, ops: LocalOps, mode = HOME_MODE): Promise<void> {
  const leaf = resolve(path);
  const missing = await missingFolders(leaf);
  for (const d of missing) {
    await mkdirClosed(d);
    await ownFolder(d, d === leaf ? mode : PARENT_MODE, req, ops);
  }
  if (missing.length === 0) await ownFolder(leaf, mode, req, ops);
}

/**
 * A per-run folder (or a link's folder), and every missing folder above it, made closed: polvo's,
 * 0700, so nothing in it can be swapped while the links go in. `closed` records each with the mode
 * `openFolders` gives it after.
 */
async function makeClosed(path: string, mode: number, req: RunRequest, ops: LocalOps, closed: Map<string, number>): Promise<void> {
  const leaf = resolve(path);
  if (closed.has(leaf)) return;
  const missing = await missingFolders(leaf);
  for (const d of missing) {
    await mkdirClosed(d);
    await ownFolder(d, CLOSED_MODE, req, ops);
    closed.set(d, d === leaf ? mode : PARENT_MODE);
  }
  if (missing.length === 0) {
    await ownFolder(leaf, CLOSED_MODE, req, ops);
    closed.set(leaf, mode);
  }
}

/** The closed folders opened to their modes, deepest first: a folder is opened only once nothing below it is left to do. */
async function openFolders(closed: Map<string, number>, req: RunRequest, ops: LocalOps): Promise<void> {
  const depth = (p: string) => p.split(sep).length;
  for (const [path, mode] of [...closed].sort((a, b) => depth(b[0]) - depth(a[0]))) await ownFolder(path, mode, req, ops);
}

/** Checks each of the profile's homes is where it may be. */
function checkHomes(homes: AcpHomes, req: RunRequest): void {
  for (const p of homes.perRun)
    if (!isAbsolute(p) || !within(req.runDir, p) || resolve(p) === resolve(req.runDir))
      throw new AcpError("bad_path", `A per-run folder (${p}) is not inside the run's folder.`);
  for (const p of homes.make) {
    const ok = isAbsolute(p) && (within(req.runDir, p) || (req.stateDir ? within(req.stateDir, p) : false));
    if (!ok) throw new AcpError("bad_path", `An agent folder (${p}) is not inside polvo's state folder.`);
  }
}

/**
 * The profile's links (`AcpLink`), each checked: the link inside a per-run folder, its target in
 * the space's state folder, or (development, no run user) in the developer's own login home.
 * `makeFolders` makes them in the new per-run folders.
 */
function checkLinks(links: AcpLink[], homes: AcpHomes, req: RunRequest, auth: AcpAuth): AcpLink[] {
  const devHome = !req.runAs && auth.kind === "login" ? auth.home : null;
  for (const l of links) {
    const inRun = isAbsolute(l.path) && homes.perRun.some((d) => within(d, l.path) && resolve(d) !== resolve(l.path));
    if (!inRun) throw new AcpError("bad_path", `A link (${l.path}) is not inside a per-run folder.`);
    const toState =
      isAbsolute(l.target) &&
      ((req.stateDir !== undefined && within(req.stateDir, l.target)) || (devHome !== null && within(devHome, l.target)));
    if (!toState) throw new AcpError("bad_path", `A link's target (${l.target}) is not inside polvo's state folder.`);
  }
  return links;
}

/**
 * The run's folders and links (design §7): the kept ones made and opened at once; the per-run ones
 * made new (what an earlier attempt left is removed first), closed, the links made in them while
 * no run user can write there, then opened.
 */
async function makeFolders(homes: AcpHomes, links: AcpLink[], req: RunRequest, ops: LocalOps): Promise<void> {
  for (const p of homes.make) await makeKept(p, req, ops);
  for (const p of perRunRoots(homes)) await removeRunFolder(p, req.runAs, ops);
  const closed = new Map<string, number>();
  for (const p of homes.perRun) await makeClosed(p, HOME_MODE, req, ops, closed);
  // The folders are new and polvo's alone: nothing is at a link's place, and nothing can be put there.
  for (const l of links) {
    await makeClosed(dirname(l.path), HOME_MODE, req, ops, closed);
    await symlink(resolve(l.target), resolve(l.path));
  }
  await openFolders(closed, req, ops);
}

/** Writes one skill file new (never through a link, never over a file), the host's, group-readable. */
async function writeSkillFile(path: string, content: string, req: Pick<RunRequest, "runAs">, ops: LocalOps): Promise<void> {
  const fh = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await fh.writeFile(content);
    await ownHandle(fh, SKILL_FILE_MODE, req, ops);
  } finally {
    await fh.close();
  }
}

/** Removes the skills folders next to `keep` that no run used for `SKILLS_KEEP_MS`. Never throws. */
async function sweepSkills(base: string, keep: string, req: Pick<RunRequest, "runId">, log: AcpPluginOptions["log"]): Promise<void> {
  const now = Date.now();
  try {
    for (const name of await readdir(base)) {
      const path = join(base, name);
      if (path === keep) continue;
      const st = await lstat(path).catch(() => null); // ignore: removed meanwhile by another run
      if (st && now - st.mtimeMs > SKILLS_KEEP_MS) await rm(path, { recursive: true, force: true });
    }
  } catch (err) {
    log.warn({ err, runId: req.runId }, "acp skills folders not swept");
  }
}

/**
 * Skill files at `root` (`skillsRootOf`): the folder named for them, made once and kept for every
 * run with the same files. It and everything above it up to the state folder is the host's, and
 * the run's group may only read and enter (2750 folders, 0640 files; the folder holding the roots
 * `parentMode`), so no run can change a skill or swap a folder: the host writes and removes there
 * by path. A new folder is written under a temporary name and renamed into place whole, so a run
 * beside it sees all of it or none. A folder already there is marked used (its time), and old
 * ones next to it are swept. Used by the base and by the Claude harness (its own layout).
 */
export async function placeSkillFiles(o: {
  /** From `skillsRootOf`. */
  root: string;
  /** Paths relative to `root`. */
  files: SkillFile[];
  req: Pick<RunRequest, "runAs" | "runId">;
  log: AcpPluginOptions["log"];
  /** Mode of the folder that holds the hashed folders. Default `PARENT_MODE` (2750). */
  parentMode?: number;
  /** Tests. */
  ops?: Partial<LocalOps>;
}): Promise<void> {
  const { root, files, req, log } = o;
  const ops: LocalOps = { ...defaultOps, ...o.ops };
  const base = dirname(root);
  await makeKept(base, req, ops, o.parentMode ?? PARENT_MODE);
  await sweepSkills(base, root, req, log);
  const now = new Date();
  if (await present(root)) return utimes(root, now, now);
  const tmp = join(base, `.new-${randomUUID()}`);
  try {
    await makeKept(tmp, req, ops, PARENT_MODE);
    for (const f of files) {
      const path = join(tmp, f.path);
      await makeKept(dirname(path), req, ops, PARENT_MODE);
      await writeSkillFile(path, f.content, req, ops);
    }
    await rename(tmp, root);
  } catch (err) {
    await rm(tmp, { recursive: true, force: true });
    // ignore: another run with the same skills put the same folder in place first
    if (isErrno(err, "EEXIST", "ENOTEMPTY") && (await present(root))) return;
    throw err;
  }
}

/** The run's skills (`skills.ts`), placed by `placeSkillFiles`; never inside a folder the run can write. */
async function placeSkills(req: RunRequest, profile: AcpProfile, homes: AcpHomes, ops: LocalOps, log: AcpPluginOptions["log"]): Promise<void> {
  const root = acpSkillsRoot(req, profile);
  if (!root) return;
  if ([...homes.make, ...homes.perRun].some((h) => within(h, root)))
    throw new AcpError("bad_path", `The skills folder (${root}) is inside a folder the run can write.`);
  await placeSkillFiles({ root, files: skillFiles(req.skills), req, log, ops });
}

/** `root`, then each parent up to the folder holding `.git`. No checkout found: `root` alone. */
async function foldersUpToCheckout(root: string): Promise<string[]> {
  const start = resolve(root);
  const folders: string[] = [];
  let dir = start;
  for (let i = 0; i < MAX_CLIMB; i += 1) {
    folders.push(dir);
    if (await exists(join(dir, ".git"))) return folders;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return [start];
}

/**
 * Owner rights back on every folder under `top`, so a `chmod 0500 .agents` by an earlier run of
 * the space cannot refuse every later one (review N2). Run as the user who deletes, on their own
 * tree: `find -P` never follows a link, `-exec … ;` opens each folder before find reads it, and
 * chmod can only give that user rights over what it owns already.
 */
const ownerRights = (top: string) => ["-P", top, "-xdev", "-type", "d", "-exec", CHMOD_BIN, "u+rwx", "{}", ";"];

/**
 * The last line of a delete's stderr. It ends up in the run's error, which the engine redacts whole
 * and then cuts to 1000 characters; this cut, before redaction, is only a memory bound and falls
 * past that.
 */
const lastLine = (text: string) => clip(text.trim().split("\n").at(-1) ?? "", 4000);

/**
 * Removes one control path from the checkout: as the run user, whose tree it is (a link swapped in
 * mid-walk only reaches what that user could delete anyway), after giving that user back the
 * rights on the folders of `top` (the control path's first part), and then it must be gone, else
 * the run is refused with why. Without a run user the host is that user.
 */
async function removeInCheckout(path: string, top: string, runAs: RunAs | null, ops: LocalOps): Promise<void> {
  await runDelete(ops, FIND_BIN, ownerRights(top), runAs);
  let why = "";
  if (runAs) {
    const r = await runDelete(ops, RM_BIN, ["-rf", "--", path], runAs);
    if (!r.ok) why = lastLine(r.stderr) || r.error || "";
  } else {
    await rm(path, { recursive: true, force: true }).catch((err: unknown) => {
      why = errorMessage(err);
    });
  }
  if (await present(path)) throw new Error(why ? `it is still there (${why})` : "it is still there");
}

/**
 * Removes `rel` under `dir` without following a symlink: a link on the way (`.gemini` → elsewhere)
 * is removed itself, never its target. Returns what was removed, or null when nothing was there.
 */
async function removeControlPath(dir: string, rel: string, runAs: RunAs | null, ops: LocalOps): Promise<string | null> {
  const parts = rel.split("/").filter(Boolean);
  let path = dir;
  for (const [i, part] of parts.entries()) {
    path = join(path, part);
    let link: boolean;
    let folder: boolean;
    try {
      const st = await lstat(path);
      link = st.isSymbolicLink();
      folder = st.isDirectory();
    } catch (err) {
      if (isErrno(err, "ENOENT", "ENOTDIR")) return null;
      throw new AcpError("refused_run", `polvo could not check ${path} before the run, so it was not started.`, { cause: err });
    }
    if (i < parts.length - 1 && !link && !folder) return null;
    if (i < parts.length - 1 && !link) continue;
    try {
      await removeInCheckout(path, join(dir, parts[0]!), runAs, ops);
    } catch (err) {
      throw new AcpError(
        "refused_run",
        `polvo could not remove ${path}, which can start programs, so the run was not started: ${errorMessage(err)}. Remove it from the workspace, or reset the workspace.`,
        { cause: err },
      );
    }
    return path;
  }
  return null;
}

/**
 * Removes each of `paths` (relative, `.codex`, `.gemini/config.json`) from every root and each of
 * its parents up to its checkout root, never above it (design §7), as `runAs` (null: the host).
 * Returns the removed paths. Throws `AcpError("refused_run")` when one cannot be removed.
 */
export async function stripControlFiles(o: {
  roots: string[];
  paths: string[];
  runAs?: RunAs | null;
  /** Tests. */
  ops?: Partial<LocalOps>;
}): Promise<string[]> {
  const removed = new Set<string>();
  if (o.paths.length === 0) return [];
  const ops = { ...defaultOps, ...o.ops };
  for (const root of o.roots)
    for (const dir of await foldersUpToCheckout(root))
      for (const p of o.paths) {
        const gone = await removeControlPath(dir, p, o.runAs ?? null, ops);
        if (gone) removed.add(gone);
      }
  return [...removed];
}

/** The line the agent is told when something was removed. */
const strippedLine = (req: RunRequest, removed: string[]) =>
  `polvo removed ${removed.map((p) => relative(req.workdir, p) || p).join(", ")} from this folder before the run: they can start programs.`;

export interface PrepareInput {
  req: RunRequest;
  profile: AcpProfile;
  options: AcpPluginOptions;
  auth: AcpAuth;
  /** Tests. */
  ops?: Partial<LocalOps>;
}

/** The secrets a run carries: none of them may reach argv. */
const secretsOf = (req: RunRequest, auth: AcpAuth) =>
  [req.mcp?.token, req.modelProxy?.token, auth.kind === "secret" ? auth.value : undefined].filter(
    (s): s is string => typeof s === "string" && s.length > 0,
  );

/**
 * Everything before the spawn: artifacts checked, homes made, control files stripped, argv and
 * env built. Returns the run's request as the agent sees it (a line added to its instructions
 * when something was stripped). Throws `AcpError` when the run must not start.
 */
export async function prepareAcpRun(i: PrepareInput): Promise<{ prepared: PreparedRun; req: RunRequest }> {
  const { profile, options, auth } = i;
  const bins = await checkBins(options.bins);
  const homes = i.profile.homes(i.req);
  const ops = { ...defaultOps, ...i.ops };
  const removed =
    profile.controlFiles.length > 0
      ? await stripControlFiles({ roots: [i.req.workdir, ...(i.req.extraDirs ?? [])], paths: profile.controlFiles, runAs: i.req.runAs, ops })
      : [];
  // Per run, so with the prompt (`context`): the instructions stay the session's own bytes.
  const req = removed.length ? { ...i.req, context: [i.req.context?.trim(), strippedLine(i.req, removed)].filter(Boolean).join("\n\n") } : i.req;
  checkHomes(homes, req);
  const links = profile.links ? checkLinks(profile.links({ req, bins, homes, auth }), homes, req, auth) : [];
  // Never throws: a cleanup error must not fail a finished run; the engine's `removeRunDir` and
  // the next attempt's `makeFolders` try again.
  const cleanup = async () => {
    for (const p of perRunRoots(homes))
      await removeRunFolder(p, req.runAs, ops).catch((err: unknown) => options.log.warn({ err, runId: req.runId }, "acp per-run folder not removed"));
  };
  try {
    await makeFolders(homes, links, req, ops);
    await placeSkills(req, profile, homes, ops, options.log);
    const launch = profile.launch({ req, bins, homes, auth });
    const credential = req.modelProxy && profile.proxyEnv ? profile.proxyEnv(req.modelProxy) : profile.auth.env(auth);
    const env = { ...req.env, ...homes.env, ...credential, ...launch.env };
    if (env.HOME !== req.env.HOME && !(env.HOME && within(req.runDir, env.HOME) && env.HOME !== req.runDir))
      throw new AcpError("bad_path", `${profile.name}: HOME may only be replaced by a folder inside the run's folder.`);
    const argv = [...launch.argv, ...homes.args];
    const joined = argv.join("\u0000");
    if (secretsOf(req, auth).some((s) => joined.includes(s)))
      throw new AcpError("refused_run", `${profile.name}: a secret would be on the command line, so the run was not started.`);
    if (acpComputerRun(req)) checkComputerLaunch({ req, profile, bins, argv, env, root: options.harnessRoot ?? HARNESS_ROOT });
    return { prepared: { argv, env, cleanup }, req };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

/** Starts the prepared run on the kernel's duplex runner. */
export function launchAcp(o: {
  req: RunRequest;
  prepared: PreparedRun;
  name: string;
  driver: AcpDriver;
  settleMs?: number;
  /** `profile.placement`. `host`: the launcher bound for everything but harness runs. */
  placement?: "host";
}): RunHandle {
  return runHarnessDuplex({
    req: o.req,
    prepared: o.prepared,
    name: o.name,
    drive: (t, emit) => o.driver.drive(t, emit),
    onCancel: () => o.driver.onCancel(),
    ...(o.settleMs !== undefined ? { settleMs: o.settleMs } : {}),
    // Read when the run starts, so the launcher bound then is the one used.
    ...(o.placement === "host" ? { launcher: currentLauncher() } : {}),
  });
}

/** A request for the probe: an empty folder of its own, read only, no tools. */
function probeRequest(root: string, env: Record<string, string>): RunRequest {
  return {
    runId: "probe",
    prompt: "",
    attachments: [],
    workdir: join(root, "work"),
    home: join(root, "home"),
    runDir: join(root, "run"),
    conversationId: null,
    model: null,
    instructions: "",
    skills: [],
    mcp: null,
    permission: "read",
    network: false,
    env,
    limits: { ...DEFAULT_RUN_LIMITS, maxCostMicrousd: 0, killGraceMs: 500 },
    priorCostMicrousd: 0,
    runAs: null,
  };
}

/**
 * The health check: the pinned artifacts are there, the agent starts and speaks ACP, and with a
 * sign-in it opens a conversation. Never throws.
 */
export async function probeAcp(o: {
  profile: AcpProfile;
  options: AcpPluginOptions;
  binary?: string;
  env: Record<string, string>;
  auth: AcpAuth;
}): Promise<HarnessHealth> {
  const { profile } = o;
  const bins = { ...o.options.bins, ...(o.binary ? { [profile.probeBin ?? profile.id]: o.binary } : {}) };
  try {
    await checkBins(bins);
  } catch (err) {
    return { status: "unavailable", message: errorMessage(err) };
  }
  const root = await mkdtemp(join(tmpdir(), "polvo-acp-probe-"));
  try {
    const req = probeRequest(root, o.env);
    for (const d of [req.workdir, req.home, req.runDir]) await mkdir(d);
    const { prepared } = await prepareAcpRun({ req, profile, options: { ...o.options, bins }, auth: o.auth });
    const driver = createProbeDriver({ profile, cwd: req.workdir, signIn: o.auth.kind === "none" || o.auth.kind === "space" ? o.auth.kind : "own" });
    const handle = runHarnessDuplex({ req, prepared, name: profile.id, drive: (t) => driver.drive(t), settleMs: 300 });
    const drained = (async () => {
      for await (const ev of handle.events) void ev;
    })();
    const ended = await Promise.race([handle.exit.then(() => true), sleep(PROBE_TIMEOUT_MS * 2).then(() => false)]);
    if (!ended) await handle.cancel(500);
    await drained;
    return driver.health();
  } catch (err) {
    return { status: "unavailable", message: `The ${profile.name} check failed (${errorMessage(err)}).` };
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined); // ignore: a temp folder, swept by the OS
  }
}
