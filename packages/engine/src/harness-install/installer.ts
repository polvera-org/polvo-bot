// The harness CLI installer of the workspace container (design amendment 1; spike S6): the owner
// clicks Install on a harness plugin's page, and the API process, as the service user `polvo`,
// puts the pinned CLI at `<root>/<id>/<version>/` and points `<root>/<id>/current` at it.
//
// - Nothing an agent can write: `<root>` (`/opt/polvo-harness`, a volume) and everything under it
//   belong to polvo; folders are 0755 and files 0755 or 0644, set explicitly because the API runs
//   with umask 0007. A pool uid reads and runs; it cannot change a byte.
// - Atomic: the download, its check and the `--version` run happen in `<root>/<id>/.stage-*`, on
//   the same filesystem; only a checked folder is renamed to its version's name, and `current` is
//   swapped with a rename of a new symlink over it. A failure at any point leaves the previous
//   version where it was and still current.
// - One install per CLI at a time, in this process (the only writer): a second click while one
//   runs gets the running one's status. Installing what is already current does nothing.
// - The current version and the one before it are kept (a run that started on the old one keeps
//   its files). An older one is marked retired at a switch and removed at a later switch once it
//   has been retired for `retainMs` (default a day, beyond any run's time limit): a long run that
//   started two upgrades ago still finds the files its CLI loads lazily (review m3).
import { randomBytes } from "node:crypto";
import {
  chmod,
  chown,
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  rename,
  rm,
  rmdir,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { arch as osArch, tmpdir } from "node:os";
import path from "node:path";

import { exists } from "@polvo/base/node";
import type { Logger, RunAs } from "@polvo/kernel";
import { execCapture } from "@polvo/kernel/harness";

import { fetchBytes, fetchToFile, InstallFailure, isDiskFull } from "./fetch.js";
import type { FetchOptions } from "./fetch.js";

/** Where the image mounts the harness volume (compose.yaml, `harness`). */
export const HARNESS_ROOT = "/opt/polvo-harness";

export type HarnessArch = "arm64" | "x64";
export type InstallPhase = "download" | "verify" | "unpack" | "switch";

/** What a recipe may do while it fills its folder. */
export interface RecipeStep {
  arch: HarnessArch;
  /** A scratch folder beside the one being filled, removed afterwards. */
  work: string;
  phase(p: InstallPhase): void;
  bytes(url: string, maxBytes: number): Promise<Buffer>;
  download(url: string, file: string, maxBytes: number): Promise<{ sha256: string; bytes: number }>;
}

export interface HarnessRecipe {
  /** The recipe id, and the folder under the root. */
  id: string;
  /** The plugin whose page shows and installs it. Default: `id`. One plugin may own several. */
  plugin?: string;
  name: string;
  /** The pinned version: the folder's name, and what `--version` must print. */
  version: string;
  /** The executable inside the version folder (with `verify`: the entry file a plugin runs). */
  bin: string;
  /** About how much disk an install needs, for the "disk full" message. */
  sizeMb: number;
  /** Fills `dir` (empty) with the checked CLI. Throws {@link InstallFailure} when a check fails. */
  fetch(dir: string, step: RecipeStep): Promise<void>;
  /** Whether `<bin> --version` printed the pinned version. */
  versionMatches(stdout: string): boolean;
  /**
   * Checks the filled folder instead of running `<bin> --version` (an npm adapter has no
   * documented `--version`). False: the install fails and nothing changes.
   */
  verify?(dir: string): Promise<boolean>;
}

export interface HarnessInstallStatus {
  id: string;
  name: string;
  /** True in the workspace container: this server installs the CLI. False: the owner does. */
  managed: boolean;
  pinned: string;
  /** What `current` points at; null when nothing is installed (or not managed). */
  installed: string | null;
  state: "idle" | "installing" | "failed";
  phase: InstallPhase | null;
  receivedBytes: number;
  totalBytes: number | null;
  /** The last install's failure, for the owner; null after a success. */
  error: string | null;
  /** The path the plugin runs: `<root>/<id>/current/<bin>`. */
  bin: string;
}

export interface HarnessInstallerOptions {
  /** Default {@link HARNESS_ROOT}. Tests pass a temporary folder. */
  root?: string;
  /** Only a managed installer installs (the workspace container). */
  managed: boolean;
  recipes: HarnessRecipe[];
  log: Logger;
  /** Default: this machine's (`os.arch()`). */
  arch?: HarnessArch;
  /**
   * Runs the new CLI's `--version` as this user: the reserved check uid (POLVO_HARNESS_CHECK_UID,
   * the image's `polvo-harness-check`), which no space ever holds and the firewall refuses
   * everything (review M3). Null: as this process (development, tests).
   */
  versionAs?: RunAs | null;
  /**
   * Kills every process of a uid, as that uid (`killUidProcesses`); true when it cleared. Run on
   * `versionAs` before and after each check, so nothing the CLI left behind outlives it.
   */
  stopUid?: (uid: number) => Promise<boolean>;
  /** Tests: the command runner and chown (a second uid cannot be had on every machine). */
  ops?: {
    exec?: typeof execCapture;
    chown?: (p: string, uid: number, gid: number) => Promise<void>;
  };
  /** Tests: loopback servers speak `http:`. Production: `https:` only. */
  scheme?: "https:" | "http:";
  fetch?: typeof fetch;
  /** No byte for this long: the download is given up. Default 60 s. */
  stallMs?: number;
  /** How long a version neither current nor previous is kept before removal. Default 24 h. */
  retainMs?: number;
}

export interface HarnessInstaller {
  ids(): string[];
  /** The recipe ids a plugin owns (its `plugin`, else its `id`), in recipe order. */
  idsOf(plugin: string): string[];
  /** Null for an id that has no recipe. */
  status(id: string): Promise<HarnessInstallStatus | null>;
  /**
   * Starts installing the pinned version (or joins the running install) and answers the status
   * right away. Null for an unknown id. Refuses (throws) when not managed.
   */
  install(id: string): Promise<HarnessInstallStatus | null>;
  /** Resolves when the running install of `id` (if any) has ended. Tests and boot. */
  settled(id: string): Promise<void>;
  /** `<root>/<id>/current/<bin>`. */
  binPath(id: string): string | null;
}

interface Job {
  state: "installing" | "failed";
  phase: InstallPhase | null;
  receivedBytes: number;
  totalBytes: number | null;
  error: string | null;
  done: Promise<void>;
}

export function hostArch(): HarnessArch | null {
  const a = osArch();
  return a === "arm64" ? "arm64" : a === "x64" ? "x64" : null;
}

/**
 * Makes a tree readable and runnable by everyone and writable by its owner only: folders 0755,
 * files 0755 when their owner may run them, else 0644. Symbolic links are left as they are.
 */
async function openUp(dir: string): Promise<void> {
  await chmod(dir, 0o755);
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) await openUp(p);
    else if (e.isFile()) await chmod(p, (await stat(p)).mode & 0o100 ? 0o755 : 0o644);
  }
}

