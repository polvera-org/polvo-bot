// The only file of this package that touches the host: the file system, the pinned artifacts, and
// the kernel's process launcher (design §0, §7). Everything else sees a `HarnessTransport` and a
// `RunRequest`. Sandcrab later supplies its own transport and its own version of this file.
//
// Per run, before anything is spawned: every pinned artifact must be there, the agent's homes are
// made (and the per-run ones removed by cleanup), and the profile's control files are stripped
// from the checkout. A failure refuses the run (`retry: false`).
import { chmod, chown, lstat, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import { errorMessage, sleep } from "@polvo/base";
import { exists, isErrno } from "@polvo/base/node";
import {
  DEFAULT_RUN_LIMITS,
  type HarnessHealth,
  type PreparedRun,
  type RunHandle,
  type RunRequest,
} from "@polvo/kernel";
import { runHarnessDuplex } from "@polvo/kernel/harness";

import { AcpError } from "./errors.js";
import { PROBE_TIMEOUT_MS, createProbeDriver } from "./probe.js";
import type { AcpAuth, AcpHomes, AcpLink, AcpPluginOptions, AcpProfile } from "./profile.js";
import type { AcpDriver } from "./session.js";

/** An agent's home folder: the host's, the run's group may write (chown first: it may clear setgid). */
const HOME_MODE = 0o2770;
/** A folder made above a home: the run's group may enter and read it, never write in it. */
const PARENT_MODE = 0o2750;
/** How deep `stripControlFiles` climbs looking for the checkout root. */
const MAX_CLIMB = 64;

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

/** The host's, the run's group, `mode` whatever the umask said (chown first: it may clear setgid). */
async function own(path: string, mode: number, req: RunRequest): Promise<void> {
  if (req.runAs && typeof process.getuid === "function") await chown(path, process.getuid(), req.runAs.gid);
  await chmod(path, mode);
}

/**
 * Makes the home `path` and every missing folder above it, top down: each parent 2750, the home
 * 2770. A parent left group-writable (umask 002) would let a run user swap the home in it for a
 * link before the host chowns it.
 */
async function makeHome(path: string, req: RunRequest): Promise<void> {
  const leaf = resolve(path);
  const first = await mkdir(leaf, { recursive: true, mode: HOME_MODE });
  const parents: string[] = [];
  if (first !== undefined)
    for (let d = dirname(leaf); within(first, d) && d !== dirname(d); d = dirname(d)) parents.unshift(d);
  for (const d of parents) await own(d, PARENT_MODE, req);
  await own(leaf, HOME_MODE, req);
}

/** Makes the profile's homes, after checking each is where it may be. */
async function makeHomes(homes: AcpHomes, req: RunRequest): Promise<void> {
  for (const p of homes.perRun)
    if (!isAbsolute(p) || !within(req.runDir, p) || resolve(p) === resolve(req.runDir))
      throw new AcpError("bad_path", `A per-run folder (${p}) is not inside the run's folder.`);
  for (const p of homes.make) {
    const ok = isAbsolute(p) && (within(req.runDir, p) || (req.stateDir ? within(req.stateDir, p) : false));
    if (!ok) throw new AcpError("bad_path", `An agent folder (${p}) is not inside polvo's state folder.`);
  }
  for (const p of [...homes.make, ...homes.perRun]) await makeHome(p, req);
}

/**
 * The profile's links (`AcpLink`), each checked: the link inside a per-run folder, its target in
 * the space's state folder, or (development, no run user) in the developer's own login home.
 * `makeLinks` then removes whatever is at the link's place (never followed) and makes the link.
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

async function makeLinks(links: AcpLink[], req: RunRequest): Promise<void> {
  for (const l of links) {
    await makeHome(dirname(l.path), req);
    await rm(l.path, { recursive: true, force: true });
    await symlink(resolve(l.target), resolve(l.path));
  }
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
 * Removes `rel` under `dir` without following a symlink: a link on the way (`.gemini` → elsewhere)
 * is removed itself, never its target. Returns what was removed, or null when nothing was there.
 */
async function removeControlPath(dir: string, rel: string): Promise<string | null> {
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
      await rm(path, { recursive: true, force: true });
    } catch (err) {
      throw new AcpError("refused_run", `polvo could not remove ${path}, which can start programs, so the run was not started.`, { cause: err });
    }
    return path;
  }
  return null;
}

/**
 * Removes each of `paths` (relative, `.codex`, `.gemini/config.json`) from every root and each of
 * its parents up to its checkout root, never above it (design §7). Returns the removed paths.
 * Throws `AcpError("refused_run")` when one cannot be removed.
 */
export async function stripControlFiles(o: { roots: string[]; paths: string[] }): Promise<string[]> {
  const removed = new Set<string>();
  if (o.paths.length === 0) return [];
  for (const root of o.roots)
    for (const dir of await foldersUpToCheckout(root))
      for (const p of o.paths) {
        const gone = await removeControlPath(dir, p);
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
  const removed =
    profile.controlFiles.length > 0
      ? await stripControlFiles({ roots: [i.req.workdir, ...(i.req.extraDirs ?? [])], paths: profile.controlFiles })
      : [];
  // Per run, so with the prompt (`context`): the instructions stay the session's own bytes.
  const req = removed.length ? { ...i.req, context: [i.req.context?.trim(), strippedLine(i.req, removed)].filter(Boolean).join("\n\n") } : i.req;
  const links = profile.links ? checkLinks(profile.links({ req, bins, homes, auth }), homes, req, auth) : [];
  await makeHomes(homes, req);
  const cleanup = () =>
    Promise.all(homes.perRun.map((p) => rm(p, { recursive: true, force: true }))).then(() => undefined);
  try {
    await makeLinks(links, req);
    const launch = profile.launch({ req, bins, homes, auth });
    const credential = req.modelProxy && profile.proxyEnv ? profile.proxyEnv(req.modelProxy) : profile.auth.env(auth);
    const env = { ...req.env, ...homes.env, ...credential, ...launch.env };
    if (env.HOME !== req.env.HOME && !(env.HOME && within(req.runDir, env.HOME) && env.HOME !== req.runDir))
      throw new AcpError("bad_path", `${profile.name}: HOME may only be replaced by a folder inside the run's folder.`);
    const argv = [...launch.argv, ...homes.args];
    const joined = argv.join("\u0000");
    if (secretsOf(req, auth).some((s) => joined.includes(s)))
      throw new AcpError("refused_run", `${profile.name}: a secret would be on the command line, so the run was not started.`);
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
}): RunHandle {
  return runHarnessDuplex({
    req: o.req,
    prepared: o.prepared,
    name: o.name,
    drive: (t, emit) => o.driver.drive(t, emit),
    onCancel: () => o.driver.onCancel(),
    ...(o.settleMs !== undefined ? { settleMs: o.settleMs } : {}),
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