/** What `checkRuns` needs besides the recipe and the binary. */
interface CheckContext {
  root: string;
  versionAs: RunAs | null;
  stopUid: ((uid: number) => Promise<boolean>) | null;
  exec: typeof execCapture;
  chown: (p: string, uid: number, gid: number) => Promise<void>;
  log: Logger;
}

/** The folder of the check's HOMEs: polvo's, 0711, so the check uid can enter its own HOME only. */
const checkParent = (root: string) => path.join(root, ".check");

/**
 * Empties a check HOME as the check uid (`find -delete` never follows a link), then removes the
 * folder itself as this process with `rmdir`: never a recursive delete by polvo of a tree another
 * uid wrote (review M3). A HOME that will not empty is left (and logged); the next check retries.
 */
async function clearCheckHome(c: CheckContext, home: string): Promise<void> {
  if (c.versionAs)
    await c.exec("/usr/bin/find", [home, "-mindepth", "1", "-delete"], {
      env: { PATH: "/usr/bin:/bin" },
      runAs: c.versionAs,
      timeoutMs: 30_000,
      cwd: "/",
    });
  await rmdir(home).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== "ENOENT")
      c.log.warn({ home: path.basename(home), code: err.code }, "a harness check HOME was left");
  });
}

/** Kills the check uid's processes; refuses to go on when they did not clear. */
async function stopCheckUid(c: CheckContext): Promise<void> {
  if (!c.versionAs || !c.stopUid) return;
  if (!(await c.stopUid(c.versionAs.uid)))
    throw new InstallFailure("other", "The check user still runs a process. Nothing was changed.");
}

/**
 * `--version` of the staged CLI, with a throwaway HOME, as `versionAs` when set. With a check uid
 * the HOME is made by this process in `<root>/.check` (its own, 0711) and only then given to that
 * uid; the uid's processes are killed before and after, and the HOME is emptied by the uid itself.
 */
async function checkRuns(r: HarnessRecipe, bin: string, c: CheckContext): Promise<void> {
  let home: string;
  if (c.versionAs) {
    const parent = checkParent(c.root);
    await mkdir(parent, { recursive: true });
    await chmod(parent, 0o711);
    await stopCheckUid(c);
    // HOMEs an earlier check could not empty (a crash, a process that kept writing).
    for (const e of await readdir(parent)) await clearCheckHome(c, path.join(parent, e));
    home = await mkdtemp(path.join(parent, "home-"));
    await chmod(home, 0o700);
    await c.chown(home, c.versionAs.uid, c.versionAs.gid);
  } else home = await mkdtemp(path.join(tmpdir(), "polvo-harness-check-"));
  try {
    const res = await c.exec(bin, ["--version"], {
      env: {
        HOME: home,
        TMPDIR: home,
        PATH: "/usr/bin:/bin",
        LANG: "C.UTF-8",
        DISABLE_AUTOUPDATER: "1",
        DISABLE_UPDATES: "1",
        NODE_DISABLE_COMPILE_CACHE: "1",
      },
      timeoutMs: 60_000,
      runAs: c.versionAs,
      // Not the HOME: the spawn changes folder as polvo, before the drop, and polvo cannot enter it.
      cwd: "/",
    });
    if (!res.ok || !r.versionMatches(res.stdout))
      throw new InstallFailure(
        "run",
        `The downloaded ${r.name} did not start on this server (${res.error ?? `it printed "${res.stdout.trim().slice(0, 80)}"`}). Nothing was changed.`,
      );
  } finally {
    if (c.versionAs) {
      // ignore: clearCheckHome below stops the uid again and logs what it leaves
      await c.stopUid?.(c.versionAs.uid).catch(() => false);
      await clearCheckHome(c, home);
    } else {
      // ignore: a temporary HOME of the check; development only
      await rm(home, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/**
 * Keeps `keep`; marks any other version retired (`.retired-<version>`, its mtime the moment) and
 * removes it once it has been retired for `retainMs`.
 */
async function sweep(
  o: Pick<HarnessInstallerOptions, "retainMs" | "log">,
  r: HarnessRecipe,
  dir: string,
  keep: Set<string>,
): Promise<void> {
  const retainMs = o.retainMs ?? 24 * 3_600_000;
  const now = Date.now();
  for (const v of keep) await rm(path.join(dir, `.retired-${v}`), { force: true });
  for (const e of await readdir(dir)) {
    if (e === "current" || e.startsWith(".") || keep.has(e)) continue;
    const marker = path.join(dir, `.retired-${e}`);
    // ignore: no marker yet, so one is written now
    let since = await stat(marker).then(
      (st) => st.mtimeMs,
      () => null,
    );
    if (since === null) {
      await writeFile(marker, "");
      since = now;
    }
    if (now - since < retainMs) continue;
    await rm(path.join(dir, e), { recursive: true, force: true }).then(
      () => rm(marker, { force: true }),
      (err: unknown) =>
        o.log.warn(
          { harness: r.id, version: e, err },
          "could not remove an old harness CLI",
        ),
    );
  }
}

/** `checkRuns`, one at a time: the check uid is shared, and each check kills its processes. */
function serialChecks(
  root: string,
  o: HarnessInstallerOptions,
): (r: HarnessRecipe, bin: string) => Promise<void> {
  const check: CheckContext = {
    root,
    versionAs: o.versionAs ?? null,
    stopUid: o.stopUid ?? null,
    exec: o.ops?.exec ?? execCapture,
    chown: o.ops?.chown ?? ((p, uid, gid) => chown(p, uid, gid)),
    log: o.log,
  };
  let checking: Promise<void> = Promise.resolve();
  return (r, bin) => {
    const next = checking.then(() => checkRuns(r, bin, check));
    checking = next.catch(() => undefined); // ignore: the caller gets `next` and its failure
    return next;
  };
}

/** What the owner reads when an install fails. */
function messageOf(r: HarnessRecipe, root: string, err: unknown): string {
  if (err instanceof InstallFailure) return err.message;
  if (isDiskFull(err))
    return `The disk is full. ${r.name} needs about ${r.sizeMb} MB free on the volume at ${root}. Free some space, then try again. Nothing was changed.`;
  return `The install of ${r.name} stopped unexpectedly. Nothing was changed. The server log has the details.`;
}

export function createHarnessInstaller(o: HarnessInstallerOptions): HarnessInstaller {
  const root = o.root ?? HARNESS_ROOT;
  const recipes = new Map(o.recipes.map((r) => [r.id, r]));
  const jobs = new Map<string, Job>();
  const arch = o.arch ?? hostArch();
  const fetchOpts: FetchOptions = {
    stallMs: o.stallMs ?? 60_000,
    scheme: o.scheme ?? "https:",
    ...(o.fetch ? { fetch: o.fetch } : {}),
  };

  const checkOnce = serialChecks(root, o);

  const dirOf = (r: HarnessRecipe) => path.join(root, r.id);
  const binOf = (r: HarnessRecipe) => path.join(dirOf(r), "current", r.bin);

  async function current(r: HarnessRecipe): Promise<string | null> {
    try {
      const target = await readlink(path.join(dirOf(r), "current"));
      await stat(path.join(dirOf(r), target, r.bin));
      return path.basename(target);
    } catch {
      // ignore: no current version installed
      return null;
    }
  }

  async function status(id: string): Promise<HarnessInstallStatus | null> {
    const r = recipes.get(id);
    if (!r) return null;
    const job = jobs.get(id);
    return {
      id,
      name: r.name,
      managed: o.managed,
      pinned: r.version,
      installed: o.managed ? await current(r) : null,
      state: job?.state ?? "idle",
      phase: job?.state === "installing" ? job.phase : null,
      receivedBytes: job?.state === "installing" ? job.receivedBytes : 0,
      totalBytes: job?.state === "installing" ? job.totalBytes : null,
      error: job?.error ?? null,
      bin: binOf(r),
    };
  }

  async function run(r: HarnessRecipe, job: Job): Promise<void> {
    if (!arch)
      throw new InstallFailure(
        "other",
        `${r.name} has no Linux build for this processor (${osArch()}).`,
      );
    const dir = dirOf(r);
    await mkdir(dir, { recursive: true });
    await chmod(dir, 0o755);
    const before = await current(r);
    if (before === r.version) return;
    const final = path.join(dir, r.version);
    if (!(await exists(final))) {
      // Stages left by a crash or a stop mid-install: only this process writes here.
      for (const e of await readdir(dir))
        if (e.startsWith(".stage-")) await rm(path.join(dir, e), { recursive: true, force: true });
      const stage = await mkdtemp(path.join(dir, `.stage-${r.version}-`));
      try {
        // Traversable, not listable: a pool uid runs the staged `--version`, nothing more.
        await chmod(stage, 0o711);
        const pkg = path.join(stage, "pkg");
        const work = path.join(stage, "work");
        await mkdir(pkg);
        await mkdir(work, { mode: 0o700 });
        const step: RecipeStep = {
          arch,
          work,
          phase: (p) => {
            job.phase = p;
          },
          bytes: (url, max) => fetchBytes(url, max, fetchOpts),
          download: (url, file, max) =>
            fetchToFile(url, file, max, fetchOpts, (n, total) => {
              job.receivedBytes = n;
              job.totalBytes = total;
            }),
        };
        await r.fetch(pkg, step);
        await openUp(pkg);
        job.phase = "verify";
        if (!r.verify) await checkOnce(r, path.join(pkg, r.bin));
        else if (!(await r.verify(pkg)))
          throw new InstallFailure(
            "run",
            `The downloaded ${r.name} did not pass its check on this server. Nothing was changed.`,
          );
        await rename(pkg, final);
      } finally {
        await rm(stage, { recursive: true, force: true });
      }
    }
    job.phase = "switch";
    const tmp = path.join(dir, `.current-${randomBytes(6).toString("hex")}`);
    await symlink(r.version, tmp);
    await rename(tmp, path.join(dir, "current"));
    o.log.info({ harness: r.id, version: r.version, previous: before }, "harness CLI installed");
    await sweep(o, r, dir, new Set([r.version, ...(before ? [before] : [])]));
  }

  return {
    ids: () => [...recipes.keys()],
    idsOf: (plugin) =>
      [...recipes.values()].filter((r) => (r.plugin ?? r.id) === plugin).map((r) => r.id),
    status,
    async install(id) {
      const r = recipes.get(id);
      if (!r) return null;
      if (!o.managed)
        throw new InstallFailure("other", `On this machine you install ${r.name} yourself.`);
      if (jobs.get(id)?.state !== "installing") {
        const job: Job = {
          state: "installing",
          phase: null,
          receivedBytes: 0,
          totalBytes: null,
          error: null,
          done: Promise.resolve(),
        };
        jobs.set(id, job);
        job.done = run(r, job).then(
          () => {
            if (jobs.get(id) === job) jobs.delete(id);
          },
          (err: unknown) => {
            job.state = "failed";
            job.phase = null;
            job.error = messageOf(r, root, err);
            o.log.warn(
              {
                harness: id,
                version: r.version,
                kind: err instanceof InstallFailure ? err.kind : "other",
                err,
              },
              "harness CLI install failed",
            );
          },
        );
      }
      return status(id);
    },
    async settled(id) {
      await jobs.get(id)?.done;
    },
    binPath: (id) => {
      const r = recipes.get(id);
      return r ? binOf(r) : null;
    },
  };
}
